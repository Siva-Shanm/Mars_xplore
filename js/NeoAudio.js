// Neo's recorded voice: ONE reusable <audio> element playing segments of the bundled
// chapter tracks (audio/neo/*.mp3) listed in the generated manifest. Replaces browser
// speech synthesis, so every device hears the same voice.
//
// - unlock() must run inside a click/tap: iPad Safari only lets an element play after a
//   gesture has started it. The controller also calls play() directly from the gesture
//   when a line is due right away (the intro starts at 0, so it needs no seek).
// - Every request carries a token; callbacks from an older request are ignored, so seeks,
//   replays, mute and chapter changes can never overlap two lines.
// - Mid-track lines seek first and start sound only once the seek has landed. A host that
//   cannot serve byte ranges makes the seek fail; that track is then played from an
//   in-memory copy (always seekable) instead of replaying the chapter from its start.
// - The segment is paused a frame before its end so the next line never leaks into a hold.

const END_EARLY = 0.035 // seconds: stop just before the segment end (one frame at 30 fps)
const SEEK_SLOP = 0.35

export class NeoAudio {
  constructor(base = document.baseURI) {
    this.base = base
    this.el = null
    this.token = 0
    this.seg = null // {cueId, url, start, end, from, token, awaitSeek, blobTried}
    this.status = 'idle' // idle | loading | playing | stalled | ended | blocked | error
    this.error = null
    this.lastAdvance = 0
    this.lastTime = -1
    this.unlocked = false
    this.blobs = new Map() // track URL → object URL of an in-memory copy
    this.failed = new Set() // track URLs that failed to load: not retried until Retry
  }

  trackFailed(relUrl) { return this.failed.has(this._url(relUrl)) }

  _fail(kind) {
    if (this.seg) this.failed.add(this.seg.url)
    this.status = 'error'
    this.error = kind
  }

  _ensure() {
    if (this.el) return this.el
    const el = document.createElement('audio')
    el.preload = 'auto'
    el.setAttribute('playsinline', '')
    el.setAttribute('webkit-playsinline', '')
    el.hidden = true
    document.body.append(el)
    const mine = () => this.seg && this.seg.token === this.token
    el.addEventListener('playing', () => { if (mine() && !el.muted) { this.status = 'playing'; this.lastAdvance = performance.now() } })
    el.addEventListener('waiting', () => { if (mine() && this.status === 'playing') this.status = 'stalled' })
    el.addEventListener('stalled', () => { if (mine() && this.status === 'loading') this.status = 'stalled' })
    el.addEventListener('timeupdate', () => this.check())
    el.addEventListener('ended', () => { if (mine()) this.status = 'ended' })
    el.addEventListener('seeked', () => { if (mine() && this.seg.awaitSeek) this._seekLanded() })
    el.addEventListener('error', () => {
      if (!mine()) return
      this._fail(el.error?.code === 4 ? 'unsupported' : 'network')
    })
    this.el = el
    return el
  }

  _url(rel) { return new URL(rel, this.base).href }

  /** Call synchronously inside a user gesture (Explore with Neo, Listen, Retry). */
  unlock(firstUrl) {
    const el = this._ensure()
    if (this.unlocked) return
    this.unlocked = true
    try {
      if (!el.getAttribute('src') && firstUrl) el.src = this._url(firstUrl)
      el.load()
      // A muted, immediately paused play() inside the gesture grants this element playback
      // permission on iPad Safari for the lines that start later without a gesture.
      if (!this.seg) {
        el.muted = true
        const p = el.play()
        const done = () => { if (!this.seg) { try { el.pause() } catch { /* ignore */ } el.muted = false } }
        if (p && typeof p.then === 'function') p.then(done, done); else done()
      }
    } catch { /* optional */ }
  }

  /** Play cue segment [start, end] from `offset` seconds into it. Safe to call from a gesture. */
  play(cueId, a, offset = 0) {
    const el = this._ensure()
    const token = ++this.token
    const url = this._url(a.url)
    const from = Math.min(a.endSeconds - 0.05, a.startSeconds + Math.max(0, offset))
    this.seg = { cueId, url, start: a.startSeconds, end: a.endSeconds, token, from, awaitSeek: false, blobTried: false }
    this.status = 'loading'
    this.error = null
    this.lastTime = -1
    this.lastAdvance = performance.now()
    const src = this.blobs.get(url) || url
    try { el.pause() } catch { /* ignore */ }
    if (el.src !== src) { el.src = src; el.load() }
    if (from < 0.05) {
      // Track start: no seek needed, so sound can start right inside the gesture.
      el.muted = false
      try { if (el.readyState >= 1) el.currentTime = 0 } catch { /* ignore */ }
      this._play(token)
    } else if (el.readyState >= 1) {
      el.muted = false
      this._seek(token)
    } else {
      // Not loaded yet: start muted to keep the gesture's permission, seek once metadata exists.
      el.muted = true
      this._play(token)
      el.addEventListener('loadedmetadata', () => { if (token === this.token) this._seek(token) }, { once: true })
    }
    return token
  }

