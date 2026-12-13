// Plan-share contract tests (Phase 2 guard).
// A shared plan is a self-contained file a friend imports into THEIR Hforge —
// it must carry only the routines, the week schedule, and the custom exercises
// those routines reference. Workouts and private settings never cross the share
// boundary.
import { describe, it, expect } from 'vitest'
import { sideEstimate, buildPlanBundle, parsePlan, mergePlan, createPlanUndo, planPrintHTML } from './plan-share.js'
import { EXDB } from './exercises.js'

const KNOWN_EXERCISE = EXDB[0].id

it('reapplies a Drive plan to the same routines and restores a deleted routine', () => {
  const bundle = parsePlan({ hforge_plan: 1, routines: [
    { id: 'm', name: 'Monday', ex: [{ id: KNOWN_EXERCISE, planNote: 'Pause' }] }
  ], week: { 1: 'm' } })
  const state = { routines: [{ id: 'other', name: 'Other' }], week: {} }
  const options = { schedule: true, driveFile: 'chosen' }
  mergePlan(state, bundle, options)
  const monday = state.week[1]
  state.routines[1].ex[0].planNote = 'Local change'
  mergePlan(state, bundle, options)
  expect(state.routines.map(r => r.id)).toEqual(['other', monday])
  expect(state.routines[1].ex[0].planNote).toBe('Pause')
  bundle.routines[0].ex[0].planNote = 'Updated file'
  mergePlan(state, bundle, options)
  expect(state.routines[1].ex[0].planNote).toBe('Updated file')
  state.routines.pop()
  mergePlan(state, bundle, options)
  expect(state.week[1]).toBe(state.routines[1].id)
})

const ROUTINES = [
  { id: 'r-push', name: 'Push', ex: [{ id: 'e-bench', sets: 3, reps: 8 }] },
  { id: 'r-pull', name: 'Pull', ex: [{ id: 'e-row', sets: 3, reps: 10 }] },
]
describe('buildPlanBundle — plan-share guard', () => {
  it('exports only the plan data needed by the recipient', () => {
    const S = {
      routines: ROUTINES,
      customEx: [],
      week: { 1: 'r-push', 3: 'r-pull' },
      workouts: [{ id: 'private-history' }],
      settings: { private: true },
    }
    const bundle = buildPlanBundle(S, 'my plan')
    expect(Object.keys(bundle).sort()).toEqual(['customEx', 'exported', 'name', 'hforge_plan', 'routines', 'week'].sort())
    expect(bundle).not.toHaveProperty('workouts')
    expect(bundle).not.toHaveProperty('settings')
  })

  it('still works when the sharing user has no block state at all', () => {
    const S = {
      routines: ROUTINES,
      customEx: [],
      week: { 1: 'r-push', 3: 'r-pull' },
    }
    const bundle = buildPlanBundle(S, 'plain plan')
    expect(bundle.routines.length).toBe(2)
    expect(bundle.week[1]).toBe('r-push')
  })

  it('exported bundle is round-trippable through parsePlan / mergePlan', () => {
    const S = {
      routines: ROUTINES,
      customEx: [],
      week: { 1: 'r-push', 3: 'r-pull' },
    }
    const bundle = buildPlanBundle(S, 'rt')
    const parsed = parsePlan(JSON.stringify(bundle))
    // parsePlan only returns the shareable fields.
    expect(parsed).toMatchObject({ routines: expect.any(Array), customEx: expect.any(Array), week: expect.any(Object) })
    const target = { routines: [], customEx: [], week: {} }
    const result = mergePlan(target, bundle)
    expect(target.routines.length).toBe(2)
    expect(result.routines).toBe(2)
  })

  it('normalizes legacy built-in IDs before plan validation and emits the Hevy ID', () => {
    const source = {
      routines: [{ id: 'legacy-routine', name: 'Legacy', ex: [{ id: '0025', sets: 3, reps: 8 }] }],
      customEx: [], week: {},
    }
    const bundle = buildPlanBundle(source, 'legacy')
    expect(bundle.routines[0].ex[0].id).toBe('79D0BB3A')

    const parsed = parsePlan({
      ...bundle,
      routines: [{ ...bundle.routines[0], ex: [{ ...bundle.routines[0].ex[0], id: '0025' }] }],
    })
    expect(parsed.routines[0].ex[0].id).toBe('79D0BB3A')

    const target = { routines: [], customEx: [], week: {} }
    mergePlan(target, parsed)
    expect(target.routines[0].ex[0].id).toBe('79D0BB3A')
  })
})

