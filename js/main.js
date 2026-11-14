// Bootstrap, data, state and selection orchestration.
// Static imports are local only, so mission content works even if the CDN,
// Three.js, GSAP or WebGL fail. The 3D stack is loaded with dynamic import().

import { MissionPanel } from './MissionPanel.js'
import { validateRovers, validateAssets } from './validate.js'
import { TourController } from './TourController.js'
import { EvidenceView } from './EvidenceView.js'
import { buildTour, cueAt, chapterRun } from './tour.js'

const $ = (sel) => document.querySelector(sel)
const els = {
  layout: $('#layout'),
  nav: $('#mission-nav'),
  stage: $('#globe-stage'),
  canvas: $('#globe-canvas'),
  poi: $('#poi-layer'),
  status: $('#globe-status'),
  stageMsg: $('#stage-message'),
  panel: $('#mission-panel'),
  announcer: $('#announcer'),
  dataError: $('#data-error'),
  btnReset: $('#btn-reset'),
  btnZoomIn: $('#btn-zoom-in'),
  btnZoomOut: $('#btn-zoom-out'),
  btnPause: $('#btn-pause'),
  btnSurface: $('#btn-surface'),
  tour: $('#tour'),
  evidence: $('#evidence'),
  btnNeo: $('#btn-neo'),
  btnFree: $('#btn-free'),
  overlays: { cards: $('#tour-cards'), banner: $('#tour-banner'), neoTag: $('#neo-tag') },
}

// Landing entry. Fresh visit: Explore with Neo is the one large, centred action.
// After the expedition is completed, or the visitor confirms leaving it early, Play Rover
// Rush becomes the primary action and Explore the globe the secondary one; an unfinished
// tour also offers Resume with Neo. Stored per browser; memory only if storage is blocked.
const PROGRESS_KEY = 'marsxplore.progress.v1'
let progressMemory = null
function loadProgress() {
  const blank = { unlocked: false, completed: false, resume: null }
  let p = progressMemory
  try { const raw = localStorage.getItem(PROGRESS_KEY); if (raw) p = JSON.parse(raw) } catch { /* storage blocked or corrupt */ }
  if (!p || typeof p !== 'object') return blank
  const r = p.resume
  const resume = r && typeof r.chapter === 'string' && Number.isFinite(r.t) ? { chapter: r.chapter, t: Math.max(0, r.t), withIntro: !!r.withIntro } : null
  return { unlocked: !!p.unlocked, completed: !!p.completed, resume }
}
function saveProgress(patch) {
  const p = { ...loadProgress(), ...patch }
  progressMemory = p
  try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(p)) } catch { /* storage unavailable: memory only */ }
  syncEntry()
  return p
}

/** A saved place that still exists in the current tour data, snapped to the start of its stop. */
function resumePoint() {
  const r = loadProgress().resume
  if (!r || !state?.tourData?.chapters.has(r.chapter)) return null
  const run = chapterRun(state.tourData, r.chapter, { withIntro: r.withIntro })
  if (!run?.cues.length) return null
  const t = Math.min(r.t, run.duration)
  const c = cueAt(run, t)
  const idx = ['pf', 'sp', 'op'].indexOf(r.chapter)
  const where = idx >= 0 ? `Chapter ${idx + 1} of 3 · ${run.title}` : run.title
  return { ...r, at: c.start, where: `${where} · stop ${c.index + 1} of ${run.cues.length}: ${c.title}` }
}

function syncEntry() {
  const entry = $('#entry')
  if (!entry) return
  const p = loadProgress()
  const tourOk = !!state?.tourData
  const resume = tourOk ? resumePoint() : null
  const unlocked = p.unlocked || p.completed
  const st = unlocked ? 'unlocked' : resume ? 'resume' : 'fresh'
  entry.dataset.state = st
  entry.classList.toggle('is-first', st === 'fresh')
  $('#entry-rush').hidden = !unlocked
  // Before unlocking, the large Neo button stays primary (it resumes if a place is saved).
  $('#entry-neo').hidden = unlocked
  els.btnNeo.textContent = st === 'resume' ? 'Resume with Neo' : 'Explore with Neo'
  $('#entry-resume').hidden = !(unlocked && resume)
  $('#btn-resume').hidden = !(unlocked && resume)
  $('#resume-where').textContent = resume ? `Pick up at ${resume.where}` : ''
  if (st === 'resume') $('#neo-desc').textContent = `Pick up where you left off: ${resume.where}.`
  else $('#neo-desc').textContent = 'Follow Neo across Mars to watch the rovers drive, see what they discovered, and learn how their missions ended.'
  els.btnFree.hidden = !(unlocked || !tourOk || state?.guideFailed)
  $('#btn-restart').hidden = !(tourOk && (st === 'resume' || (unlocked && (p.completed || resume))))
  $('#btn-restart').textContent = p.completed && !resume ? 'Replay Neo’s tour' : 'Start Neo’s tour from the beginning'
}