  _seek(token) {
    if (token !== this.token) return
    this.seg.awaitSeek = true
    try { this.el.currentTime = this.seg.from } catch { this._seekLanded() }
  }

  _seekLanded() {
    const s = this.seg
    const el = this.el
    s.awaitSeek = false
    if (Math.abs(el.currentTime - s.from) > SEEK_SLOP && !s.blobTried) {
      s.blobTried = true
      this._viaBlob(s.token)
      return
    }
    el.muted = false
    if (el.paused) this._play(s.token)
  }

  async _viaBlob(token) {
    const s = this.seg
    const el = this.el
    try { el.pause() } catch { /* ignore */ }
    el.muted = true
    try {
      let obj = this.blobs.get(s.url)
      if (!obj) {
        const res = await fetch(s.url)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        obj = URL.createObjectURL(await res.blob())
        this.blobs.set(s.url, obj)
      }
      if (token !== this.token) return
      el.src = obj
      el.addEventListener('loadedmetadata', () => { if (token === this.token) this._seek(token) }, { once: true })
      el.load()
    } catch {
      if (token !== this.token) return
      el.muted = false
      this._fail('network')
    }
  }

  _play(token) {
    let p
    try { p = this.el.play() } catch (err) { this._rejected(token, err); return }
    if (p && typeof p.then === 'function') p.then(() => {}, (err) => this._rejected(token, err))
  }

  _rejected(token, err) {
    if (token !== this.token) return
    if (err && err.name === 'AbortError') return // superseded by a newer request
    if (err && err.name === 'NotAllowedError') { this.status = 'blocked'; this.error = 'blocked' } else this._fail(err?.name || 'error')
  }

  /** Seconds into the active segment for this cue, or null when audio isn't carrying it. */
  relTime(cueId) {
    const s = this.seg
    if (!s || s.cueId !== cueId || !this.el) return null
    if (!['loading', 'playing', 'stalled'].includes(this.status)) return null
    const ct = this.el.currentTime
    if (this.el.muted || s.awaitSeek || ct < s.start - 0.25 || ct > s.end + 0.5) return Math.max(0, s.from - s.start) // still seeking
    return Math.max(0, ct - s.start)
  }

  /** True while the voice is audibly advancing through this cue's line. */
  speaking(cueId) {
    return !!this.seg && this.seg.cueId === cueId && this.status === 'playing' && !this.el.paused && !this.el.muted
  }

  engaged(cueId) { return !!this.seg && this.seg.cueId === cueId && ['loading', 'playing', 'stalled'].includes(this.status) }

  /** Called every frame and on timeupdate: stop at the segment end; track stalls. */
  check() {
    const s = this.seg
    const el = this.el
    if (!s || !el || s.token !== this.token) return
    if (this.status !== 'playing' && this.status !== 'stalled' && this.status !== 'loading') return
    if (el.muted || s.awaitSeek) return
    const ct = el.currentTime
    if (ct >= s.end - END_EARLY && ct <= s.end + 1) {
      try { el.pause() } catch { /* ignore */ }
      this.status = 'ended'
      return
    }
    if (ct !== this.lastTime) {
      if (this.lastTime >= 0 && !el.paused) { this.lastAdvance = performance.now(); if (this.status !== 'playing') this.status = 'playing' }
      this.lastTime = ct
    }
    // Precise stop independent of the frame rate: re-check exactly when the segment should end.
    clearTimeout(this._endTimer)
    if (!el.paused) this._endTimer = setTimeout(() => this.check(), Math.max(0, ((s.end - END_EARLY - ct) / (el.playbackRate || 1)) * 1000))
  }

  /** Milliseconds the active segment has gone without advancing (0 when not waiting). */
  stalledFor() {
    if (!['loading', 'stalled', 'playing'].includes(this.status)) return 0
    return performance.now() - this.lastAdvance
  }

  /** Stop audibly now (pause, mute, seek, chapter change, hidden tab). Invalidates callbacks. */
  stop() {
    clearTimeout(this._endTimer)
    this.token++
    this.seg = null
    if (this.status !== 'error' && this.status !== 'blocked') this.status = 'idle'
    if (this.el) { try { this.el.pause() } catch { /* ignore */ } }
  }

  /** Forget a failure so the next play() tries again (Retry). */
  reset() {
    this.stop()
    this.status = 'idle'
    this.error = null
    this.unlocked = false
    this.failed.clear()
    if (this.el) { try { this.el.removeAttribute('src'); this.el.load() } catch { /* ignore */ } }
  }
}
