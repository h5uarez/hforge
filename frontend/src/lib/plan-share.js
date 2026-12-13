// Share a weekly plan.
//
// Two jobs:
//  1. A small, self-contained file a friend can import into THEIR Hforge — just the
//     routines + the week schedule + the custom exercises those routines use. It never
//     carries workouts, weigh-ins or settings. Imported routines receive fresh IDs
//     whether added to the plan or used to replace the saved routines.
//  2. A clean, printable page (Save as PDF) where a single exercise never splits across
//     a page break — each exercise, and each routine that fits, stays in one place.

import { EXDB, EXIDX, isBodyweightEq, exerciseName } from './exercises.js'
import { modeOf, fmtSec, isBw, isPerSide, sideReps, normalizeNote, normalizeRepsBySet, repsBySetText, effectiveRepsBySet, hasRepsBySet } from './history.js'
import { uid, todayISO, DAYN, fmtNum, exCount } from './format.js'
import { t } from './i18n.js'
import { canonicalExerciseId } from './exercise-ids.js'
import { referencedCustomExercises, validateCustomVariants, variantKey } from './exercise-variants.js'

const cleanCustom = c => ({
  id: c.id, n: c.n, bp: c.bp, ...(c.desc ? { desc: c.desc } : {}),
  ...(c.variant ? { baseId: c.baseId, variant: c.variant } : {}),
})

const PLAN_FMT = 1
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]   // Mon-first, matching the Plan screen

// An explicit null leaves that side blank, even with a legacy shared hint.
export function sideEstimate(cfg, index, side) {
  if (!isPerSide(cfg)) return undefined
  const pair = cfg.estimatedWeightBySetAndSide?.[index]
  return pair ? pair[side] : cfg.estimatedWeightBySet?.[index]
}

// Keep only the meaningful config fields, so the file stays small and readable.
export function cleanEx(e, resolveId = canonicalExerciseId) {
  const id = resolveId(e.id)
  const o = { id, sets: e.sets }
  // Resolve before deriving mode/bodyweight so an old mapped cardio or bodyweight ID does not
  // fall through to the generic reps behavior while an old plan is being exported/imported.
  const mode = modeOf({ ...e, id })
  if (mode === 'cardio') {
    if (e.min != null) o.min = e.min
    if (e.speed != null) o.speed = e.speed
  } else if (mode === 'time') {
    // Written out even though 'reps' is the fallback for a non-cardio id: a plan file that
    // dropped the mode would turn a 45-second plank into a 45-rep one at the other end.
    o.mode = 'time'
    if (e.sec != null) o.sec = e.sec
    if (e.weight) o.weight = e.weight
  } else {
    if (e.reps != null) o.reps = e.reps
    if (hasRepsBySet(e)) {
      const repsBySet = normalizeRepsBySet(e.repsBySet, e.sets, e.reps)
      if (repsBySet.length) o.repsBySet = repsBySet
    }
    if (e.weight) o.weight = e.weight
  }
  if (mode !== 'cardio' && Array.isArray(e.estimatedWeightBySet) && e.estimatedWeightBySet.length === e.sets
    && e.estimatedWeightBySet.every(w => Number.isFinite(w) && w >= 0)) {
    o.estimatedWeightBySet = [...e.estimatedWeightBySet]
  }
  // How the exercise is logged travels too (issues #31/#32) — the bodyweight flag only when
  // it disagrees with the catalogue, since agreeing is what the other end already assumes.
  if (e.bodyweight != null && e.bodyweight !== isBodyweightEq(id)) o.bodyweight = e.bodyweight
  // Only on reps work — `side` counts reps, and a timed hold has none to split.
  if (e.side && mode !== 'time' && mode !== 'cardio') o.side = true
  const pairs = e.estimatedWeightBySetAndSide
  const validLoad = w => w === null || (Number.isFinite(w) && w >= 0)
  if (mode === 'reps' && e.side === true && Array.isArray(pairs) && pairs.length === e.sets
    && pairs.every(p => p && Object.keys(p).length === 2 && validLoad(p.left) && validLoad(p.right))) {
    o.estimatedWeightBySetAndSide = pairs.map(({ left, right }) => ({ left, right }))
  }
  // Progression settings travel with the plan — a shared Greyskull routine that arrives
  // without its rule is just a list of weights.
  if (e.prog) o.prog = e.prog
  if (e.inc > 0) o.inc = e.inc
  if (e.repsMin != null) o.repsMin = e.repsMin
  if (e.repsMax != null) o.repsMax = e.repsMax
  if (e.sg) o.sg = e.sg
  // Per-set metric-tagged effort targets (issue: programmed-rpe-rir). Optional:
  // present on routines the lifter has explicitly edited for programmed effort.
  // One slot per set, length = cfg.sets. Carrying the array verbatim is what
  // makes the round-trip work — `mergePlan` preserves it through its id-remap
  // spread. Empty / missing arrays are NOT written: a routine without targets
  // must look byte-for-byte the same on the wire as it did before this field
  // existed, so legacy plans and imports stay valid.
  if (Array.isArray(e.programmedEffort) && e.programmedEffort.length > 0) {
    o.programmedEffort = e.programmedEffort
  }
  // Routine coach instructions are shareable; session notes are deliberately not. Empty and
  // overlong values are normalized at this export boundary rather than written to the file.
  const planNote = normalizeNote(e.planNote)
  if (planNote !== undefined) o.planNote = planNote
  return o
}

