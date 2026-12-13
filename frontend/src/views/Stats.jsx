import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { EXIDX, exerciseName } from '../lib/exercises.js'
import { lastBW, streakWeeks, setLabel, modeOf, effortOf } from '../lib/history.js'
import { fmtNum, fmtDate, fmtVol, todayISO, weekKey } from '../lib/format.js'
import { t, sideLabel } from '../lib/i18n.js'
import { bwSheet, goalSheet, calendarSheet, workoutDetailSheet, WorkoutRow, bwDeltaColor } from '../sheets.jsx'
import ProgressChart from '../components/ProgressChart.jsx'
import Heatmap from '../components/Heatmap.jsx'
import Icon from '../components/Icon.jsx'
import BodyMap, { BodyMapLegend } from '../components/BodyMap.jsx'
import { loadOfWorkouts, rankOf, MUSCLE_NAME } from '../lib/muscles.js'
import { easierWork, muscleWeeks, rangeStart, repRecords, repTargets } from '../lib/progress.js'
import { e1rmSeries, bestEstimate, usesSessionWeight, validBodyweight } from '../lib/onerm.js'
import { projectSideSet, weightOfSet, hasBothSides, isBw } from '../lib/history.js'
import { workoutChartPoint } from '../lib/workout-time.js'
import {
  hasEffort, displayScale, scaleName, toScale, avgRir, effortSummary, effortWeeks,
  effortHistogram, isHardSet, HARD_RIR
} from '../lib/effort.js'
import { Button, Segmented, SelectRow, useScrolled } from '../components/ui.jsx'
import {
  STATS_PROGRESS_STORAGE_KEY, loadCalculatorState, saveCalculatorState, sanitizeStatsProgressState,
} from '../lib/calculator-storage.js'

const sentenceCaseFirst = value => String(value ?? '').replace(/\p{L}/u, char => char.toUpperCase())

// Which muscles the training in a window actually hit — and, the point of the card,
// which ones it keeps missing. Shading is relative within the window (lib/muscles.js).
function WeeklySets({ workouts, hard }) {
  const weeks = muscleWeeks(workouts, todayISO(), hard ? isHardSet : null)
  const rows = [...new Set(weeks.flatMap(w => Object.keys(w.load)))]
    .sort((a, b) => (weeks[0].load[b] || 0) - (weeks[0].load[a] || 0))
  if (!rows.length) return null
  return <details className="progress-extra">
    <summary>{hard ? t('Weekly hard sets') : t('Weekly sets by muscle')}</summary>
    <div className="small muted">{t('Weeks start on Monday. Current week in progress.')}</div>
    <table className="progress-table tnum">
      <thead><tr><th>{t('Muscle')}</th>{weeks.map((w, i) => <th key={w.d}>{i ? fmtDate(w.d) : t('Now')}</th>)}</tr></thead>
      <tbody>{rows.map(m => <tr key={m}><th scope="row">{t(MUSCLE_NAME[m])}</th>
        {weeks.map(w => <td key={w.d}>{fmtNum(w.load[m] || 0)}</td>)}</tr>)}</tbody>
    </table>
    <div className="small muted">{t('Weighted sets like the map. Primary 1, secondary 0.4. Unilateral pairs count once.')}</div>
  </details>
}

function RepBests({ points, weighted, unit }) {
  const records = repRecords(points, weighted)
  if (!records.size) return null
  return <details className="progress-extra">
    <summary>{weighted ? t('Added load records') : t('Rep records')}</summary>
    <div className="small muted">{t('Highest load completed at exactly these reps in this period.')}</div>
    <table className="progress-table tnum">
      <thead><tr><th>{t('Reps')}</th><th>{weighted ? t('Added load') : t('Weight')} · {unit}</th>
        {weighted && <th>{t('Total')} · {unit}</th>}<th>{t('Date')}</th></tr></thead>
      <tbody>{repTargets.map(r => {
        const rec = records.get(r)
        return <tr key={r}><th scope="row">{r}</th>
          <td>{rec ? (weighted ? '+' : '') + fmtNum(rec.w) : '–'}</td>
          {weighted && <td>{validBodyweight(rec?.bw) ? fmtNum(rec.bw + rec.w) : '–'}</td>}
          <td>{rec ? fmtDate(rec.d) + ' ’' + rec.d.slice(2, 4) : '–'}</td></tr>
      })}</tbody>
    </table>
  </details>
}

