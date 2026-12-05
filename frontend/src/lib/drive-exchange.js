import { isoOf } from './format.js'

const files = 'https://www.googleapis.com/drive/v3/files'
const uploads = 'https://www.googleapis.com/upload/drive/v3/files'
const scope = 'https://www.googleapis.com/auth/drive.file'
let loading

export function loadDriveLogin() {
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  if (!loading) loading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.onload = resolve
    script.onerror = () => { script.remove(); loading = null; reject(new Error('Google Identity Services')) }
    document.head.appendChild(script)
  })
  return loading
}

let pickerLoading
async function loadPicker() {
  if (window.google?.picker) return
  if (!pickerLoading) pickerLoading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    const fail = () => { script.remove(); pickerLoading = null; reject(new Error('Google Picker')) }
    script.src = 'https://apis.google.com/js/api.js'
    script.onerror = fail
    script.onload = () => window.gapi.load('picker', { callback: resolve, onerror: fail, timeout: 15000, ontimeout: fail })
    document.head.appendChild(script)
  })
  await pickerLoading
}

export function authorizeDrive(clientId, persistent = false) {
  return new Promise((resolve, reject) => {
    const oauth = window.google.accounts.oauth2
    const options = {
      client_id: clientId, scope, include_granted_scopes: false,
      callback: result => (persistent ? result.code : result.access_token) ? resolve(result) : reject(new Error(result.error)),
      error_callback: result => reject(new Error(result.type)),
    }
    if (persistent) oauth.initCodeClient({ ...options, ux_mode: 'popup', select_account: true }).requestCode()
    else oauth.initTokenClient(options).requestAccessToken()
  })
}

export function workoutWeek(date) {
  const monday = new Date(date + 'T12:00:00')
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const sunday = new Date(monday)
  sunday.setDate(monday.getDate() + 6)
  return [isoOf(monday), isoOf(sunday)]
}

export function driveFiles(token) {
  async function request(url, options = {}) {
    const response = await fetch(url, { ...options, headers: { Authorization: 'Bearer ' + token, ...options.headers } })
    if (!response.ok) {
      const error = new Error((await response.json().catch(() => null))?.error?.message || 'HTTP ' + response.status)
      error.status = response.status
      throw error
    }
    return response
  }
  async function ensureFile(metadata) {
    try {
      await request(files, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metadata) })
    } catch (error) {
      if (error.status !== 409) throw error
    }
  }
  async function checkFile(id, parent) {
    const file = await (await request(files + '/' + encodeURIComponent(id) + '?fields=trashed,parents,mimeType')).json()
    if (file.trashed || (parent && !file.parents?.includes(parent))) throw new Error('Drive: ' + id)
  }
  return {
    async ids(count) {
      return (await (await request(files + '/generateIds?count=' + count)).json()).ids
    },
    async connect({ folder, plan }, athlete) {
      await ensureFile({ id: folder, name: 'HForge - ' + athlete, mimeType: 'application/vnd.google-apps.folder' })
      await checkFile(folder)
      await ensureFile({ id: plan, name: 'proxima-semana.json', mimeType: 'application/json', parents: [folder] })
      await checkFile(plan, folder)
    },
    async exportWeek({ folder }, id, name, json) {
      await checkFile(folder)
      await ensureFile({ id, name, mimeType: 'application/json', parents: [folder] })
      await checkFile(id, folder)
      await request(uploads + '/' + encodeURIComponent(id) + '?uploadType=media', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: json,
      })
    },
    async pickPlan(folder, appId, signal) {
      await loadPicker()
      if (signal.aborted) return null
      const picker = window.google.picker
      const view = new picker.DocsView().setParent(folder).setMode(picker.DocsViewMode.LIST)
      return new Promise(resolve => {
        const finish = id => {
          signal.removeEventListener('abort', cancel)
          dialog.dispose()
          resolve(id)
        }
        const cancel = () => finish(null)
        const viewport = window.visualViewport
        const width = Math.min(1051, Math.floor(viewport?.width || window.innerWidth))
        const height = Math.min(650, Math.floor(viewport?.height || window.innerHeight))
        const dialog = new picker.PickerBuilder().setSize(width, height).setAppId(appId).setOAuthToken(token).addView(view)
          .setOrigin(window.location.origin).setCallback(data => {
            if (data.action === picker.Action.PICKED || data.action === picker.Action.CANCEL) {
              finish(data.action === picker.Action.PICKED ? data.docs?.[0]?.id : null)
            }
          }).build()
        signal.addEventListener('abort', cancel, { once: true })
        dialog.setVisible(true)
      })
    },
    async listPlans({ folder, weeks }) {
      const completed = new Set(Object.values(weeks || {}))
      const plans = []
      let pageToken
      do {
        const query = new URLSearchParams({ q: "'" + folder.replace(/['\\]/g, '\\$&') + "' in parents and trashed = false",
          fields: 'nextPageToken,files(id,name,mimeType)', orderBy: 'modifiedTime desc,name', pageSize: '100' })
        if (pageToken) query.set('pageToken', pageToken)
        const page = await (await request(files + '?' + query)).json()
        plans.push(...page.files.filter(f => !completed.has(f.id) && (f.mimeType === 'application/json' || /\.json$/i.test(f.name))))
        pageToken = page.nextPageToken
      } while (pageToken)
      return plans
    },
    async readPlan({ folder, plan: defaultPlan }, plan = defaultPlan) {
      await checkFile(plan, folder)
      return (await request(files + '/' + encodeURIComponent(plan) + '?alt=media', { cache: 'no-store' })).text()
    },
  }
}
