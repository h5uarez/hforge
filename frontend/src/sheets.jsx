import { useEffect, useId, useRef, useState } from 'react'
import { useStore } from './store/useStore.js'
import { useDrive } from './components/DriveProvider.jsx'
import { workoutWeek } from './lib/drive-exchange.js'
import { useUI } from './store/useUI.js'
import { EXDB, EXIDX, BODYPARTS, isCardio, isBodyweightEq, allExercises, equipmentOf, exerciseName, sentenceCaseExerciseName, exOr } from './lib/exercises.js'
import { fmtDate, fmtNum, fmtVol, fmtDur, durPart, todayISO, uid, exCount, DAYN, MONTHS_LONG } from './lib/format.js'
import { lastEntryFor, bestWeightFor, buildSets, effectiveRoutineId, workoutVolume, setsDone, setsDoneActive, lastBW, supersetUnits, unitOf, setLabel, defaultConfig, cleanupSg, modeOf, effortOf, isBw, isPerSide, sideReps, projectSideSet, weightOfSet, setIsDone, topWeightInitialValue, currentSessionHeaviestWeight, EFFORT, stepEffort, capEffort, validateProgrammedTargets, normalizeTargets, normalizeRepsBySet, hasRepsBySet, parseTimedSeconds, timedSecondsInput, NOTE_MAX, normalizeExerciseNote, normalizeNote, copyHistoryEntry, keepHistoryEntry } from './lib/history.js'
import { beep, vibrate } from './lib/sound.js'
import { t, instrFor, getLang, dateLocale, INSTR_LANGS } from './lib/i18n.js'
import { nav } from './lib/nav.js'
import { starterRoutines } from './lib/starter.js'
import Media, { Thumb, prefetchWorkoutMedia } from './components/Media.jsx'
import Stepper from './components/Stepper.jsx'
import Icon from './components/Icon.jsx'
import { Button, Slider, Switch, Segmented, SelectRow, Row, TextField, NumberField, TextArea, SearchField } from './components/ui.jsx'
import { glyphOf, GLYPH_GROUPS, DEFAULT_GLYPH } from './lib/glyphs.js'
import BodyMap from './components/BodyMap.jsx'
import { loadOfWorkouts } from './lib/muscles.js'
import { buildPlanBundle, parsePlan, canReplaceRoutines, mergePlan, createPlanUndo, printPlan } from './lib/plan-share.js'
import { estimate1RM, best1RM, is1RMRecord, REP_CAP } from './lib/onerm.js'
import { nextPrescription, applyPrescription, policyFor, defaultIncrement, POLICIES_FOR, POLICY_NAME, POLICY_DESC, MAX_BW_SETS } from './lib/progression.js'
import { weightBounds, topWeightBounds, clampWeight, clampTopWeight, adjustWeight, adjustTopWeight, clampConfiguredWeight, weightControlSteps, savedWeight, savedTopWeight, fmtWeight as formatWeight } from './lib/weight-controls.js'
import { MOBILE } from './lib/mobile.js'
import { newSessionSid, moveSessionUnit, remapCur } from './lib/session.js'
import { touchActiveRecord } from './lib/inactivity.js'
import { formatWorkoutDateTime, parseWorkoutDateTime, localDateKey, validateWorkoutTimestamps } from './lib/workout-time.js'
import { backupFilename, createWorkoutBackup, deliverExport, serializeBackup } from './lib/export.js'
import VariantFields, { initialVariantSelection, conditionFromSelection } from './components/VariantFields.jsx'
import { createOrReuseVariant } from './lib/exercise-variants.js'
import { visualExercises, visualUsage } from './lib/visual-exercises.js'

const S = () => useStore.getState().S
const update = (...a) => useStore.getState().update(...a)
const ui = () => useUI.getState()
const toast = m => ui().toast(m)
const snd = () => S().sound

/* Run the caller's save mutation, then close the picker that opened it.
   Closes only the injected closer — never anything else on the stack — and only
   after `commit` returns cleanly, so a thrown save leaves the picker available
   for another attempt. The helper is pure and synchronous because both current
   insertions are synchronous Zustand mutations. */
export function commitPickerSelection(commit, closePicker) {
  commit()
  closePicker()
}
// Keep the editor-level predicate as a named boundary while the parser owns the exact rules.
export const validTimedSeconds = raw => parseTimedSeconds(raw) !== null
export const clampTimedSeconds = value => Math.max(1, Math.round(Number(value) || 0))
export const validExerciseNote = raw => {
  const note = normalizeExerciseNote(raw)
  return note === undefined || note.length <= NOTE_MAX
}

// Short routine label for toasts: a starter-plan name like "B11 W1 — Día 2 — DL +
// Espalda" reads as its last "—" segment ("DL + Espalda"), capped so a planned-day
// toast stays on one line. The full name still shows in the sheet list rows.
export function shortRoutineName(name, max = 26) {
  const raw = String(name ?? '').trim()
  if (!raw) return raw
  const parts = raw.split('—').map(p => p.trim()).filter(Boolean)
  const short = parts.length > 1 ? parts[parts.length - 1] : raw
  if (short.length <= max) return short
  return short.slice(0, max - 1).trimEnd() + '…'
}

// An active entry is a session snapshot, not a routine entry. Keep its construction in one
// pure helper so starting a workout, adding an exercise, and editing an exercise all use the
// same prescription + set generation path.
export function buildWorkoutEntry(S, cfg, routine, previous) {
  const id = previous?.id ?? cfg.id
  const full = { ...cfg, id }
  const base = previous ? { ...previous } : { id, sg: cfg.sg, sid: newSessionSid() }
  const plan = nextPrescription(S, full, routine)
  const target = { ...cfg }
  delete target.note
  const planNote = normalizeNote(target.planNote)
  if (planNote === undefined) delete target.planNote
  else target.planNote = planNote
  return { ...base, id, target, plan, sets: applyPrescription(buildSets(S, full), plan, full) }
}

// Routine configs can contain arrays of per-set prescriptions. Clone recursively before changing
// superset metadata so an active-session snapshot never shares mutable config data with its source.
const cloneRoutineValue = value => {
  if (Array.isArray(value)) return value.map(cloneRoutineValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneRoutineValue(item)]))
  }
  return value
}

// Build a complete source-routine snapshot for the active workout. This is deliberately pure with
// respect to the source routine: every exercise config and every active entry is newly allocated.
export function buildImportedWorkoutEntries(S, routine, existingEntries = []) {
  if (!routine || !Array.isArray(routine.ex)) return []
  const usedSupersetIds = new Set((existingEntries || []).map(entry => entry?.sg).filter(Boolean))
  const sourceSupersets = new Map()
  const freshSupersetId = () => {
    let id
    do { id = 'sg-import-' + uid() } while (usedSupersetIds.has(id))
    usedSupersetIds.add(id)
    return id
  }
  return routine.ex.map(sourceCfg => {
    const cfg = cloneRoutineValue(sourceCfg)
    if (sourceCfg?.sg) {
      if (!sourceSupersets.has(sourceCfg.sg)) sourceSupersets.set(sourceCfg.sg, freshSupersetId())
      cfg.sg = sourceSupersets.get(sourceCfg.sg)
    }
    return buildWorkoutEntry(S, cfg, routine)
  })
}

const cloneWorkoutSet = set => {
  if (!set || typeof set !== 'object') return set
  const out = { ...set }
  for (const key of ['left', 'right', 'plannedEffort']) {
    if (set[key] && typeof set[key] === 'object') out[key] = { ...set[key] }
  }
  return out
}

export const ACTIVE_ENTRY_EDIT_REJECTED = 'Finish or undo completed sets before changing the exercise mode, sides, or set count.'

// Rebuild only the unfinished portion of an active entry. A mode/side change or a shorter
// entry could make completed data impossible to place back at its original index, so those
// edits are rejected once any set is complete. The returned entry is always fresh; neither the
// active entry passed in nor the routine/config objects are mutated.
export function rebuildActiveEntry(S, entry, cfg, routine) {
  const oldSets = Array.isArray(entry?.sets) ? entry.sets : []
  const oldCfg = { ...(entry?.target || {}), id: entry?.id }
  const nextCfg = { ...(cfg || {}), id: entry?.id }
  const setCount = Math.max(1, Math.round(nextCfg.sets) || 1)
  const completedIndexes = oldSets.reduce((indexes, set, index) => {
    if (setIsDone(set)) indexes.push(index)
    return indexes
  }, [])
  const incompatible = completedIndexes.length > 0 && (
    modeOf(oldCfg) !== modeOf(nextCfg) ||
    isPerSide(oldCfg) !== isPerSide(nextCfg) ||
    setCount < completedIndexes[completedIndexes.length - 1] + 1
  )
  if (incompatible) return { ok: false, reason: ACTIVE_ENTRY_EDIT_REJECTED }

  const rebuilt = buildWorkoutEntry(S, cfg, routine, entry)
  const completed = new Set(completedIndexes)
  rebuilt.sets = rebuilt.sets.map((set, index) => completed.has(index) ? cloneWorkoutSet(oldSets[index]) : set)
  return { ok: true, entry: rebuilt }
}

/* ============================ custom confirm dialog ============================ */
// The single reusable confirm component. Every destructive or branching question in the app
// goes through confirmSheet below with these props:
//   title, message, confirmText, cancelText, danger, onConfirm.
// The title carries symmetric side padding so the absolute .modal-close X (36px at top-right
// of the .center dialog) never overlaps it, and the wrapper carries top padding so the first
// line never sits under the button. The dialog width is unchanged.
export function ConfirmDialog({ title, message, confirmText, cancelText, danger, onConfirm, close }) {
  return <div style={{ textAlign: 'center', padding: '12px 4px 4px' }}>
    {title && <h3 style={{ marginBottom: 8, paddingLeft: 32, paddingRight: 32, overflowWrap: 'anywhere' }}>{title}</h3>}
    <div className="muted" style={{ marginBottom: 18, lineHeight: 1.5 }}>{message}</div>
    <button className={'btn ' + (danger ? 'danger' : 'primary')} onClick={() => { close(); onConfirm && onConfirm() }}>{confirmText || t('Confirm')}</button>
    <Button variant="ghost" className="dim" style={{ marginTop: 8 }} onClick={close}>{cancelText || t('Cancel')}</Button>
  </div>
}
// Themed replacement for window.confirm — callback-based (no blocking).
export function confirmSheet(opts) {
  ui().openSheet(close => <ConfirmDialog {...opts} close={close} />, { kind: 'center' })
}

/* ============================ starter plan ============================ */
export function loadStarterPlan() {
  const [push, pull, legs] = starterRoutines()
  update(st => {
    st.routines.push(push, pull, legs)
    st.week[1] = push.id; st.week[3] = pull.id; st.week[5] = legs.id
  })
  toast(t('Starter plan loaded — Mon Push · Wed Pull · Fri Legs'))
}

/* ============================ weight picker (ordinary controls + exceptional TopWeight) ============================ */
export { weightBounds, topWeightBounds, clampWeight, clampTopWeight, adjustWeight, adjustTopWeight, clampConfiguredWeight, weightControlSteps, savedWeight, savedTopWeight }
export const fmtWeight = (value, allowDecimals = false) => formatWeight(value, allowDecimals, dateLocale())
function WeightInput({ value, setValue, unit, allowDecimals = false, bodyweight = false, topWeight = false }) {
  const bounds = topWeight ? topWeightBounds(unit) : weightBounds(unit)
  const normalize = topWeight ? clampTopWeight : clampWeight
  const adjust = topWeight ? adjustTopWeight : adjustWeight
  const { min, max, step } = bounds
  const { primary, chips } = weightControlSteps(allowDecimals, bodyweight)
  const sv = normalize(value, unit, allowDecimals)
  const onSlide = v => setValue(normalize(v, unit, allowDecimals))
  const onAdjust = delta => setValue(adjust(sv, delta, unit, allowDecimals))
  const quickAmount = fmtWeight(primary, allowDecimals)
  return <>
    <div className="bwstep">
      <button className="bw-pm" onClick={() => onAdjust(-primary)} aria-label={bodyweight ? t('Decrease {0}', quickAmount + ' ' + unit) : t('Decrease')}>
        {bodyweight ? '−' + quickAmount : <Icon name="minus" />}
      </button>
      <div className={'bw-read' + (allowDecimals ? ' editable' : '')}>
        {allowDecimals
          ? <NumberField value={sv} displayValue={fmtWeight(sv, true)} decimal={true}
              size={Math.max(2, String(fmtWeight(sv, true)).length)}
              aria-label={t('Confirm the weight you worked with — your highest becomes the default next time.')}
              className="bw-read-input" onChange={v => setValue(normalize(v, unit, true))} />
          : fmtWeight(sv)}
        <span className="u">{unit}</span>
      </div>
      <button className="bw-pm" onClick={() => onAdjust(primary)} aria-label={bodyweight ? t('Increase {0}', quickAmount + ' ' + unit) : t('Increase')}>
        {bodyweight ? '+' + quickAmount : <Icon name="plus" />}
      </button>
    </div>
    {chips.length > 0 && <div className="chips" style={{ justifyContent: 'center', margin: '8px 0' }}>
      {chips.map(delta => <button key={delta} className="chip" onClick={() => onAdjust(delta)} aria-label={t(delta < 0 ? 'Decrease {0}' : 'Increase {0}', fmtWeight(Math.abs(delta), allowDecimals) + ' ' + unit)}>{delta < 0 ? '−' : '+'}{fmtWeight(Math.abs(delta), allowDecimals)}</button>)}
    </div>}
      <Slider value={sv} min={min} max={max} step={step} onChange={onSlide} />
  </>
}