function MuscleBalance({ S }) {
  const [win, setWin] = useState(7)
  const [hard, setHard] = useState(false)
  const [sel, setSel] = useState(null)
  const now = Date.now()
  const inWin = S.workouts.filter(w =>
    win === 0 ? true
      : win === 7 ? weekKey(w.d) === weekKey(todayISO())
        : (w.start || new Date(w.d).getTime()) > now - win * 86400000)
  // Counting only the sets taken near failure turns the map from "where did the volume go"
  // into "where did the stimulus go" — a muscle can lead on sets and still never be trained
  // hard. Offered only when the window holds ratings at all, since with none the hard map
  // would just be empty and read as "you trained nothing".
  const rated = inWin.some(w => w.entries.some(e => e.sets.some(s => projectSideSet(s).done && isHardSet(projectSideSet(s)))))
  const on = hard && rated
  const load = loadOfWorkouts(inWin, on ? isHardSet : null)
  const { worked, missed } = rankOf(load)
  const top = worked.slice(0, 4)
  const max = worked.length ? load[worked[0]] : 0
  const sets = m => Math.round((load[m] || 0) * 10) / 10

  return <div className="card">
    <div className="row between" style={{ marginBottom: 8 }}>
      <h2 style={{ margin: 0 }}>{t('Muscle balance')} <span className="dim" style={{ textTransform: 'none', letterSpacing: 0 }}>· {on ? t('by hard sets') : t('by sets worked')}</span></h2>
      {rated && <Button size="sm" icon="flame" style={on ? { color: 'var(--yellow)' } : undefined}
        onClick={() => { setHard(h => !h); setSel(null) }}>{on ? t('Hard') : t('All')}</Button>}
    </div>
    <Segmented className="seg-range" value={win} onChange={v => { setWin(v); setSel(null) }}
      options={[{ value: 7, label: t('Week') }, { value: 30, label: '30d' }, { value: 90, label: '90d' }, { value: 0, label: t('All') }]} />
    {inWin.length ? <>
      <BodyMap className="tappable" load={load} body={S.body} selected={sel}
        onMuscle={m => setSel(s => (s === m ? null : m))} />
      <BodyMapLegend />
      {sel && <div className="mrow" style={{ borderTop: 'var(--hair) solid var(--sep)', marginTop: 4, paddingTop: 10 }}>
        <span className="nm"><b>{t(MUSCLE_NAME[sel])}</b></span>
        <span className="v">{sets(sel) ? t('{0} sets', fmtNum(sets(sel))) : on ? t('no hard sets') : t('not trained')}</span>
      </div>}
      {!sel && top.map(m => <div key={m} className="mrow">
        <span className="nm">{t(MUSCLE_NAME[m])}</span>
        <span className="bar"><i style={{ width: Math.round(load[m] / max * 100) + '%', background: on ? 'var(--yellow)' : undefined }} /></span>
        <span className="v">{t('{0} sets', fmtNum(sets(m)))}</span>
      </div>)}
      {missed.length > 0 && <>
        <h4 className="sec" style={{ marginTop: 12 }}>{on ? t('No hard sets in this period') : t('Not trained in this period')}</h4>
        <div className="mchips">{missed.map(m => <span key={m} className="mchip miss">{t(MUSCLE_NAME[m])}</span>)}</div>
      </>}
      {!missed.length && worked.length > 0 &&
        <div className="muted small" style={{ marginTop: 10 }}>{on
          ? t('Every muscle group got at least one hard set in this period.')
          : t('Every muscle group got some work in this period.')}</div>}
    </> : <div className="muted small">{t('No workouts in this period yet.')}</div>}
    <WeeklySets workouts={S.workouts} hard={on} />
  </div>
}

