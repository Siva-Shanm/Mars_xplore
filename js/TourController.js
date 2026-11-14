// Neo's guided expedition: one authoritative playhead per chapter.
// Camera, Neo, rover, wheels, route reveal, captions, the speech bubble, cards, science
// effects and stops are all derived from (chapter, playhead).
//
// Round 2:
// - Neo's voice is bundled audio (NeoAudio): one reusable <audio> element plays the cue's
//   segment of its chapter track. While a line plays, MEDIA TIME is the speech clock: the
//   playhead follows audio.currentTime, so captions, Neo's mouth and on-screen marks stay
//   on the words. The segment stops at its end so the next line never leaks into a hold.
// - No device speech fallback. Muted, blocked or failed audio → the same tour runs on
//   caption timing (the recorded line lengths), with a clear retry state.
// - Required interaction checkpoints stop the playhead (not a Pause) until the visitor taps
//   the highlighted object, its in-view hotspot, or presses Enter/Space on the hotspot.
// No Three.js import: without WebGL the same tour runs with HTML overlays.

import { PlaybackClock, formatClock } from './replays.js'
import { chapterRun, cueAt, activeLabel, activeCards, checkpoints, spokenChars, counterAt, resolveCueId } from './tour.js'
import { isSafeSourceUrl, resolveLocal } from './validate.js'
import { NeoAudio } from './NeoAudio.js'

const SEEK_GLIDE = 0.36 // was 0.45 s (Round 2: transitions −20%)
const SOUND_KEY = 'marsxplore.neoSound'
const STALL_NOTE_MS = 1500
const STALL_ALERT_MS = 8000
const span = (t, a, b) => { const x = (t - a) / (b - a || 1); return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x) }

const FIGURES = {
  instrument: '<svg viewBox="0 0 240 110" role="img" aria-label="Labeled diagram: a rover arm holds an instrument over small spheres on layered rock"><rect x="0" y="80" width="240" height="30" fill="#7a4a32"/><path d="M0 88h240M0 96h240M0 104h240" stroke="#a26a4a" stroke-width="2"/><g fill="#3d3d4c">' +
    '<circle cx="120" cy="78" r="5"/><circle cx="136" cy="80" r="4"/><circle cx="104" cy="81" r="4"/><circle cx="150" cy="79" r="3.5"/></g><path d="M20 30h50l40 22" stroke="#d9dde3" stroke-width="6" fill="none" stroke-linecap="round"/><rect x="104" y="48" width="26" height="16" rx="3" fill="#ffc35c"/>' +
    '<path d="M117 64v8" stroke="#ffc35c" stroke-width="3"/><text x="140" y="44" fill="#e8eef5" font-size="11">instrument (illustration)</text><text x="160" y="72" fill="#e8eef5" font-size="11">spheres</text><text x="8" y="22" fill="#e8eef5" font-size="11">rover arm</text></svg>',
  future: '<svg viewBox="0 0 260 120" role="img" aria-label="Illustration: a dormant rover with wheels, solar panels and electronics labeled for an imagined inspection"><rect x="0" y="92" width="260" height="28" fill="#7a4a32"/>' +
    '<rect x="70" y="40" width="120" height="10" fill="#2b4a78" stroke="#8fb4ff"/><rect x="100" y="50" width="60" height="22" fill="#c9c2b4"/><rect x="122" y="18" width="5" height="22" fill="#c9c2b4"/><rect x="114" y="12" width="22" height="8" fill="#c9c2b4"/>' +
    '<g fill="#3a3a3a" stroke="#999"><circle cx="92" cy="86" r="9"/><circle cx="130" cy="86" r="9"/><circle cx="168" cy="86" r="9"/></g><path d="M92 77l18-6h40l18 6" stroke="#999" stroke-width="3" fill="none"/>' +
    '<g stroke="#5ff4ff" stroke-width="1.5" fill="none" stroke-dasharray="3 3"><path d="M60 36l18 6"/><path d="M200 70l-38-6"/><path d="M60 100l24-10"/></g>' +
    '<g fill="#e8eef5" font-size="11"><text x="6" y="34">solar panels</text><text x="196" y="66">electronics</text><text x="6" y="112">wheels</text></g><text x="196" y="18" fill="#ffc35c" font-size="10">imagined</text></svg>',
}

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue
    if (k === 'class') n.className = v
    else if (k === 'text') n.textContent = v
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
    else n.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children.flat()) if (c) n.append(c)
  return n
}

function readSoundPref() {
  try { return localStorage.getItem(SOUND_KEY) !== 'off' } catch { return true }
}
function writeSoundPref(on) {
  try { localStorage.setItem(SOUND_KEY, on ? 'on' : 'off') } catch { /* private mode */ }
}