/* ============================ body weight ============================ */
function BwSheet({ required, onDone, close }) {
  const st = useStore(s => s.S)
  const unit = st.unit
  const bw = lastBW(st)
  const [v, setV] = useState(bw ? bw.w : 70)
  const save = () => {
    const n = savedWeight(v, unit, true)
    if (n === null) { toast(t('Enter a valid weight')); return }
    update(s => {
      const iso = todayISO()
      const ex = s.bodyweight.find(b => b.d === iso)
      if (ex) { ex.w = n; ex.t = Date.now() } else s.bodyweight.push({ d: iso, w: n, t: Date.now() })
      s.bodyweight.sort((a, b) => (a.d < b.d ? -1 : 1))
    })
    close()
    if (onDone) onDone(n); else toast(t('Weight saved'))
  }
  const recent = [...st.bodyweight].reverse().slice(0, 3)
  const delEntry = d => update(s => { s.bodyweight = s.bodyweight.filter(b => b.d !== d) })
  return <>
    <h3>{required ? t('Quick check-in') : t('Log body weight')}</h3>
    <div className="muted small">{required ? t('Slide or tap to set your weight — tracked before every workout so your curve stays honest.') : t('Today') + ', ' + fmtDate(todayISO(), true)}</div>
    <WeightInput value={v} setValue={setV} unit={unit} allowDecimals bodyweight />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{required ? t('Save & start workout') : t('Save')}</Button>
    {required && <>
      <div style={{ height: 8 }} /><Button variant="ghost" className="dim" onClick={() => { close(); onDone && onDone(null) }}>{t('Start without weighing in')}</Button>
      <div style={{ height: 2 }} /><Button variant="ghost" className="dim" icon="reset" onClick={() => { close(); nav('/workout') }}>{t('Choose a different workout')}</Button>
    </>}
    {!required && recent.length > 0 && <>
      <h4 className="sec">{t('Recent weigh-ins')}</h4>
      <div className="list" style={{ gap: 0 }}>
        {recent.map(b => <div key={b.d} className="row between" style={{ padding: '9px 2px', borderBottom: '1px solid var(--sep)' }}>
          <span className="small muted">{fmtDate(b.d, true)}</span>
          <span className="row" style={{ gap: 12 }}><b>{fmtNum(b.w)} {unit}</b>
            <button className="iconbtn" style={{ width: 44, height: 44, borderRadius: 10, fontSize: 15, color: 'var(--red)' }} onClick={() => delEntry(b.d)} aria-label={t('delete')}><Icon name="trash" /></button></span>
        </div>)}
      </div>
    </>}
  </>
}
export function bwSheet(opts = {}) {
  const h = ui().openSheet(close => <BwSheet {...opts} close={close} />, { locked: !!opts.required })
  return h
}

/* ============================ target weight ============================ */
export function bwDeltaColor(delta, currentW) {
  if (!delta) return 'var(--label-2)'
  if (!S().targetW) return 'var(--label)'
  const up = S().targetW > currentW
  return (delta > 0) === up ? 'var(--acc)' : 'var(--red)'
}
function GoalSheet({ close }) {
  const st = S()
  const bw = lastBW(st)
  const [v, setV] = useState(st.targetW || (bw ? bw.w : 70))
  return <>
    <h3>{t('Target weight')}</h3>
    <div className="muted small">{t('Your goal is drawn as a line through the weight charts, and gains/losses are colored by whether they move toward it.')}</div>
    <WeightInput value={v} setValue={setV} unit={st.unit} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={() => {
      const n = savedWeight(v, st.unit)
      if (n === null) { toast(t('Enter a valid weight')); return }
      update(s => { s.targetW = n }); close()
      const b = lastBW(S()); toast(t('Goal set: {0}', fmtNum(n) + ' ' + st.unit) + (b ? ' (' + t('{0} to go', fmtNum(Math.abs(n - b.w))) + ')' : ''))
    }}>{t('Save goal')}</Button>
    {st.targetW && <><div style={{ height: 8 }} /><Button variant="danger" onClick={() => { update(s => { s.targetW = null }); close(); toast(t('Goal removed')) }}>{t('Remove goal')}</Button></>}
  </>
}
export const goalSheet = () => ui().openSheet(close => <GoalSheet close={close} />)

/* ============================ exercise detail ============================ */
// Estimated 1RM for one exercise (issue #18): what the log already implies, plus a calculator
// for a set you have not done — so the number is reachable before there is any history.
function OneRM({ ex }) {
  const st = useStore(s => s.S)
  const best = best1RM(st, ex.id)
  const [w, setW] = useState(best ? best.w : (st.exWeights[ex.id] || {}).w || 20)
  const [r, setR] = useState(best ? best.r : 5)
  const est = estimate1RM(w, r)
  return <>
    <h4 className="sec">{t('Estimated 1RM')}</h4>
    {best && <div className="small" style={{ marginBottom: 8 }}>
      {t('From your log:')} <b className="accent">{fmtNum(best.est)} {st.unit}</b>
      <span className="dim"> · {t('{0} × {1} on {2}', fmtNum(best.w) + ' ' + st.unit, best.r, fmtDate(best.d, true))}</span>
    </div>}
    <div className="row cfgrow" style={{ marginBottom: 10 }}>
      <Stepper label={t('Weight ({0})', st.unit)} value={w} step={2.5} onChange={setW} />
      <Stepper label={t('Reps')} value={r} step={1} decimal={false} onChange={setR} />
    </div>
    <div className="row between" style={{ marginBottom: 4 }}>
      <span className="muted small">{t('Estimate')}</span>
      <b className="accent" style={{ fontSize: 20 }}>{est === null ? '—' : fmtNum(est) + ' ' + st.unit}</b>
    </div>
    <div className="small dim">{est === null
      ? t('Enter a weight and 1–{0} reps — beyond that an estimate is guesswork.', REP_CAP)
      : t('Epley formula — a calculation from one set, not a tested max.')}</div>
  </>
}

function ExerciseDetail({ ex, close, hideAddToPlan }) {
  const st = useStore(s => s.S)
  const last = lastEntryFor(st, ex.id)
  const best = bestWeightFor(st, ex.id)
  return <>
    <h3>{sentenceCaseExerciseName(ex)}</h3>
    <Media ex={ex} />
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '10px 0' }}>
      <span className="tag acc">{t(ex.bp)}</span>
      {ex.tg && <span className="tag"><Icon name="target" />{t(ex.tg)}</span>}
      <span className="tag"><Icon name="dumbbell" />{t(ex.eq)}</span>
      {(ex.sm || []).slice(0, 3).map((s, i) => <span key={i} className="tag">{t(s)}</span>)}
    </div>
    {ex.desc && <div className="exnote">{ex.desc}</div>}
    {best > 0 && <div className="exercise-summary small">
      <div className="exercise-summary-best">
        <Icon name="trophy" style={{ fontSize: 14, color: 'var(--yellow)' }} />
        <span className="exercise-summary-label">{t('Best:')}</span>
        <b className="accent exercise-summary-value">{fmtNum(best)} {st.unit}</b>
      </div>
      {last && <div className="exercise-summary-last">
        <span className="exercise-summary-last-marker" aria-hidden="true">·</span>
        <span className="exercise-summary-last-copy"><span className="exercise-summary-last-label">{t('last')} {fmtDate(last.d)}:</span>{' '}
          <span className="exercise-summary-sets" role="list" aria-label={t('Sets')}>
            {last.sets.map((s, i) => {
              const label = setLabel(ex.id, s, last.target)
              return <span key={i} className="exercise-summary-set" role="listitem" aria-label={t('Set {0}', i + 1) + ': ' + label}>{label}</span>
            })}
          </span>
        </span>
      </div>}
    </div>}
    {/* The exercise is already in the plan when the detail opens from the active
        workout menu, so the add button is hidden there and kept everywhere else. */}
    {!hideAddToPlan && <Button variant="primary" icon="plus" style={{ margin: '10px 0 4px' }} onClick={() => addToRoutineSheet(ex)}>{t('Add to my plan')}</Button>}
    {ex.custom && <div className="row" style={{ gap: 8, marginTop: 8 }}>
      <Button icon="pencil" style={{ flex: 1 }} onClick={() => { close(); customExSheet(ex) }}>{t('Edit')}</Button>
      <Button variant="danger" icon="trash" style={{ flex: 1 }} onClick={() => deleteCustomEx(ex, close)}>{t('Delete')}</Button>
    </div>}
    {!isCardio(ex) && <OneRM ex={ex} />}
    {instrFor(ex).length > 0 &&<><h4 className="sec">{t('How to')}{!INSTR_LANGS.includes(getLang()) && <span className="dim" style={{ textTransform: 'none', letterSpacing: 0 }}> · {t('instructions in English')}</span>}</h4><ol className="steps-list">{instrFor(ex).map((s, i) => <li key={i}>{s}</li>)}</ol></>}
  </>
}
export const exerciseDetailSheet = (ex, { hideAddToPlan } = {}) => ui().openSheet(close => <ExerciseDetail ex={ex} close={close} hideAddToPlan={hideAddToPlan} />)

/* ============================ exercise options menu ============================ */
// Per-unit overflow menu for the active workout. Single-exercise units show the
// canonical edit/info rows; a superset unit repeats the per-exercise rows (edit,
// info and delete) around the shared reorder row. Every row closes this menu before
// opening the next sheet, so sheets never stack on top of each other.
function ExerciseMenu({ unitIndex, unitTotal, members, onEdit, onRemove, close }) {
  const single = members.length === 1
  const title = single
    ? sentenceCaseExerciseName(exOr(members[0].id))
    : t('Superset {0} / {1}', unitIndex + 1, unitTotal)
  const openEdit = entryIdx => { close(); onEdit(entryIdx) }
  const openInfo = id => { close(); exerciseDetailSheet(exOr(id), { hideAddToPlan: true }) }
  const openReorder = () => { close(); reorderExercisesSheet() }
  const askRemove = entryIdx => { close(); onRemove(entryIdx) }
  return <>
    <h3>{title}</h3>
    <div className="list">
      {members.map(m => <button key={'edit-' + m.sid} type="button" className="item" onClick={() => openEdit(m.entryIdx)}>
        <span className="lrow-i"><Icon name="pencil" /></span>
        <div className="grow">
          <div className="tt">{single ? t('Edit exercise') : sentenceCaseExerciseName(exOr(m.id))}</div>
          {!single && <div className="ss">{t('Edit exercise')}</div>}
        </div>
        <Icon name="chevronRight" className="chev" aria-hidden="true" />
      </button>)}
      {members.map(m => <button key={'info-' + m.sid} type="button" className="item" onClick={() => openInfo(m.id)}>
        <span className="lrow-i"><Icon name="info" /></span>
        <div className="grow">
          <div className="tt">{single ? t('Exercise information') : sentenceCaseExerciseName(exOr(m.id))}</div>
          {!single && <div className="ss">{t('Exercise information')}</div>}
        </div>
        <Icon name="chevronRight" className="chev" aria-hidden="true" />
      </button>)}
      <button type="button" className="item" onClick={openReorder}>
        <span className="lrow-i"><Icon name="list" /></span>
        <div className="grow"><div className="tt">{t('Reorder exercises')}</div></div>
        <Icon name="chevronRight" className="chev" aria-hidden="true" />
      </button>
      {members.map(m => <button key={'del-' + m.sid} type="button" className="item danger" onClick={() => askRemove(m.entryIdx)}>
        <span className="lrow-i"><Icon name="trash" /></span>
        <div className="grow">
          <div className="tt">{single ? t('Delete exercise') : sentenceCaseExerciseName(exOr(m.id))}</div>
          {!single && <div className="ss">{t('Delete exercise')}</div>}
        </div>
      </button>)}
    </div>
  </>
}
export const exerciseMenuSheet = opts => ui().openSheet(close => <ExerciseMenu {...opts} close={close} />)

/* ============================ reorder exercises ============================ */
// Commit one unit move to the active-session snapshot — the same commit the old
// card chevrons ran (block reorder via moveSessionUnit, cur remapped by sid,
// local-only persist). Exported so the reorder contract is testable.
export function commitUnitMove(fromUnit, toUnit) {
  const st = useStore.getState().S
  const before = st.active?.entries
  if (!before?.length) return { changed: false }
  const result = moveSessionUnit(before, fromUnit, toUnit - fromUnit)
  if (!result.changed) return result
  update(s => {
    if (!s.active) return
    const moved = moveSessionUnit(s.active.entries, fromUnit, toUnit - fromUnit)
    s.active.entries = moved.entries
    s.active.cur = remapCur(before, s.active.cur, moved.entries)
    touchActiveRecord(s.active)
  }, false)
  return result
}

// Live destination slot for a pointer drag across reorder rows. Pure (no DOM)
// so the continuous-drag contract is unit-testable: given the current row
// geometry and the pointer Y, return the slot the dragged row belongs in.
// The dragged row keeps chasing the pointer across any number of rows —
// callers commit one block move per slot change via commitUnitMove.
export function reorderTargetIndex(rowRects, clientY, current) {
  if (!rowRects.length) return Number.isInteger(current) ? Math.max(0, current) : 0
  let target = 0
  rowRects.forEach((rect, i) => {
    if (!rect) return
    if (clientY >= rect.top + rect.height / 2) target = i
  })
  return Math.max(0, Math.min(rowRects.length - 1, target))
}

// Auto-scroll feel while dragging near the scroll-container edges: start
// scrolling this close to the edge, this many pixels per animation frame.
// Small enough to stay controllable on a phone, large enough to reach the
// end of a long list without parking the finger on the edge.
const REORDER_EDGE_PX = 56
const REORDER_SCROLL_PX = 12

