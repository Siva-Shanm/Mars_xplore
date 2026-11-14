// Neo's guided expedition: cue data → chapter timelines. Pure JavaScript (no Three.js),
// shared by the 3D view and the HTML-only tour, so stops, captions, labels and sources
// are identical in both. Spoken lines come verbatim from data/tour.json (the cue table);
// on-screen numbers are resolved from data/rovers.json by key.
//
// Timing (Round 2): each line's duration comes from the generated audio manifest (the
// service's character alignment), never from dividing a track evenly. Without a manifest,
// a words-per-second estimate keeps captions readable. Times written as {mark: phrase}
// resolve to the moment Neo starts that phrase. A cue lasts the longer of its required
// motion and its line plus a short reading hold.

import { formatDistance } from './MissionPanel.js'

const fmtDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' })
const yearsBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / (365.25 * 86400e3)

/** Label/card resolvers: every number shown on screen comes from rovers.json. */
export function makeResolvers(data) {
  const M = Object.fromEntries(data.missions.map((m) => [m.id, m]))
  const dist = (mid, kind, id) => M[mid]?.distanceTraveled.find((d) => (id ? d.id === id : d.kind === kind))
  const date = (mid, ev) => M[mid]?.dates.find((d) => d.event === ev)
  const fact = (mid, re) => M[mid]?.facts.find((f) => re.test(f.text))
  const disc = (mid, re) => M[mid]?.discoveries.find((f) => re.test(f.text))
  const bounce = M.sojourner?.traversePaths.find((p) => p.bounce)
  const dateCard = (mid, ev, title) => { const d = date(mid, ev); return d && { title, text: fmtDate(d.date), sourceIds: d.sourceIds, emphasis: true } }
  const span = (mid, from, to, title) => {
    const a = date(mid, from)
    const b = date(mid, to)
    if (!a || !b) return null
    const y = Math.floor(yearsBetween(a.date, b.date))
    return { title, text: `More than ${y} years · ${fmtDate(a.date)} – ${fmtDate(b.date)}`, sourceIds: [...new Set([...a.sourceIds, ...b.sourceIds])], emphasis: true }
  }
  const list = (title, entries) => {
    const items = entries.filter(Boolean)
    return items.length ? { title, items: items.map((e) => e.text), sourceIds: [...new Set(items.flatMap((e) => e.sourceIds || []))] } : null
  }
  const out = {
    pfLanding: () => dateCard('sojourner', 'Landing', 'Pathfinder landed'),
    pfFirstRover: () => { const f = fact('sojourner', /first rover/i); return f && { title: 'A first', text: f.text, sourceIds: f.sourceIds } },
    pfBounceCount: () => bounce && { text: `${bounce.bounce.approximate ? 'About ' : ''}${bounce.bounce.count} bounces (heights not to scale)`, sourceIds: bounce.sourceIds },
    pfDisplacement: () => { const d = dist('sojourner', 'landerDisplacement'); return d && { text: `${formatDistance(d).replace(/^about/, 'About')} from first impact to rest (lander, not a drive)`, sourceIds: d.sourceIds } },
    pfRamp: () => { const f = fact('sojourner', /ramp/i); const deg = f && (f.text.match(/(\d+)\s*°/) || [])[1]; return deg && { text: `${deg}° ramp`, sourceIds: f.sourceIds } },
    sojournerSize: () => { const f = fact('sojourner', /tall/i); return f && { title: 'Sojourner', text: f.text, sourceIds: f.sourceIds } },
    pfPebbleInference: () => { const d = disc('sojourner', /pebbles/i); return d && { text: 'Rounded edges → water once flowed here (inference)', sourceIds: d.sourceIds } },
    pfDustMagnetic: () => { const d = disc('sojourner', /magnetic/i); return d && { text: 'Magnetic dust drawn toward the magnet (illustration)', sourceIds: d.sourceIds } },
    pfClouds: () => { const d = disc('sojourner', /clouds/i); return d && { text: 'Illustration · early-morning clouds of water ice', sourceIds: d.sourceIds } },
    pfBits: () => { const f = fact('sojourner', /billion bits/i); return f && { title: 'Mars Pathfinder mission total', text: '2.3 billion bits of information returned', sourceIds: f.sourceIds, check: /2\.3 billion bits/.test(f.text) } },
    pfFinalDate: () => dateCard('sojourner', 'Final transmission', 'Final transmission'),
    pfUncertain: () => ({ title: 'Sojourner after contact ended', text: 'Unknown. No final rover position is shown here.', sourceIds: M.sojourner?.ending?.sourceIds ?? ['pathfinder'] }),
    pfSilent: () => dateCard('sojourner', 'Final transmission', 'Silent since'),
    pfContribution: () => list('What Pathfinder & Sojourner gave us', [fact('sojourner', /first rover/i), ...(M.sojourner?.discoveries ?? []), fact('sojourner', /billion bits/i)]),

    spLanding: () => dateCard('spirit', 'Landing', 'Spirit landed'),
    spLakeHypothesis: () => ({ text: 'Possible ancient lake — hypothesis (illustration)', sourceIds: M.spirit?.sourceIds ?? ['mer'] }),
    spRockAltered: () => { const d = disc('spirit', /Columbia Hills/i); return d && { text: 'Illustration · rock altered by water', sourceIds: d.sourceIds } },
    spSoftSoil: () => ({ text: 'Soft soil (illustration)', sourceIds: M.spirit?.ending?.sourceIds ?? ['spirit'] }),
    spStuck: () => { const e = M.spirit?.ending; const s = e?.text.match(/^[^.]*soft soil\./)?.[0]; return s && { title: '2009', text: s, sourceIds: e.sourceIds } },
    spLastContact: () => dateCard('spirit', 'Last contact', 'Last signal'),
    spClosure: () => dateCard('spirit', 'Formal mission closure', 'Mission ended'),
    spYears: () => span('spirit', 'Landing', 'Last contact', 'Spirit explored'),
    spOdometer: () => { const d = dist('spirit', 'roverOdometer'); return d && { title: 'Spirit’s lifetime odometer', text: formatDistance(d), sourceIds: d.sourceIds, emphasis: true } },
    spContribution: () => { const l = list('Spirit’s contribution', [disc('spirit', /Columbia Hills/i), disc('spirit', /Together/i)]); const d = date('spirit', 'Last contact'); if (l && d) l.items.push(`Silent since ${fmtDate(d.date)}`); return l },

    opLanding: () => dateCard('opportunity', 'Landing', 'Opportunity landed'),
    opTwin: () => { const d = date('spirit', 'Landing'); const s = M.spirit?.site?.name; return d && s && { title: 'Its twin, Spirit', text: `Already exploring ${s}, on the other side of Mars, since ${fmtDate(d.date)}`, sourceIds: d.sourceIds } },
    opInstrument: () => { const d = disc('opportunity', /spheres/i); return d && { title: 'Labeled diagram · illustration', figure: 'instrument', text: 'Opportunity’s instruments studied what the spheres were made of.', sourceIds: d.sourceIds } },
    opSpheres: () => { const d = disc('opportunity', /spheres/i); return d && { title: 'A clue to liquid water', text: d.text, sourceIds: d.sourceIds } },
    opSeparation: () => { const d = dist('opportunity', 'landmarkSeparation'); return d && { text: `Eagle → Endurance: ${formatDistance(d)} apart (separation, not distance driven)`, sourceIds: d.sourceIds } },
    opYears: () => span('opportunity', 'Landing', 'Last communication', 'Opportunity explored'),
    opOdometer: () => { const d = dist('opportunity', 'roverOdometer'); return d && { title: 'Opportunity’s lifetime odometer', text: `${formatDistance(d)} · farther than a marathon`, sourceIds: d.sourceIds, emphasis: true } },
    opStorm: () => ({ text: 'Illustration · planet-wide dust storm', sourceIds: M.opportunity?.ending?.sourceIds ?? ['opportunity'] }),
    opFinalDate: () => dateCard('opportunity', 'Last communication', 'Last signal'),
    opClosure: () => dateCard('opportunity', 'Formal mission closure', 'Mission ended'),
    opSilent: () => dateCard('opportunity', 'Last communication', 'Silent since'),
    opContribution: () => list('Opportunity’s contribution', [disc('opportunity', /spheres/i), disc('opportunity', /Together/i)]),

    outroMontage: () => ({
      title: 'Three quiet machines',
      montage: [['sojourner', 'Final transmission'], ['spirit', 'Last contact'], ['opportunity', 'Last communication']].map(([id, ev]) => {
        const d = date(id, ev)
        return d && { mission: id, name: M[id]?.name, text: `Silent since ${fmtDate(d.date)}` }
      }).filter(Boolean),
      sourceIds: ['pathfinder', 'spirit', 'opportunity'],
    }),
    outroFindings: () => list('What they sent home', [disc('sojourner', /pebbles/i), disc('spirit', /Columbia Hills/i), disc('opportunity', /spheres/i), disc('spirit', /Together/i)]),
    outroFuture: () => ({ title: 'Imagined future inspection · illustration', figure: 'future', text: 'Speculation only: no such mission is planned. The rover stays dormant.', sourceIds: [] }),
    outroQuestions: () => ({ title: 'Open questions · unknown', items: ['Could any stored data survive?', 'Could any part ever work again?', 'First, someone would have to learn what condition each rover is in.'], sourceIds: [] }),
  }
  return (key) => { try { return out[key]?.() ?? null } catch { return null } }
}

