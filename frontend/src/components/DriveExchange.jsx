import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { todayISO } from '../lib/format.js'
import { authorizeDrive, driveFiles, loadDriveLogin, workoutWeek } from '../lib/drive-exchange.js'
import { createWorkoutBackup, serializeBackup } from '../lib/export.js'
import { parsePlan } from '../lib/plan-share.js'
import { planImportSheet } from '../sheets.jsx'
import { Section, Switch } from './ui.jsx'

export function DriveExchange({ user }) {
  const link = useStore(s => s.S.driveExchange)
  const workouts = useStore(s => s.S.workouts)
  const [day, setDay] = useState(todayISO)
  const [client, setClient] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const session = useRef(null)
  const [expires, setExpires] = useState(0)
  const lock = useRef(false)
  const mounted = useRef(true)
  const [start, end] = workoutWeek(day)
  const dates = workouts.filter(w => w.d >= start && w.d <= end).map(w => w.d)
  useEffect(() => {
    mounted.current = true
    let cancelled = false
    api('/api/config').then(config => {
      if (!cancelled) setClient(config.google_drive_client_id || '')
    }).catch(() => {})
    return () => { cancelled = true; mounted.current = false; session.current = null }
  }, [])
  useEffect(() => {
    if (client) loadDriveLogin().then(() => setReady(true)).catch(e => setStatus(e.message))
  }, [client])
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => { session.current = null; setExpires(0) }, Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires])

  if (!client) return null
  const active = () => mounted.current && useStore.getState().user?.id === user.id
  function save(fn) {
    if (!active() || !useStore.getState().update(fn, true, { keepDraftOnError: false })) throw new Error(t('Could not save'))
  }
  async function run(action) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setStatus('')
    try {
      if (action === 'connect') {
        const grant = await authorizeDrive(client)
        if (!active()) return
        session.current = driveFiles(grant.access_token)
        setExpires(Date.now() + Number(grant.expires_in) * 1000)
      } else if (!session.current || Date.now() >= expires || !useStore.getState().S.driveExchange?.enabled) {
        return
      }
      const drive = session.current
      let config = useStore.getState().S.driveExchange
      if (!config) {
        const [folder, plan] = await drive.ids(2)
        save(s => { s.driveExchange = { folder, plan, weeks: {} } })
        config = useStore.getState().S.driveExchange
      }
      if (!active()) return
      await drive.connect(config, user.name)
      if (!active()) return
      if (action === 'export') {
        const json = serializeBackup(createWorkoutBackup(useStore.getState().S, dates))
        let id = config.weeks[start]
        if (!id) {
          ;[id] = await drive.ids(1)
          save(s => { s.driveExchange.weeks[start] = id })
        }
        await drive.exportWeek(config, id, start + '_' + end + '.json', json)
        setStatus(t('Week saved to Drive'))
      } else if (action === 'import') {
        const raw = await drive.readPlan(config)
        if (!active()) return
        if (!raw.trim()) throw new Error(t('No plan in Drive yet'))
        const bundle = parsePlan(raw)
        if (!bundle.routineCount || bundle.dropped) throw new Error(t('Check the routines and exercise IDs in the plan'))
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))), byte => byte.toString(16).padStart(2, '0')).join('')
        if (!active()) return
        if (digest === useStore.getState().S.driveExchange?.imported) throw new Error(t('This plan has already been imported'))
        planImportSheet(bundle, { folder: config.folder, digest, owner: user.id })
      } else setStatus(t('Drive connected'))
    } catch (e) {
      if (action === 'connect' || e.status === 401 || e.status === 404) { session.current = null; setExpires(0) }
      if (active()) setStatus(e.message)
    } finally { lock.current = false; if (active()) setBusy(false) }
  }
  return <Section title="Google Drive">
    <div className="lrow" style={{ display: 'grid', gap: 10 }}>
      {!link || !expires ? <button className="btn" disabled={!ready || busy} onClick={() => run('connect')}>{t('Connect Google Drive')}</button> : <>
        <label>{t('Weekly exchange with Drive')} <Switch aria-label={t('Weekly exchange with Drive')} checked={!!link.enabled} disabled={busy}
          onChange={enabled => { try { save(s => { s.driveExchange.enabled = enabled }); setStatus('') } catch (e) { setStatus(e.message) } }} /></label>
        {link.enabled && <>
        <a href={'https://drive.google.com/drive/folders/' + encodeURIComponent(link.folder)} target="_blank" rel="noreferrer">{t('Open athlete folder')}</a>
        <label>{t('Training week')} <input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
        {day && <span>{start} – {end} · {t('{0} sessions', dates.length)}</span>}
        <button className="btn" disabled={!ready || busy || !day || !dates.length} onClick={() => run('export')}>{t('Save week to Drive')}</button>
        <button className="btn" disabled={!ready || busy} onClick={() => run('import')}>{t('Import next week from Drive')}</button>
        </>}
        <button className="btn" disabled={busy} onClick={() => { session.current = null; setExpires(0); setStatus('') }}>{t('Disconnect Google Drive')}</button>
      </>}
      <span role="status">{status}</span>
    </div>
  </Section>
}