/** Build the shareable bundle: every routine, the week schedule, referenced customs. */
export function buildPlanBundle(S, name) {
  const customIds = new Set((S.customEx || []).map(c => c.id))
  const resolveId = id => customIds.has(id) ? id : canonicalExerciseId(id)
  const routines = (S.routines || []).map(r => ({
    id: r.id, name: r.name, emoji: r.emoji, ...(r.prog ? { prog: r.prog } : {}), ex: (r.ex || []).map(e => cleanEx(e, resolveId))
  }))
  const usedIds = new Set(routines.flatMap(r => r.ex.map(e => e.id)))
  const customEx = referencedCustomExercises(S.customEx || [], usedIds).map(cleanCustom)
  const week = {}
  WEEK_ORDER.forEach(d => { if (S.week?.[d]) week[d] = S.week[d] })
  // Plan-file format marker.
  return { hforge_plan: PLAN_FMT, exported: todayISO(), name: name || '', week, routines, customEx }
}

/**
 * Validate + normalise an imported file. Throws with a friendly message if it isn't one.
 *
 * Every exercise id has to resolve — either to the built-in library or to a custom
 * exercise carried in the same file. An id that resolves to neither (a hand-edited file,
 * an export from a build with a different exercise catalog) is dropped here: kept, it
 * would sit invisibly in the routine and only surface as a blank screen when the routine
 * is trained.
 */
export function parsePlan(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!data || !data.hforge_plan || !Array.isArray(data.routines)) {
    throw new Error(t('this isn’t an Hforge plan file'))
  }
  const customEx = validateCustomVariants((Array.isArray(data.customEx) ? data.customEx : []).filter(c => c && c.id))
  const known = new Set(customEx.map(c => c.id))
  const resolveId = id => known.has(id) ? id : canonicalExerciseId(id)
  let dropped = 0
  const routines = data.routines.filter(r => r && Array.isArray(r.ex)).map(r => ({
    ...r,
    name: typeof r.name === 'string' ? r.name.trim() : '',
    // Re-clean imported exercises so a hand-edited file cannot smuggle a session `note` into
    // a routine or retain unrelated fields. Old files remain valid because cleanEx is additive.
    ex: r.ex.map(e => e && typeof e === 'object' ? { ...e, id: resolveId(e.id) } : e).filter(e => {
      if (e && (Object.hasOwn(e, 'variant') || Object.hasOwn(e, 'baseId'))) {
        throw new Error(t('Define variants in customEx and reference their exercise ID.'))
      }
      const ok = !!e && (known.has(e.id) || Object.hasOwn(EXIDX, e.id))
      if (!ok) dropped++
      return ok
    }).map(e => cleanEx(e, id => known.has(id) ? id : canonicalExerciseId(id)))
  }))
  const week = planWeek(data.week, new Set(routines.map(r => r.id).filter(Boolean)))
  return {
    name: typeof data.name === 'string' ? data.name.trim() : '',
    routines,
    week,
    customEx,
    dropped,
    routineCount: routines.length,
    exerciseCount: routines.reduce((n, r) => n + r.ex.length, 0),
    scheduledDays: Object.keys(week).length
  }
}