// Leave confirmation: Keep exploring with Neo (primary, default focus) or Leave tour.
const leaveDialog = $('#leave-dialog')
let leavePending = null
function confirmLeave(proceed) {
  const g = state.guide
  if (!g?.active) { proceed(); return }
  if (leaveDialog.open) return
  if (typeof leaveDialog.showModal !== 'function') {
    // Very old browsers without <dialog>: native confirm, OK = Leave tour.
    if (window.confirm('Leave Neo’s tour? You can come back and pick up where you left off.')) leaveTour(proceed)
    return
  }
  const wasPlaying = !!g.clock?.playing
  if (wasPlaying) g.pause()
  leavePending = { proceed, wasPlaying }
  leaveDialog.returnValue = ''
  leaveDialog.showModal()
  $('#leave-stay').focus()
}
function leaveTour(proceed) {
  const pos = state.guide?.position
  saveProgress({ unlocked: true, ...(pos ? { resume: pos } : {}) })
  proceed()
  showLanding()
  announce('You left Neo’s tour. Your place is saved: choose Resume with Neo to continue, play Rover Rush, or explore the globe.')
}
$('#leave-stay').addEventListener('click', () => leaveDialog.close('stay'))
$('#leave-go').addEventListener('click', () => leaveDialog.close('leave'))
leaveDialog.addEventListener('close', () => {
  const pending = leavePending
  leavePending = null
  if (!pending) return
  if (leaveDialog.returnValue === 'leave') { leaveTour(pending.proceed); return }
  // Stay: same chapter, same playhead; resume only if it was playing.
  const g = state.guide
  if (pending.wasPlaying) g?.play()
  $('#hud-play')?.focus({ preventScroll: true })
})

/** Run fn after leaving Neo's tour; asks first when that would end the expedition early. */
function leaveTourThen(fn) {
  const g = state.guide
  if (g?.active && g.leavingEarly) confirmLeave(() => { g.exit({ silent: true }); fn() })
  else fn()
}

function showLanding() {
  const entry = $('#entry')
  entry.scrollIntoView({ block: 'center', behavior: state.reducedMotion ? 'auto' : 'smooth' })
  const target = [$('#btn-rush'), $('#btn-resume'), els.btnNeo].find((b) => b && !b.hidden && !b.closest('[hidden]'))
  target?.focus({ preventScroll: true })
}

const reducedMQ = matchMedia('(prefers-reduced-motion: reduce)')
const state = {
  data: null,
  assets: { model: null, roverImages: { sojourner: [], spirit: [], opportunity: [] } },
  panel: null,
  globe: null,
  globeModule: null,
  gsap: null,
  selectedId: null,
  invoker: null,
  motionPaused: false,
  reducedMotion: reducedMQ.matches,
  guide: null,
  tourData: null,
  library: null,
}

// ---------------------------------------------------------------- utilities

let announceTimer
function announce(text) {
  clearTimeout(announceTimer)
  els.announcer.textContent = ''
  announceTimer = setTimeout(() => { els.announcer.textContent = text }, 60)
}

const statuses = new Map()
function setStatus(key, text, level = 'info', action = null) {
  if (!text) statuses.delete(key)
  else statuses.set(key, { text, level, action })
  els.status.replaceChildren()
  for (const [k, s] of statuses) {
    const item = document.createElement('div')
    item.className = `status status--${s.level}`
    item.dataset.key = k
    const t = document.createElement('span')
    t.textContent = s.text
    item.append(t)
    if (s.action) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'btn btn-small'
      b.textContent = s.action.label
      b.addEventListener('click', s.action.run)
      item.append(b)
    }
    els.status.append(item)
  }
}