// How hard the training was — the half of the picture a volume chart cannot show. Everything
// is computed in RIR (lib/effort.js) and converted to whichever scale this profile reads.
// Every number carries how much of the training it speaks for: rating is optional and off by
// default, so a partly rated history is the normal case, and an average without its
// denominator would quietly speak for sets that were never rated.
function EffortCard({ S }) {
  const [win, setWin] = useState(90)
  const kind = displayScale(S)
  const hd = scaleName(kind)
  const sum = effortSummary(S, win)
  const weeks = effortWeeks(S, win)
  const hist = effortHistogram(S, win)
  const maxBin = Math.max(1, ...hist.map(b => b.n))
  // The week's set count rides along in the tooltip, because the pair is the reading:
  // volume up with effort up is fatigue piling up, volume up with effort flat is adaptation.
  const pts = weeks.map(w => ({ t: w.t, y: toScale(kind, w.rir), note: t('{0} sets', w.sets) }))
  // Bins run hardest-first in both scales: RIR 0 and RPE 10 are the same set.
  const binLabel = b => kind === 'rpe' ? (b.tail ? '≤ 6' : String(10 - b.rir)) : (b.tail ? b.rir + '+' : String(b.rir))

  return <div className="card">
    <h2>{t('Effort')} <span className="dim" style={{ textTransform: 'none', letterSpacing: 0 }}>· {t('how close to failure')}</span></h2>
    <Segmented className="seg-range" value={win} onChange={setWin}
      options={[{ value: 30, label: '30d' }, { value: 90, label: '90d' }, { value: 365, label: '1Y' }, { value: 0, label: t('All') }]} />
    {sum.rated === 0 ? <div className="muted small">{t('No rated sets in this period.')}</div> : <>
      <div className="row between" style={{ alignItems: 'flex-end', gap: 12 }}>
        <div>
          <div className="stat-v">{sum.avg == null ? '—' : fmtNum(toScale(kind, sum.avg)) + ' ' + hd}</div>
          <div className="small dim">{t('average effort')}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="stat-v" style={{ color: 'var(--yellow)' }}>{sum.hardPct == null ? '—' : Math.round(sum.hardPct * 100) + '%'}</div>
          <div className="small dim">{t('at {0} {1} or harder', hd, fmtNum(toScale(kind, HARD_RIR)))}</div>
        </div>
      </div>
      <div className="small dim" style={{ marginTop: 8 }}>{t('{0} of {1} finished sets rated', sum.rated, sum.done)}</div>
      {effortOf(S) === 'none' && <div className="small" style={{ color: 'var(--yellow)', marginTop: 4 }}>
        {t('Effort per set is switched off — turn it on in Settings to keep rating.')}
      </div>}
      {pts.length > 1 && <>
        <h4 className="sec" style={{ marginTop: 12 }}>{t('Week by week')}</h4>
        <div className="chart"><ProgressChart key={win} points={pts} h={140} unit={hd} color="var(--yellow)" invert={kind === 'rir'} /></div>
      </>}
      <h4 className="sec" style={{ marginTop: 12 }}>{t('Where the sets land')}</h4>
      {hist.map(b => <div key={b.rir} className="mrow effort">
        <span className="nm tnum">{hd} {binLabel(b)}</span>
        <span className="bar" aria-hidden="true"><i style={{ width: Math.round(b.n / maxBin * 100) + '%', background: b.rir <= HARD_RIR ? 'var(--yellow)' : 'var(--label-3)' }} /></span>
        <span className="v tnum">{b.n ? b.n + ' · ' + Math.round(b.pct * 100) + '%' : '—'}</span>
      </div>)}
      <div className="small dim" style={{ marginTop: 8 }}>
        {t('Most working sets belong close to failure without living there — half at the floor and half at the top average out to a healthy-looking middle.')}
      </div>
    </>}
  </div>
}