/* ---------- programmed-effort round-trip (Phase 2 — issue: programmed-rpe-rir) ----------
   A shared plan is a self-contained file a friend imports into THEIR Hforge. When the
   share-r's routine carries per-set metric-tagged effort targets (programmedEffort), the
   bundle must carry them so the friend's import keeps the same prescription. Legacy
   plans (no programmedEffort field) must remain valid — neither the export nor the
   import invents the field where it was absent. The null-slot cases below document
   Hforge's internal/legacy compatibility tolerance; canonical external payloads use
   one populated target object per prescribed set instead. */
describe('programmedEffort round-trip (Phase 2)', () => {
  it('exports programmedEffort on a routine exercise when it is present in the source state', () => {
    // The internal compatibility case has a slot mix (one target, one null), so the
    // export proves the array is carried through verbatim, null slots and all.
    const S = {
      routines: [{ id: 'r-push', name: 'Push', ex: [
        { id: 'e-bench', sets: 2, reps: 8, programmedEffort: [{ metric: 'rir', value: 2 }, null] }
      ] }],
      customEx: [],
      week: {},
    }
    const bundle = buildPlanBundle(S, 'with-targets')
    expect(bundle.routines[0].ex[0].programmedEffort).toEqual([{ metric: 'rir', value: 2 }, null])
  })

  it('preserves programmedEffort through mergePlan so the imported routine keeps the same prescription', () => {
    // Hand-built bundle: the field is on the ex and must survive the spread that
    // mergePlan performs when remapping the exercise id.
    const bundle = {
      hforge_plan: 1,
      name: 'with-targets',
      customEx: [],
      week: {},
      routines: [{ id: 'r-push', name: 'Push', ex: [
        { id: 'e-bench', sets: 2, reps: 8, programmedEffort: [{ metric: 'rir', value: 2 }, null] }
      ] }],
    }
    const target = { routines: [], customEx: [], week: {} }
    mergePlan(target, bundle)
    expect(target.routines[0].ex[0].programmedEffort).toEqual([{ metric: 'rir', value: 2 }, null])
  })

  it('round-trips a fully-valued programmedEffort (no nulls) so every set has a target', () => {
    // Triangulation: a different shape — every slot real, different metric (RPE).
    const S = {
      routines: [{ id: 'r-push', name: 'Push', ex: [
        { id: 'e-bench', sets: 3, reps: 8,
          programmedEffort: [{ metric: 'rpe', value: 8 }, { metric: 'rpe', value: 8.5 }, { metric: 'rpe', value: 9 }] }
      ] }],
      customEx: [],
      week: {},
    }
    const bundle = buildPlanBundle(S, 'all-targeted')
    expect(bundle.routines[0].ex[0].programmedEffort).toEqual([
      { metric: 'rpe', value: 8 }, { metric: 'rpe', value: 8.5 }, { metric: 'rpe', value: 9 },
    ])
    const target = { routines: [], customEx: [], week: {} }
    mergePlan(target, bundle)
    expect(target.routines[0].ex[0].programmedEffort).toEqual([
      { metric: 'rpe', value: 8 }, { metric: 'rpe', value: 8.5 }, { metric: 'rpe', value: 9 },
    ])
  })

  it('does not invent a programmedEffort field on a routine exercise that lacks it — legacy plans stay valid', () => {
    // buildPlanBundle strips nothing that wasn't there: the export omits the field
    // entirely so legacy plans keep their byte-for-byte shape on the wire.
    const S = {
      routines: [{ id: 'r-pull', name: 'Pull', ex: [
        { id: 'e-row', sets: 3, reps: 10 }
      ] }],
      customEx: [],
      week: {},
    }
    const bundle = buildPlanBundle(S, 'legacy')
    expect(bundle.routines[0].ex[0]).not.toHaveProperty('programmedEffort')

    // A hand-built legacy bundle imports cleanly: the import side never synthesises
    // the field, only copies what was already in the source.
    const legacyBundle = {
      hforge_plan: 1,
      name: 'legacy',
      customEx: [],
      week: {},
      routines: [{ id: 'r-pull', name: 'Pull', ex: [
        { id: 'e-row', sets: 3, reps: 10 }
      ] }],
    }
    const target = { routines: [], customEx: [], week: {} }
    const result = mergePlan(target, legacyBundle)
    expect(result.routines).toBe(1)
    expect(target.routines[0].ex[0]).not.toHaveProperty('programmedEffort')
  })
})

