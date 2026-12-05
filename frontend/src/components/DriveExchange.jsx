import { useEffect, useState } from 'react'
import { t } from '../lib/i18n.js'
import { loadDriveLogin } from '../lib/drive-exchange.js'
import { useDrive } from './DriveProvider.jsx'
import { Section, Switch } from './ui.jsx'

export function DriveExchange() {
  const drive = useDrive()
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!drive.available || drive.linked) return
    let active = true
    loadDriveLogin().then(() => { if (active) setReady(true) }).catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [drive.available, drive.linked])
  if (!drive.available) return null
  return <Section title="Google Drive">
    <div className="lrow row between"><span>{t('Use Google Drive')}</span>
      <Switch aria-label={t('Use Google Drive')} checked={drive.enabled} disabled={busy || (!drive.linked && !ready)}
        onChange={async enabled => {
          setBusy(true)
          setError('')
          try { await drive.toggle(enabled) } catch (e) { setError(e.message) }
          finally { setBusy(false) }
        }} />
    </div>
    {(error || drive.error) && <div role="status" className="muted small">{error || drive.error}</div>}
  </Section>
}