function ReorderRow({ rowKey, title, sub, ex, index, total, onMove, dragging, setDragging }) {
  const grip = useRef(null)
  const drag = useRef(null)
  const indexRef = useRef(index)
  indexRef.current = index
  // Latest commit callback: window-level move listeners are subscribed once per
  // drag, so they must read the current closure through a ref instead of the
  // stale one captured at pointerdown.
  const moveRef = useRef(onMove)
  moveRef.current = onMove
  const autoRef = useRef(null)   // { raf, y } while a drag is active
  const subsRef = useRef(null)   // window listeners subscribed for this drag

  const stopAutoScroll = () => {
    if (autoRef.current && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(autoRef.current.raf)
    autoRef.current = null
  }
  const listOf = () => grip.current?.closest('.reorder-list') || null
  const rowRects = () => {
    const list = listOf()
    return list ? [...list.querySelectorAll(':scope > .reorder-row')].map(row => row.getBoundingClientRect()) : []
  }
  // The sheet itself scrolls (overflow-y:auto on .sheet); the list is static
  // content inside it. Scroll the nearest scrollable ancestor so a long list
  // can be dragged past the visible fold.
  const scrollBox = () => {
    if (typeof getComputedStyle !== 'function') return null
    let node = listOf()?.parentElement || null
    while (node) {
      const oy = getComputedStyle(node).overflowY
      if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 1) return node
      node = node.parentElement
    }
    return null
  }
  const autoScroll = () => {
    const auto = autoRef.current
    const d = drag.current
    if (!auto || !d) return
    const box = scrollBox()
    if (box) {
      const r = box.getBoundingClientRect()
      if (auto.y < r.top + REORDER_EDGE_PX) box.scrollTop -= REORDER_SCROLL_PX
      else if (auto.y > r.bottom - REORDER_EDGE_PX) box.scrollTop += REORDER_SCROLL_PX
    }
    auto.raf = requestAnimationFrame(autoScroll)
  }
  const unsubscribe = () => {
    const subs = subsRef.current
    subsRef.current = null
    if (subs && typeof window !== 'undefined') {
      window.removeEventListener('pointermove', subs.travel)
      window.removeEventListener('pointerup', subs.end)
      window.removeEventListener('pointercancel', subs.end)
    }
  }
  const end = e => {
    const d = drag.current
    if (!d || (e && e.pointerId !== undefined && e.pointerId !== d.id)) return
    drag.current = null
    stopAutoScroll()
    unsubscribe()
    setDragging(null)
  }
  const travelTo = clientY => {
    const d = drag.current
    if (!d) return
    if (autoRef.current) autoRef.current.y = clientY
    const rects = rowRects()
    if (!rects.length) return
    const target = reorderTargetIndex(rects, clientY, d.cur)
    if (target !== d.cur) {
      const from = d.cur
      d.cur = target
      moveRef.current(from, target)
    }
  }
  const travel = e => {
    const d = drag.current
    if (!d || (e.pointerId !== undefined && e.pointerId !== d.id)) return
    travelTo(e.clientY)
  }
  const begin = e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    try { grip.current?.setPointerCapture?.(e.pointerId) } catch { /* older webviews */ }
    drag.current = { id: e.pointerId, cur: indexRef.current }
    setDragging(rowKey)
    // Track on the window as well as the grip: a commit re-renders and moves
    // row nodes mid-gesture, which can retarget or cut capture delivery on some
    // browsers — the window listener keeps the finger tracked until pointerup
    // no matter where the events land.
    if (typeof window !== 'undefined') {
      unsubscribe()
      subsRef.current = { travel, end }
      window.addEventListener('pointermove', travel)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    }
    if (typeof requestAnimationFrame === 'function') {
      stopAutoScroll()
      autoRef.current = { raf: 0, y: e.clientY }
      autoRef.current.raf = requestAnimationFrame(autoScroll)
    }
  }
  // A drag outlives nothing: release window listeners and the scroll loop if
  // the row unmounts mid-gesture (e.g. the sheet closes under the finger).
  useEffect(() => () => {
    drag.current = null
    stopAutoScroll()
    unsubscribe()
  }, [])
  const keys = e => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); onMove(index, index - 1) }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); onMove(index, index + 1) }
    else if (e.key === 'Home') { e.preventDefault(); onMove(index, 0) }
    else if (e.key === 'End') { e.preventDefault(); onMove(index, total - 1) }
  }
  return <div role="listitem" className={'item reorder-row' + (dragging ? ' dragging' : '')}>
    <button ref={grip} type="button" data-nodrag className="iconbtn regrip"
      aria-label={title + ', ' + (index + 1) + ' / ' + total} aria-describedby="reorder-hint"
      onPointerDown={begin} onPointerMove={travel} onPointerUp={end} onPointerCancel={end} onKeyDown={keys}>
      <Icon name="grip" />
    </button>
    <Thumb ex={ex} />
    <div className="grow"><div className="tt capitalize">{title}</div><div className="ss">{sub}</div></div>
  </div>
}

function ReorderExercises({ close }) {
  const entries = useStore(s => s.S.active?.entries)
  const [status, setStatus] = useState('')
  const [dragging, setDragging] = useState(null)
  const list = entries || []
  const units = supersetUnits(list)
  const unitName = members => members.map(i => exerciseName(exOr(list[i].id))).join(' + ')
  const move = (from, to) => {
    const clamped = Math.max(0, Math.min(units.length - 1, to))
    if (clamped === from) return
    const result = commitUnitMove(from, clamped)
    if (!result.changed) return
    setStatus(t('Exercise {0} / {1}', unitName(units[from]), units.length) + ' — ' + (clamped + 1))
  }
  return <>
    <h3>{t('Reorder')}</h3>
    <div className="small dim reorder-hint" id="reorder-hint">{t('Drag with the handle, or focus it and use the arrow keys to reorder.')}</div>
    <div className="list reorder-list" role="list" aria-label={t('Reorder exercises')}>
      {units.map((members, index) => {
        const first = list[members[0]]
        const sets = members.reduce((n, i) => n + (list[i].sets?.length || 0), 0)
        return <ReorderRow key={first.sid} rowKey={first.sid}
          title={unitName(members)} sub={t('{0} sets', sets)}
          ex={exOr(first.id)} index={index} total={units.length}
          onMove={move} dragging={dragging === first.sid} setDragging={setDragging} />
      })}
    </div>
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{status}</div>
    <div style={{ height: 12 }} />
    <Button variant="primary" onClick={close}>{t('Done')}</Button>
  </>
}
// A short list must not stretch a tall sheet into a white void: the default
// sheet sizes to its content and caps at the system max-height with internal
// scroll (see .sheet), so this sheet intentionally opens without tall.
export const reorderExercisesSheet = () => ui().openSheet(close => <ReorderExercises close={close} />)

/* ============================ add to routine ============================ */
function AddToRoutine({ ex, close }) {
  const st = useStore(s => s.S)
  const pick = rid => {
    close()
    const isNew = rid === '_new'
    exConfigSheet(ex, null, cfg => {
      update(s => {
        let r = isNew ? { id: uid(), name: t('New routine'), emoji: DEFAULT_GLYPH, ex: [] } : s.routines.find(x => x.id === rid)
        if (isNew) s.routines.push(r)
        if (r) r.ex.push({ id: ex.id, ...cfg })
      })
      const r = isNew ? S().routines[S().routines.length - 1] : st.routines.find(x => x.id === rid)
      toast(t('“{0}” added to {1}', exerciseName(ex), r ? r.name : t('routine')))
      if (isNew && r) nav('/plan/r/' + r.id)
    }, null, isNew ? null : st.routines.find(x => x.id === rid))
  }
  return <>
    <h3 className="capitalize">{t('Add “{0}”', exerciseName(ex))}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Pick a routine — sets, reps & weight come next.')}</div>
    <div className="list">
      {st.routines.map(r => <div key={r.id} className="item" onClick={() => pick(r.id)}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        {r.ex.some(e => e.id === ex.id) && <span className="tag">{t('already in')}</span>}<Icon name="plus" className="chev" />
      </div>)}
      <div className="item" onClick={() => pick('_new')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="sparkles" /></span>
        <div className="grow"><div className="tt">{t('New routine')}</div><div className="ss">{t('Create one and start with this exercise')}</div></div><Icon name="plus" className="chev" /></div>
    </div>
  </>
}
export const addToRoutineSheet = ex => ui().openSheet(close => <AddToRoutine ex={ex} close={close} />)

/* ============================ custom exercises (issue #11) ============================ */
// Name + body part is all it takes — the exercise then behaves like any built-in one
// (planning, logging, PRs, stats), just without an animation.
function CustomExForm({ existing, prefill, onDone, close }) {
  const [n, setN] = useState(existing ? existing.n : (prefill || ''))
  const [bp, setBp] = useState(existing ? existing.bp : '')
  const [desc, setDesc] = useState(existing ? (existing.desc || '') : '')
  const save = () => {
    const name = n.trim()
    if (!name) { toast(t('Give it a name')); return }
    if (!bp) { toast(t('Pick a body part')); return }
    const dup = allExercises(S()).find(e => e.n.toLowerCase() === name.toLowerCase() && e.id !== (existing || {}).id)
    if (dup) { toast(t('“{0}” already exists', dup.n)); return }
    const d = desc.trim().slice(0, 1000)
    let id = existing && existing.id
    if (existing) update(s => { const c = (s.customEx || []).find(x => x.id === id); if (c) { c.n = name; c.bp = bp; c.desc = d } })
    else {
      id = 'c' + uid()
      update(s => { (s.customEx = s.customEx || []).push({ id, n: name, bp, desc: d, tg: '', eq: 'custom', custom: true }) })
    }
    close()
    toast(existing ? t('Saved') : t('“{0}” created', name))
    onDone && onDone(EXIDX[id])
  }
  return <>
    <h3>{existing ? t('Edit custom exercise') : t('Create your own exercise')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Name it and pick a body part — it behaves like any other exercise, just without an animation.')}</div>
    <input className="input" placeholder={t('Exercise name')} value={n} onChange={e => setN(e.target.value)} />
    <div className="chips" style={{ margin: '12px 0' }} hidden={!!existing?.variant}>
      {BODYPARTS.map(b => <button key={b} className={'chip' + (bp === b ? ' on' : '')} onClick={() => setBp(b)}>{t(b)}</button>)}
    </div>
    {bp === 'cardio' && <div className="small dim row" style={{ marginBottom: 10, gap: 5 }}><Icon name="figureRun" style={{ fontSize: 13 }} />{t('Cardio exercises log time + speed instead of weight × reps.')}</div>}
    <textarea className="input" rows={4} maxLength={1000} placeholder={t('Description (optional) — setup, cues, anything you want to remember')}
      value={desc} onChange={e => setDesc(e.target.value)} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{existing ? t('Save') : t('Create exercise')}</Button>
    {existing && <><div style={{ height: 8 }} /><Button variant="danger" icon="trash" onClick={() => { close(); deleteCustomEx(existing) }}>{t(existing.variant ? 'Archive variant' : 'Delete exercise')}</Button></>}
  </>
}
export const customExSheet = (existing, onDone, prefill) => ui().openSheet(close => <CustomExForm existing={existing} prefill={prefill} onDone={onDone} close={close} />)

export function deleteCustomEx(ex, afterDelete) {
  if (S().active?.entries.some(e => e.id === ex.id)) { toast(t('Finish your current workout first')); return }
  if (ex.variant) {
    confirmSheet({
      title: t('Archive variant'),
      message: t('Hide this variant from the catalog. Existing routines, records and workouts stay unchanged.'),
      confirmText: t('Archive variant'),
      onConfirm: () => {
        update(s => { const c = s.customEx.find(x => x.id === ex.id); if (c) c.archived = true })
        afterDelete?.()
      },
    })
    return
  }
  if ((S().customEx || []).some(c => c.baseId === ex.id)) {
    toast(t('This exercise is the base of a variant and cannot be deleted.'))
    return
  }
  confirmSheet({
    title: t('Delete “{0}”?', ex.n),
    message: t('It will be removed from your routines. Already-logged workouts keep their sets.'),
    confirmText: t('Delete'), danger: true,
    onConfirm: () => {
      update(s => {
        s.customEx = (s.customEx || []).filter(x => x.id !== ex.id)
        s.routines.forEach(r => { r.ex = r.ex.filter(e => e.id !== ex.id); cleanupSg(r.ex) })
        // stamp the name into history entries so past workouts stay readable
        s.workouts.forEach(w => w.entries.forEach(e => { if (e.id === ex.id) e.n = ex.n }))
        delete s.exWeights[ex.id]
      })
      toast(t('Exercise deleted'))
      afterDelete && afterDelete()
    }
  })
}

/* ============================ exercise picker ============================ */
function RoutineImportPicker({ routines, onPick }) {
  return <>
    <h3>{t('Add from another routine')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>
      {t('Choose a saved routine to append all of its exercises to this workout.')}
    </div>
    <div className="list">
      {routines.map(r => <button type="button" key={r.id} className="item" onClick={() => onPick(r)}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        <Icon name="chevronRight" className="chev" aria-hidden="true" />
       </button>)}
    </div>
  </>
}

function ExercisePicker({ onPick, close, mode = 'catalog', onRoutineImport }) {
  const st = useStore(s => s.S)
  const usage = visualUsage(st)
  const [q, setQ] = useState('')
  const [bp, setBp] = useState('')          // '' = all, '★' = chosen, else a body part
  const [eq, setEq] = useState('')          // '' = any equipment
  const [shown, setShown] = useState(50)
  const all = visualExercises(st)
  let base = visualExercises(st, q).filter(e =>
    bp === '★' ? usage[e.id] : (!bp || e.bp === bp))
  if (bp === '★') base = [...base].sort((a, b) => (usage[b.id] - usage[a.id]) || exerciseName(a).localeCompare(exerciseName(b)))
  const eqOpts = equipmentOf(base)
  // Drop the equipment filter if the search narrowed it away, so you never hit a dead end.
  const eqOn = eqOpts.includes(eq) ? eq : ''
  const f = eqOn ? base.filter(e => e.eq === eqOn) : base
  const chosenCount = Object.keys(usage).length
  const importableRoutines = mode === 'active-workout'
    ? (st.routines || []).filter(r => r.ex?.length && (!st.active?.routineId || r.id !== st.active.routineId))
    : []
  const openRoutinePicker = () => ui().openSheet(routineClose => <RoutineImportPicker routines={importableRoutines} onPick={routine => {
    routineClose()
    const duplicateIds = new Set(st.active?.entries?.map(entry => entry.id) || [])
    const hasDuplicates = routine.ex.some(cfg => duplicateIds.has(cfg.id))
    confirmSheet({
      title: t('Add routine to workout?'),
      message: t('All {0} exercises from “{1}” will be appended to the end of this workout. Their configuration, progression and supersets will be kept. Your saved routine will not change.{2}',
        routine.ex.length, routine.name, hasDuplicates ? ' ' + t('Some exercise IDs overlap existing entries, so duplicates will still be added intentionally.') : ''),
      confirmText: t('Add exercises'),
      cancelText: t('Cancel'),
      onConfirm: () => onRoutineImport && onRoutineImport(routine.id, close),
    })
  }} />, { tall: true })
  return <>
    <h3>{t('Add exercise')}</h3>
    <SearchField value={q} onChange={e => { setQ(e.target.value); setShown(50) }} onClear={() => { setQ(''); setShown(50) }}
      placeholder={t('Search {0} exercises…', all.length)} aria-label={t('Search {0} exercises…', all.length)} />
    <div className="chips" style={{ margin: eqOpts.length > 1 ? '10px 0 6px' : '10px 0' }}>
      {chosenCount > 0 && <button type="button" className={'chip' + (bp === '★' ? ' on' : '')} onClick={() => { setBp('★'); setEq(''); setShown(50) }}><Icon name="starFill" style={{ fontSize: 12, display: 'inline-block', marginRight: 4, verticalAlign: '-1px' }} />{t('Chosen')} ({chosenCount})</button>}
      <button type="button" className={'chip nocap' + (!bp ? ' on' : '')} onClick={() => { setBp(''); setEq(''); setShown(50) }}>{t('All')}</button>
      {BODYPARTS.map(b => <button type="button" key={b} className={'chip' + (bp === b ? ' on' : '')} onClick={() => { setBp(b); setEq(''); setShown(50) }}>{t(b)}</button>)}
    </div>
    {eqOpts.length > 1 && <div className="chips" style={{ marginBottom: 10 }}>
      <button type="button" className={'chip nocap' + (!eqOn ? ' on' : '')} onClick={() => { setEq(''); setShown(50) }}>{t('Any equipment')}</button>
      {eqOpts.map(x => <button type="button" key={x} className={'chip' + (eqOn === x ? ' on' : '')} onClick={() => { setEq(x); setShown(50) }}>{t(x)}</button>)}
    </div>}
    {importableRoutines.length > 0 && <div className="routine-import-prompt">
      <Button variant="ghost" className="routine-import-action" onClick={openRoutinePicker}>{t('Add exercises from another routine')}</Button>
      <div className="small dim">{t('Add its exercises to the end of this workout. Your saved routine will not change.')}</div>
    </div>}
    <div className="list">
      {bp !== '★' && <button type="button" className="item" aria-label={t('Create your own exercise')} onClick={() => customExSheet(null, ex => onPick(ex, close), q.trim())}>
        <div className="thumb thumb-x"><Icon name="sparkles" /></div>
        <div className="grow"><div className="tt">{t('Create your own exercise')}</div><div className="ss">{t('name + body part, no animation')}</div></div><Icon name="plus" className="chev" />
      </button>}
      {f.slice(0, shown).map(e => <button type="button" key={e.id} className="item" aria-label={t('Add {0}', exerciseName(e))} onClick={() => onPick(e, close)}>
        <Thumb ex={e} /><div className="grow"><div className="tt capitalize">{exerciseName(e)}</div><div className="ss capitalize">{t(e.tg || e.bp)} · {t(e.eq)}</div></div>
         {usage[e.id] && <span className="tag acc"><Icon name="starFill" /></span>}<Icon name="plus" className="chev" />
       </button>)}
      {f.length === 0 && bp === '★' && <div className="empty">{t('Nothing chosen yet — add exercises and they’ll show up here.')}</div>}
      {f.length === 0 && bp !== '★' && <div className="empty"><div className="ico"><Icon name="magnifier" /></div>{t('No match')}</div>}
    </div>
    {f.length > shown && <><div style={{ height: 8 }} /><Button onClick={() => setShown(s => s + 50)}>{t('Show more')}</Button></>}
  </>
}
export const exercisePicker = (onPick, options = {}) => ui().openSheet(close => <ExercisePicker {...options} onPick={onPick} close={close} />, { tall: true })

/* ============================ exercise config ============================ */
// Progression settings for one exercise (issue #17). Shown inside the config sheet because
// "how does this lift go up" belongs next to sets and reps, not in a separate screen. Left
// on "follow the routine" it inherits, so most people never touch it.
function ProgressionFields({ ex, mode, c, setC, routine, unit }) {
  const options = POLICIES_FOR[mode] || ['off']
  if (options.length < 2) return null
  const inherited = policyFor({ id: ex.id }, routine, mode)
  const active = policyFor({ ...c, id: ex.id }, routine, mode)
  const inc = c.inc > 0 ? c.inc : (mode === 'time' ? 5 : defaultIncrement(ex.id, unit))
  // The closed row is one line (Regla | value | chevron), so the follow label shows
  // short ("Seguir la rutina") while the full policy name stays reachable: as the
  // value's title tooltip and as the sheet option's subtitle. Stripping the trailing
  // "(…)" works in every locale — all of them render this key as Name ({0}).
  const followFull = t('Follow the routine ({0})', t(POLICY_NAME[inherited]))
  const followShort = followFull.replace(/\s*[（(][^)）]*[)）]\s*$/, '')
  return <>
    <h4 className="sec">{t('Progression')}</h4>
    <div className="sect-b prog-setting" style={{ marginBottom: 8 }}>
      <SelectRow title={t('Rule')} sheetTitle={t('Progression')} value={c.prog || ''} valueTitle={(c.prog || '') === '' ? followFull : undefined} onChange={v => setC(x => ({ ...x, prog: v || undefined }))}
        options={[{ value: '', label: followShort, subtitle: t(POLICY_NAME[inherited]) },
          ...options.map(p => ({ value: p, label: t(POLICY_NAME[p]) }))]} />
    </div>
    <div className="small dim" style={{ marginBottom: active === 'off' ? 18 : 10 }}>{t(POLICY_DESC[active])}</div>
    {active !== 'off' && <div className="row cfgrow" style={{ marginBottom: 18 }}>
      <Stepper label={mode === 'time' ? t('Step (seconds)') : t('Step ({0})', unit)} value={inc}
        step={mode === 'time' ? 5 : 1.25} decimal={mode !== 'time'} onChange={v => setC(x => ({ ...x, inc: v }))} />
      {active === 'double' && <Stepper label={t('Reps from')} value={c.repsMin || Math.max(1, (c.reps || 10) - 2)}
        step={1} decimal={false} onChange={v => setC(x => ({ ...x, repsMin: v }))} />}
    </div>}
  </>
}

// One per-set target stepper. Shown only for resistance exercises when the profile logs an
// effort scale, and only when Settings has the opt-in gate on. The button semantics reuse the
// existing `stepEffort` rules: a minus on an empty cell leaves it empty (null), plus starts at
// the bottom of the scale and walks up; minus off the bottom clears again. `value` is the bare
// number — the metric is owned by the row, not by the cell, so the array is the source of truth.
function TargetStepper({ value, onChange, kind }) {
  const bump = dir => onChange(stepEffort(kind, value ?? null, dir))
  return <div className="stp">
    <button aria-label={t('Decrease')} onClick={() => bump(-1)}><Icon name="minus" /></button>
    <span className="val"><NumberField decimal={true} nullable={true}
      value={value ?? ''} onChange={v => onChange(capEffort(kind, v))} /></span>
    <button aria-label={t('Increase')} onClick={() => bump(1)}><Icon name="plus" /></button>
  </div>
}

// One coherent prescription per set: exact reps and, when enabled, the programmed effort target
// live together so each series is read and edited as a single unit. The arrays remain separate
// because their existing save and normalization contracts are separate.
function PerSetPrescriptionField({ generic, perSide, setCount, repsValue, onRepsChange, showTargets, metric, programmedValue, onProgrammedChange }) {
  const n = Math.max(1, setCount || 1)
  const values = normalizeRepsBySet(repsValue, n, generic)
  const step = perSide ? 2 : 1
  const eff = showTargets ? EFFORT[metric] : null
  // Mismatched slots and cleared slots render identically: an empty cell. This is the visible
  // half of the no-conversion rule — the other half is the validation on save.
  const targetValue = i => {
    const a = Array.isArray(programmedValue) ? programmedValue[i] : null
    if (!a || a.metric !== metric) return null
    return a.value
  }
  const setReps = (i, next) => {
    const aligned = normalizeRepsBySet(repsValue, n, generic)
    const numeric = Math.max(1, Math.round(Number(next) || 1))
    aligned[i] = perSide ? Math.ceil(numeric / 2) * 2 : numeric
    onRepsChange(aligned)
  }
  // Grow with nulls as the set count rises, trim when it falls. The index is always safe to
  // write into because the array is exactly `n` long when the editor calls this.
  const setTarget = (i, v) => {
    const a = Array.isArray(programmedValue) ? programmedValue.slice() : []
    while (a.length < n) a.push(null)
    if (a.length > n) a.length = n
    a[i] = v == null ? null : { metric, value: v }
    onProgrammedChange(a)
  }
  return <>
    <h4 className="sec" style={{ padding: 0 }}>{t('Reps per set')}</h4>
    <div className="small dim" style={{ marginTop: -4, marginBottom: 10 }}>
      {t('Generic reps')}: <strong>{fmtNum(generic)}</strong>. {t('Set-specific values override Generic reps.')}
    </div>
    {showTargets && <div className="small dim" style={{ marginTop: -4, marginBottom: 10 }}>
      {t('Optional. The target is revealed read-only during the workout; you log actual effort separately.')}
    </div>}
    <div className="cfgrow" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 8, marginBottom: 18 }}>
      {values.map((rep, i) => <div key={i} className="sect-b" style={{ padding: '10px 8px', minWidth: 0 }}>
        <div className="small dim" style={{ margin: '0 2px 6px', whiteSpace: 'nowrap' }}>{t('Set {0}', i + 1)}</div>
        <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap', gap: 8, minWidth: 0 }}>
          <div style={{ flex: '1 1 104px', minWidth: 0 }}>
            <Stepper label={t('Reps')} value={rep ?? generic} step={step} decimal={false}
              onChange={v => setReps(i, v)} />
          </div>
          {showTargets && <div style={{ flex: '1 1 104px', minWidth: 0 }}>
            <div className="stp-l" style={{ marginBottom: 6 }}>{eff.hd}</div>
            <TargetStepper value={targetValue(i)} kind={metric} onChange={v => setTarget(i, v)} />
          </div>}
         </div>
       </div>)}
    </div>
  </>
}