async function fetchJson(rel) {
  const res = await fetch(new URL(rel, import.meta.url), { cache: 'no-cache' })
  if (!res.ok) throw new Error(`${rel}: HTTP ${res.status}`)
  return res.json()
}

// --------------------------------------------------------------------- data

async function loadData() {
  els.dataError.hidden = true
  const [rovers, assets, tourJson, audioJson] = await Promise.allSettled([fetchJson('../data/rovers.json'), fetchJson('../data/assets.json'), fetchJson('../data/tour.json'), fetchJson('../audio/neo/manifest.json')])
  try {
    if (rovers.status === 'rejected') throw rovers.reason
    state.data = validateRovers(rovers.value)
  } catch (err) {
    console.error('[data]', err)
    state.data = null
    els.dataError.hidden = false
    renderNav()
    announce('Mission data unavailable.')
    return false
  }
  for (const ex of state.data.excluded) {
    console.warn('[data] excluded mission', ex.id, ex.reasons)
    setStatus(`excluded-${ex.id}`, `Mission “${ex.id}” excluded: data failed validation`, 'warn')
  }
  if (assets.status === 'fulfilled') {
    const { assets: a, warnings } = validateAssets(assets.value)
    state.assets = a
    warnings.forEach((w) => console.warn('[assets]', w))
  } else {
    console.warn('[assets] manifest unavailable; using reference sphere and no photos', assets.reason)
  }
  state.panel = new MissionPanel({
    root: els.panel,
    data: state.data,
    assets: state.assets,
    onClose: () => closePanel(),
    onJourneyChange: (id, st) => state.globe?.setJourney(id, st),
    onWatch: (id) => watchWithNeo(id),
    canWatch: (id) => !!chapterFor(id),
  })
  // Neo's tour: cue metadata kept separately from historical mission data.
  state.guide?.exit({ silent: true })
  state.tourData = null
  try {
    if (tourJson.status === 'rejected') throw tourJson.reason
    if (audioJson.status === 'rejected') console.warn('[audio] Neo narration manifest unavailable; captions only', audioJson.reason)
    state.tourData = buildTour(tourJson.value, state.data, { audio: audioJson.status === 'fulfilled' ? audioJson.value : null })
    const spoken = [...state.tourData.chapters.values()].flatMap((ch) => ch.cues).filter((c) => c.text)
    const missing = spoken.filter((c) => !c.audio).map((c) => c.id)
    if (missing.length) console.warn('[audio] cues without recorded narration (captions only):', missing.join(', '))
  } catch (err) {
    console.error('[tour]', err)
    setStatus('tour', 'Neo’s tour is unavailable · the globe and mission details still work', 'warn')
  }
  els.btnNeo.disabled = !state.tourData
  state.guide = state.tourData ? new TourController({
    root: els.tour,
    overlays: els.overlays,
    tour: state.tourData,
    data: state.data,
    assets: state.assets,
    announce,
    getGlobe: () => state.globe,
    onExit: (chapterId, { silent }) => {
      const mid = state.tourData.chapters.get(chapterId)?.mission
      if (mid) state.globe?.highlightSite(mid)
      if (silent) return
      syncEntry()
      const watch = state.panel?.isOpen && els.panel.querySelector('#btn-watch')
      if (watch) watch.focus()
      else showLanding()
    },
    onExploreGlobe: () => exploreGlobe(),
    onLeaveRequest: (go) => confirmLeave(go),
    onProgress: (pos) => { if (pos) saveProgress({ resume: pos }) },
    onComplete: () => saveProgress({ unlocked: true, completed: true, resume: null }),
  }) : null
  if (new URLSearchParams(location.search).has('debug')) window.__guide = state.guide
  new EvidenceView({ root: els.evidence, data: state.data, onShow: showEvidence })
  state.panel.setGlobeAvailable(!!state.globe)
  renderNav()
  syncEntry()
  return true
}

