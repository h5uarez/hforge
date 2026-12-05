import { useEffect, useRef, useState } from 'react'
import { useUI } from '../store/useUI.js'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { DAYN, uid, exCount, isoOf } from '../lib/format.js'
import { t } from '../lib/i18n.js'
import { dayAssignSheet, chooseDrivePlan, loadStarterPlan, planToolsSheet } from '../sheets.jsx'
import { useDrive } from '../components/DriveProvider.jsx'
import { effectiveRoutineId } from '../lib/history.js'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'
import { glyphOf, DEFAULT_GLYPH } from '../lib/glyphs.js'

const pickerKey = 'hforge.pendingDrivePicker'
function storedPicker() {
  try { return JSON.parse(sessionStorage.getItem(pickerKey)) } catch { return null }
}

export default function Plan() {
  const nav = useNavigate()
  const drive = useDrive()
  const pending = useRef(null)
  const [choosing, setChoosing] = useState(false)
  useEffect(() => () => pending.current?.abort(), [drive.owner, drive.enabled, drive.link?.folder])
  // A standalone iPhone app may return in another browser window. Resume on
  // either the callback navigation or when the original app regains focus.
  useEffect(() => {
    if (!drive.enabled || !drive.persistent) return
    const action = new AbortController()
    let checking = false
    let retry
    async function resume() {
      if (checking || action.signal.aborted) return
      const hash = new URLSearchParams(location.hash.split('?')[1])
      const returned = hash.get('drivePick')
      const saved = storedPicker()
      const state = returned || (saved?.owner === drive.owner && saved.folder === drive.link.folder && saved.state)
      if (!state) return
      checking = true
      try {
        const result = await drive.pickerResult(state)
        if (action.signal.aborted) return
        if (result.status === 'processing' && !document.hidden) {
          clearTimeout(retry)
          retry = setTimeout(resume, 1000)
        }
        if (['pending', 'processing'].includes(result.status)) return
        if (returned) history.replaceState(history.state, '', location.pathname + location.search + '#/plan')
        if (saved?.state === state) sessionStorage.removeItem(pickerKey)
        if (result.status === 'selected') await chooseDrivePlan(drive, action.signal, result.id)
        else if (result.status === 'failed' || (returned && result.status === 'expired')) throw new Error(t('Google could not open this file. Try selecting it again.'))
      } catch (e) { if (!action.signal.aborted) useUI.getState().toast(e.message) }
      finally { checking = false }
    }
    const visible = () => { if (!document.hidden) resume() }
    resume()
    window.addEventListener('focus', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', visible)
    return () => {
      action.abort()
      clearTimeout(retry)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [drive.owner, drive.enabled, drive.persistent, drive.link?.folder])
  async function importFromDrive() {
    if (pending.current) return
    const action = new AbortController()
    pending.current = action
    setChoosing(true)
    try {
      if (drive.persistent && (navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches)) {
        const result = await drive.startPicker()
        if (action.signal.aborted) return
        sessionStorage.setItem(pickerKey, JSON.stringify({ state: result.state, owner: drive.owner, folder: drive.link.folder }))
        location.assign(result.url)
      } else await chooseDrivePlan(drive, action.signal)
    }
    catch (e) { if (!action.signal.aborted) useUI.getState().toast(e.message) }
    finally { pending.current = null; setChoosing(false) }
  }
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)

  const addRoutine = () => {
    const r = { id: uid(), name: t('New routine'), emoji: DEFAULT_GLYPH, ex: [] }
    update(s => { s.routines.push(r) })
    nav('/plan/r/' + r.id)
  }

  // Current local-calendar week's Monday and the per-display-day ISO helper. Each weekday
  // row in the schedule below is rendered with `effectiveRoutineId(S, isoFor(d))`, which
  // keeps the legacy `S.dayPlan[iso]` then `S.week[wd]` precedence active.
  const today = new Date()
  const monday = new Date(today)
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7))
  const isoFor = d => {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + (d === 0 ? 6 : d - 1))
    return isoOf(date)
  }

  return <>
    <div className="hdr">
      <div><h1>{t('Plan')}</h1><div className="sub">{t('Your weekly routine')}</div></div>
      <div className="row">
        <button type="button" className="iconbtn" onClick={planToolsSheet} aria-label={t('Import or share plan')} title={t('Import or share plan')}><Icon name="upload" /></button>
        {drive.enabled && <button type="button" className="iconbtn" disabled={choosing} onClick={importFromDrive} aria-label={t('Load from Google Drive')} title={t('Load from Google Drive')}><Icon name="drive" /></button>}
      </div>
    </div>

    <div className="cols"><div>
      <h4 className="sec">{t('Week schedule')}</h4>
      <div className="list">
          {[1, 2, 3, 4, 5, 6, 0].map(d => {
           // Explicit date overrides win over the recurring weekly assignment.
          const routineId = effectiveRoutineId(S, isoFor(d))
          const r = routineId ? S.routines.find(x => x.id === routineId) : null
          return <div key={d} className="item schedule-item" onClick={() => dayAssignSheet(d)}>
            <div className="grow"><div className="tt">{t(DAYN[d])}</div></div>
            {r ? <span className="tag acc schedule-routine"><Icon name={glyphOf(r.emoji)} /><span className="schedule-routine-name">{r.name}</span></span> : <span className="tag schedule-routine"><span className="schedule-routine-name">{t('Rest')}</span></span>}
            <Icon name="chevronRight" className="chev" /></div>
        })}
      </div>
    </div><div>
      <div className="row between" style={{ marginTop: 22, marginBottom: 10 }}>
        <h4 className="sec" style={{ margin: 0 }}>{t('Routines')}</h4>
        <Button size="sm" variant="tinted" icon="plus" onClick={addRoutine}>{t('New')}</Button>
      </div>
      {S.routines.length ? <div className="list">{S.routines.map(r => <div key={r.id} className="item" onClick={() => nav('/plan/r/' + r.id)}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        <Icon name="chevronRight" className="chev" /></div>)}</div> : <>
        <div className="empty"><div className="ico"><Icon name="clipboard" /></div>{t('No routines yet.')}<br />{t('Create one or load the starter plan.')}</div>
        <Button icon="sparkles" onClick={loadStarterPlan}>{t('Load starter plan (Push / Pull / Legs)')}</Button>
      </>}
    </div></div>
  </>
}