export function wordsDuration(text, wps) {
  if (!text) return 0
  return text.trim().split(/\s+/).length / wps + 0.4
}

/** Index the audio manifest by cue ID, keeping only entries whose text matches the cue exactly. */
export function audioIndex(manifest, cues) {
  const out = new Map()
  if (!manifest || !Array.isArray(manifest.cues) || !manifest.tracks) return out
  const texts = new Map(cues.filter((c) => c.text).map((c) => [c.id, c.text]))
  for (const a of manifest.cues) {
    const t = manifest.tracks[a.track]
    const ok = t && texts.get(a.id) === a.text && Number.isFinite(a.startSeconds) && Number.isFinite(a.endSeconds) &&
      a.startSeconds >= 0 && a.endSeconds > a.startSeconds && a.endSeconds <= t.durationSeconds + 1e-6
    if (ok) out.set(a.id, { ...a, url: t.url, duration: a.endSeconds - a.startSeconds })
  }
  return out
}

/** Seconds after the line starts when Neo begins `phrase`. */
function markTime(text, phrase, speakDur, words) {
  const idx = text.indexOf(phrase)
  if (idx < 0) throw new Error(`mark "${phrase}" is not in the line "${text.slice(0, 40)}…"`)
  if (words?.length) {
    let t = 0
    for (const [ci, rel] of words) { if (ci <= idx) t = rel; else break }
    return t
  }
  return speakDur * (idx / text.length)
}