function renderNav() {
  els.nav.replaceChildren()
  if (!state.data) return
  for (const m of state.data.missions) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'nav-btn'
    b.dataset.missionId = m.id
    b.setAttribute('aria-pressed', String(state.selectedId === m.id))
    const name = document.createElement('span'); name.className = 'nav-name'; name.textContent = m.name
    const site = document.createElement('span'); site.className = 'nav-site'; site.textContent = m.site.name
    b.append(name, site)
    b.addEventListener('click', (e) => {
      if (state.selectedId === m.id && state.panel?.isOpen) { closePanel(); return }
      const trigger = e.detail === 0 ? 'keyboard' : 'pointer'
      leaveTourThen(() => selectMission(m.id, trigger, b))
    })
    els.nav.append(b)
  }
}

const navButton = (id) => els.nav.querySelector(`[data-mission-id="${id}"]`)

// ---------------------------------------------------------------- selection

function selectMission(id, trigger, invoker) {
  const mission = state.data?.missions.find((m) => m.id === id)
  if (!mission) return
  // Only one playhead: leave Neo's tour before manual selection.
  if (state.guide?.active) state.guide.exit({ silent: true })
  state.selectedId = id
  state.invoker = invoker || navButton(id)
  for (const b of els.nav.querySelectorAll('.nav-btn')) b.setAttribute('aria-pressed', String(b.dataset.missionId === id))
  els.layout.dataset.panel = 'open'
  state.panel.open(mission, { focusHeading: trigger === 'keyboard' })
  state.globe?.setSelected(id)
  state.globe?.flyTo(id)
  announce(`${mission.name} selected. ${mission.site.name}. Details panel open.`)
}

function closePanel() {
  if (!state.panel?.isOpen) return
  const id = state.selectedId
  state.guide?.exit({ silent: true })
  state.selectedId = null
  state.panel.close()
  state.globe?.cancelFlight()
  state.globe?.setSelected(null)
  for (const b of els.nav.querySelectorAll('.nav-btn')) b.setAttribute('aria-pressed', 'false')
  els.layout.dataset.panel = 'closed'
  const back = state.invoker && state.invoker.isConnected && !state.invoker.hidden ? state.invoker : navButton(id)
  back?.focus()
  announce('Details panel closed.')
}

// ------------------------------------------------------------------ replays

function chapterFor(missionId) {
  if (!state.tourData) return null
  for (const [id, ch] of state.tourData.chapters) if (ch.mission === missionId) return id
  return null
}

/** Start a guided run inside the click; on failure, offer free exploration instead. */
function enterGuide(fn) {
  if (!state.guide) { guideFailed(new Error('tour data unavailable')); return }
  state.globe?.cancelFlight()
  try {
    fn(state.guide)
  } catch (err) {
    guideFailed(err)
    return
  }
  els.stage.scrollIntoView({ block: 'start', behavior: state.reducedMotion ? 'auto' : 'smooth' })
}

function guideFailed(err) {
  console.error('[tour] could not start', err)
  try { state.guide?.exit({ silent: true }) } catch { /* already closed */ }
  state.guideFailed = true
  syncEntry() // keep this message even if the globe finishes loading afterwards
  stageMessage('Neo’s guided tour couldn’t start. You can still explore the globe and every mission yourself.', { label: 'Explore the globe yourself', run: () => { state.guideFailed = false; stageMessage(null); exploreGlobe() } })
  els.stageMsg.querySelector('button')?.focus()
  announce('Neo’s tour couldn’t start. Explore the globe yourself instead.')
}

function watchWithNeo(missionId) {
  const ch = chapterFor(missionId)
  if (!ch) return
  enterGuide((g) => g.start(ch, { withIntro: false }))
}

function startExpedition({ fresh = false } = {}) {
  if (state.panel?.isOpen) closePanel()
  const r = !fresh && resumePoint()
  if (r) { resumeExpedition(r); return }
  saveProgress({ resume: null })
  enterGuide((g) => g.startExpedition())
}

function resumeExpedition(r = resumePoint()) {
  if (!r) { startExpedition({ fresh: true }); return }
  if (state.panel?.isOpen) closePanel()
  enterGuide((g) => g.start(r.chapter, { withIntro: r.withIntro, expedition: true, at: r.at }))
  announce(`Resuming Neo’s tour at ${r.where}.`)
}