function planWeek(week, routineIds) {
  return Object.fromEntries(WEEK_ORDER.filter(d => routineIds.has(week?.[d])).map(d => [d, week[d]]))
}

export function canReplaceRoutines(bundle) {
  return bundle.routines.some(r => r.ex?.length)
}

/**
 * Import into a draft state `s` (call inside store.update). Replace only the routines
 * approved in the preview and remove their schedule references. Applying the file's
 * weekly schedule makes unassigned weekdays rest days.
 */
export function mergePlan(s, bundle, { schedule, replaceRoutineIds = [], driveFile } = {}) {
  const replaceIds = new Set(replaceRoutineIds)
  if (replaceIds.size && !canReplaceRoutines(bundle)) throw new Error(t('The plan needs at least one recognized exercise to replace routines.'))
  // Prepare every definition first: invalid conditions must leave the entire profile unchanged.
  const incoming = validateCustomVariants(bundle.customEx || [])
  const customs = [...(s.customEx || [])]
  const exIdMap = Object.create(null)
  const customIds = new Set((bundle.customEx || []).map(c => c.id))
  const resolveId = id => customIds.has(id) ? id : canonicalExerciseId(id)
  incoming.filter(c => !c.variant).forEach(c => {
    const same = customs.find(x => !x.variant && (x.n || '').toLowerCase() === (c.n || '').toLowerCase() && x.bp === c.bp)
    if (same) { exIdMap[c.id] = same.id; return }
    const nid = uid()
    exIdMap[c.id] = nid
    customs.push({ ...cleanCustom(c), id: nid })
  })
  incoming.filter(c => c.variant).forEach(c => {
    const clean = { ...cleanCustom(c), baseId: exIdMap[c.baseId] || resolveId(c.baseId) }
    const key = variantKey(clean)
    const same = [...EXDB, ...customs].find(ex => variantKey(ex) === key)
    const nid = same?.id || 'v' + uid()
    exIdMap[c.id] = nid
    if (same?.archived) customs[customs.indexOf(same)] = { ...same, archived: false }
    if (!same) customs.push({ ...clean, id: nid, custom: true })
  })
  const ridMap = new Map()
  const previous = driveFile ? s.routines.filter(r => r.driveFile === driveFile) : []
  const available = new Map(previous.map(r => [r.driveRoutineKey, r.id]))
  const routines = bundle.routines.map((r, index) => {
    const key = r.id ? `id:${r.id}` : `index:${index}`
    const nid = available.get(key) || uid()
    available.delete(key)
    if (r.id) ridMap.set(r.id, nid)
    return {
      id: nid,
      ...(driveFile ? { driveFile, driveRoutineKey: key } : {}),
      name: (typeof r.name === 'string' && r.name.trim()) || t('Shared routine'),
      emoji: r.emoji,
      ...(r.prog ? { prog: r.prog } : {}),
      ex: (r.ex || []).map(e => ({ ...cleanEx(e, resolveId), id: exIdMap[e.id] || resolveId(e.id) }))
    }
  })
  s.customEx = customs
  for (const id of available.values()) replaceIds.add(id)
  const refreshed = new Set(routines.map(r => r.id))
  s.routines = [...s.routines.filter(r => !replaceIds.has(r.id) && !refreshed.has(r.id)), ...routines]
  for (const id of refreshed) replaceIds.delete(id)
  if (replaceIds.size) {
    for (const key of ['week', 'dayPlan']) {
      for (const [day, id] of Object.entries(s[key] || {})) {
        if (id !== 'rest' && replaceIds.has(id)) delete s[key][day]
      }
    }
  }
  const week = schedule ? Object.entries(planWeek(bundle.week, ridMap)) : []
  if (week.length) s.week = Object.fromEntries(week.map(([day, id]) => [day, ridMap.get(id)]))
  return { routines: bundle.routines.length }
}