/** Replace every {mark}/{after} time in a cue (deeply) with cue-relative seconds. */
function resolveTimes(node, ctx) {
  if (Array.isArray(node)) return node.map((v) => resolveTimes(v, ctx))
  if (!node || typeof node !== 'object') return node
  if ('mark' in node || 'after' in node) {
    const plus = Number(node.plus) || 0
    if (node.mark) return ctx.lead + markTime(ctx.text, node.mark, ctx.speak, ctx.words) + plus
    if (node.after === 'speech') return ctx.lead + ctx.speak + plus
    if (node.after === 'checkpoint') return (ctx.checkpointAt ?? ctx.lead + ctx.speak) + plus
    throw new Error(`unknown time reference ${JSON.stringify(node)}`)
  }
  const out = {}
  for (const [k, v] of Object.entries(node)) out[k] = k === 'text' || k === 'sourceIds' ? v : resolveTimes(v, ctx)
  return out
}

/**
 * Validate tour.json and build chapter timelines.
 * Returns {chapters: Map, order, sources, byId, audio: Map, aliases}.
 */
export function buildTour(json, data, { audio = null } = {}) {
  if (!json || json.schemaVersion !== 2 || !Array.isArray(json.cues) || !Array.isArray(json.chapters)) throw new Error('Tour data is malformed')
  const wps = Number(json.wordsPerSecond) > 0 ? json.wordsPerSecond : 2.6
  const readHold = Number(json.readHold) >= 0 ? Number(json.readHold) : 0.8
  const resolve = makeResolvers(data)
  const sources = { ...data.sources }
  const byId = new Map(json.cues.map((c) => [c.id, c]))
  const audioById = audioIndex(audio, json.cues)

  const chapters = new Map()
  for (const ch of json.chapters) {
    let t = 0
    const timeline = json.cues.filter((c) => c.chapter === ch.id).map((raw, i) => {
      const lead = Number(raw.lead) || 0
      const a = audioById.get(raw.id)
      const speak = raw.text ? (a ? a.duration : wordsDuration(raw.text, wps)) : 0
      const words = a?.words ?? null
      // Required interaction checkpoint: the playhead stops here until the visitor acts.
      let checkpointAt = null
      if (raw.interaction?.required) checkpointAt = typeof raw.interaction.at === 'number' ? raw.interaction.at : lead + speak + 0.3
      const c = resolveTimes(raw, { lead, speak, text: raw.text || '', words, checkpointAt })
      const labels = (c.labels || []).map((l) => {
        const r = l.key ? resolve(l.key) : { text: l.text, sourceIds: l.sourceIds || c.sourceIds }
        return r ? { ...l, text: r.text, sourceIds: (r.sourceIds || []).filter((s) => sources[s]) } : null
      }).filter(Boolean)
      const cards = (c.cards || []).map((k) => { const r = resolve(k.key); return r ? { ...k, ...r, sourceIds: (r.sourceIds || []).filter((s) => sources[s]) } : null }).filter(Boolean)
      // The longer of the required motion and the line plus a short reading hold.
      const hold = c.hold != null ? Number(c.hold) : readHold
      const motion = Math.max(0, Number(c.motionEnd) || 0, ...(c.rover || []).map((r) => r.end), ...labels.map((l) => l.at + 1.0), ...cards.map((k) => k.at + 1.2))
      const duration = Math.max(2, lead + speak + hold, motion + 0.4, checkpointAt != null ? checkpointAt + (Number(c.afterCheckpoint) || 1.2) : 0)
      const checkpoint = checkpointAt != null ? { ...c.interaction, id: c.id, atRel: Math.min(checkpointAt, duration - 0.5) } : null
      const cue = {
        ...c, index: i, start: t, lead, speakStart: t + lead, speakDur: speak, speakEnd: t + lead + speak, end: t + duration, duration,
        labels, cards, sourceIds: (c.sourceIds || []).filter((s) => sources[s]), checkpoint, words, audio: a ?? null,
      }
      t += duration
      return cue
    })
    chapters.set(ch.id, { ...ch, cues: timeline, duration: t })
  }
  return { chapters, order: json.chapters.map((c) => c.id), sources, byId, audio: audioById, aliases: json.aliases || {}, audioVersion: audio?.version ?? null }
}