export class TourController {
  constructor({ root, overlays, tour, data, assets, announce, getGlobe, onExit, onExploreGlobe, onLeaveRequest, onProgress, onComplete }) {
    this.root = root
    this.ov = overlays // {cards, banner, neoTag}
    this.tour = tour
    this.data = data
    this.assets = assets
    this.announce = announce
    this.getGlobe = getGlobe
    this.onExit = onExit
    this.onExploreGlobe = onExploreGlobe
    // Early-exit guard and progress hooks (expedition runs only).
    this.onLeaveRequest = onLeaveRequest
    this.onProgress = onProgress
    this.onComplete = onComplete
    this.lastSaved = 0
    this.audio = new NeoAudio()
    this.hasAudio = tour.audio.size > 0
    this.soundOn = readSoundPref()
    this.audioSuspended = false // "Continue with text" after a stall, until Retry or Listen
    this.run = null
    this.clock = null
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    this.inspect = null
    this.waiting = null // the checkpoint the playhead is stopped at
    this.done = new Set() // checkpoints passed (acted on or skipped by seeking)
    this.lastCueId = null
    this.lastFrameFromGlobe = 0
    this.planVisible = false
    this.stageError = false
    this.alert = null
    this.bubble = { text: '', shown: -1, mode: null }
    this.q = (s) => document.querySelector(s)
    this._wire()
    document.addEventListener('visibilitychange', () => {
      // Pause on hide, keep the position; the visitor resumes explicitly.
      if (document.hidden && this.clock?.playing) { this.pause(); this.announce('Tour paused.') }
    })
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => { this.reduced = e.matches; this._sync(true) })
  }

  get active() { return !!this.run }
  get chapterId() { return this.run?.id ?? null }
  get missionId() { return this.run?.mission ?? null }
  /** True while leaving would abandon Neo's expedition before its conclusion has played. */
  get leavingEarly() {
    if (!this.run || !this.expedition) return false
    return !(this.run.id === 'outro' && this.clock?.ended && this.clock.time >= this.run.duration - 1e-3)
  }
  /** Snapshot for "Resume with Neo". */
  get position() {
    return this.run && this.clock ? { chapter: this.run.id, t: this.clock.time, withIntro: !!this.run.withIntro } : null
  }

  /** Visitor-initiated leave: confirm first when it would end the expedition early. */
  leave(then) {
    if (!this.run) return
    const go = () => { this.exit({ silent: !!then }); then?.() }
    if (this.leavingEarly && this.onLeaveRequest) this.onLeaveRequest(go)
    else go()
  }

  // ------------------------------------------------------------------ wiring

  _wire() {
    const q = this.q
    const on = (sel, fn) => q(sel)?.addEventListener('click', fn)
    on('#tour-back', () => this.leave())
    on('#hud-back', () => this.leave())
    on('#tour-play', () => this.togglePlay())
    on('#hud-play', () => this.togglePlay())
    on('#tour-prev', () => this.step(-1))
    on('#hud-prev', () => this.step(-1))
    on('#tour-next', () => this.step(1))
    on('#hud-next', () => this.step(1))
    on('#tour-replay', () => { this.seek(0, false); this.play() })
    on('#tour-listen', () => this.setSound(!this.soundOn))
    on('#neo-sound', () => this.setSound(!this.soundOn))
    on('#audio-retry', () => this.retryAudio())
    on('#audio-text', () => this.continueWithText())
    on('#tour-replay-line', () => this.replayLine())
    on('#tour-inspect', () => this.openInspect())
    on('#tour-inspect-close', () => this.closeInspect())
    on('#tour-hotspot', () => this.satisfyCheckpoint('hotspot'))
    on('#tour-plan', () => {
      this.planVisible = !this.planVisible
      this.getGlobe()?.setPlanVisible(this.planVisible)
      this._syncPlan()
    })
    on('#tour-end-next', () => this._endNext())
    on('#tour-end-globe', () => this.leave(() => this.onExploreGlobe?.()))
    on('#tour-end-replay', () => { this.seek(0, false); this.play() })
    const scrub = q('#tour-scrub')
    scrub.addEventListener('input', () => {
      if (!this.clock) return
      this.seek((Number(scrub.value) / 1000) * this.clock.duration, false)
    })
    this._syncSoundButtons()
  }

  // --------------------------------------------------------------- lifecycle

  startExpedition() { this.start('pf', { withIntro: true, expedition: true }) }

  /** Call from a click/tap handler: the gesture unlocks Neo's audio in strict browsers. */
  start(chapterId, { withIntro = false, expedition = false, autoplay = true, at = 0 } = {}) {
    const run = chapterRun(this.tour, chapterId, { withIntro })
    if (!run) throw new Error(`Unknown chapter ${chapterId}`)
    this.audio.stop()
    if (this.soundOn && this.hasAudio) this.audio.unlock(run.cues.find((c) => c.audio)?.audio.url)
    this.run = run
    this.cps = checkpoints(run)
    this.expedition = expedition
    this.clock = new PlaybackClock(run.duration)
    this.clock.seek(at)
    this.inspect = null
    this.waiting = null
    this.done = new Set(this.cps.filter((c) => c.t < at - 1e-6).map((c) => c.id))
    this.lastCueId = null
    this.planVisible = false
    this.stageError = false
    this.completed = false
    this.bubble = { text: '', shown: -1, mode: null }
    this._setAlert(null)
    this._renderChapter()
    this.root.hidden = false
    this.root.classList.add('is-active')
    this.q('#stage-hud').hidden = false
    const globe = this.getGlobe()
    if (globe) {
      globe.beginTour()
      try { globe.loadTourStage(chapterId, run) } catch (err) {
        console.error('[tour] stage failed', err)
        this.stageError = true
      }
    }
    if (this.soundOn && !this.hasAudio) this._setAlert('missing')
    this._ensureLoop()
    if (autoplay) this.play() // inside the gesture: a line due at t=0 starts audibly now
    this._sync(true)
    this.q('#hud-play').focus({ preventScroll: true })
    this.announce(`${run.title}. ${run.cues.length} stops. ${globe ? '' : '3D view unavailable; Neo’s words continue as captions.'}`)
  }

  /**
   * Attach the 3D side: after a renderer loss (same chapter, cue and playhead, paused), or when
   * the globe finishes its first load after the visitor already started the tour (keep playing).
   */
  resume3D({ keepPlaying = false } = {}) {
    const globe = this.getGlobe()
    if (!globe || !this.run) return
    if (!keepPlaying) this.pause()
    globe.beginTour()
    try { globe.loadTourStage(this.run.id, this.run); this.stageError = false } catch { this.stageError = true }
    this._sync(true)
  }

  exit({ silent = false } = {}) {
    if (!this.run) return
    const id = this.run.id
    this.audio.stop()
    this.run = null
    this.clock = null
    this.inspect = null
    this.waiting = null
    this.root.hidden = true
    this.root.classList.remove('is-active')
    this.ov.cards.replaceChildren()
    this.ov.banner.hidden = true
    this.ov.neoTag.hidden = true
    for (const s of ['#stage-hud', '#neo-bubble', '#neo-dock', '#neo-sound', '#tour-hotspot', '#stage-action', '#tour-end', '#neo-audio-alert', '#tour-counter']) this.q(s).hidden = true
    this.getGlobe()?.endTour()
    if (!silent) this.announce('Tour closed. Back to the globe.')
    this.onExit?.(id, { silent })
  }

  _endNext() {
    const next = this.tour.chapters.get(this.run?.id)?.next
    if (next) this.start(next, { expedition: true })
    else { this.exit({ silent: true }); this.onExploreGlobe?.() }
  }

  // ---------------------------------------------------------------- controls

  togglePlay() { if (this.clock?.playing) this.pause(); else this.play() }

  play() {
    if (!this.clock) return
    if (this.clock.time >= this.clock.duration - 1e-3) { this.clock.seek(0); this.done.clear() }
    this.clock.play()
    this._engageAudio()
    this._sync(true)
  }

  pause() {
    if (!this.clock) return
    this.clock.pause()
    this.audio.stop()
    this._sync(true)
  }

  /** Seek pauses at the target. Checkpoints before the target count as passed (skipped). */
  seek(t, glide = true) {
    if (!this.clock) return
    this.audio.stop()
    this.inspect = null
    this.waiting = null
    this.done = new Set(this.cps.filter((c) => c.t < t - 1e-6).map((c) => c.id))
    this.clock.seek(t, glide && !this.reduced ? SEEK_GLIDE : 0)
    this._sync(true)
  }

  step(dir) {
    if (!this.run) return
    const t = this.clock.time
    const cues = this.run.cues
    let i = cueAt(this.run, t).index
    if (dir > 0) i = Math.min(cues.length - 1, i + 1)
    else i = t - cues[i].start > 1.0 ? i : Math.max(0, i - 1)
    this.seek(cues[i].start)
  }

  /** Seek to a stop by ID; old IDs of removed beats resolve to a valid scene. */
  seekCue(id) {
    const real = resolveCueId(this.tour, id)
    const c = this.run?.cues.find((x) => x.id === real)
    if (!c) return false
    this.seek(c.start)
    return true
  }

  replayLine() {
    if (!this.run) return
    const c = cueAt(this.run, this.clock.time)
    this.seek(c.text ? c.speakStart : c.start, false)
    this.play()
  }

  setSound(on) {
    this.soundOn = !!on
    writeSoundPref(this.soundOn)
    if (this.soundOn) {
      this.audioSuspended = false
      if (this.hasAudio) {
        if (this.audio.status === 'blocked' || this.audio.status === 'error') this.audio.reset()
        this.audio.unlock(cueAt(this.run ?? { cues: [{}] }, this.clock?.time ?? 0)?.audio?.url)
        this._engageAudio() // inside the Listen gesture
      } else this._setAlert('missing')
    } else {
      this.audio.stop()
      this._setAlert(null)
    }
    this._syncSoundButtons()
    this.announce(this.soundOn ? 'Sound on.' : 'Sound off. Neo’s words stay in the speech bubble.')
  }

  /** Retry after a failed, blocked or stalled request (a click: also re-unlocks). */
  retryAudio() {
    this.audioSuspended = false
    this.audio.reset()
    if (!this.soundOn) { this.setSound(true); return }
    const c = this.run && cueAt(this.run, this.clock.time)
    this.audio.unlock(c?.audio?.url)
    this._setAlert(null)
    if (this.clock && !this.clock.playing && !this.waiting && !this.inspect) this.clock.play()
    this._engageAudio()
    this._sync(true)
  }

  /** Stalled audio: continue the scene on caption timing. Listen or Retry brings sound back. */
  continueWithText() {
    this.audioSuspended = true
    this.audio.stop()
    this._setAlert(null)
    this.announce('Continuing with Neo’s words as text.')
    this._sync(true)
  }

  _syncSoundButtons() {
    const label = this.soundOn ? '🔊 Sound on' : '🔈 Listen'
    for (const s of ['#tour-listen', '#neo-sound']) {
      const b = this.q(s)
      if (!b) continue
      b.textContent = label
      b.setAttribute('aria-pressed', String(this.soundOn))
      b.setAttribute('aria-label', this.soundOn ? 'Sound on. Press to mute Neo' : 'Listen: press to hear Neo')
    }
  }

  /** Audio problem banner inside the view. kind: blocked | error | stalled | missing | null */
  _setAlert(kind) {
    if (kind === this.alert) return
    this.alert = kind
    const box = this.q('#neo-audio-alert')
    if (!kind) { box.hidden = true; return }
    const text = {
      blocked: 'Your browser blocked Neo’s voice. Tap Retry sound to hear him. His words continue in the speech bubble.',
      error: 'Neo’s voice couldn’t load. His words continue in the speech bubble.',
      stalled: 'Neo’s voice is taking a while to load.',
      loading: 'Loading Neo’s voice…',
      missing: 'Neo’s recorded voice isn’t available. His words appear in the speech bubble.',
    }[kind]
    box.querySelector('.neo-audio-alert-text').textContent = text
    this.q('#audio-retry').hidden = kind === 'missing' || kind === 'loading'
    this.q('#audio-text').hidden = kind !== 'stalled'
    box.classList.toggle('is-quiet', kind === 'loading')
    box.hidden = false
    if (kind !== 'loading') this.announce(text)
  }

  /** Start (or resume mid-line) the voice for the cue under the playhead. */
  _engageAudio() {
    if (!this.run || !this.clock?.playing || this.waiting || this.inspect || this.clock.seekTween) return
    if (!this.soundOn || this.audioSuspended || !this.hasAudio) return
    const t = this.clock.time
    const c = cueAt(this.run, t)
    if (!c.text || !c.audio) return
    if (t < c.speakStart - 1e-3 || t >= c.speakEnd - 0.08) return
    if (this.audio.engaged(c.id)) return
    if (this.audio.trackFailed(c.audio.url)) { this._setAlert('error'); return } // captions continue; Retry clears it
    this.audio.play(c.id, c.audio, t - c.speakStart)
  }

  // -------------------------------------------------------------- checkpoints

  /** The visitor acted on the waiting target (canvas tap, hotspot, keyboard). */
  satisfyCheckpoint(source = 'hotspot') {
    const cp = this.waiting
    if (!cp || !this.run) return
    if (cp.kind === 'activate' || !this.getGlobe() || this.stageError) {
      this.done.add(cp.id)
      this.waiting = null
      this.announce(cp.kind === 'activate' ? 'Done. Watch what happens.' : 'Thanks. Continuing.')
      this.clock.play()
      this._sync(true)
      this.q('#hud-play').focus({ preventScroll: true })
      return
    }
    // Inspect: close-up and free look; Continue resumes into the reveal.
    this.inspect = { target: cp.target, label: cp.label, yaw: 0, pitch: 0, wasPlaying: true, checkpoint: cp, source }
    this._sync(true)
    this.q('#tour-inspect-close').focus({ preventScroll: true })
    this.announce(`${cp.label.replace(/^Tap /, '')}. Drag to look around, then choose Continue the tour.`)
  }

  openInspect() {
    if (!this.run) return
    const c = cueAt(this.run, this.clock.time)
    if (!c.inspect) return
    this.inspect = { target: c.inspect.target, label: c.inspect.label, yaw: 0, pitch: 0, wasPlaying: this.clock.playing }
    this.clock.pause()
    this.audio.stop()
    this._sync(true)
    this.q('#tour-inspect-close').focus({ preventScroll: true })
    this.announce(`${c.inspect.label}. Drag to look around, then continue.`)
  }

  closeInspect() {
    if (!this.inspect) return
    const ins = this.inspect
    this.inspect = null
    if (ins.checkpoint) {
      this.done.add(ins.checkpoint.id)
      this.waiting = null
      this.clock.play()
      this._sync(true)
      this.q('#hud-play').focus({ preventScroll: true })
      return
    }
    this._sync(true)
    if (ins.wasPlaying) this.play()
    this.q('#hud-play').focus({ preventScroll: true })
  }

  inspectDrag(dx, dy) {
    if (!this.inspect) return
    this.inspect.yaw += dx * 3
    this.inspect.pitch = Math.max(-0.4, Math.min(0.8, this.inspect.pitch - dy * 2))
  }

  // -------------------------------------------------------------------- frame

  tickFromGlobe(dt) {
    this.lastFrameFromGlobe = performance.now()
    this._tick(dt)
  }

  _ensureLoop() {
    if (this._loop) return
    this._loop = true
    let last = performance.now()
    const loop = (now) => {
      if (!this.run) { this._loop = false; return }
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      if (now - this.lastFrameFromGlobe > 250) this._tick(dt)
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  }

  _tick(dt) {
    const clock = this.clock
    if (!clock) return
    const before = clock.time
    const cur = cueAt(this.run, before)
    const hold = !!this.waiting || !!this.inspect
    this.audio.check()
    // While the voice carries this line, media time is the speech clock.
    let media = null
    if (!hold && clock.playing && !clock.seekTween && this.audio.engaged(cur.id)) {
      const rel = this.audio.relTime(cur.id)
      if (rel != null) media = Math.min(cur.speakEnd, cur.speakStart + Math.min(rel, cur.speakDur))
    }
    if (media != null) clock.time = Math.max(before, media)
    else if (!hold) clock.tick(dt)
    let t = clock.time
    // Stalled voice: hold the scene; after a while offer Retry or Continue with text.
    if (this.audio.engaged(cur.id) && clock.playing && !hold) {
      const ms = this.audio.stalledFor()
      this._setAlert(ms > STALL_ALERT_MS ? 'stalled' : ms > STALL_NOTE_MS ? 'loading' : null)
    } else if (this.alert === 'loading' || this.alert === 'stalled') this._setAlert(null)
    if (this.soundOn && (this.audio.status === 'blocked' || this.audio.status === 'error')) this._setAlert(this.audio.status)
    // Required checkpoint: stop exactly there and wait for the visitor (not a Pause).
    if (clock.playing && !this.waiting) {
      const cp = this.cps.find((c) => !this.done.has(c.id) && before <= c.t + 1e-6 && t >= c.t - 1e-6)
      if (cp) {
        clock.time = cp.t
        this.waiting = cp
        this.waitStart = performance.now()
        this.audio.stop()
        this._sync(true)
        this.announce(`${cp.prompt} ${cp.label}, or press the button in the view.`)
        const hs = this.q('#tour-hotspot')
        if (!hs.hidden) hs.focus({ preventScroll: true })
        return
      }
    }
    // One-shot side effect: start a line only when forward playback crosses its start.
    if (clock.playing && t > before) {
      for (const c of this.run.cues) {
        if (c.text && before < c.speakStart && c.speakStart <= t) {
          if (this.soundOn && !this.audioSuspended && c.audio) { clock.time = c.speakStart; t = c.speakStart }
          this._engageAudio()
          break
        }
      }
    }
    this._sync(false)
  }

  _frameState() {
    const run = this.run
    const t = this.clock.time
    const c = cueAt(run, t)
    const τ = t - c.start
    const playing = this.clock.playing && !this.inspect && !this.waiting
    let view = 'surface'
    let globe = null
    if (c.view === 'globe' || (c.globeLead && τ < c.globeLead) || this.stageError) {
      view = 'globe'
      const g = c.globe || { from: 'current', to: run.mission }
      let k
      if (c.id === 'intro') k = span(τ, g.flyStart ?? 0, Math.max((g.flyStart ?? 0) + 1, c.duration - 0.5))
      else if (c.globeLead) k = span(τ, 0, c.globeLead - 0.25)
      else k = span(τ, 0, 3.2)
      globe = { from: g.from, to: g.to, k: this.reduced ? 1 : k }
    }
    const n = c.neo || {}
    let action = n.action || 'track'
    let target = n.target || 'viewer'
    let nτ = τ
    if (n.followAfter != null && τ >= n.followAfter) { action = 'track'; target = n.followTarget || 'rover' }
    if (n.farewellAt != null) { if (τ < n.farewellAt) { action = 'track'; target = 'viewer' } else nτ = τ - n.farewellAt }
    const wallT = performance.now() / 1000
    if (this.waiting) { action = 'pointHold'; target = this.waiting.target; nτ = (performance.now() - (this.waitStart || 0)) / 1000 }
    if (this.stageError) { action = 'error'; target = 'viewer' }
    const accentOn = !this.waiting && n.accent && τ >= (n.accentFrom ?? 0) && τ < n.accent.until
    // Mouth moves only while words are being delivered: the voice audibly playing, or (no
    // voice) the bubble revealing the line. Never while loading, paused, inspecting or waiting.
    const carrying = this.audio.engaged(c.id)
    const audible = this.audio.speaking(c.id)
    const revealing = !!c.text && t >= c.speakStart && t < c.speakEnd
    const speaking = playing && (audible || (revealing && !carrying))
    const label = activeLabel(c, τ)
    return {
      t, cue: c, τ, view, globe, playing, reduced: this.reduced, inspect: this.inspect, mission: run.mission,
      waiting: this.waiting, highlightSites: !!c.highlightSites,
      label: label && !(view === 'globe' && !['sojourner', 'spirit', 'opportunity'].includes(label.anchor)) ? label : null,
      neo: {
        action, target, expr: this.stageError ? 'error' : (this.waiting ? 'smile' : (n.expr || 'smile')), τ: nτ, side: n.side || 'right',
        speaking, mouthPhase: t, t: this.waiting ? wallT : t, reduced: this.reduced,
        idleOk: (playing || !!this.waiting) && !this.reduced,
        nodAt: n.nodAt != null ? n.nodAt : null, accent: accentOn ? { expr: n.accent.expr, until: Infinity } : null,
        duration: c.duration,
      },
    }
  }

  /** Bubble content for the current frame: {text, chars, kind} or null. */
  _bubbleContent(fs) {
    const c = fs.cue
    if (this.inspect) return { text: this.inspect.checkpoint ? 'Take a close look. Continue when you’re ready.' : 'Have a look around!', chars: Infinity, kind: 'prompt' }
    if (this.waiting) return { text: this.waiting.prompt, chars: Infinity, kind: 'prompt' }
    if (!c.text || fs.t < c.speakStart - 1e-6 || fs.t >= c.end - 1e-6) return null
    if (this.reduced) return { text: c.text, chars: Infinity, kind: 'line' }
    // Voice slow to load: show the whole line so it can be read while the scene holds.
    if (this.audio.engaged(c.id) && this.audio.stalledFor() > STALL_NOTE_MS) return { text: c.text, chars: Infinity, kind: 'line' }
    return { text: c.text, chars: spokenChars(c, fs.t - c.speakStart), kind: 'line' }
  }

  /** Called by the renderer each frame with Neo's rect, the subject and the hotspot position. */
  layout({ neoRect, subjects = [], hotspot, size }) {
    if (!this.run) return
    this._lastLayout = { neoRect, subjects, hotspot, size }
    this._placeBubble()
    const tag = this.ov.neoTag
    const snd = this.q('#neo-sound')
    if (neoRect?.w) {
      tag.style.transform = `translate(${neoRect.x}px, ${Math.max(0, neoRect.y - 20)}px)`
      tag.style.width = `${neoRect.w}px`
      snd.hidden = false
      const narrow = (size?.w ?? 0) < 600
      tag.classList.toggle('is-narrow', narrow)
      if (narrow) {
        const sx = neoRect.side === 'left' ? neoRect.x : neoRect.x + neoRect.w - (snd.offsetWidth || 96)
        snd.style.transform = `translate(${Math.max(6, sx)}px, ${Math.max(6, neoRect.y - 40)}px)`
      } else {
        const sx = neoRect.side === 'left' ? neoRect.x + neoRect.w + 6 : neoRect.x - 6 - (snd.offsetWidth || 110)
        snd.style.transform = `translate(${Math.max(6, sx)}px, ${neoRect.y + neoRect.h - 46}px)`
      }
    } else snd.hidden = true
    const hs = this.q('#tour-hotspot')
    if (!hs.hidden) {
      const docked = !hotspot || !hotspot.visible
      hs.classList.toggle('is-docked', docked)
      if (!docked) hs.style.transform = `translate(${hotspot.x}px, ${hotspot.y}px)`
      else hs.style.transform = ''
    }
    const side = neoRect?.side || 'right'
    this.ov.cards.dataset.side = side
    this.q('#stage-hud').dataset.side = side
    this.q('#tour-counter').dataset.side = side
  }

  _placeBubble() {
    const b = this.bubble
    const bubble = this.q('#neo-bubble')
    const dock = this.q('#neo-dock')
    const L = this._lastLayout
    if (!b.text) { bubble.hidden = true; dock.hidden = true; return }
    const r = L?.neoRect
    const W = L?.size?.w ?? 0
    let mode = !this.getGlobe() || !r?.w || W < 600 ? 'dock' : 'float'
    if (mode === 'float') {
      bubble.dataset.side = r.side
      let placed = false
      for (const maxW of [Math.min(340, W * 0.42), 260, 210]) {
        bubble.style.maxWidth = `${maxW}px`
        const bw = Math.min(maxW, bubble.offsetWidth || maxW)
        const bh = bubble.offsetHeight || 90
        const x = r.side === 'left' ? Math.min(W - bw - 8, r.x + r.w * 0.35) : Math.max(8, r.x + r.w * 0.65 - bw)
        const y = Math.max(8, r.y + r.h * 0.12 - bh)
        const hit = L.subjects.some((s) => {
          const nx = Math.max(x, Math.min(s.x, x + bw))
          const ny = Math.max(y, Math.min(s.y, y + bh))
          return (nx - s.x) ** 2 + (ny - s.y) ** 2 < Math.max(20, s.r) ** 2
        })
        if (!hit) { bubble.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`; placed = true; break }
      }
      if (!placed) mode = 'dock'
    }
    if (mode !== b.mode) {
      b.mode = mode
      bubble.hidden = mode !== 'float'
      dock.hidden = mode !== 'dock'
      this.ov.neoTag.classList.toggle('is-covered', mode === 'float')
    }
  }

  _syncBubble(fs) {
    const content = this._bubbleContent(fs)
    const b = this.bubble
    const text = content?.text ?? ''
    const chars = content ? Math.min(text.length, content.chars) : 0
    if (text !== b.text || chars !== b.shown || (content?.kind ?? '') !== b.kind) {
      let cut = chars
      if (cut < text.length) { const sp = text.indexOf(' ', cut); cut = sp === -1 ? text.length : sp }
      const shown = text.slice(0, cut)
      for (const sel of ['#neo-bubble .neo-bubble-text', '#neo-dock .neo-dock-text']) this.q(sel).textContent = shown
      this.q('#neo-bubble').classList.toggle('is-prompt', content?.kind === 'prompt')
      this.q('#neo-dock').classList.toggle('is-prompt', content?.kind === 'prompt')
      const appear = !b.text && text
      b.text = text
      b.shown = chars
      b.kind = content?.kind ?? ''
      if (!text) { b.mode = null; this.q('#neo-bubble').hidden = true; this.q('#neo-dock').hidden = true }
      else if (appear) b.mode = null
    }
    this._placeBubble()
  }

  _syncCounter(fs) {
    const box = this.q('#tour-counter')
    const c = fs.cue
    const n = fs.view === 'surface' ? counterAt(c, this.reduced ? c.duration : fs.τ) : null
    if (n == null) { if (!box.hidden) box.hidden = true; return }
    const passed = c.counter.transitionAt != null && (this.reduced || fs.τ >= c.counter.transitionAt)
    const key = `${c.id}:${n}:${passed}`
    if (box.dataset.key === key) return
    box.dataset.key = key
    box.querySelector('.tour-counter-label').textContent = c.counter.label
    box.querySelector('.tour-counter-n').textContent = String(n)
    box.querySelector('.tour-counter-note').textContent = passed ? c.counter.transition : c.counter.note
    box.classList.toggle('is-beyond', n > 90)
    box.hidden = false
  }

  // --------------------------------------------------------------------- UI

  _sync(force) {
    const run = this.run
    const clock = this.clock
    if (!run || !clock) return
    const fs = this._frameState()
    const globe = this.getGlobe()
    if (globe) {
      globe.setTourFrame(fs)
      globe.setCallout(fs.label && fs.view === 'surface' && !this.waiting ? { text: fs.label.text, anchor: fs.label.anchor } : null)
    }
    const c = fs.cue
    const t = fs.t
    const q = this.q

    const scrub = q('#tour-scrub')
    if (document.activeElement !== scrub || force) scrub.value = String(Math.round((t / run.duration) * 1000))
    scrub.setAttribute('aria-valuetext', `${formatClock(t)} of ${formatClock(run.duration)}, stop ${c.index + 1}: ${c.title}`)
    const timeText = `${formatClock(t)} / ${formatClock(run.duration)}`
    if (q('#tour-time').textContent !== timeText) q('#tour-time').textContent = timeText
    const label = clock.playing ? 'Pause' : clock.ended ? 'Play again' : 'Resume'
    const sp = q('#tour-play')
    if (sp.textContent !== label) sp.textContent = label
    sp.setAttribute('aria-pressed', String(clock.playing))
    const hp = q('#hud-play')
    if (hp.getAttribute('aria-label') !== label) {
      hp.setAttribute('aria-label', label)
      hp.querySelector('.hud-ico').textContent = clock.playing ? '⏸' : '▶'
      hp.querySelector('.hud-txt').textContent = ` ${label}`
    }
    hp.setAttribute('aria-pressed', String(clock.playing))
    q('.tour-progress-fill').style.width = `${((t / run.duration) * 100).toFixed(2)}%`

    if (c.id !== this.lastCueId || force) {
      const changed = c.id !== this.lastCueId
      this.lastCueId = c.id
      q('#tour-stop').textContent = `Stop ${c.index + 1} of ${run.cues.length}: ${c.title}`
      q('#tour-line').textContent = c.text ?? ''
      q('#tour-sources-list').replaceChildren(...this._sourceItems(c.sourceIds))
      for (const [i, li] of [...q('#tour-stops').children].entries()) {
        const b = li.querySelector('button')
        if (i === c.index) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current')
        li.classList.toggle('is-past', i < c.index)
      }
      const banner = c.banner ?? (c.view === 'globe' ? null : 'Mission replay')
      this.ov.banner.hidden = !banner || fs.view === 'globe'
      this.ov.banner.textContent = banner ?? ''
      if (changed && clock.playing) this.announce(`Stop ${c.index + 1}: ${c.title}`)
      this._renderStill(c)
    }
    if (this.ov.banner.dataset.view !== fs.view) { this.ov.banner.dataset.view = fs.view; this.ov.banner.hidden = !this.ov.banner.textContent || fs.view === 'globe' }

    const lab = this.waiting ? null : fs.label
    const fixed = q('#tour-label')
    const labelText = lab ? lab.text : ''
    if (fixed.dataset.text !== labelText) {
      fixed.dataset.text = labelText
      fixed.replaceChildren(...(lab ? [el('span', { class: 'tour-label-text', text: lab.text }), ' ', ...this._links(lab.sourceIds)] : []))
    }

    const cards = activeCards(c, this.reduced ? c.duration : fs.τ)
    const key = `${c.id}:${cards.map((k) => k.key).join(',')}`
    if (this.ov.cards.dataset.key !== key) {
      this.ov.cards.dataset.key = key
      this.ov.cards.replaceChildren(...cards.map((k) => this._card(k)))
    }

    this._syncBubble(fs)
    this._syncCounter(fs)

    const hs = q('#tour-hotspot')
    const showHot = !!this.waiting && !this.inspect
    if (hs.hidden === showHot) hs.hidden = !showHot
    if (showHot) {
      const w = this.waiting
      const noGL = !globe || this.stageError
      const lbl = noGL ? w.fallbackLabel : w.label
      if (hs.dataset.label !== lbl) {
        hs.dataset.label = lbl
        hs.querySelector('.hotspot-label').textContent = noGL ? lbl : w.prompt.replace(/!$/, '')
        hs.setAttribute('aria-label', lbl)
      }
      if (noGL) hs.classList.add('is-docked')
    }
    const canInspect = !!(c.inspect && fs.τ >= (c.inspect.at ?? 0) && globe && fs.view === 'surface' && !this.stageError && !this.waiting)
    const ib = q('#tour-inspect')
    ib.hidden = !canInspect || !!this.inspect
    if (canInspect && ib.textContent !== c.inspect.label) ib.textContent = c.inspect.label
    q('#tour-inspect-close').hidden = !this.inspect
    q('#tour-inspect-close').textContent = this.inspect?.checkpoint ? 'Continue the tour ▶' : 'Close and continue'
    q('#tour-inspect-note').hidden = !this.inspect
    q('#stage-action').hidden = ib.hidden && !this.inspect
    this.root.classList.toggle('is-inspecting', !!this.inspect)
    document.querySelector('#globe-stage').classList.toggle('is-waiting', !!this.waiting && !this.inspect)

    this._syncPlan(c)
    this.ov.neoTag.hidden = !globe || !globe.neoView
    q('#tour-error').hidden = !this.stageError

    const end = q('#tour-end')
    const atEnd = clock.ended && t >= run.duration - 1e-3
    if (this.expedition) {
      if (atEnd && run.id === 'outro') { if (!this.completed) { this.completed = true; this.onComplete?.() } }
      else if (force || performance.now() - this.lastSaved > 1000) { this.lastSaved = performance.now(); this.onProgress?.(this.position) }
    }
    if (end.hidden === atEnd) {
      end.hidden = !atEnd
      if (atEnd) this._renderEnd()
    }
  }

  _syncPlan(c = this.run && cueAt(this.run, this.clock.time)) {
    const b = this.q('#tour-plan')
    const show = !!(c && c.plan && this.getGlobe())
    b.hidden = !show
    this.q('#tour-plan-note').hidden = !(show && this.planVisible)
    b.setAttribute('aria-pressed', String(this.planVisible))
    b.textContent = this.planVisible ? 'Hide early route plan' : 'Show early route plan (dashed)'
  }

  _renderChapter() {
    const run = this.run
    const idx = ['pf', 'sp', 'op'].indexOf(run.id)
    this.q('#tour-chapter').textContent = idx >= 0 ? `Chapter ${idx + 1} of 3 · ${run.title}` : run.title
    this.q('#tour-stops').replaceChildren(...run.cues.map((c, i) => el('li', {},
      el('button', { type: 'button', class: 'stop-btn', onclick: () => this.seek(c.start) },
        el('span', { class: 'stop-idx', 'aria-hidden': 'true', text: String(i + 1) }),
        el('span', { class: 'stop-label', text: c.title }),
        c.checkpoint ? el('span', { class: 'stop-tap', text: '👆 your turn' }) : null))))
    this.q('#tour-end').hidden = true
    this.ov.cards.replaceChildren()
    this.ov.cards.dataset.key = ''
    this.q('#tour-counter').hidden = true
    this.q('#tour-counter').dataset.key = ''
    const mi = this.data.missions.find((m) => m.id === run.mission)
    const plan = mi?.traversePaths.find((p) => p.kind === 'plannedDrive')
    const planDist = (plan?.distanceIds ?? []).map((id) => mi.distanceTraveled.find((d) => d.id === id)).filter(Boolean)
    this.q('#tour-plan-note').textContent = plan ? `${plan.name} (dashed, never driven as drawn): ${planDist.map((d) => `${({ plannedLeg: 'planned leg', craterDiameter: 'crater width', landmarkSeparation: 'hills estimate' })[d.kind]} ${d.values.map((v) => `${d.approximate ? 'about ' : ''}${v.value} ${v.unit}`)[0]}`).join(' · ')}` : ''
  }

  _renderEnd() {
    const run = this.run
    const next = this.tour.chapters.get(run.id)?.next
    const nextCh = next && this.tour.chapters.get(next)
    this.q('#tour-end-title').textContent = run.id === 'outro' ? 'Expedition complete' : `${run.title}: chapter record`
    const nb = this.q('#tour-end-next')
    this.q('#tour-end-rush').hidden = run.id !== 'outro'
    if (run.id === 'outro') nb.hidden = true
    else {
      nb.hidden = false
      nb.textContent = next === 'outro' ? 'Finish the expedition ▶' : `Next rover: ${nextCh?.title ?? ''} ▶`
    }
    this.q('#tour-end-replay').textContent = run.id === 'outro' ? 'Hear the conclusion again' : 'Replay chapter'
    this.q('#tour-end').querySelector('.tour-end-actions > :not([hidden])')?.focus({ preventScroll: true })
    if (run.id === 'outro') this.announce('Expedition complete. Play Rover Rush in a new tab, or explore the globe.')
    else this.announce(`${this.q('#tour-end-title').textContent}. ${nb.hidden ? '' : nb.textContent.replace(' ▶', '') + ', or '}explore the globe.`)
  }

  _renderStill(c) {
    const fig = this.q('#tour-still')
    const noGL = !this.getGlobe()
    const img = c.still && this.assets.roverImages?.[c.still.mission]?.[c.still.index]
    fig.hidden = !(noGL && img)
    this.q('#tour-neo-still').hidden = !noGL
    if (!noGL || !img) return
    const im = fig.querySelector('img')
    if (im.dataset.src !== img.src) {
      im.dataset.src = img.src
      im.alt = img.alt
      im.src = resolveLocal(img.src)
      im.onerror = () => { fig.querySelector('.tour-still-ph').hidden = false; im.hidden = true }
      im.hidden = false
      fig.querySelector('.tour-still-ph').hidden = true
      fig.querySelector('figcaption').textContent = [img.caption, img.credit].filter(Boolean).join(' · ')
    }
  }

  _card(k) {
    const src = el('p', { class: 'card-src' }, ...this._links(k.sourceIds))
    const cls = `tour-card${k.emphasis ? ' is-date' : ''}${k.figure ? ' is-figure' : ''}${k.montage ? ' is-montage' : ''}`
    const body = []
    if (k.figure && FIGURES[k.figure]) {
      const fig = el('div', { class: 'card-figure' })
      fig.innerHTML = FIGURES[k.figure] // static, local markup
      body.push(fig)
    }
    if (k.montage) {
      body.push(el('ul', { class: 'card-montage' }, k.montage.map((m) => {
        const img = this.assets.roverImages?.[m.mission]?.[0]
        return el('li', {},
          img ? el('img', { src: resolveLocal(img.src), alt: img.alt, loading: 'lazy', decoding: 'async' }) : el('span', { class: 'card-montage-ph', text: m.name }),
          el('span', { class: 'card-montage-name', text: m.name }),
          el('span', { class: 'card-montage-note', text: m.text }),
          img && /concept/i.test(img.caption || '') ? el('span', { class: 'card-montage-note', text: 'Artist’s concept' }) : null)
      })))
    }
    if (k.text) body.push(el('p', { class: 'card-text', text: k.text }))
    if (k.items) body.push(el('ul', { class: 'card-items' }, k.items.map((x) => el('li', { text: x }))))
    return el('section', { class: cls }, k.title ? el('h3', { text: k.title }) : null, ...body, src)
  }

  _links(ids) {
    const out = []
    for (const id of ids || []) {
      const s = this.tour.sources[id]
      if (!s || !isSafeSourceUrl(s.url)) continue
      if (out.length) out.push(document.createTextNode(' · '))
      out.push(el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.title }))
    }
    if (out.length) out.unshift(document.createTextNode('Source: '))
    return out
  }

  _sourceItems(ids) {
    return (ids || []).filter((id) => this.tour.sources[id]).map((id) => {
      const s = this.tour.sources[id]
      return el('li', {}, el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.title }))
    })
  }
}