// Undo may run after the lifter has logged another set or completed a session.
// Compare the plan and its exercise catalog, then restore just the plan fields.
export function createPlanUndo(previous, imported) {
  const { routines, week, dayPlan } = previous
  const planContent = s => JSON.stringify([s.routines, s.week, s.dayPlan, s.customEx])
  const expected = planContent(imported)
  return current => {
    if (planContent(current) !== expected) return null
    const restored = { routines, week, dayPlan }
    if (imported.driveExchange && current.driveExchange?.folder === imported.driveExchange.folder &&
        current.driveExchange.imported === imported.driveExchange.imported &&
        imported.driveExchange.imported !== previous.driveExchange?.imported) {
      restored.driveExchange = { ...current.driveExchange, imported: previous.driveExchange?.imported }
    }
    return restored
  }
}

/* ------------------------------- printable PDF ------------------------------- */

const esc = str => String(str == null ? '' : str)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// One exercise's scheme, e.g. "3 × 10 · 60 kg", "3 × 0:45" or "2 × 20 min @ 8 km/h".
function scheme(e, unit) {
  const sets = e.sets || 1
  const mode = modeOf(e)
  if (mode === 'cardio') {
    const body = `${e.min || 20} min @ ${fmtNum(e.speed || 8)} km/h`
    return sets > 1 ? `${sets} × ${body}` : body
  }
  let s = mode === 'time' ? `${sets} × ${fmtSec(e.sec)}` : `${sets} × ${repsBySetText(e)}`
  if (e.weight) s += ` · ${isBw(e) ? '+' : ''}${fmtNum(e.weight)} ${unit}`
  // A printed plan is read at the rack, so the split earns its four characters.
  if (mode !== 'time' && isPerSide(e)) {
    const side = hasRepsBySet(e)
      ? effectiveRepsBySet(e).map(value => fmtNum(sideReps(value))).join('/')
      : fmtNum(sideReps(e.reps ?? 10))
    s += ` · ${t('{0}/side', side)}`
  }
  return s
}

// Group consecutive exercises sharing a superset id into rendered units.
function units(ex) {
  const out = []
  ex.forEach((e, i) => {
    const prev = ex[i - 1]
    if (i > 0 && e.sg && prev?.sg === e.sg) out[out.length - 1].push(e)
    else out.push([e])
  })
  return out
}

function routineHTML(r, unit) {
  const rows = units(r.ex).map(u => {
    const items = u.map(e => {
      const ex = EXIDX[e.id] || EXIDX[canonicalExerciseId(e.id)]
      const name = ex ? exerciseName(ex) : t('Unknown exercise')
      const part = ex && ex.bp && ex.bp !== 'cardio' ? `<span class="part">${esc(t(ex.bp))}</span>` : ''
      return `<div class="ex"><div class="ex-n">${esc(name)}${part}</div><div class="ex-s">${esc(scheme(e, unit))}</div></div>`
    }).join('')
    return u.length > 1
      ? `<div class="ss"><div class="ss-tag">${esc(t('Superset'))}</div><div class="ss-items">${items}</div></div>`
      : items
  }).join('')
  const count = exCount(r.ex.length)
  return `<section class="routine">
    <div class="r-head"><h2>${esc(r.name)}</h2><span class="r-count">${esc(count)}</span></div>
    <div class="ex-list">${rows || `<div class="ex empty">${esc(t('No exercises yet.'))}</div>`}</div>
  </section>`
}

function weekHTML(S) {
  const rows = WEEK_ORDER.map(d => {
    const r = S.routines.find(x => x.id === S.week?.[d])
    const val = r ? esc(r.name) : `<span class="rest">${esc(t('Rest'))}</span>`
    return `<div class="w-row"><div class="w-day">${esc(t(DAYN[d]))}</div><div class="w-r">${val}</div></div>`
  }).join('')
  return `<div class="week">${rows}</div>`
}