function ExConfig({ ex, existing, onSave: commitConfig, onDelete, close, routine, submitLabel, allowVariants }) {
  const st = useStore(s => s.S)
  const base = exOr(ex.baseId || ex.id)
  const [variantSelection, setVariantSelection] = useState(() => initialVariantSelection(ex))
  const cardio = isCardio(ex.id)
  const [c, setC] = useState(existing || defaultConfig(ex.id))
  const [timedSecondsRaw, setTimedSecondsRaw] = useState(() => timedSecondsInput(existing, ex.id))
  // Keep the note visible by default so the existing editor remains unsurprising; this is only
  // local disclosure state and never changes the note saved with the exercise.
  const [planNoteOpen, setPlanNoteOpen] = useState(true)
  // Cardio keeps its own duration+speed form; the reps/time choice (issue #16) is offered for
  // everything else, which is where the gap was — planks, hangs, wall sits, loaded carries.
  const mode = cardio ? 'cardio' : modeOf({ ...c, id: ex.id })
  // Both default from the exercise catalog and are then whatever the config says — see isBw.
  const bw = !cardio && isBw({ ...c, id: ex.id })
  const perSide = isPerSide(c)
  // Keep whatever the other mode already had (sets, weight) and fill only what is missing.
  const setMode = m => setC(x => ({ ...defaultConfig(ex.id, m), ...x, mode: m }))
  // Programmed-effort target UI: only when the profile logs an effort scale AND the user opted
  // in via Settings. Cardio and timed are out of scope by design. The metric comes from the
  // active profile, not the routine — that's what `effortOf` is for, and that's what makes a
  // saved RIR target hidden (and never converted) the moment Settings flips to RPE.
  const metric = effortOf(st)
  const showTargets = !!st.programmedEffort && !cardio && mode === 'reps' && !!EFFORT[metric]
  // n is the live set count the UI is working against; the helper uses it to grow or trim
  // the array in lockstep so the index the stepper is editing is always safe.
  const n = Math.max(1, Math.round(c.sets) || 1)
  const typedReps = Math.max(1, Math.round(Number(c.reps) || 10))
  const genericReps = perSide ? Math.ceil(typedReps / 2) * 2 : typedReps
  const setCountChange = v => setC(x => ({
    ...x,
    sets: v,
    ...(Array.isArray(x.repsBySet)
      ? { repsBySet: normalizeRepsBySet(x.repsBySet, Math.max(1, Math.round(Number(v) || 1)), x.reps) }
      : {}),
  }))
  const recover = async action => {
    const result = action()
    if (!result) return false
    if (useStore.getState().user) {
      const pushed = await useStore.getState().pushState()
      if (!pushed) return false
    }
    close(); onSaved?.()
    return true
  }
  const save = async () => {
    const timedSeconds = parseTimedSeconds(timedSecondsRaw)
    if (mode === 'time' && timedSeconds === null) {
      toast(t('Enter a valid whole number of seconds'))
      return
    }
    let selectedId = ex.id
    if (allowVariants && !cardio) {
      try {
        if (!variantSelection.enabled) selectedId = base.id
        else if (variantSelection.selected === 'new') {
          const condition = conditionFromSelection(variantSelection)
          update(s => { selectedId = createOrReuseVariant(s, base.id, condition, variantSelection.name) })
        } else {
          const selected = allExercises(st).find(e => e.id === variantSelection.selected && e.baseId === base.id)
          if (!selected) throw new Error('Select a variant')
          selectedId = selected.id
        }
      } catch {
        toast(t('Check the variant condition, position and numeric values.'))
        return
      }
    }
    const onSave = payload => commitConfig({ ...payload, ...(selectedId !== ex.id ? { id: selectedId } : {}) })
    close()
    const sets = Math.max(1, Math.round(c.sets) || (cardio ? 1 : 3))
    const planNote = normalizeNote(c.planNote)
    const planNoteField = planNote === undefined ? {} : { planNote }
    // Only carry progression settings that differ from the inherited default, so a plan file
    // stays readable and "follow the routine" keeps meaning exactly that.
    const prog = {}
    if (c.prog) prog.prog = c.prog
    if (c.inc > 0) prog.inc = c.inc
    // Written only when it differs from what the exercise catalog already says, so a barbell config
    // stays exactly the shape it was before these flags existed.
    // `bodyweight` is true of a hold as much as of a set of reps; `side` is not — it counts
    // reps, and a timed hold has none. Switching an exercise to Time therefore drops it
    // rather than carrying a flag nothing downstream can read.
    const flags = {}
    if (selectedId === ex.id && mode === modeOf({ ...c, id: ex.id }) && c.estimatedWeightBySet?.length >= sets) {
      flags.estimatedWeightBySet = c.estimatedWeightBySet.slice(0, sets)
    }
    if (bw !== isBodyweightEq(ex.id)) flags.bodyweight = bw
    if (cardio) onSave({ sets, min: Math.max(1, Math.round(c.min) || 20), speed: Math.max(0, c.speed || 8), ...planNoteField })
    else if (mode === 'time') onSave({ sets, mode: 'time', sec: timedSeconds, weight: clampConfiguredWeight(c.weight, st.unit), ...flags, ...prog, ...planNoteField })
    else {
      // A unilateral target is stored even: the split has to divide, and a typed 15 would
      // otherwise plan seven reps on one side and eight on the other, every session.
      const typed = Math.max(1, Math.round(c.reps) || 10)
      const reps = perSide ? Math.ceil(typed / 2) * 2 : typed
      const out = { sets, mode: 'reps', reps, weight: clampConfiguredWeight(c.weight, st.unit), ...flags, ...(perSide ? { side: true } : {}), ...prog }
      if (policyFor({ ...c, id: ex.id }, routine, 'reps') === 'double') out.repsMin = Math.min(reps, Math.max(1, Math.round(c.repsMin) || Math.max(1, reps - 2)))
      // A ceiling below the working reps would tell you to add a set on day one.
      if (bw && !(out.weight > 0) && c.repsMax > 0) out.repsMax = Math.max(reps, Math.round(c.repsMax))
      const alignedRepsBySet = normalizeRepsBySet(c.repsBySet, sets, reps).map(value =>
        value == null || !perSide ? value : Math.ceil(value / 2) * 2)
      if (hasRepsBySet({ ...out, repsBySet: alignedRepsBySet })) out.repsBySet = alignedRepsBySet
      // Programmed-effort targets ride alongside the routine. Persist only when the array has
      // at least one current-metric slot — that keeps legacy plans byte-identical on the wire
      // and silently drops the field when the profile is on a different metric. Validation +
      // normalization are the same helpers buildSets consults, so the saved shape is one
      // contract away from the workout snapshot.
      if (showTargets && Array.isArray(c.programmedEffort) && c.programmedEffort.length) {
        const validated = validateProgrammedTargets(c.programmedEffort, metric)
        if (Array.isArray(validated)) {
          const norm = normalizeTargets(validated, sets)
          if (norm.some(s => s != null)) out.programmedEffort = norm
        }
      }
      onSave({ ...out, ...planNoteField })
    }
  }
  return <>
    <h3 className="capitalize">{exerciseName(ex)}</h3>
    <Media ex={ex} baseReference={allowVariants && variantSelection.enabled && !ex.variant} />
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '10px 0 14px' }}>
      {cardio && <span className="tag acc"><Icon name="figureRun" />{t('Cardio')}</span>}
      <span className="tag">{t(ex.tg || ex.bp)}</span><span className="tag">{t(ex.eq)}</span>
    </div>
    {ex.desc && <div className="exnote">{ex.desc}</div>}
    {ex.variant && <div className="small dim" style={{ marginBottom: 14 }}>{t('Independent variant history')}</div>}
    {allowVariants && !cardio && !base.missing && <VariantFields base={base} state={st} value={variantSelection} onChange={setVariantSelection} />}
    {!cardio && <div style={{ marginBottom: 14 }}>
      <Segmented className="seg-range" value={mode} onChange={setMode}
        options={[{ value: 'reps', label: t('Reps') }, { value: 'time', label: t('Time') }]} />
    </div>}
    <div className="row cfgrow" style={{ marginBottom: mode === 'time' ? 8 : 18 }}>
      {cardio ? <>
        <Stepper label={t('Intervals')} value={c.sets} step={1} decimal={false} onChange={v => setC(x => ({ ...x, sets: v }))} />
        <Stepper label={t('Minutes')} value={c.min} step={1} decimal={false} onChange={v => setC(x => ({ ...x, min: v }))} />
        <Stepper label={t('Speed (km/h)')} value={c.speed} step={0.5} onChange={v => setC(x => ({ ...x, speed: v }))} />
      </> : mode === 'time' ? <>
        <Stepper label={t('Sets')} value={c.sets} step={1} decimal={false} onChange={v => setC(x => ({ ...x, sets: v }))} />
        <Stepper label={t('Seconds')} value={c.sec} step={5} decimal={false} onRawChange={raw => { setTimedSecondsRaw(raw); if (validTimedSeconds(raw)) setC(x => ({ ...x, sec: Number(String(raw).trim()) })) }}
          onStep={v => setTimedSecondsRaw(String(clampTimedSeconds(v)))}
          onChange={v => setC(x => ({ ...x, sec: clampTimedSeconds(v) }))} />
        <Stepper label={t('Weight ({0})', st.unit)} value={clampConfiguredWeight(c.weight, st.unit)} step={2.5} onChange={v => setC(x => ({ ...x, weight: clampConfiguredWeight(v, st.unit) }))} />
      </> : <>
        <Stepper label={t('Sets')} value={c.sets} step={1} decimal={false} onChange={setCountChange} />
        <Stepper label={t('Reps')} value={c.reps} step={perSide ? 2 : 1} decimal={false} onChange={v => setC(x => ({ ...x, reps: v }))} />
        {/* On bodyweight work the weight stepper is the click #32 is about, so it is not here
            until there is a belt to describe — see the added-weight row below. */}
        {!bw && <Stepper label={t('Weight ({0})', st.unit)} value={clampConfiguredWeight(c.weight, st.unit)} step={2.5} onChange={v => setC(x => ({ ...x, weight: clampConfiguredWeight(v, st.unit) }))} />}
      </>}
    </div>
    {mode === 'time' && !bw && <div className="small dim" style={{ marginBottom: 18 }}>
      {t('A timer runs while you hold the set. Leave the weight at 0 for bodyweight holds.')}
    </div>}
    {/* ---------- bodyweight + per side (issues #31/#32/#33) ---------- */}
    {!cardio && <div className="sect-b" style={{ marginBottom: 8 }}>
      <Row icon="figureStrength" iconTint="var(--acc)" title={t('Bodyweight')}
        subtitle={bw ? mode === 'time' ? t('A timer runs while you hold the set. Leave the weight at 0 for bodyweight holds.') : t('No weight to enter — just log the reps.') : t('Ask for a weight on every set.')}>
        <Switch checked={bw} onChange={v => setC(x => ({ ...x, bodyweight: v, weight: v ? 0 : x.weight }))} />
      </Row>
      {mode === 'reps' && <Row icon="shuffle" iconTint="var(--blue)" title={t('Reps per side')}
        subtitle={perSide ? t('You still log the total: {0} is {1} per side.', c.reps || 0, fmtNum(sideReps(c.reps))) : t('For lunges, single-arm rows and the like.')}>
        {/* Turning it on rounds the target up to an even number, since half of an odd
            total is a rep one side does not get. */}
        <Switch checked={perSide} onChange={v => setC(x => ({ ...x, side: v || undefined, reps: v ? Math.ceil((x.reps || 0) / 2) * 2 : x.reps, repsBySet: v && Array.isArray(x.repsBySet) ? x.repsBySet.map(rep => rep == null ? rep : Math.ceil(rep / 2) * 2) : x.repsBySet }))} />
      </Row>}
    </div>}
    {/* A stepper is too wide to sit in a list row next to a label — it squeezes the text to
        one word per line — so added weight gets the same full-width treatment as sets and
        reps, with its explanation underneath. */}
    {bw && <>
      <div className="row cfgrow" style={{ marginBottom: 8 }}>
        <Stepper label={t('Added ({0})', st.unit)} value={c.weight || 0} step={2.5}
          onChange={v => setC(x => ({ ...x, weight: v }))} />
      </div>
      <div className="small dim" style={{ marginBottom: 18 }}>
        {t('For dips or pull-ups with a belt. Progression then follows the weight.')}
      </div>
    </>}
    {/* The rep ceiling only means something when there is no load to add instead. */}
    {mode === 'reps' && bw && !(c.weight > 0) && <div className="row cfgrow" style={{ marginBottom: 18 }}>
      <Stepper label={t('Top of the range')} value={c.repsMax || 0} step={1} decimal={false}
        onChange={v => setC(x => ({ ...x, repsMax: v }))} />
    </div>}
    {mode === 'reps' && bw && !(c.weight > 0) && <div className="small dim" style={{ marginTop: -10, marginBottom: 18 }}>
      {c.repsMax > 0
        ? t('Reps climb to {0}, then a set is added and the reps start over. At {1} sets it asks you to add weight instead.', c.repsMax, MAX_BW_SETS)
        : t('Reps climb by one whenever every set was clean. Set a ceiling to add sets instead of reps forever.')}
    </div>}
    {mode === 'reps' && <PerSetPrescriptionField generic={genericReps} perSide={perSide} setCount={n}
      repsValue={c.repsBySet} onRepsChange={arr => setC(x => ({ ...x, repsBySet: arr }))}
      showTargets={showTargets} metric={metric} programmedValue={c.programmedEffort}
      onProgrammedChange={arr => setC(x => ({ ...x, programmedEffort: arr }))} />}
    <div style={{ marginBottom: 18 }}>
      <div className="row between" style={{ margin: '0 2px 6px' }}>
        <label className="small dim" htmlFor="exercise-plan-note" style={{ margin: 0 }}>{t('Exercise note')}</label>
        <button type="button" className="iconbtn" aria-label={t(planNoteOpen ? 'Hide {0}' : 'Show {0}', t('Exercise note'))}
          title={t(planNoteOpen ? 'Hide {0}' : 'Show {0}', t('Exercise note'))}
          aria-expanded={planNoteOpen} aria-controls="exercise-plan-note-content"
          onClick={() => setPlanNoteOpen(open => !open)}>
          <Icon name={planNoteOpen ? 'chevronUp' : 'chevronDown'} />
        </button>
      </div>
      <div id="exercise-plan-note-content" hidden={!planNoteOpen}>
        <div className="small dim" style={{ margin: '0 2px 6px' }}>{t('Optional instructions or context for this exercise.')}</div>
        <TextArea id="exercise-plan-note" maxLength={NOTE_MAX} value={typeof c.planNote === 'string' ? c.planNote : ''}
          placeholder={t('Add a note for this exercise')}
          aria-label={t('Exercise note')}
          onChange={e => setC(x => ({ ...x, planNote: e.target.value }))} />
      </div>
    </div>
    <ProgressionFields ex={ex} mode={mode} c={c} setC={setC} routine={routine} unit={st.unit} />
    <Button variant="primary" onClick={save}>{submitLabel ? t(submitLabel) : existing ? t('Save') : t('Add to routine')}</Button>
    {ex.custom && <><div style={{ height: 8 }} /><Button icon="pencil" onClick={() => { close(); customExSheet(ex) }}>{t('Edit or delete this exercise')}</Button></>}
    {onDelete && <><div style={{ height: 8 }} /><Button variant="danger" onClick={() => { close(); onDelete() }}>{t('Remove from routine')}</Button></>}
  </>
}
export const exConfigSheet = (ex, existing, onSave, onDelete, routine, { submitLabel, allowVariants = true } = {}) => ui().openSheet(close => <ExConfig ex={ex} existing={existing} onSave={onSave} onDelete={onDelete} routine={routine} submitLabel={submitLabel} allowVariants={allowVariants} close={close} />)

