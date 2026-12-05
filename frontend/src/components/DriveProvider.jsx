import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { api } from '../lib/api.js'
import { authorizeDrive, driveFiles } from '../lib/drive-exchange.js'
import { MOBILE } from '../lib/mobile.js'
import { DEMO } from '../lib/demo.js'
import { t } from '../lib/i18n.js'

const DriveContext = createContext({})
export const useDrive = () => useContext(DriveContext)

export function DriveProvider({ user, children }) {
  const [config, setConfig] = useState(null)
  const [linked, setLinked] = useState(false)
  const [error, setError] = useState('')
  const [expires, setExpires] = useState(0)
  const session = useRef(null)
  const link = useStore(s => s.S.driveExchange)
  const owner = user?.id
  const persistent = !!config?.google_drive_persistent
  useEffect(() => {
    if (!owner || DEMO || MOBILE) return
    let active = true
    async function load() {
      const settings = await api('/api/config')
      if (!active || !settings.google_drive_client_id) return
      setConfig(settings)
      if (settings.google_drive_persistent) {
        const status = await api('/api/drive/status')
        if (active) setLinked(status.connected)
      }
    }
    load().catch(e => { if (active) setError(e.message) })
    return () => { active = false; session.current = null }
  }, [owner])
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => {
      session.current = null
      setExpires(0)
      if (!persistent) setLinked(false)
    }, Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires, persistent])
  function current() {
    const state = useStore.getState()
    if (!owner || state.user?.id !== owner) throw new Error(t('Drive profile changed'))
    return state
  }
  function save(fn) {
    if (!current().update(fn, true, { keepDraftOnError: false })) throw new Error(t('Could not save'))
  }
  async function request(action, data = {}) {
    current()
    try {
      return await api('/api/drive/' + action, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HForge' },
        body: JSON.stringify({ owner, ...data }) })
    } catch (e) {
      if (e.reconnect) { session.current = null; setLinked(false) }
      throw e
    }
  }
  function remember(grant) {
    current()
    const drive = driveFiles(grant.access_token)
    session.current = drive
    setExpires(Date.now() + Number(grant.expires_in) * 1000)
    return drive
  }
  async function toggle(enabled) {
    if (!enabled) { save(s => { s.driveExchange.enabled = false }); return }
    if (!linked || !link) {
      const login = await authorizeDrive(config.google_drive_client_id, persistent)
      const drive = remember(persistent ? await request('connect', { code: login.code }) : login)
      let folderLink = current().S.driveExchange
      if (!folderLink) {
        const [folder, plan] = await drive.ids(2)
        save(s => { s.driveExchange = { folder, plan, weeks: {}, enabled: false } })
        folderLink = current().S.driveExchange
      }
      await drive.connect(folderLink, user.name)
      current()
      setLinked(true)
    }
    save(s => { s.driveExchange.enabled = true })
  }
  function assertEnabled(folder) {
    const saved = current().S.driveExchange
    if (!saved?.enabled || saved.folder !== folder) throw new Error(t('Drive profile changed'))
  }
  async function access() {
    assertEnabled(link?.folder)
    if (session.current && Date.now() < expires - 1000) return session.current
    if (!persistent) throw new Error(t('Connect Google Drive'))
    const grant = await request('token')
    assertEnabled(link.folder)
    return remember(grant)
  }
  return <DriveContext.Provider value={{ available: !!config, enabled: !!(link?.enabled && linked),
    appId: config?.google_drive_client_id?.split('-')[0],
    persistent, startPicker: () => request('picker/start'), pickerResult: state => request('picker/result', { state }),
    linked, toggle, access, assertEnabled, save, owner, link, error }}>{children}</DriveContext.Provider>
}
