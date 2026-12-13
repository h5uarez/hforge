// Estimated one-rep max (issue #18).
import { hasBothSides, isBw, modeOf } from './history.js'
import { rirOf } from './effort.js'
import { chartTimestamp, workoutChartPoint } from './workout-time.js'
import { canonicalExerciseId } from './exercise-ids.js'

// Only movements whose log records added load, never assisted or machine variants.
const fullBodyLifts = new Set([
  '1B2B1E7C', '729237D1', '29083183', '023943F1', '7C50F118', '5F09F0FC', 'EE2938D1',
  '6FCD7755', '29472BE1', '28BB4A95', '10347BAC',
])
export const usesSessionWeight = id => fullBodyLifts.has(canonicalExerciseId(id))
export const validBodyweight = bw => Number.isFinite(bw) && bw > 0
//
// Formulas are the usual submaximal-load estimators. Epley is the default because it is the
// one most lifters have seen; all of them agree closely at low reps and diverge as reps rise,
// which is exactly why REP_CAP exists.

// Above this many reps an estimate says more about work capacity than about maximal strength,
// and the formulas disagree by double digits. Refusing to guess beats printing a fantasy.
export const REP_CAP = 12

export const FORMULAS = {
  // Epley 1985 — w · (1 + r/30)
  epley: (w, r) => w * (1 + r / 30),
  // Brzycki 1993 — w · 36/(37 − r); undefined at r ≥ 37, but REP_CAP is far below that
  brzycki: (w, r) => w * 36 / (37 - r),
  // Lombardi 1989 — w · r^0.10
  lombardi: (w, r) => w * Math.pow(r, 0.1)
}
export const DEFAULT_FORMULA = 'epley'

// Estimate a 1RM from one set. Returns null for anything it cannot honestly answer:
// missing/zero/negative load, no reps, non-finite input, or more reps than REP_CAP.
// A single rep is not an estimate — it is the measurement — and comes back unchanged.
export function estimate1RM(w, r, formula = DEFAULT_FORMULA) {
  const weight = Number(w)
  const reps = Number(r)
  if (!isFinite(weight) || !isFinite(reps)) return null
  if (weight <= 0 || reps < 1) return null
  if (reps > REP_CAP) return null
  const fn = FORMULAS[formula] || FORMULAS[DEFAULT_FORMULA]
  // Fractional reps are preserved on purpose: estimateWithEffort feeds effective
  // reps like 7.5 (RPE 7.5), and rounding here would collapse 7 vs 7.5 to the
  // same estimate. Integer callers (history, sheets) are unaffected.
  const est = reps === 1 ? weight : fn(weight, reps)
  if (!isFinite(est) || est <= 0) return null
  return Math.round(est * 10) / 10
}

// Estimate a 1RM from a set plus how far it was from failure. The adjustment works in
// effective reps — a set of 6 with RIR 1 is treated as a set of 7 — because that is what the
// formula actually consumes. Effective reps stay fractional (RIR steps are 0.5, so RPE 7 vs
// 7.5 give different estimates) and are capped at REP_CAP, so this never asks estimate1RM
// to guess past the cap; invalid input returns null exactly like estimate1RM.
// A null RIR (no effort recorded) means "assumed to failure", which the caller flags as an
// assumption rather than a measurement.
export function estimateWithEffort(w, reps, rir) {
  const base = Number(reps)
  const reserve = rir == null ? 0 : Number(rir)
  if (!Number.isFinite(base) || !Number.isFinite(reserve)) return null
  const effReps = Math.min(base + reserve, REP_CAP)
  const est = estimate1RM(w, effReps)
  if (est === null) return null
  return { est, effReps, failureAssumed: rir == null }
}

// Project an estimated one-rep max back into the corresponding 1RM–12RM loads using the
// inverse of the Epley convention above. The one-rep value is the supplied estimate; all other
// rows are rounded the same way as estimate1RM so the table never implies extra precision.
export function estimateRMTable(oneRm) {
  const max = Number(oneRm)
  if (!Number.isFinite(max) || max <= 0) return []
  return Array.from({ length: REP_CAP }, (_, index) => {
    const reps = index + 1
    const weight = reps === 1 ? max : max / (1 + reps / 30)
    return { reps, weight: Math.round(weight * 10) / 10 }
  })
}