it('preserves independent hints and leaves unknown sides blank', () => {
  const pairs = [{ left: 0, right: 12.5 }, { left: 10, right: null }]
  const ex = { id: KNOWN_EXERCISE, side: true, sets: 2, reps: 12, estimatedWeightBySetAndSide: pairs }
  const state = { routines: [{ id: 'legs', name: 'Legs', ex: [ex] }], week: {}, customEx: [] }
  const target = { routines: [], week: {}, customEx: [] }
  mergePlan(target, parsePlan(JSON.stringify(buildPlanBundle(state))))
  const cfg = target.routines[0].ex[0]
  expect(cfg).toMatchObject(ex)
  expect(cfg).not.toHaveProperty('weight')
  cfg.estimatedWeightBySet = [5, 6]
  expect(sideEstimate(cfg, 0, 'left')).toBe(0)
  expect(sideEstimate(cfg, 0, 'right')).toBe(12.5)
  expect(sideEstimate(cfg, 1, 'right')).toBeNull()
  delete cfg.estimatedWeightBySetAndSide
  expect(sideEstimate(cfg, 1, 'right')).toBe(6)
  for (const invalid of [[pairs[0]], [null, pairs[1]], ...[{ left: 5 }, { left: -1, right: 2 },
    { left: '5', right: 2 }, { left: 1, right: 2, other: 3 }].map(p => [p, pairs[1]])]) {
    ex.estimatedWeightBySetAndSide = invalid
    expect(buildPlanBundle(state).routines[0].ex[0]).not.toHaveProperty('estimatedWeightBySetAndSide')
  }
  ex.estimatedWeightBySetAndSide = pairs
  ex.side = false
  expect(buildPlanBundle(state).routines[0].ex[0]).not.toHaveProperty('estimatedWeightBySetAndSide')
})

it('round trips optional load estimates without turning them into logged loads', () => {
  const exercise = { id: KNOWN_EXERCISE, sets: 2, reps: 6, estimatedWeightBySet: [105, 97.5] }
  const state = { routines: [{ id: 'legs', name: 'Legs', ex: [exercise] }], week: {}, customEx: [] }
  const target = { routines: [], week: {}, customEx: [] }
  mergePlan(target, parsePlan(JSON.stringify(buildPlanBundle(state))))
  expect(target.routines[0].ex[0]).toMatchObject(exercise)
  expect(target.routines[0].ex[0]).not.toHaveProperty('weight')
  for (const invalid of [[-1, 0], [1], ['10', 10]]) {
    exercise.estimatedWeightBySet = invalid
    expect(buildPlanBundle(state).routines[0].ex[0]).not.toHaveProperty('estimatedWeightBySet')
  }
})

describe('repsBySet round-trip', () => {
  const exact = [1, 4, 3, 3, 3]

  it('exports and imports exact reps without dropping the optional field', () => {
    const source = {
      routines: [{ id: 'r-push', name: 'Push', ex: [{ id: KNOWN_EXERCISE, sets: 5, reps: 3, repsBySet: exact }] }],
      customEx: [], week: {},
    }
    const parsed = parsePlan(JSON.stringify(buildPlanBundle(source, 'exact')))
    const target = { routines: [], customEx: [], week: {} }
    mergePlan(target, parsed)
    expect(parsed.routines[0].ex[0].repsBySet).toEqual(exact)
    expect(target.routines[0].ex[0].repsBySet).toEqual(exact)
  })

  it('keeps exact reps visible in the printable plan', () => {
    const html = planPrintHTML({
      unit: 'kg', week: {}, routines: [{ name: 'Push', ex: [{ id: KNOWN_EXERCISE, sets: 5, reps: 3, repsBySet: exact }] }],
    }, '')
    expect(html).toContain('5 × 1/4/3/3/3')
  })

  it('omits a redundant array that only repeats generic reps', () => {
    const bundle = buildPlanBundle({
      routines: [{ id: 'r', name: 'Push', ex: [{ id: KNOWN_EXERCISE, sets: 3, reps: 3, repsBySet: [3, 3, 3] }] }],
      customEx: [], week: {},
    }, 'generic')
    expect(bundle.routines[0].ex[0]).not.toHaveProperty('repsBySet')
  })
})

describe('per-side plan compatibility', () => {
  it('preserves the side marker while sharing legacy-shaped plans unchanged', () => {
    const bundle = buildPlanBundle({ routines: [{ id: 'r', name: 'Legs', ex: [{ id: 'e-bench', sets: 3, reps: 16, side: true }] }], customEx: [], week: {} }, 'side')
    expect(bundle.routines[0].ex[0]).toMatchObject({ id: 'e-bench', reps: 16, side: true })
    const legacy = buildPlanBundle({ routines: [{ id: 'r', name: 'Legs', ex: [{ id: 'e-bench', sets: 3, reps: 10 }] }], customEx: [], week: {} }, 'legacy')
    expect(legacy.routines[0].ex[0]).not.toHaveProperty('side')
  })
})