/* ============================ glyph picker ============================ */
// Grouped by what the glyph means for a training day, so picking one is a scan
// of four short rows rather than a hunt through twenty loose icons.
export const glyphPicker = (current, onPick) => {
  const cur = glyphOf(current)
  return ui().openSheet(close => <>
    <h3>{t('Pick an icon')}</h3>
    {GLYPH_GROUPS.map(g => (
      <div key={g.key} style={{ marginBottom: 14 }}>
        <div className="sect-t" style={{ padding: '0 2px 7px' }}>{t(g.key)}</div>
        <div className="glyph-grid">
          {g.items.map(n => (
            <button key={n} className={'glyph-cell' + (n === cur ? ' on' : '')}
              onClick={() => { close(); onPick(n) }} aria-label={n}>
              <Icon name={n} />
            </button>
          ))}
        </div>
      </div>
    ))}
    <div style={{ height: 4 }} />
  </>)
}

/* ============================ share / print / import a plan ============================ */
export const planToolsSheet = () => ui().openSheet(close => <PlanTools close={close} />)

function PlanTools({ close }) {
  const st = useStore(s => s.S)
  const user = useStore(s => s.user)
  const fileRef = useRef(null)
  const hasRoutines = (st.routines || []).some(r => r.ex && r.ex.length)

  const exportFile = async () => {
    const bundle = buildPlanBundle(st, user?.name ? t('{0}’s plan', user.name) : '')
    const json = JSON.stringify(bundle, null, 2)
    const name = 'hforge-plan-' + todayISO() + '.json'
    if (MOBILE) { try { await deliverExport(json, name) } catch (e) { /* dismissed */ } close(); return }
    await deliverExport(json, name)
    close(); toast(t('Plan file saved — send it to a friend'))
  }
  const pickFile = ev => {
    const f = ev.target.files[0]; ev.target.value = ''; if (!f) return
    const rd = new FileReader()
    rd.onload = () => {
      try { const bundle = parsePlan(rd.result); close(); planImportSheet(bundle) }
      catch (e) { toast(t('Import failed: {0}', e.message)) }
    }
    rd.onerror = () => toast(t('Could not read the plan file.'))
    rd.readAsText(f)
  }

  return <>
    <h3>{t('Import or share plan')}</h3>
    <Button variant="primary" icon="folder" onClick={() => fileRef.current?.click()}>{t('Import a plan file')}</Button>
    <input ref={fileRef} type="file" accept="application/json,.json" onChange={pickFile} hidden />
    <h4 className="sec">{t('Share your plan')}</h4>
    <Button variant="tinted" icon="upload" onClick={exportFile} disabled={!hasRoutines}>{t('Export plan file')}</Button>
    <div className="dim small" style={{ margin: '7px 2px 0', lineHeight: 1.4 }}>{t('A small file a friend imports into their own Hforge — routines only, none of your workouts or weigh-ins.')}</div>
    {!MOBILE && <>
      <div style={{ height: 12 }} />
      <Button variant="tinted" icon="download" onClick={() => { close(); printPlan(st, user?.name || '') }} disabled={!hasRoutines}>{t('Print / Save as PDF')}</Button>
      <div className="dim small" style={{ margin: '7px 2px 0', lineHeight: 1.4 }}>{t('A clean one-page-per-plan printout — no exercise ever splits across a page.')}</div>
    </>}
    {!hasRoutines && <div className="dim small" style={{ margin: '12px 2px 0' }}>{t('Add an exercise to a routine first — an empty plan has nothing to share.')}</div>}
  </>
}

export const drivePlanSheet = () => ui().openSheet(close => <DrivePlanPicker close={close} />)

async function digestText(raw) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