// Best estimate out of one workout entry's completed sets.
// `topW` is ignored on purpose: it records the working weight a user confirmed after the
// exercise, with no rep count attached, so it cannot produce an estimate.
export function bestSetOf(entry, formula = DEFAULT_FORMULA, { side, adjust = false, bilateralOnly = false, bw, bodyweightMode } = {}) {
  const cfg = { ...entry?.target, id: entry?.id }
  // Added weight alone isn't the resistance moved in a bodyweight exercise.
  const weighted = usesSessionWeight(cfg.id)
  if (modeOf(cfg) !== 'reps' || (weighted ? !validBodyweight(bw) : isBw(cfg))) return null
  if (bodyweightMode != null && isBw(cfg) !== bodyweightMode) return null
  let best = null
  ;(entry?.sets || []).forEach(raw => {
    const split = hasBothSides(raw)
    if (split ? bilateralOnly : side || cfg.side) return
    for (const key of split ? (side ? [side] : ['left', 'right']) : [null]) {
      const s = key ? raw[key] : raw
      if (!s?.done || !Number.isInteger(s.r) || s.r < 1 || s.r > REP_CAP || !Number.isFinite(s.w)) continue
      const rir = adjust ? rirOf(s) : 0
      if (!Number.isFinite(rir) || rir < 0 || rir > 5) continue
      if (s.w < 0) continue
      const load = weighted ? bw + s.w : s.w
      const est = estimate1RM(load, Math.min(REP_CAP, s.r + rir), formula)
      if (est !== null && (!best || est > best.est)) {
        best = {
          est, w: load, r: s.r,
          ...(weighted && { bw, added: s.w, estimatedAdded: Math.round((est - bw) * 10) / 10 }),
          ...(key && { side: key }), ...(adjust && { rir }),
        }
      }
    }
  })
  return best
}

// One point per workout in which the exercise produced an estimate — feeds the trend chart.
// Chronological, matching the order workouts are appended in.
export function e1rmSeries(S, exId, formula = DEFAULT_FORMULA, options) {
  const pts = []
  const workouts = (S.workouts || []).map((workout, index) => ({ workout, index })).sort((a, b) => {
    const day = String(a.workout.d || '').localeCompare(String(b.workout.d || ''))
    if (day) return day
    const at = chartTimestamp(a.workout.start, a.workout.d)
    const bt = chartTimestamp(b.workout.start, b.workout.d)
    return (at == null ? 1 : bt == null ? -1 : at - bt) || a.index - b.index
  }).map(item => item.workout)
  workouts.forEach(w => {
    // Duplicate IDs are occurrences, not a set to deduplicate. A workout contributes the
    // strongest estimate from every matching occurrence.
    const entries = (w.entries || []).filter(e => e.id === exId)
    const best = entries.reduce((winner, entry) => {
      const candidate = bestSetOf(entry, formula, { ...options, bw: w.bw })
      return candidate && (!winner || candidate.est > winner.est) ? candidate : winner
    }, null)
    if (best) {
      const { est, ...source } = best
      pts.push(workoutChartPoint(w, est, source))
    }
  })
  return pts
}

// All-time best estimate for an exercise, with the set and date it came from — the source
// matters, because "142.5 kg est. from 100×10" is a very different claim from "from 140×1".
export function best1RM(S, exId, formula = DEFAULT_FORMULA) {
  return bestEstimate(e1rmSeries(S, exId, formula))
}

export function bestEstimate(points) {
  let best = null
  points.forEach(({ y, ...source }) => { if (!best || y > best.est) best = { est: y, ...source } })
  return best
}

// Did this workout beat every estimate that came before it? Used for the finish summary,
// so it compares against history that does not yet contain `w`.
export function is1RMRecord(S, exId, entry, formula = DEFAULT_FORMULA, bw) {
  const now = bestSetOf(entry, formula, { bw })
  if (!now) return null
  const prev = best1RM(S, exId, formula)
  return !prev || now.est > prev.est ? { ...now, prev: prev ? prev.est : 0 } : null
}