/** Chapter cues for a run: the intro cue is only included on the full expedition start. */
export function chapterRun(tour, id, { withIntro = false } = {}) {
  const ch = tour.chapters.get(id)
  if (!ch) return null
  const cues = ch.cues.filter((c) => withIntro || !c.introOnly)
  let t = 0
  const timeline = cues.map((c, i) => {
    const shift = t - c.start
    const out = { ...c, index: i, start: c.start + shift, speakStart: c.speakStart + shift, speakEnd: c.speakEnd + shift, end: c.end + shift }
    if (c.checkpoint) out.checkpoint = { ...c.checkpoint, t: out.start + c.checkpoint.atRel }
    t = out.end
    return out
  })
  return { ...ch, cues: timeline, duration: t, withIntro }
}

/** Old stop IDs (removed or renamed beats) resolve to a valid current cue. */
export function resolveCueId(tour, id) {
  return tour.byId.has(id) ? id : tour.aliases?.[id] ?? null
}

export function cueAt(run, t) {
  const cues = run.cues
  for (let i = cues.length - 1; i >= 0; i--) if (t >= cues[i].start - 1e-6) return cues[i]
  return cues[0]
}

/** Characters of a cue's line Neo has reached at `rel` seconds into it (word timing when available). */
export function spokenChars(c, rel) {
  if (!c.text) return 0
  if (rel >= c.speakDur) return c.text.length
  if (c.words?.length) {
    let chars = 0
    for (const [ci, wt] of c.words) { if (wt <= rel) chars = ci + 1; else break }
    return chars
  }
  return Math.ceil(c.text.length * Math.min(1, rel / (c.speakDur * 0.92)))
}

/** The single active label (one callout at a time) for cue c at cue time τ. */
export function activeLabel(c, τ) {
  let lab = null
  for (const l of c.labels || []) if (τ >= l.at && (l.until == null || τ < l.until)) lab = l
  return lab
}

/** Checkpoints of a chapter run, in playhead order. */
export function checkpoints(run) {
  return run.cues.filter((c) => c.checkpoint).map((c) => c.checkpoint)
}

export function activeCards(c, τ) {
  return (c.cards || []).filter((k) => τ >= k.at)
}

/** Mission-day counter value for cue c at cue time τ (null when the cue has no counter). */
export function counterAt(c, τ) {
  const k = c.counter?.keys
  if (!k?.length || τ < k[0].at) return null
  let n = k[k.length - 1].n
  for (let i = 1; i < k.length; i++) {
    if (τ < k[i].at) { const a = k[i - 1]; const b = k[i]; n = a.n + (b.n - a.n) * ((τ - a.at) / (b.at - a.at || 1)); break }
  }
  return Math.floor(n)
}