function exploreGlobe() {
  if (state.guide?.active) state.guide.exit({ silent: true })
  els.stage.scrollIntoView({ block: 'start', behavior: state.reducedMotion ? 'auto' : 'smooth' })
  els.stage.focus({ preventScroll: true })
  announce('Exploring the globe. Drag to orbit, or choose a mission.')
}

function showEvidence(card, missionId, { soft = false } = {}) {
  if (!missionId) return
  if (state.guide?.active) {
    if (state.guide.missionId === missionId && card.stopId) state.guide.seekCue(card.stopId)
    return
  }
  if (!soft && state.selectedId !== missionId) selectMission(missionId, 'pointer', navButton(missionId))
  state.globe?.highlightSite(missionId)
}

// -------------------------------------------------------------------- globe

function stageMessage(text, action) {
  els.stageMsg.replaceChildren()
  els.stageMsg.hidden = !text
  if (!text) return
  const p = document.createElement('p'); p.textContent = text
  els.stageMsg.append(p)
  if (action) {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'btn'; b.textContent = action.label
    b.addEventListener('click', action.run)
    els.stageMsg.append(b)
  }
}

function setGlobeControlsEnabled(on) {
  for (const b of [els.btnReset, els.btnZoomIn, els.btnZoomOut]) b.disabled = !on
  state.panel?.setGlobeAvailable(on)
}

function startGlobe() {
  const mod = state.globeModule
  if (!mod) return
  const firstLoad = !state.globe && !state.globeFailedOnce
  if (state.globe) { state.globe.dispose(); state.globe = null; els.poi.replaceChildren() }
  try {
    const globe = new mod.GlobeRenderer({
      stage: els.stage,
      canvasHost: els.canvas,
      poiLayer: els.poi,
      missions: state.data?.missions ?? [],
      model: state.assets.model,
      gsap: state.gsap,
      reducedMotion: state.reducedMotion,
      roverLibrary: state.library,
      callbacks: {
        onFrame: (dt) => { if (state.guide?.active) state.guide.tickFromGlobe(dt) },
        onCalloutMode: (mode) => els.tour.classList.toggle('label-floating', mode === 'float'),
        onInspectDrag: (dx, dy) => state.guide?.inspectDrag(dx, dy),
        onTourLayout: (l) => state.guide?.layout(l),
        onStageTap: () => state.guide?.satisfyCheckpoint('canvas'),
        onNeoStatus: (s) => { if (s !== 'full') console.warn('[neo] rendering:', s) },
        onSelect: (id, trigger, el) => selectMission(id, trigger, el),
        onStatus: (key, text, level, action) => setStatus(key, text, level, action),
        onMarkerFocusLost: (id) => navButton(id)?.focus(),
        onFatal: (err) => globeFailed(err, true),
        onRequestSurface: (mode) => state.globe?.setSurface(mode),
        onSurfaceChange: (surface, info) => syncSurfaceButton(surface, info),
      },
    })
    state.globe = globe
    globe.init()
    // Development hook for landmark/registration checks: ?debug exposes the renderer.
    if (new URLSearchParams(location.search).has('debug')) window.__globe = globe
    globe.setMotion({ reducedMotion: state.reducedMotion, paused: state.motionPaused })
    if (!state.guideFailed) stageMessage(null)
    setGlobeControlsEnabled(true)
    // Prewarm Neo (procedural, lightweight) so he appears the moment the tour starts.
    const warm = () => { try { globe.prewarmNeo() } catch (err) { console.warn('[neo] prewarm failed', err) } }
    if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 1500 }); else setTimeout(warm, 300)
    if (state.guide?.active) {
      // Tour started before the globe finished loading: attach the 3D view and keep playing.
      state.guide.resume3D({ keepPlaying: firstLoad })
    } else if (state.selectedId) {
      globe.setSelected(state.selectedId)
      globe.flyTo(state.selectedId)
    }
  } catch (err) {
    globeFailed(err, true)
  }
}