// Stats = the analytics hub: all charts, progress and history live here.
export default function Stats() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const [initialProgress] = useState(() => loadCalculatorState(STATS_PROGRESS_STORAGE_KEY,
    { range: 90, exId: null, exMetric: 'top' }, sanitizeStatsProgressState))
  const [range, setRange] = useState(initialProgress.range)
  const [exId, setExId] = useState(initialProgress.exId)
  const [exMetric, setExMetric] = useState(initialProgress.exMetric)

  useEffect(() => {
    saveCalculatorState(STATS_PROGRESS_STORAGE_KEY, { range, exId, exMetric })
  }, [range, exId, exMetric])
  const now = Date.now()
  const anyEffort = hasEffort(S)
  const kind = displayScale(S)
  const hd = scaleName(kind)

  const bwPts = S.bodyweight.filter(b => range === 0 || (b.t || new Date(b.d).getTime()) > now - range * 86400000)
    .map(b => ({ t: b.t || new Date(b.d).getTime(), y: b.w, d: b.d }))
  const bw30 = S.bodyweight.filter(b => (b.t || new Date(b.d).getTime()) > now - 30 * 86400000)
  const bwDelta30 = bw30.length > 1 ? bw30[bw30.length - 1].w - bw30[0].w : null
  const monthW = S.workouts.filter(w => w.d.slice(0, 7) === todayISO().slice(0, 7)).length

  const exHist = [...new Set(S.workouts.flatMap(w => w.entries.map(e => e.id)))].filter(id => EXIDX[id]).sort((a, b) => exerciseName(EXIDX[a]).localeCompare(exerciseName(EXIDX[b])))
  const curEx = exId && exHist.includes(exId) ? exId : exHist[0] || null
  const [selectedSide, setSelectedSide] = useState('left')
  const [adjust, setAdjust] = useState(false)
  const [months, setMonths] = useState(0)
  const today = todayISO()
  const since = rangeStart(today, months)
  const sessions = curEx ? S.workouts.map(w => ({
    w, entries: w.entries.filter(e => e.id === curEx && e.sets.some(s =>
      hasBothSides(s) ? s.left.done || s.right.done : s.done))
  })).filter(p => p.entries.length).sort((a, b) =>
    a.w.d.localeCompare(b.w.d) || (a.w.start || 0) - (b.w.start || 0)) : []
  const visible = sessions.filter(({ w }) => w.d >= since && w.d <= today)
  const latest = (visible.at(-1) ?? sessions.at(-1))?.entries.at(-1)
  const weighted = usesSessionWeight(curEx)
  const config = { ...latest?.target, id: curEx }
  const curMode = modeOf(config)
  const curCardio = curMode === 'cardio'
  const curTimed = curMode === 'time'
  const split = curMode === 'reps' && latest?.sets.some(hasBothSides)
  const side = split ? selectedSide : null
  const exUnit = curCardio ? 'km/h' : curTimed ? 's' : S.unit
  const exPts = []
  let exBest = 0
  for (const { w, entries } of visible) {
    const sets = entries.filter(e => modeOf({ ...e.target, id: curEx }) === curMode &&
      isBw({ ...e.target, id: curEx }) === isBw(config)).flatMap(e => e.sets)
      .map(s => hasBothSides(s) ? (side ? s[side] : null) : side ? null : s)
      .filter(s => s?.done)
    if (!sets.length) continue
    const mx = Math.max(0, ...sets.map(s => curCardio ? s.speed || 0 : curTimed ? s.sec || 0 : weightOfSet(s)))
    exPts.push(workoutChartPoint(w, mx, { sets, target: config, bw: w.bw }))
    exBest = Math.max(mx, exBest)
  }
  const canEstimate = curMode === 'reps' && (weighted || !isBw(config))
  const history = { workouts: visible.map(({ w }) => w) }
  const opts = { side, bilateralOnly: !side, bodyweightMode: isBw(config) }
  const rawPoints = canEstimate ? e1rmSeries(history, curEx, undefined, opts) : []
  const adjusted = rawPoints.length ? e1rmSeries(history, curEx, undefined, { ...opts, adjust: true }) : []
  const easier = canEstimate ? easierWork(exPts, weighted) : null
  const missingBW = weighted && exPts.some(p => !validBodyweight(p.bw))
  const useAdjusted = adjust && adjusted.length > 0
  const e1Pts = useAdjusted ? adjusted : rawPoints
  const e1Best = bestEstimate(e1Pts)
  const showE1 = e1Pts.length > 0
  // Effort on this exercise, per session. It rides on the top-set curve as well as having a
  // curve of its own, because the two only mean something together: the same weight moved
  // with more left in the tank is progress a weight-only chart draws as a flat line.
  const exRir = exPts.map(p => avgRir(p.sets))
  const showEff = exRir.some(v => v != null)
  const effPts = exPts.map((p, i) => (exRir[i] == null ? null : { t: p.t, y: toScale(kind, exRir[i]), d: p.d })).filter(Boolean)
  const onE1 = showE1 && exMetric === 'e1rm'
  const onEff = showEff && exMetric === 'effort'
  const exList = (onE1 ? e1Pts : onEff ? exPts.filter((_, i) => exRir[i] != null) : exPts).slice(-5).reverse()
  const scrolled = useScrolled()
  const topPts = exPts.map((p, i) => ({
    t: p.t, y: p.y, d: p.d,
    note: exRir[i] == null ? undefined : hd + ' ' + fmtNum(toScale(kind, exRir[i]))
  }))
  const exOpts = [{ value: 'top', label: weighted ? t('Added load') : t('Top set') }]
  if (showE1) exOpts.push({ value: 'e1rm', label: t('Est. 1RM') })
  if (showEff) exOpts.push({ value: 'effort', label: t('Effort') })

  return <>
    <div className={'hdr page' + (scrolled ? ' scrolled' : '')}><div><h1>{t('Stats')}</h1><div className="sub">{t('Progress & history')}</div></div>
      <button className="iconbtn" onClick={() => nav('/history')} aria-label={t('History')}><Icon name="history" /></button></div>

    <div className="tiles">
      <div className="tile"><div className="l"><Icon name="dumbbell" />{t('Workouts')}</div><div className="v">{S.workouts.length}</div></div>
      <div className="tile"><div className="l"><Icon name="calendar" />{t('This month')}</div><div className="v">{monthW}</div></div>
      <div className="tile"><div className="l"><Icon name="flame" />{t('Week streak')}</div><div className="v">{streakWeeks(S)}</div></div>
      <div className="tile"><div className="l"><Icon name="scale" />{t('Weight 30d')}</div><div className="v" style={{ fontSize: 22, color: bwDelta30 === null ? 'inherit' : bwDeltaColor(bwDelta30, (lastBW(S) || {}).w || 0) }}>{bwDelta30 === null ? '—' : (bwDelta30 > 0 ? '+' : '') + fmtNum(bwDelta30) + ' ' + S.unit}</div></div>
    </div>

    <div className="card">
      <h2>{t('Activity — last 12 months')} <span className="dim" style={{ textTransform: 'none', letterSpacing: 0 }}>· {t('by time trained')}</span></h2>
      <Heatmap S={S} onDay={iso => { const ws = S.workouts.filter(w => w.d === iso); if (ws.length === 1) workoutDetailSheet(ws[0]); else if (ws.length) calendarSheet(iso) }} />
    </div>

    {S.workouts.length > 0 && <MuscleBalance S={S} />}
    {anyEffort && <EffortCard S={S} />}

    <div className="cols">
      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>{t('Body weight')}</h2>
          <div className="row" style={{ gap: 8 }}>
            <Button size="sm" icon="target" style={S.targetW ? { color: 'var(--yellow)' } : undefined} onClick={goalSheet}>{S.targetW ? fmtNum(S.targetW) : t('Goal')}</Button>
            <Button size="sm" icon="plus" onClick={() => bwSheet()}>{t('Log')}</Button>
          </div>
        </div>
        <Segmented className="seg-range" value={range} onChange={setRange}
          options={[{ value: 30, label: '1M' }, { value: 90, label: '3M' }, { value: 365, label: '1Y' }, { value: 0, label: t('All') }]} />
        <div className="chart"><ProgressChart key={range} points={bwPts} h={160} unit={S.unit} goal={S.targetW} /></div>
      </div>

      <div className="card exercise-progress">
        <h2>{t('Exercise progress')}</h2>
        {exHist.length ? <>
          <div className="sect-b exercise-progress-selector" style={{ marginBottom: 10 }}>
            <SelectRow className="exercise-progress-row" title={t('Exercise')} sheetTitle={t('Exercise progress')} value={curEx} onChange={setExId} searchable tall
              options={exHist.map(id => ({ value: id, label: sentenceCaseFirst(exerciseName(EXIDX[id])) }))} />
          </div>
          <Segmented className="seg-range period-filter" value={months} onChange={setMonths}
            options={[1, 3, 6, 12, 0].map(value => ({ value, label: value ? value + 'M' : t('All') }))} />
          {split && <Segmented className="seg-range" value={selectedSide} onChange={setSelectedSide}
            options={['left', 'right'].map(value => ({ value, label: sideLabel(value).name }))} />}
          {exPts.length === 0 ? <div className="muted small" style={{ marginTop: 16 }}>{t('No workouts in this period yet.')}</div> : <>
          {exOpts.length > 1 && <Segmented className="seg-range" value={onEff ? 'effort' : onE1 ? 'e1rm' : 'top'} onChange={setExMetric} options={exOpts} />}
          {onE1 && <div className="small muted" style={{ marginTop: 8 }}>
            {adjusted.length > 0 && <label className="row" style={{ gap: 8, minHeight: 40 }}>
              <input type="checkbox" checked={useAdjusted} onChange={e => setAdjust(e.target.checked)} />
              {t('Adjust for logged RPE/RIR')}
            </label>}
            {useAdjusted ? t('Epley with reserve, capped at 12 reps. Rated sets only.') : t('Epley, 1–12 reps. No effort adjustment.')}
          </div>}
          <div className="chart">
            {onEff
              ? <ProgressChart points={effPts} h={150} unit={hd} color="var(--yellow)" invert={kind === 'rir'} />
              : <ProgressChart points={onE1 ? e1Pts.map(p => ({ ...p, note: weighted ? t('Added') + ' +' + fmtNum(p.estimatedAdded) + ' ' + S.unit : fmtNum(p.w) + ' × ' + p.r })) : topPts} h={150} unit={exUnit} color="var(--blue)" />}
          </div>
          <div className="small muted ex-note">
            {onE1 && weighted ? t('Estimated total 1RM') : onEff ? t('Average effort per workout') : curCardio ? t('Top speed per workout') : curTimed ? t('Longest hold per workout') : weighted ? t('Added load') : t('Best set weight per workout')}
            {!onEff && <> · {t('Best in period')} <b className="accent">{fmtNum(onE1 ? e1Best.est : exBest)} {exUnit}</b></>}
          </div>
          {onE1 && <div className="small muted ex-note">
            {fmtDate(e1Best.d)} · {fmtNum(e1Best.w)} {S.unit} × {e1Best.r}
            {useAdjusted && ' · ' + hd + ' ' + fmtNum(toScale(kind, e1Best.rir))}
            {weighted && <> · {t('Estimated added load')} <b>+{fmtNum(e1Best.estimatedAdded)} {S.unit}</b></>}
          </div>}
          {missingBW && <div className="small muted ex-note">{t('Sessions without body weight are excluded from 1RM.')}</div>}
          {!weighted && !onEff && curMode === 'reps' && isBw(config) && <div className="small dim ex-note">{t('Added load only. No 1RM from added load alone.')}</div>}

          {easier && <div className="progress-insight small">
            <b>{t('Same work, less effort')}</b>
            <div>{weighted ? '+' : ''}{fmtNum(easier.w)} {S.unit} × {easier.r} · {hd} {fmtNum(toScale(kind, easier.from))} → {fmtNum(toScale(kind, easier.to))}</div>
            <div className="muted">{fmtDate(easier.d)} → {fmtDate(exPts.at(-1).d)} · {easier.n === 1 ? t('1 set') : t('{0} sets', easier.n)}</div>
          </div>}
          <details className="progress-extra">
            <summary>{t('Session details')} · {exList.length}</summary>
            {exList.map((p, i) => <div key={i} className="ex-hist-row small" style={{ padding: '7px 0' }}>
              <span className="muted ex-hist-date tnum">{fmtDate(p.d, true)}</span>
              <span className="ex-sets tnum">{onE1 ? <span>
                {weighted ? '(' + fmtNum(p.bw) + ' + ' + fmtNum(p.added) + ')' : fmtNum(p.w)} × {p.r}
                {p.rir != null && ' · ' + hd + ' ' + fmtNum(toScale(kind, p.rir))} → <b>{fmtNum(p.y)} {S.unit}</b>
                {weighted && <><br /><span className="muted">{t('Estimated added load')} +{fmtNum(p.estimatedAdded)} {S.unit}</span></>}
              </span> : onEff ? <b>{hd} {fmtNum(toScale(kind, avgRir(p.sets)))}</b>
                : p.sets.map((s, j) => <span key={j} className="ex-set">{setLabel(curEx, s, p.target)}</span>)}</span>
            </div>)}
          </details>
          {canEstimate && <RepBests points={exPts} weighted={weighted} unit={S.unit} />}
          </>}
        </> : <><div className="muted small">{t('Finish your first workout to see progress curves here.')}</div>
          <Button variant="tinted" size="sm" icon="play" style={{ marginTop: 12 }} onClick={() => nav('/workout')}>{t('Start your first workout')}</Button></>}
      </div>
    </div>

    {S.workouts.length > 0 && <>
      <div className="row between" style={{ marginBottom: 10 }}>
        <h4 className="sec" style={{ margin: 0 }}>{t('Recent workouts')}</h4>
        <Button size="sm" variant="ghost" trailingIcon="chevronRight" onClick={() => nav('/history')}>{t('All')} {S.workouts.length}</Button>
      </div>
      <div className="list">{[...S.workouts].reverse().slice(0, 6).map(w => <WorkoutRow key={w.id} w={w} onClick={() => workoutDetailSheet(w)} />)}</div>
    </>}
  </>
}