/** Full self-contained HTML for the print/PDF view. */
export function planPrintHTML(S, owner) {
  const unit = S.unit || 'kg'
  const routines = (S.routines || []).filter(r => r.ex && r.ex.length)
  const body = routines.length
    ? routines.map(r => routineHTML(r, unit)).join('')
    : `<p class="none">${esc(t('No routines yet.'))}</p>`
  const sub = [owner, todayISO()].filter(Boolean).map(esc).join(' · ')
  return `<!doctype html><html><head><meta charset="utf-8">
<title>${esc(t('Weekly Training Plan'))}</title>
<style>
  @page { margin: 16mm 15mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    margin: 0; color: #16181d; background: #fff;
    font: 14px/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-variant-numeric: tabular-nums;
  }
  .doc { max-width: 720px; margin: 0 auto; }
  header { border-bottom: 2px solid #16181d; padding-bottom: 12px; margin-bottom: 20px; }
  header .kicker { font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: #6a7a3a; font-weight: 700; }
  header h1 { font-size: 27px; letter-spacing: -.02em; margin: 3px 0 0; }
  header .sub { color: #6b7180; font-size: 13px; margin-top: 4px; }

  h3.block { font-size: 12px; letter-spacing: .1em; text-transform: uppercase; color: #8a90a0; margin: 0 0 8px; font-weight: 700; }

  .week { border: 1px solid #e4e6ec; border-radius: 10px; overflow: hidden; margin-bottom: 26px; break-inside: avoid; page-break-inside: avoid; }
  .w-row { display: flex; align-items: baseline; padding: 8px 14px; border-top: 1px solid #eef0f4; }
  .w-row:first-child { border-top: 0; }
  .w-day { width: 116px; font-weight: 600; color: #16181d; flex: none; }
  .w-r { text-transform: capitalize; }
  .rest, .w-r .rest { color: #a2a8b6; text-transform: none; }

  .routine { break-inside: avoid; page-break-inside: avoid; margin-bottom: 20px; padding: 14px 16px; border: 1px solid #e4e6ec; border-radius: 12px; }
  .r-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; border-bottom: 1px solid #eef0f4; padding-bottom: 8px; margin-bottom: 8px; break-after: avoid; page-break-after: avoid; }
  .r-head h2 { font-size: 18px; letter-spacing: -.01em; margin: 0; text-transform: capitalize; }
  .r-count { font-size: 12px; color: #8a90a0; white-space: nowrap; }

  .ex-list { display: flex; flex-direction: column; }
  .ex { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; padding: 6px 0; break-inside: avoid; page-break-inside: avoid; }
  .ex + .ex, .ss + .ex, .ex + .ss { border-top: 1px solid #f2f3f6; }
  .ex-n { text-transform: capitalize; font-weight: 500; }
  .ex-n .part { text-transform: capitalize; color: #9aa0ae; font-weight: 400; font-size: 12px; margin-left: 8px; }
  .ex-s { color: #3d424e; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .ex.empty, .none { color: #a2a8b6; }

  .ss { break-inside: avoid; page-break-inside: avoid; border-left: 3px solid #cfe08a; padding-left: 12px; margin: 4px 0; }
  .ss-tag { font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #6a7a3a; font-weight: 700; padding-top: 4px; }
  .ss .ex:first-of-type { padding-top: 2px; }

  footer { margin-top: 26px; padding-top: 10px; border-top: 1px solid #eef0f4; color: #a2a8b6; font-size: 11px; text-align: center; }
</style></head>
<body><div class="doc">
  <header>
    <div class="kicker">Hforge</div>
    <h1>${esc(t('Weekly Training Plan'))}</h1>
    ${sub ? `<div class="sub">${sub}</div>` : ''}
  </header>
  <h3 class="block">${esc(t('Week schedule'))}</h3>
  ${weekHTML(S)}
  <h3 class="block">${esc(t('Routines'))}</h3>
  ${body}
  <footer>${esc(t('Made with Hforge'))} · hforge.duarte-santos.ch</footer>
</div></body></html>`
}

/**
 * Render the plan and open the browser's print dialog (→ Save as PDF).
 * Uses a hidden iframe so we never navigate away or trip a popup blocker.
 */
export function printPlan(S, owner) {
  const ifr = document.createElement('iframe')
  ifr.setAttribute('aria-hidden', 'true')
  ifr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;'
  document.body.appendChild(ifr)
  const cleanup = () => { try { ifr.remove() } catch (e) { /* */ } }
  const run = () => {
    const w = ifr.contentWindow
    if (!w) { cleanup(); return }
    w.onafterprint = cleanup
    setTimeout(cleanup, 60000)   // safety net if afterprint never fires
    w.focus()
    try { w.print() } catch (e) { cleanup() }
  }
  const doc = ifr.contentWindow.document
  doc.open(); doc.write(planPrintHTML(S, owner)); doc.close()
  // Give the iframe a tick to lay out before printing.
  if (doc.readyState === 'complete') setTimeout(run, 120)
  else ifr.onload = () => setTimeout(run, 120)
}