describe('weekly schedule import confirmation', () => {
  const weeklyBundle = {
    hforge_plan: 1,
    name: 'weekly',
    week: { '0': 'incoming' },
    routines: [{ id: 'incoming', name: 'Incoming', ex: [{ id: KNOWN_EXERCISE, sets: 1, reps: 5, weight: 0 }] }],
    customEx: [],
  }

  it('imports routines and applies root week only when the import confirmation enables schedule', () => {
    const declined = { routines: [], customEx: [], week: { '2': 'existing' } }
    const declinedResult = mergePlan(declined, weeklyBundle, { schedule: false })
    expect(declinedResult.routines).toBe(1)
    expect(declined.routines).toHaveLength(1)
    expect(declined.routines[0].id).not.toBe('incoming')
    expect(declined.week).toEqual({ '2': 'existing' })

    const accepted = { routines: [], customEx: [], week: { '2': 'existing' } }
    const acceptedResult = mergePlan(accepted, weeklyBundle, { schedule: true })
    expect(acceptedResult.routines).toBe(1)
    expect(accepted.routines).toHaveLength(1)
    const localRoutineId = accepted.routines[0].id
    expect(localRoutineId).not.toBe('incoming')
    expect(Object.keys(accepted.week)).toEqual(['0'])
    expect(accepted.week['0']).toBe(localRoutineId)
  })

  it('reports no schedule assignment condition for omitted or empty root week', () => {
    const emptyWeek = parsePlan({ ...weeklyBundle, week: {} })
    const omittedWeekInput = { ...weeklyBundle }
    delete omittedWeekInput.week
    const omittedWeek = parsePlan(omittedWeekInput)

    expect(parsePlan(weeklyBundle).scheduledDays).toBe(1)
    expect(emptyWeek.scheduledDays).toBe(0)
    expect(omittedWeek.scheduledDays).toBe(0)
  })

  it('counts and applies only weekday assignments to routines in the file', () => {
    const invalidSchedule = { ...weeklyBundle, week: { 1: 'missing', 7: 'incoming' } }
    const target = { routines: [], week: { 2: 'existing' }, customEx: [] }

    expect(parsePlan(invalidSchedule).scheduledDays).toBe(0)
    mergePlan(target, invalidSchedule, { schedule: true })
    expect(target.week).toEqual({ 2: 'existing' })
  })

  it('replaces every selected routine with a single import and keeps logged and active workouts', () => {
    const workouts = [{ id: 'logged', routineId: 'r-push', entries: [{ id: KNOWN_EXERCISE }] }]
    const active = { id: 'active', routineId: 'r-push', entries: [{ id: KNOWN_EXERCISE }] }
    const target = {
      routines: [...ROUTINES], week: { 1: 'r-push', 3: 'r-pull' },
      dayPlan: { '2026-01-01': 'r-push', '2026-01-02': 'r-pull', '2026-01-03': 'rest' },
      workouts, active, customEx: [],
    }

    mergePlan(target, parsePlan(weeklyBundle), { schedule: true, replaceRoutineIds: ['r-push', 'r-pull'] })

    expect(target.routines.map(r => r.name)).toEqual(['Incoming'])
    expect(target.week).toEqual({ 0: target.routines[0].id })
    expect(target.dayPlan).toEqual({ '2026-01-03': 'rest' })
    expect(target.workouts).toBe(workouts)
    expect(target.active).toBe(active)
  })

  it('keeps saved routines by default and clears references to removed routines without a new schedule', () => {
    const [old, kept] = ROUTINES
    const target = { routines: [old, kept], week: { 1: old.id, 2: kept.id }, customEx: [] }
    const bundle = parsePlan({ ...weeklyBundle, week: {} })

    mergePlan(target, bundle)
    expect(target.routines.map(r => r.name)).toEqual([old.name, kept.name, 'Incoming'])
    expect(target.week).toEqual({ 1: old.id, 2: kept.id })

    mergePlan(target, bundle, { replaceRoutineIds: [old.id, target.routines.at(-1).id] })
    expect(target.routines.map(r => r.name)).toEqual([kept.name, 'Incoming'])
    expect(target.week).toEqual({ 2: kept.id })
  })

  it('leaves the existing plan intact if replacement has no recognized exercises', () => {
    const invalidPlan = parsePlan({ ...weeklyBundle, routines: [{ id: 'incoming', ex: [{ id: 'unknown' }] }] })
    const target = { routines: [...ROUTINES], week: { 1: 'r-push' }, customEx: [] }
    const original = structuredClone(target)

    expect(() => mergePlan(target, invalidPlan, { schedule: true, replaceRoutineIds: ['r-push'] })).toThrow()
    expect(target).toEqual(original)
  })

  it('undoes a replacement and restores both schedule maps while keeping newer history and session data', () => {
    const target = {
      routines: [...ROUTINES], week: { 1: 'r-push' }, dayPlan: { '2026-07-21': 'r-pull' },
      workouts: [], active: null, customEx: [],
    }
    const previous = structuredClone(target)
    mergePlan(target, parsePlan(weeklyBundle), { schedule: true, replaceRoutineIds: ['r-push', 'r-pull'] })
    const undo = createPlanUndo(previous, target)
    const importedRoutineId = target.routines[0].id
    target.workouts.push({ id: 'logged-after-import', routineId: importedRoutineId })
    target.active = { id: 'ongoing', routineId: importedRoutineId }

    const plan = undo(target)
    expect(plan).not.toBeNull()
    Object.assign(target, plan)

    expect(target).toMatchObject({ routines: previous.routines, week: previous.week, dayPlan: previous.dayPlan })
    expect(target.workouts).toEqual([{ id: 'logged-after-import', routineId: importedRoutineId }])
    expect(target.active).toEqual({ id: 'ongoing', routineId: importedRoutineId })
  })

  it('refuses to undo over a newer schedule edit', () => {
    const target = { routines: [...ROUTINES], week: { 1: 'r-push' }, dayPlan: {}, customEx: [] }
    const previous = structuredClone(target)
    mergePlan(target, parsePlan(weeklyBundle), { schedule: true, replaceRoutineIds: ['r-push', 'r-pull'] })
    const undo = createPlanUndo(previous, target)
    target.dayPlan['2026-07-21'] = 'rest'
    const edited = structuredClone(target)

    expect(undo(target)).toBeNull()
    expect(target).toEqual(edited)
  })
})