function DrivePlanPicker({ close }) {
  const drive = useDrive()
  const [files, setFiles] = useState(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const active = useRef(false)
  useEffect(() => {
    let cancelled = false
    active.current = true
    setFiles(null)
    setError('')
    drive.access().then(client => client.listPlans(drive.link))
      .then(items => { if (!cancelled) setFiles(items) })
      .catch(e => { if (!cancelled) setError(e.message) })
    return () => { cancelled = true; active.current = false }
  }, [drive.owner, drive.link?.folder, drive.enabled, attempt])
  async function select(file) {
    setReading(true)
    setError('')
    try {
      const client = await drive.access()
      const id = file?.id || await client.pickPlan(drive.link.folder, drive.appId)
      if (!id || !active.current) return
      drive.assertEnabled(drive.link.folder)
      const raw = await client.readPlan(drive.link, id)
      if (!raw.trim()) throw new Error(t('No plan in Drive yet'))
      const bundle = parsePlan(raw)
      if (!bundle.routineCount || bundle.dropped) throw new Error(t('Choose a valid HForge plan.'))
      const digest = await digestText(raw)
      drive.assertEnabled(drive.link.folder)
      if (useStore.getState().S.driveExchange.imported === digest) throw new Error(t('This plan has already been imported'))
      if (active.current) {
        close()
        planImportSheet(bundle, { folder: drive.link.folder, owner: drive.owner, digest })
      }
    } catch (e) { if (active.current) setError(e.message) }
    finally { if (active.current) setReading(false) }
  }
  return <>
    <h3>{t('Load from Google Drive')}</h3>
    {drive.link?.folder && <a href={'https://drive.google.com/drive/folders/' + encodeURIComponent(drive.link.folder)} target="_blank" rel="noreferrer">{t('Open athlete folder')}</a>}
    {!files && !error && <p role="status">{t('Loading files…')}</p>}
    {files?.length === 0 && <p>{t('No JSON plans in this folder.')}</p>}
    {files?.map(file => <Button key={file.id} icon="drive" disabled={reading} onClick={() => select(file)}>{file.name}</Button>)}
    <Button icon="drive" disabled={reading || !drive.enabled} onClick={() => select(null)}>{t('Browse in Google Drive')}</Button>
    {error && <p role="alert">{error}</p>}
    {!files && error && <Button onClick={() => setAttempt(n => n + 1)}>{t('Retry')}</Button>}
  </>
}

export const planImportSheet = (bundle, driveSource) => ui().openSheet(close => <PlanImport bundle={bundle} driveSource={driveSource} close={close} />)

function PlanImport({ bundle, driveSource, close }) {
  const routines = useStore(s => s.S.routines)
  const askToReplace = useStore(s => s.S.askToReplaceRoutinesOnImport) && routines.length > 0
  const [replaceSelected, setReplaceSelected] = useState(false)
  const [scheduleChoice, setScheduleChoice] = useState(null)
  const [error, setError] = useState('')
  const submitted = useRef(false)
  const replaceHintId = useId()
  const canReplace = canReplaceRoutines(bundle)
  const replace = askToReplace && canReplace && replaceSelected
  const hasSchedule = bundle.scheduledDays > 0
  const schedule = hasSchedule && (scheduleChoice ?? replace)
  const replaceHint = t(routines.length === 1 ? '{0} saved routine will be deleted.' : '{0} saved routines will be deleted.', routines.length)

  const apply = () => {
    if (submitted.current || !bundle.routineCount) return
    submitted.current = true
    const previous = S()
    let saved
    try {
      const replaceRoutineIds = replace ? routines.map(r => r.id) : []
      saved = update(s => {
        if (driveSource) {
          if (useStore.getState().user?.id !== driveSource.owner || !s.driveExchange?.enabled || s.driveExchange.folder !== driveSource.folder)
            throw new Error(t('Drive profile changed'))
          if (s.driveExchange.imported === driveSource.digest)
            throw new Error(t('This plan has already been imported'))
          s.driveExchange.imported = driveSource.digest
        }
        mergePlan(s, bundle, { schedule, replaceRoutineIds })
      }, true, { keepDraftOnError: false })
    } catch (e) {
      submitted.current = false
      setError(t('Import failed: {0}', e.message))
      return
    }
    if (!saved) {
      submitted.current = false
      setError(t('Could not save the plan. Try again.'))
      return
    }
    close()
    if (replace) offerPlanUndo(createPlanUndo(previous, S()))
    else toast(t('Added {0} routines to your plan', bundle.routineCount))
    nav('/plan')
  }
  return <>
    <h3>{bundle.name ? t('Import “{0}”', bundle.name) : t('Import this plan')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>
      {t(bundle.routineCount === 1 ? '{0} routine' : '{0} routines', bundle.routineCount)}
      {' · ' + exCount(bundle.exerciseCount)}
      {bundle.scheduledDays > 0
        ? ' · ' + t(bundle.scheduledDays === 1 ? 'scheduled on {0} day' : 'scheduled on {0} days', bundle.scheduledDays)
        : ''}
    </div>
    {bundle.routineCount > 0 && <ul className="plan-import-preview muted small">
      {bundle.routines.map((routine, i) => <li key={i}>{routine.name || t('Shared routine')}</li>)}
    </ul>}
    {bundle.dropped > 0 && <div className="small" style={{ color: 'var(--yellow)', marginBottom: 14, lineHeight: 1.4 }}>
      {t(bundle.dropped === 1
        ? '{0} exercise in the file isn’t in your library and was left out.'
        : '{0} exercises in the file aren’t in your library and were left out.', bundle.dropped)}
    </div>}
    {!bundle.routineCount && <p className="small muted" role="alert">{t('The file contains no routines.')}</p>}
    {(askToReplace || hasSchedule) && <div className="plan-import-options">
      {askToReplace && <Row title={t('Replace saved routines')}
        subtitle={<span id={replaceHintId}>{canReplace
          ? replaceHint + ' ' + t('Your workout history is kept.')
          : t('The plan needs at least one recognized exercise to replace routines.')}</span>}>
        <Switch aria-label={t('Replace saved routines')} aria-describedby={replaceHintId}
          checked={replace} disabled={!canReplace} onChange={setReplaceSelected} />
      </Row>}
      {hasSchedule && <Row title={t('Use this weekly schedule')} subtitle={t('Replaces your current Mon–Sun assignments.')}>
        <Switch aria-label={t('Use this weekly schedule')} checked={schedule} onChange={setScheduleChoice} />
      </Row>}
    </div>}
    {replace && !schedule && <p className="small muted" style={{ marginBottom: 14 }}>{t('Assignments for deleted routines will be cleared.')}</p>}
    {error && <p className="small" role="alert" style={{ color: 'var(--red)', marginBottom: 14 }}>{error}</p>}
    <Button variant={replace ? 'danger' : 'primary'} onClick={apply} disabled={!bundle.routineCount}>{t(replace ? 'Import and replace routines' : 'Add to my plan')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
  </>
}

function offerPlanUndo(previousPlanFor) {
  const store = useStore.getState()
  const userId = store.user?.id
  const guest = store.isGuest()
  ui().toast(t('Routines replaced'), {
    duration: 12000,
    action: {
      label: t('Undo'),
      onClick: () => {
        try {
          const current = useStore.getState()
          if (current.user?.id !== userId || current.isGuest() !== guest) {
            toast(t('The profile has changed. The replacement could not be undone.'))
            return
          }
          const previousPlan = previousPlanFor(current.S)
          if (!previousPlan) {
            toast(t('The plan has changed. The replacement could not be undone.'))
            return
          }
          const saved = current.update(s => Object.assign(s, previousPlan), true, { keepDraftOnError: false })
          toast(t(saved ? 'Previous plan restored' : 'Could not restore the previous plan.'))
        } catch {
          toast(t('Could not restore the previous plan.'))
        }
      },
    },
  })
}

/* ============================ day override / assign ============================ */
function DayOverride({ iso, close }) {
  const st = useStore(s => s.S)
  const wd = new Date(iso + 'T12:00:00').getDay()
  const weeklyR = st.routines.find(r => r.id === st.week[wd])
  const hasOvr = st.dayPlan[iso] !== undefined
  const effId = effectiveRoutineId(st, iso)
  const set = v => {
    update(s => { if (!v) delete s.dayPlan[iso]; else s.dayPlan[iso] = v })
    close()
    toast(v === '' ? t('Back to weekly plan') : v === 'rest' ? t('{0} set to rest', fmtDate(iso)) : t('{0} planned for {1}', shortRoutineName((st.routines.find(r => r.id === v) || {}).name), fmtDate(iso)))
  }
  return <>
    <h3>{fmtDate(iso, true)}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Weekly plan:')} {weeklyR ? weeklyR.name : t('Rest')}{hasOvr && <span style={{ color: 'var(--orange)' }}> · {t('changed for this day')}</span>}<br />{t('Sick, missed a day or want a different session? Pick what to train instead.')}</div>
    <div className="list">
      {st.routines.map(r => <button type="button" key={r.id} className="item" onClick={() => set(r.id)}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        {effId === r.id && <Icon name="check" className="accent" />}</button>)}
      <button type="button" className="item" onClick={() => set('rest')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="moon" /></span><div className="grow"><div className="tt">{t('Rest / skip this day')}</div></div>{effId === null && <Icon name="check" className="accent" />}</button>
      {hasOvr && <button type="button" className="item" onClick={() => set('')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="reset" /></span><div className="grow"><div className="tt">{t('Back to weekly plan')}</div></div></button>}
    </div>
  </>
}
export const dayOverrideSheet = iso => ui().openSheet(close => <DayOverride iso={iso} close={close} />)

function DayAssign({ day, close }) {
  const st = useStore(s => s.S)
  const set = v => { update(s => { if (v) s.week[day] = v; else delete s.week[day] }); close() }
  return <>
    <h3>{t(DAYN[day])}</h3>
    <div className="list">
      <button type="button" className="item" onClick={() => set('')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="moon" /></span><div className="grow"><div className="tt">{t('Rest day')}</div></div>{!st.week[day] && <Icon name="check" className="accent" />}</button>
      {st.routines.map(r => <button type="button" key={r.id} className="item" onClick={() => set(r.id)}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        {st.week[day] === r.id && <Icon name="check" className="accent" />}</button>)}
    </div>
  </>
}
export const dayAssignSheet = day => ui().openSheet(close => <DayAssign day={day} close={close} />)

/* ============================ workout detail ============================ */

// History shows only the note written during a workout, never the exercise's planned note.
// Resolve the visible note once so whitespace-only values never create an empty note box.
export function historicalEntryNote(entry) {
  const workoutNote = typeof entry?.note === 'string' ? entry.note.trim() : ''
  if (workoutNote) return { label: 'Workout note', text: workoutNote }
  return null
}

// Keep the historical summary limited to completed sets while preserving their stored order and
// original set number for assistive labels.
export function historicalCompletedSets(entry) {
  return (Array.isArray(entry?.sets) ? entry.sets : [])
    .map((set, index) => set && setIsDone(set) ? { index, label: setLabel(entry.id, set, entry.target) } : null)
    .filter(Boolean)
}

function WorkoutDetail({ w, close }) {
  const st = useStore(s => s.S)
  const current = st.workouts.find(item => item.id === w.id) || w
  // Timestamp-only editing: two time fields (HH:MM). The date is locked and never
  // changes — only the time of day is edited. Overnight workouts roll the end
  // to the next day while the calendar day still follows the start time.
  const [editing, setEditing] = useState(false)
  const [startRaw, setStartRaw] = useState('')
  const [endRaw, setEndRaw] = useState('')
  const [timeError, setTimeError] = useState('')
  const toTimeValue = ts => {
    const formatted = formatWorkoutDateTime(ts)
    return formatted ? formatted.slice(11, 16) : ''
  }
  const openTimeEditor = () => {
    setStartRaw(toTimeValue(current.start))
    setEndRaw(toTimeValue(current.end))
    setTimeError('')
    setEditing(true)
  }
  const saveTimestamps = () => {
    const dateKey = localDateKey(current.start) || current.d
    let end = null
    const start = dateKey ? parseWorkoutDateTime(`${dateKey}T${String(startRaw ?? '').trim()}`) : null
    if (start !== null) {
      end = parseWorkoutDateTime(`${dateKey}T${String(endRaw ?? '').trim()}`)
      // Time-only editing locks the date: an end time earlier than the start
      // means the workout ran past midnight, not a date change.
      if (end !== null && end < start) end += 86400000
    }
    const result = start !== null && end !== null ? validateWorkoutTimestamps(start, end) : { ok: false }
    if (!result.ok) {
      const message = t(result.reason === 'order' ? 'End time must be on or after start time' : 'Enter valid start and end times')
      setTimeError(message)
      toast(message)
      return
    }
    const saved = update(s => {
      const found = s.workouts.find(item => item.id === current.id)
      if (!found) return
      found.start = result.start
      found.end = result.end
      found.d = result.d
    })
    if (!saved) {
      const message = t('Could not save your workout')
      setTimeError(message)
      toast(message)
      return
    }
    setEditing(false)
    setTimeError('')
    toast(t('Workout timestamps updated'))
  }
  return <>
    <div className="historical-workout-head"><h3 className="historical-workout-name">{current.name}</h3>{!editing && <div className="historical-workout-edit"><Button size="sm" icon="pencil" onClick={openTimeEditor} aria-label={t('Edit workout')}>{t('Edit')}</Button></div>}</div>
    <div className="muted small" style={{ marginBottom: 12 }}>{[fmtDate(current.d, true), ...durPart(current.end - current.start), fmtVol(current.vol, st.unit), ...(current.bw ? [fmtNum(current.bw) + ' ' + st.unit] : [])].join(' · ')}</div>
    {editing && <div className="card" style={{ marginBottom: 12 }}>
      <div style={{ display: 'grid', gap: 10 }}>
        <label className="small dim" style={{ display: 'grid', gap: 6, minWidth: 0 }}>{t('Start time')}
          <TextField type="time" className="timef" value={startRaw} onChange={e => setStartRaw(e.target.value)} aria-label={t('Start time')} style={{ width: '100%', minHeight: 44 }} />
        </label>
        <label className="small dim" style={{ display: 'grid', gap: 6, minWidth: 0 }}>{t('End time')}
          <TextField type="time" className="timef" value={endRaw} onChange={e => setEndRaw(e.target.value)} aria-label={t('End time')} style={{ width: '100%', minHeight: 44 }} />
        </label>
      </div>
      <div className="small dim" style={{ marginTop: 8, lineHeight: 1.4 }}>{t('Only the time changes. The date stays the same.')}</div>
      {timeError && <div className="small" role="alert" style={{ color: 'var(--red)', marginTop: 8 }}>{timeError}</div>}
      <div className="row" style={{ marginTop: 10 }}>
        <Button variant="primary" size="sm" onClick={saveTimestamps}>{t('Save changes')}</Button>
        <Button variant="ghost" size="sm" onClick={() => { setEditing(false); setTimeError('') }}>{t('Cancel')}</Button>
      </div>
    </div>}
    {current.entries.map((e, i) => {
      const ex = EXIDX[e.id]
      const completedSets = historicalCompletedSets(e)
      const note = historicalEntryNote(e)
      return <div key={i} className="historical-workout-entry row" style={{ marginBottom: 12 }}>
        {ex && <Thumb ex={ex} />}
        <div className="historical-entry-content"><div className="historical-exercise-head"><div className="historical-exercise-name capitalize">{ex ? exerciseName(ex) : (e.n || e.id)}</div>{current.prs && current.prs.includes(e.id) && <span className="pr"><Icon name="trophy" />PR</span>}</div>
          <div className="exercise-summary-sets historical-sets" role="list" aria-label={t('Sets')}>
            {completedSets.length ? completedSets.map(set => <span key={set.index} className="exercise-summary-set" role="listitem" aria-label={t('Set {0}', set.index + 1) + ': ' + set.label}>{set.label}</span>)
              : <span className="historical-no-sets small dim" role="listitem">{t('no sets')}</span>}
          </div>
          {note && <div className="exnote" role="note"><div className="small dim">{t(note.label)}</div>{note.text}</div>}
        </div>
      </div>
    })}
    <div className="small dim" style={{ margin: '8px 0 14px', lineHeight: 1.4 }}>{t('Only this completed history record will change. Saved routines and your active workout are untouched.')}</div>
    <Button variant="danger" onClick={() => confirmSheet({ title: t('Delete workout?'), message: t('This removes it from your history for good.'), confirmText: t('Delete'), danger: true, onConfirm: () => { update(s => { s.workouts = s.workouts.filter(x => x.id !== current.id) }); close(); toast(t('Workout deleted')) } })}>{t('Delete workout')}</Button>
  </>
}
export const workoutDetailSheet = w => ui().openSheet(close => <WorkoutDetail w={w} close={close} />)

// Opening a recorded day is history navigation, never a change to its plan.
export function workoutDaySheet(iso) {
  const workouts = S().workouts.filter(w => w.d === iso)
  if (!workouts.length) return dayOverrideSheet(iso)
  if (workouts.length === 1) return workoutDetailSheet(workouts[0])
  return ui().openSheet(close => <><h3>{fmtDate(iso, true)}</h3><div className="list">{workouts.map(w => <WorkoutRow key={w.id} w={w} onClick={() => { close(); workoutDetailSheet(w) }} />)}</div></>)
}

/* ============================ calendar ============================ */
function Calendar({ start, close }) {
  const st = useStore(s => s.S)
  const [cur, setCur] = useState(() => { const d = start ? new Date(start) : new Date(); d.setDate(1); return d })
  const y = cur.getFullYear(), mo = cur.getMonth()
  const byDay = {}
  st.workouts.forEach(w => (byDay[w.d] = byDay[w.d] || []).push(w))
  const startOffset = (new Date(y, mo, 1).getDay() + 6) % 7
  const daysIn = new Date(y, mo + 1, 0).getDate()
  const monthWs = st.workouts.filter(w => w.d.startsWith(y + '-' + String(mo + 1).padStart(2, '0')))
  const monthVol = monthWs.reduce((a, w) => a + (w.vol || 0), 0)
  const monthMs = monthWs.reduce((a, w) => a + Math.max(0, (w.end || w.start) - w.start), 0)
  const cells = []
  for (let i = 0; i < startOffset; i++) cells.push(<div key={'e' + i} />)
  for (let d = 1; d <= daysIn; d++) {
    const iso = y + '-' + String(mo + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0')
    const ws = byDay[iso], effId = effectiveRoutineId(st, iso), ovr = st.dayPlan[iso] !== undefined
    const dotCls = ws ? 'done' : ovr && effId ? 'ovr' : effId ? 'plan' : ''
    cells.push(<button key={d} className={'cal-d' + (ws ? ' has' : '') + (iso === todayISO() ? ' today' : '')} onClick={() => {
      if (!ws) { close(); dayOverrideSheet(iso); return }
      if (ws.length === 1) { close(); workoutDetailSheet(ws[0]); return }
      close(); ui().openSheet(c2 => <><h3>{fmtDate(iso, true)}</h3><div className="list">{ws.map(w => <WorkoutRow key={w.id} w={w} onClick={() => { c2(); workoutDetailSheet(w) }} />)}</div></>)
    }}><span>{d}</span><i className={dotCls} /></button>)
  }
  return <>
    <div className="row between calendar-nav" style={{ marginBottom: 2 }}>
      <button type="button" className="iconbtn" onClick={() => setCur(new Date(y, mo - 1, 1))} aria-label={t('Previous month')}><Icon name="chevronLeft" /></button>
      <h3 style={{ margin: 0 }}>{t(MONTHS_LONG[mo])} {y}</h3>
      <button type="button" className="iconbtn" onClick={() => setCur(new Date(y, mo + 1, 1))} aria-label={t('Next month')}><Icon name="chevronRight" /></button>
    </div>
    <div className="small muted" style={{ textAlign: 'center' }}>{monthWs.length ? `${t(monthWs.length === 1 ? '{0} workout' : '{0} workouts', monthWs.length)} · ${fmtDur(monthMs)} · ${fmtVol(monthVol, st.unit)}` : t('No workouts this month')}</div>
    <div className="cal-grid">{['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(l => <div key={l} className="cal-h">{t(l)}</div>)}{cells}</div>
    <div className="cal-legend">
      <span><i style={{ background: 'var(--acc)' }} />{t('Trained')}</span>
      <span><i style={{ background: 'var(--label-3)' }} />{t('Planned')}</span>
      <span><i style={{ background: 'var(--orange)' }} />{t('Rescheduled')}</span>
    </div>
    <div className="small dim" style={{ textAlign: 'center', marginTop: 10 }}>{t('Tap a trained day for details · tap any other day to plan a session')}</div>
  </>
}
export const calendarSheet = start => ui().openSheet(close => <Calendar start={start} close={close} />)

/* ============================ selective workout export ============================ */
function WorkoutExportCalendar({ start, close }) {
  const drive = useDrive()
  const st = useStore(s => s.S)
  const [cur, setCur] = useState(() => {
    const d = start ? new Date(start + 'T12:00:00') : new Date()
    d.setDate(1)
    return d
  })
  const [selected, setSelected] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const y = cur.getFullYear(), mo = cur.getMonth()
  const workoutDates = new Set(st.workouts.map(workout => workout.d))
  const startOffset = (new Date(y, mo, 1).getDay() + 6) % 7
  const daysIn = new Date(y, mo + 1, 0).getDate()
  const monthWs = st.workouts.filter(workout => workout.d.startsWith(y + '-' + String(mo + 1).padStart(2, '0')))
  const cells = []
  for (let i = 0; i < startOffset; i++) cells.push(<div key={'e' + i} />)
  for (let d = 1; d <= daysIn; d++) {
    const iso = y + '-' + String(mo + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0')
    const available = workoutDates.has(iso)
    const on = selected.has(iso)
    cells.push(<button type="button" key={d} disabled={!available} aria-pressed={on}
      aria-label={t(on ? 'Deselect {0}' : 'Select {0}', fmtDate(iso, true))}
      className={'cal-d' + (available ? ' has' : '') + (on ? ' selected' : '') + (iso === todayISO() ? ' today' : '')}
      onClick={() => setSelected(current => {
        const next = new Set(current)
        if (next.has(iso)) next.delete(iso); else next.add(iso)
        return next
      })}>
      <span>{d}</span><i className={available ? 'done' : ''} />
    </button>)
  }

  const doExport = async (toDrive = false) => {
    if (!selected.size || busy) return
    setBusy(true)
    try {
      const backup = createWorkoutBackup(st, selected)
      const json = serializeBackup(backup)
      if (toDrive) {
        const dates = [...selected].sort()
        const [first, last] = workoutWeek(dates[0])
        const fullWeek = dates.at(-1) <= last && [...workoutDates].every(d => d < first || d > last || selected.has(d))
        const key = fullWeek ? first : await digestText(dates.join(','))
        const name = fullWeek ? first + '_' + last + '.json' : dates[0] + '_' + dates.at(-1) + '_' + key.slice(0, 8) + '.json'
        const client = await drive.access()
        let id = useStore.getState().S.driveExchange?.weeks?.[key]
        if (!id) {
          const [reserved] = await client.ids(1)
          drive.assertEnabled(drive.link.folder)
          drive.save(s => { s.driveExchange.weeks ||= {}; id = s.driveExchange.weeks[key] ||= reserved })
        }
        drive.assertEnabled(drive.link.folder)
        await client.exportWeek(drive.link, id, name, json)
      } else await deliverExport(json, backupFilename(todayISO()))
      close()
      toast(t(toDrive ? 'Saved to Google Drive' : 'Backup exported'))
    } catch (e) {
      if (!MOBILE) toast(toDrive ? t('Export failed') + ' · ' + e.message : t('Export failed'))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <h3>{t('Export workouts')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Select workout days to export')}</div>
    <div className="row between small muted" role="status" aria-live="polite">
      <span>{selected.size === 0 ? t('No days selected') : t(selected.size === 1 ? '{0} day selected' : '{0} days selected', selected.size)}</span>
      {selected.size > 0 && <button type="button" className="btn xs" onClick={() => setSelected(new Set())}>{t('Clear selection')}</button>}
    </div>
    <div className="row between calendar-nav" style={{ marginTop: 10, marginBottom: 2 }}>
      <button type="button" className="iconbtn" onClick={() => setCur(new Date(y, mo - 1, 1))} aria-label={t('Previous month')}><Icon name="chevronLeft" /></button>
      <h3 style={{ margin: 0 }}>{t(MONTHS_LONG[mo])} {y}</h3>
      <button type="button" className="iconbtn" onClick={() => setCur(new Date(y, mo + 1, 1))} aria-label={t('Next month')}><Icon name="chevronRight" /></button>
    </div>
    <div className="small muted" style={{ textAlign: 'center', marginTop: 8 }}>
      {monthWs.length ? `${t(monthWs.length === 1 ? '{0} workout' : '{0} workouts', monthWs.length)}` : t('No workouts this month')}
    </div>
    <div className="cal-grid">{['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(l => <div key={l} className="cal-h">{t(l)}</div>)}{cells}</div>
    <div className="small dim" style={{ textAlign: 'center', marginTop: 10 }}>{t('Only days with workouts can be selected.')}</div>
    <div className="export-calendar-actions">
      <Button type="button" variant="primary" icon="download" onClick={() => doExport()} disabled={!selected.size || busy}>
        {busy ? t('Exporting…') : t('Export JSON')}
      </Button>
      {drive.enabled && <Button type="button" variant="tinted" icon="drive" onClick={() => doExport(true)} disabled={!selected.size || busy}>{t('Save to Google Drive')}</Button>}
      {!selected.size && <div className="small dim" style={{ textAlign: 'center' }}>{t('Select at least one workout day to export.')}</div>}
    </div>
  </>
}
export const workoutExportSheet = start => ui().openSheet(close => <WorkoutExportCalendar start={start} close={close} />)

/* shared small workout row (used in lists) */
export function WorkoutRow({ w, onClick }) {
  const st = useStore(s => s.S)
  const glyph = glyphOf((st.routines.find(r => r.id === w.routineId) || {}).emoji)
  const Tag = onClick ? 'button' : 'div'
  return <Tag type={onClick ? 'button' : undefined} className="item" onClick={onClick}>
    <span className="lrow-i" style={{ width: 34, height: 34, borderRadius: 8, fontSize: 19 }}><Icon name={glyph} /></span>
    <div className="grow"><div className="tt">{w.name}</div>
      <div className="ss">{[fmtDate(w.d, true), ...durPart(w.end - w.start), t('{0} sets', setsDone(w)), fmtVol(w.vol, st.unit)].join(' · ')}</div></div>
    {w.prs && w.prs.length > 0 && <span className="pr"><Icon name="trophy" />{w.prs.length} PR</span>}
    <Icon name="chevronRight" className="chev" />
  </Tag>
}

/* ============================ workout lifecycle ============================ */
// Every entry point (Home today-row, StartChooser, tab-bar button) funnels
// through here. When no session is running, ask which routine to start so a
// stray tap never burns the bodyweight sheet + session setup; the confirm
// names the routine (or freestyle) and stays cancellable (locked:false via
// confirmSheet's kind:center default). An already-running session resumes
// instead — never a second confirm on top of it.
export function startFlow(routineId) {
  const st = S()
  if (st.active) { nav('/workout'); return }
  const r = routineId ? st.routines.find(x => x.id === routineId) : null
  const begin = () => {
    if (S().bodyweightCheckEnabled === false) beginWorkout(routineId, null)
    else bwSheet({ required: true, onDone: bw => beginWorkout(routineId, bw) })
  }
  // Intent prefetch: warm the first media of this routine while the confirm
  // sheet is on screen — non-blocking, so the dialog opens instantly.
  if (r?.ex) prefetchWorkoutMedia(r.ex)
  confirmSheet({
    title: t('Start workout?'),
    message: r
      ? t('Start {0}? You can log sets as you go.', r.name)
      : t('Start {0}? Pick exercises as you go.', t('Freestyle')),
    // Short button on purpose: the routine name is already in the message body above, and a
    // long routine name would stretch the primary button and crowd the dialog.
    confirmText: t('Start'),
    cancelText: t('Cancel'),
    onConfirm: begin,
  })
}
export function beginWorkout(routineId, bw) {
  const st = S()
  const r = routineId ? st.routines.find(x => x.id === routineId) : null
  // The prescription is applied as the session is built, so you walk up to the bar with the
  // right weight already on the screen instead of being told about it afterwards. `plan` is
  // kept on the entry purely so the workout can explain the number it chose.
  const entries = (r ? r.ex : []).map(cfg => buildWorkoutEntry(st, cfg, r))
  const startedAt = Date.now()
  // Warm first-exercise media ahead of the /workout mount — idle-scheduled,
  // so state commit + navigation below are never delayed by it.
  prefetchWorkoutMedia(entries)
  update(s => {
    s.active = { id: uid(), d: todayISO(), start: startedAt, lastRecordEditAt: startedAt, inactivityReminderSent: false, routineId, name: r ? r.name : t('Freestyle'), bw: bw || null, cur: 0, entries }
  }, false)
  useUI.getState().stopRest()
  nav('/workout')
}
/* ============================ TopWeight compatibility helpers ============================ */
// Active workout completion uses silentTopWeightCommit directly. These helpers retain the
// legacy explicit-confirmation rules for the isolated TopWeight sheet and are not part of the
// completion path.
export const TOP_WEIGHT_PROMPT = { UNLOGGED: 'unlogged-weight', PR: 'pr', OVER_RANGE: 'over-range' }
export function topWeightPromptReason(entry, prevBest, unit) {
  const maxSet = currentSessionHeaviestWeight(entry) ?? 0
  // A load above the ordinary control ceiling only fits the TopWeight range — confirm it.
  if (maxSet > weightBounds(unit).max) return TOP_WEIGHT_PROMPT.OVER_RANGE
  const prev = Number(prevBest) || 0
  // A heavier top set than anything on record deserves an explicit confirmation.
  if (maxSet > 0 && prev > 0 && maxSet > prev) return TOP_WEIGHT_PROMPT.PR
  // Completed sets with no weight are only suspicious against a known reference: a
  // previous best, an already-recorded top weight, or a programmed target. Without any
  // of those, silence stays honest — there is nothing to compare against.
  const targetW = Number(entry?.target?.weight)
  const hasReference = prev > 0 || Number(entry?.topW) > 0
    || (Number.isFinite(targetW) && targetW > 0)
  if (hasReference && (entry?.sets || []).some(s => setIsDone(s) && !(weightOfSet(s) > 0))) {
    return TOP_WEIGHT_PROMPT.UNLOGGED
  }
  return null
}
export function resolveTopWeightAction(entry, prevBest, unit) {
  const reason = topWeightPromptReason(entry, prevBest, unit)
  if (!reason) return { type: 'silent', value: currentSessionHeaviestWeight(entry) ?? 0 }
  return { type: 'prompt', reason, value: topWeightInitialValue(entry) }
}
// Silent TopWeight commit: persist the session max and advance exactly like a saved
// TopWeight would (next unit, or the finish prompt on the last unit) — without opening
// any sheet and without a toast. The finish path re-derives the same max from the done
// sets, so this stays consistent even if the session is finished another way.
export function silentTopWeightCommit(entryIdx) {
  const st = S()
  const A = st?.active
  const entry = A?.entries?.[entryIdx]
  if (!entry) return false
  const maxSet = currentSessionHeaviestWeight(entry) ?? 0
  const units = supersetUnits(A.entries)
  const unit = unitOf(units, entryIdx)
  const unitIdx = units.findIndex(u => u === unit)
  const isLastUnit = unitIdx === units.length - 1
  const unitDone = unit.every(i => A.entries[i].sets.every(s => projectSideSet(s).done))
  update(s => {
    if (!s.active?.entries?.[entryIdx]) return
    if (maxSet > 0) {
      s.active.entries[entryIdx].topW = maxSet
      const cur = s.exWeights[entry.id]
      if (!cur || maxSet > cur.w) s.exWeights[entry.id] = { w: maxSet, d: todayISO() }
    }
    touchActiveRecord(s.active)
    if (unitDone && !isLastUnit) s.active.cur = units[unitIdx + 1][0]
  }, false)
  if (unitDone && isLastUnit) workoutCompleteSheet()   // whole workout done → finish/continue prompt
  return true
}
function TopWeight({ entryIdx, reason, close }) {
  const st = useStore(s => s.S)
  const A = st.active
  // The workout can end underneath this sheet: finishing from the last exercise clears
  // `active`, and this re-renders before the sheet is torn down. Everything below is
  // read defensively and the sheet dismisses itself — reading A.entries straight took
  // the whole app down with it. Hooks still run unconditionally, so the bail-out has
  // to sit after every one of them.
  const entry = A ? A.entries[entryIdx] : null
  const ex = entry && EXIDX[entry.id]
  const maxSet = entry ? (currentSessionHeaviestWeight(entry) ?? 0) : 0
  const prevBest = entry ? Math.max((st.exWeights[entry.id] || {}).w || 0, bestWeightFor(st, entry.id)) : 0
  const [v, setV] = useState(entry ? topWeightInitialValue(entry) : 0)
  useEffect(() => { if (!entry) close() }, [!entry])

  const units = supersetUnits(A ? A.entries : [])
  const unit = entry ? unitOf(units, entryIdx) : []
  const unitDone = !!entry && unit.every(i => A.entries[i].sets.every(s => projectSideSet(s).done))
  const unitIdx = units.findIndex(u => u === unit)
  const isLastUnit = unitIdx === units.length - 1
  if (!entry || !ex) return null

  // This sheet only opens on an exception (see topWeightPromptReason), so the copy
  // always names what was detected. Saving records the weight and advances; skipping
  // closes WITHOUT saving anything — the session max still reaches the history through
  // the done sets when the workout is finished.
  const save = advance => {
    const n = savedTopWeight(v, st.unit, true)
    if (n === null) { toast(t('Enter a valid weight')); return }
    update(s => {
      s.active.entries[entryIdx].topW = n
      touchActiveRecord(s.active)
      const cur = s.exWeights[entry.id]
      s.exWeights[entry.id] = { w: Math.max(n, cur ? cur.w : 0), d: todayISO() }
    }, false)
    close()
    if (advance && unitDone) {
      if (isLastUnit) workoutCompleteSheet()               // whole workout done → finish/continue prompt
      else update(s => { s.active.cur = units[unitIdx + 1][0] }, false)
    } else toast(t('Tracked — next time starts at {0}', fmtWeight(S().exWeights[entry.id].w, true) + ' ' + st.unit))
  }
  const skip = () => {
    close()
    if (unitDone) {
      if (isLastUnit) workoutCompleteSheet()               // still done — skipping never blocks finishing
      else update(s => { s.active.cur = units[unitIdx + 1][0] }, false)
    }
  }
  const detectedLine = reason === TOP_WEIGHT_PROMPT.UNLOGGED
    ? t('Some completed sets have no weight yet.')
    : reason === TOP_WEIGHT_PROMPT.OVER_RANGE
      ? t('Above the usual {0} range — saved with the TopWeight range.', fmtWeight(weightBounds(st.unit).max, true) + ' ' + st.unit)
      : t('We detected {0} max.', fmtWeight(maxSet, true) + ' ' + st.unit)
  return <>
    {/* Split title: the exercise name owns the text (elegant 2-line clamp) and
        "Done" is a status chip — never one sentence, so long names like
        "Elevación de gemelos…" stay readable at 320px. */}
    <h3 className="capitalize row sheet-done-title"><span className="sheet-done-name">{exerciseName(ex)}</span><span className="tag acc done-chip"><Icon name="checkCircle" />{t('Done')}</span></h3>
    <div className="muted small">{detectedLine}{!unitDone && unit.length > 1 ? ' ' + t('Then finish the superset partner.') : ''}</div>
    <WeightInput value={v} setValue={setV} unit={st.unit} allowDecimals topWeight />
    <div style={{ height: 10 }} />
    {prevBest > 0 ? <div className="small dim" style={{ textAlign: 'center', marginBottom: 12 }}>{t('Previous best:')} {fmtWeight(prevBest, true)} {st.unit}{maxSet > prevBest && <span style={{ color: 'var(--yellow)' }}> — {t('new record!')}</span>}</div> : <div style={{ height: 4 }} />}
    {unitDone ? <>
      <Button variant="primary" trailingIcon={isLastUnit ? null : 'chevronRight'} onClick={() => save(true)}>{isLastUnit ? t('Save') : t('Save & next exercise')}</Button>
      <div style={{ height: 8 }} /><Button variant="ghost" className="dim" onClick={skip}>{t('Skip')}</Button>
    </> : <>
      <Button variant="primary" onClick={() => save(false)}>{t('Save weight')}</Button>
      <div style={{ height: 8 }} /><Button variant="ghost" className="dim" onClick={skip}>{t('Skip')}</Button>
    </>}
  </>
}
export const topWeightSheet = (entryIdx, reason) => ui().openSheet(close => <TopWeight entryIdx={entryIdx} reason={reason} close={close} />)

// Shown when the last exercise's last set is checked — finish, or keep going.
function WorkoutComplete({ close }) {
  return <div style={{ textAlign: 'center', padding: '8px 0' }}>
    <div className="acc-ink" style={{ fontSize: 44, display: 'flex', justifyContent: 'center' }}><Icon name="checkCircle" /></div>
    <h3 style={{ margin: '8px 0' }}>{t("That's the whole workout!")}</h3>
    <div className="muted small" style={{ marginBottom: 16 }}>{t('Every exercise done — great work. Finish up, or keep going and add another exercise.')}</div>
    <Button variant="primary" icon="flag" onClick={() => { close(); finishWorkout() }}>{t('Finish workout')}</Button>
    <div style={{ height: 8 }} />
    <Button onClick={() => { close(); useUI.getState().toast(t('Keep going — tap “+ Add exercise” below')) }}>{t('Continue workout')}</Button>
  </div>
}
export const workoutCompleteSheet = () => ui().openSheet(close => <WorkoutComplete close={close} />, { kind: 'center' })

function FinishSummary({ w, prs, e1prs = [], close }) {
  const st = useStore(s => s.S)
  // .finish-compact keeps every size override scoped to this sheet — the global
  // .tiles/.tile/.bodymap rules below are untouched. The inner max-height plus
  // overflow lets tall content (PR list + body map) scroll inside a small
  // viewport instead of pushing the "Nice!" button off-screen.
  return <div className="finish-compact" style={{ textAlign: 'center', padding: '8px 0' }}>
    <div className="acc-ink" style={{ fontSize: 32, display: 'flex', justifyContent: 'center' }}><Icon name="trophy" /></div>
    <h3 style={{ margin: '6px 0' }}>{t('Workout complete!')}</h3>
    <div className="tiles" style={{ textAlign: 'left' }}>
      <div className="tile"><div className="l">{t('Duration')}</div><div className="v">{fmtDur(w.end - w.start)}</div></div>
      <div className="tile"><div className="l">{t('Volume')}</div><div className="v">{fmtVol(w.vol, st.unit)}</div></div>
      <div className="tile"><div className="l">{t('Sets')}</div><div className="v">{setsDone(w)}</div></div>
      <div className="tile"><div className="l">{t('PRs')}</div><div className="v">{prs.length || '—'}</div></div>
    </div>
    {(prs.length > 0 || e1prs.length > 0) && <div style={{ textAlign: 'left', marginBottom: 8 }}>
      {prs.map(id => <div key={id} className="small accent capitalize row" style={{ gap: 5 }}><Icon name="trophy" style={{ fontSize: 13 }} />{t('New PR:')} {EXIDX[id] ? exerciseName(EXIDX[id]) : id}</div>)}
      {e1prs.map(p => <div key={p.id} className="small accent capitalize row" style={{ gap: 5 }}><Icon name="chartLine" style={{ fontSize: 13 }} />{t('Best estimated 1RM:')} {EXIDX[p.id] ? exerciseName(EXIDX[p.id]) : p.id} · {fmtNum(p.est)} {st.unit}</div>)}
    </div>}
    <h4 className="sec" style={{ textAlign: 'left', margin: '8px 0 6px' }}>{t('What you just trained')}</h4>
    <BodyMap load={loadOfWorkouts([w])} body={st.body} />
    <div style={{ height: 8 }} />
    <Button variant="primary" onClick={() => { close(); nav('/home') }}>{t('Nice!')}</Button>
  </div>
}
export function finishWorkout() {
  const A = S().active
  if (!A) return
  const done = setsDoneActive(A)
  const total = A.entries.reduce((n, e) => n + e.sets.length, 0)
  if (!done) { confirmSheet({ title: t('Nothing logged yet'), message: t('You haven’t checked off any sets. Finish the workout anyway?'), confirmText: t('Finish anyway'), onConfirm: doFinishWorkout }); return }
  if (done < total) { confirmSheet({ title: t('Finish early?'), message: t(total - done === 1 ? '{0} set still unchecked. Finish the workout now?' : '{0} sets still unchecked. Finish the workout now?', total - done), confirmText: t('Finish workout'), onConfirm: doFinishWorkout }); return }
  doFinishWorkout()
}
function doFinishWorkout() {
  const st = S()
  const A = st.active
  if (!A) return
  const prs = []
  const e1prs = []
  A.entries.forEach(e => {
    const mx = Math.max(0, ...e.sets.filter(s => projectSideSet(s).done).map(weightOfSet))
    if (mx > 0 && mx > bestWeightFor(st, e.id)) prs.push(e.id)
    // A heavier estimate without a heavier top set is its own kind of progress —
    // same weight for more reps. Reported separately so it can't be read as a load PR.
    const rec = is1RMRecord(st, e.id, e)
    if (rec && !prs.includes(e.id)) e1prs.push({ id: e.id, ...rec })
  })
  const w = {
    id: A.id, d: A.d, start: A.start, end: Date.now(), routineId: A.routineId, name: A.name, bw: A.bw,
    // `target` (what the session prescribed) is kept alongside the sets: without it a
    // finished workout cannot say whether it hit its reps, and a timed session reads back
    // as "0 reps". It is what the progression engine works from.
    entries: A.entries.map(e => copyHistoryEntry({ id: e.id, sets: e.sets, topW: e.topW || null, target: e.target || null, note: e.note })).filter(keepHistoryEntry),
    prs
  }
  w.vol = workoutVolume(w)
  update(s => {
    w.entries.forEach(e => {
      const mx = Math.max(0, ...e.sets.filter(x => projectSideSet(x).done).map(weightOfSet), e.topW || 0)
      if (mx > 0) { const cur = s.exWeights[e.id]; if (!cur || mx > cur.w) s.exWeights[e.id] = { w: mx, d: w.d } }
    })
    s.workouts.push(w)
    s.active = null
  })
  useUI.getState().stopRest()
  beep(snd(), 880, 0.15); beep(snd(), 1100, 0.15, 0.18); beep(snd(), 1320, 0.3, 0.36)
  ui().openSheet(close => <FinishSummary w={w} prs={prs} e1prs={e1prs} close={close} />, { kind: 'center', locked: true })
}
