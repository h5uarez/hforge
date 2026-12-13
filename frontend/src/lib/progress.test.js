import { describe, expect, it } from 'vitest'
import { best1RM, e1rmSeries, is1RMRecord } from './onerm.js'
import { easierWork, muscleWeeks, rangeStart, repRecords } from './progress.js'

const lift = (w, r, rir) => ({ w, r, rir, done: true })
const workout = (d, bw, sets, id = '729237D1') => ({ d, bw, entries: [{ id, sets }] })

describe('weighted exercises', () => {
  it.each(['729237D1', '29472BE1', '10347BAC', '023943F1', '0841'])('uses each session body weight for %s', id => {
    const workouts = [
      workout('2026-03-10', 100, [lift(20, 5, 2)], id),
      workout('2026-03-11', 90, [lift(25, 1, 0)], id),
      workout('2026-03-12', null, [lift(100, 1, 0)], id),
    ]
    expect(e1rmSeries({ workouts }, id).map(p => [p.y, p.estimatedAdded])).toEqual([[140, 40], [115, 25]])
    expect(best1RM({ workouts }, id)).toMatchObject({ est: 140, bw: 100, w: 120, added: 20 })
    expect(e1rmSeries({ workouts }, id, 'epley', { adjust: true })[0].y).toBe(148)
    expect(is1RMRecord({ workouts: [] }, id, workouts[0].entries[0], 'epley', 100).est).toBe(140)
  })
  it('does not use a different day, assisted exercise or negative added weight', () => {
    const workouts = [workout('2026-02-01', null, [lift(20, 5)]),
      workout('2026-02-02', 80, [lift(-5, 5)]), workout('2026-02-03', 80, [lift(10, 5)], '2C37EC5E')]
    expect(best1RM({ workouts, bodyweight: [{ d: '2026-01-31', w: 80 }] }, '729237D1')).toBeNull()
    expect(best1RM({ workouts }, '2C37EC5E')).toBeNull()
  })
})

it('counts exact completed rep records only, retaining the actual date and weight', () => {
  const points = [{ d: '2026-10-10', bw: 100, sets: [lift(30, 5), lift(40, 4), { ...lift(50, 5), done: false }] },
    { d: '2026-10-13', bw: 99, sets: [lift(28, 5), lift(0, 10)] }]
  const records = repRecords(points, true)
  expect(records.get(5)).toEqual({ d: '2026-10-10', bw: 100, w: 30 })
  expect([...records.keys()]).toEqual([5, 10])
  expect(repRecords(points, false).has(10)).toBe(false)
})

it('compares matched effort on a common scale, not unrelated sets', () => {
  const points = [{ d: '2026-01-02', bw: 87, sets: [{ ...lift(80, 5), rpe: 9 }, lift(80, 5, 2)] },
    { d: '2026-01-09', bw: 86, sets: [lift(80, 5, 2), lift(80, 5, 3), lift(80, 6, 4)] }]
  expect(easierWork(points, false)).toMatchObject({ n: 2, from: 1.5, to: 2.5 })
  expect(easierWork(points, true)).toBeNull()
  expect(easierWork([...points, points[1]], false)).toBeNull()
  expect(easierWork([...points, { sets: [lift(80, 5)] }], false)).toBeNull()
})

it('clamps calendar months and leap years', () => {
  expect(rangeStart('2026-03-31', 1)).toBe('2026-02-28')
  expect(rangeStart('2024-02-29', 12)).toBe('2023-02-28')
  expect(rangeStart('2026-03-31', 0)).toBe('')
})

it('separates Sunday and Monday, counts pairs once and excludes future sessions', () => {
  const pair = { left: lift(20, 8), right: lift(22, 8) }
  const session = (d, sets) => workout(d, null, sets, '79D0BB3A')
  const weeks = muscleWeeks([session('2026-01-04', [pair, pair]), session('2026-01-05', [pair]),
    session('2026-01-06', [pair]), session('2026-01-01', [{ ...pair, left: { done: false } }])], '2026-01-05')
  expect(weeks.map(w => w.d)).toEqual(['2026-01-05', '2025-12-29', '2025-12-22', '2025-12-15'])
  expect(weeks[0].load.chest).toBe(1)
  expect(weeks[1].load.chest).toBe(2)
})