describe('coach note round-trip', () => {
  it('exports a normalized planNote but never exports a session note', () => {
    const bundle = buildPlanBundle({
      routines: [{ id: 'r', name: 'Push', ex: [{ id: 'e-bench', sets: 3, reps: 8, planNote: '  Keep the elbows tucked  ', note: 'session-only' }] }],
      customEx: [], week: {},
    }, 'notes')
    expect(bundle.routines[0].ex[0]).toMatchObject({ planNote: 'Keep the elbows tucked' })
    expect(bundle.routines[0].ex[0]).not.toHaveProperty('note')
  })

  it('normalizes imported plan notes and discards an imported session note', () => {
    const parsed = parsePlan({
      hforge_plan: 1, name: 'notes', customEx: [], week: {}, routines: [{ id: 'r', name: 'Push', ex: [
        { id: KNOWN_EXERCISE, sets: 1, reps: 8, planNote: '  Use a lighter load  ', note: 'do not import this' },
      ] }],
    })
    expect(parsed.routines[0].ex[0]).toMatchObject({ planNote: 'Use a lighter load' })
    expect(parsed.routines[0].ex[0]).not.toHaveProperty('note')
  })

  it('retains planNote through mergePlan and omits empty notes', () => {
    const bundle = {
      hforge_plan: 1, name: 'notes', customEx: [], week: {}, routines: [{ id: 'r', name: 'Push', ex: [
        { id: 'e-bench', sets: 1, reps: 8, planNote: '  Use a pause  ' },
        { id: 'e-row', sets: 1, reps: 10, planNote: '   ' },
      ] }],
    }
    const target = { routines: [], customEx: [], week: {} }
    mergePlan(target, bundle)
    expect(target.routines[0].ex[0].planNote).toBe('Use a pause')
    expect(target.routines[0].ex[1]).not.toHaveProperty('planNote')
  })

  it('round-trips planNote from export through parse into a new routine', () => {
    const source = {
      routines: [{ id: 'r', name: 'Push', ex: [{ id: KNOWN_EXERCISE, sets: 2, reps: 8, planNote: '  Pause at the bottom  ' }] }],
      customEx: [], week: {},
    }
    const parsed = parsePlan(JSON.stringify(buildPlanBundle(source, 'round-trip')))
    const target = { routines: [], customEx: [], week: {} }
    mergePlan(target, parsed)
    expect(target.routines[0].ex[0].planNote).toBe('Pause at the bottom')
  })
})