function globeFailed(err, canRetry) {
  console.error('[globe]', err)
  state.globeFailedOnce = true
  try { state.globe?.dispose() } catch { /* already torn down */ }
  state.globe = null
  els.poi.replaceChildren()
  els.stage.classList.remove('is-surface', 'is-fading')
  // A running replay keeps its playhead and stop; captions continue in the HTML.
  // Neo's tour keeps its chapter, cue and playhead; captions continue as HTML.
  els.tour.classList.remove('label-floating')
  els.overlays.cards.replaceChildren()
  setGlobeControlsEnabled(false)
  syncSurfaceButton(null, { modelReady: false })
  setStatus('globe', '3D view unavailable · mission details still work', 'error')
  stageMessage(`3D globe unavailable: ${err.message}. Use the mission buttons above; all details, dates, distances and NASA links remain available.`,
    canRetry ? { label: 'Retry 3D view', run: () => { setStatus('globe', 'Retrying 3D view…', 'info'); startGlobe() } } : { label: 'Reload page', run: () => location.reload() })
  announce('3D globe unavailable. Mission details remain available.')
}

function syncSurfaceButton(surface, info) {
  const b = els.btnSurface
  b.hidden = !info?.modelReady
  if (!info?.modelReady) return
  const ref = surface === 'reference'
  b.setAttribute('aria-pressed', String(ref))
  b.textContent = ref ? 'Show textured model' : 'Show reference sphere'
}

// ------------------------------------------------------------------- motion

function applyMotion() {
  document.documentElement.classList.toggle('motion-paused', state.motionPaused)
  els.btnPause.setAttribute('aria-pressed', String(state.motionPaused))
  els.btnPause.textContent = state.motionPaused ? 'Resume motion' : 'Pause motion'
  state.globe?.setMotion({ reducedMotion: state.reducedMotion, paused: state.motionPaused })
}

reducedMQ.addEventListener('change', (e) => {
  state.reducedMotion = e.matches
  applyMotion()
})

// ------------------------------------------------------------------- wiring

els.btnReset.addEventListener('click', () => leaveTourThen(() => state.globe?.resetView()))
els.btnZoomIn.addEventListener('click', () => { if (!state.globe?.inSurface) state.globe?.zoom(0.8) })
els.btnZoomOut.addEventListener('click', () => { if (!state.globe?.inSurface) state.globe?.zoom(1.25) })
els.btnPause.addEventListener('click', () => { state.motionPaused = !state.motionPaused; applyMotion() })
els.btnSurface.addEventListener('click', () => {
  const g = state.globe
  if (!g) return
  g.setSurface(g.surface === 'reference' ? 'model' : 'reference')
})
els.btnNeo.addEventListener('click', () => startExpedition())
$('#btn-resume').addEventListener('click', () => resumeExpedition())
$('#btn-restart').addEventListener('click', () => startExpedition({ fresh: true }))
els.btnFree.addEventListener('click', exploreGlobe)
$('#btn-data-retry').addEventListener('click', async () => {
  if (await loadData()) startGlobe()
})
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (state.guide?.inspect) { e.preventDefault(); state.guide.closeInspect(); return }
  if (leaveDialog.open) return // the dialog's own Escape means "Keep exploring with Neo"
  if (state.guide?.active) { e.preventDefault(); state.guide.leave(); return }
  if (state.panel?.isOpen) { e.preventDefault(); closePanel() }
})

// --------------------------------------------------------------------- boot

async function boot() {
  applyMotion()
  syncEntry()
  setGlobeControlsEnabled(false)
  const modules = Promise.allSettled([import('./GlobeRenderer.js'), import('gsap')])
  await loadData()
  const [globeResult, animationResult] = await modules
  if (animationResult.status === 'fulfilled') state.gsap = animationResult.value.gsap
  else console.warn('[gsap] unavailable; camera moves will be immediate', animationResult.reason)
  if (globeResult.status === 'rejected') {
    globeFailed(new Error('3D libraries could not be loaded'), false)
    return
  }
  state.globeModule = globeResult.value
  // Rover models: procedural first, the validated supplied model is promoted when ready.
  state.library = new state.globeModule.RoverLibrary({ merConfig: state.assets.roverModels?.mer ?? null })
  state.library.load().then((ok) => {
    const r = state.library.report
    console.info('[rover] MER model report', JSON.stringify(r))
    if (!ok) setStatus('rover-model', 'Simplified rover model (supplied MER model unavailable)', 'warn')
    if (new URLSearchParams(location.search).has('debug')) { window.__roverReport = r; window.__guide = state.guide }
  })
  // The globe stays interactive even if mission data failed; markers arrive on data retry.
  startGlobe()
}

boot()
