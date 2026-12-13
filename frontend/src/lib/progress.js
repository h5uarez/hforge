import { isoOf } from './format.js'
import { rirOf } from './effort.js'
import { loadOfWorkouts } from './muscles.js'
import { validBodyweight } from './onerm.js'

// Rolling calendar months, clamped to the last day of the destination month.
export function rangeStart(today, months) {
  if (!months) return ''
  const date = new Date(today + 'T12:00:00')
  const day = date.getDate()
  date.setMonth(date.getMonth() - months, 1)
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0)
  date.setDate(Math.min(day, end.getDate()))
  return isoOf(date)
}

export function muscleWeeks(workouts, today, pick) {
  const monday = new Date(today + 'T12:00:00')
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const weeks = Array.from({ length: 4 }, (_, i) => {
    const start = new Date(monday)
    start.setDate(start.getDate() - i * 7)
    return { d: isoOf(start), sessions: [] }
  })
  for (const w of workouts) {
    if (w.d > today) continue
    const bucket = weeks.find(week => w.d >= week.d)
    if (bucket) bucket.sessions.push(w)
  }
  return weeks.map(({ d, sessions }) => ({ d, load: loadOfWorkouts(sessions, pick) }))
}

export const repTargets = [1, 3, 5, 8, 10]

// Points contain finished sets for one exercise, logging mode and selected side.
export function repRecords(points, weighted) {
  const records = new Map()
  for (const p of points) for (const s of p.sets) {
    if (!s.done || !repTargets.includes(s.r) || !Number.isFinite(s.w) || s.w < 0 || (!weighted && !s.w)) continue
    const previous = records.get(s.r)
    if (!previous || s.w >= previous.w) records.set(s.r, { w: s.w, d: p.d, bw: p.bw })
  }
  return records
}

// Match equal sets one-to-one in performance order. Compare the mean of matched
// ratings rather than cherry-picking the least tiring set from the latest day.
export function easierWork(points, weighted) {
  const current = points.at(-1)
  if (!current || (weighted && !validBodyweight(current.bw))) return null
  function groups(point) {
    const out = new Map()
    for (const s of point.sets) {
      const rir = rirOf(s)
      if (!s.done || !(s.r > 0) || !Number.isFinite(s.w) || s.w < 0 ||
          !Number.isFinite(rir) || rir < 0 || rir > 5) continue
      const key = s.w + '/' + s.r
      if (!out.has(key)) out.set(key, { w: s.w, r: s.r, values: [] })
      out.get(key).values.push(rir)
    }
    return out
  }
  const now = groups(current)
  if (!now.size) return null
  const compared = new Set()
  for (let i = points.length - 2; i >= 0; i--) {
    const p = points[i]
    if (weighted && p.bw !== current.bw) continue
    const before = groups(p)
    for (const [key, set] of now) {
      if (!before.has(key) || compared.has(key)) continue
      compared.add(key)
      const prev = before.get(key).values
      const n = Math.min(prev.length, set.values.length)
      const mean = values => values.slice(0, n).reduce((a, b) => a + b, 0) / n
      const from = mean(prev), to = mean(set.values)
      if (to - from >= 0.5) return { w: set.w, r: set.r, from, to, n, d: p.d }
    }
  }
  return null
}
