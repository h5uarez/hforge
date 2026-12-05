import { test, expect, assertCriticalVisible, assertNoHorizontalOverflow } from './fixtures.js'
import { activeState, richState } from './synthetic-data.js'
import { normalizeExerciseIds } from '../src/lib/exercise-ids.js'

test('Drive uses the home date selection and previews the selected plan', async ({ page, openApp }) => {
  const state = { ...richState, driveExchange: { enabled: true, folder: 'athlete', plan: 'next', weeks: {} } }
  await page.route('**/api/me', r => r.fulfill({ json: { user: { id: 1, name: 'Test' } } }))
  await page.route('**/api/data', r => r.fulfill({ json: { state } }))
  await page.route('**/api/config', r => r.fulfill({ json: { google_drive_client_id: '123-test', google_drive_persistent: true } }))
  await page.route('**/api/drive/status', r => r.fulfill({ json: { connected: true } }))
  await page.route('**/api/drive/token', r => r.fulfill({ json: { access_token: 'fixture', expires_in: 3600 } }))
  await page.addInitScript(() => {
    class DocsView {
      setParent(id) { this.parent = id; return this }
      setMode() { return this }
    }
    class PickerBuilder {
      setSize() { return this }
      setAppId() { return this }
      setOAuthToken() { return this }
      addView(view) { this.view = view; return this }
      setOrigin() { return this }
      setCallback(callback) { this.callback = callback; return this }
      build() { return this }
      setVisible() {
        if (this.view.parent !== 'athlete') throw new Error('Wrong picker folder')
        this.button = document.createElement('button')
        this.button.textContent = 'Select file'
        this.button.onclick = () => this.callback({ action: 'picked', docs: [{ id: 'chosen' }] })
        document.body.append(this.button)
      }
      dispose() { this.button.remove() }
    }
    window.google = { picker: { DocsView, PickerBuilder, DocsViewMode: { LIST: 'list' }, Action: { PICKED: 'picked', CANCEL: 'cancel' } } }
  })
  let uploaded
  await page.route('https://www.googleapis.com/**', async r => {
    const url = new URL(r.request().url())
    const file = url.pathname.split('/').pop()
    if (r.request().method() === 'PATCH') uploaded = r.request().postDataJSON()
    if (file === 'generateIds') return r.fulfill({ json: { ids: ['export'] } })
    expect(url.searchParams.has('q')).toBe(false)
    if (url.searchParams.has('alt') && file === 'chosen')
      return r.fulfill({ json: { hforge_plan: 1, name: 'Loaded week', routines: [richState.routines[0]] } })
    return r.fulfill({ json: { parents: ['athlete'] } })
  })
  await openApp({ realApi: true, guest: false, state: 'empty' })
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const save = page.getByRole('button', { name: 'Save to Google Drive' })
  await expect(save).toBeDisabled()
  await page.locator('.cal-d.has').first().click()
  await save.click()
  await expect.poll(() => uploaded?.workouts.map(w => w.d)).toEqual(['2026-09-07'])
  await page.locator('#tabbar').getByRole('button', { name: 'Plan', exact: true }).click()
  const load = page.getByRole('button', { name: 'Load from Google Drive' })
  await load.click()
  await page.getByRole('button', { name: 'Select file' }).click()
  await expect(page.getByRole('heading', { name: /Import.*Loaded week/ })).toBeVisible()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator('#tabbar').getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const toggle = page.getByRole('switch', { name: 'Use Google Drive' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await page.locator('.hdr').getByRole('button', { name: 'Home' }).click()
  await page.locator('#tabbar').getByRole('button', { name: 'Plan', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible()
  await expect(load).toHaveCount(0)
})

test('phone picker leaves the app and returns to a validated plan preview', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 }))
  const state = { ...richState, driveExchange: { enabled: true, folder: 'athlete', plan: 'next', weeks: {} } }
  await page.route('**/api/me', r => r.fulfill({ json: { user: { id: 1, name: 'Test' } } }))
  await page.route('**/api/data', r => r.fulfill({ json: { state } }))
  await page.route('**/api/config', r => r.fulfill({ json: { google_drive_client_id: '123-test', google_drive_persistent: true } }))
  await page.route('**/api/drive/status', r => r.fulfill({ json: { connected: true } }))
  await page.route('**/api/drive/token', r => r.fulfill({ json: { access_token: 'fixture', expires_in: 3600 } }))
  await page.route('**/api/drive/picker/start', r => r.fulfill({ json: { state: 'test-state', url: 'https://accounts.google.com/test-picker' } }))
  await page.route('https://accounts.google.com/test-picker', r => r.fulfill({ contentType: 'text/html',
    body: '<meta name="viewport" content="width=device-width"><a href="http://localhost:4173/#/plan?drivePick=test-state">Select plan</a>' }))
  await page.route('**/api/drive/picker/result', r => r.fulfill({ json: { status: 'selected', id: 'chosen' } }))
  await page.route('https://www.googleapis.com/drive/v3/files/chosen?*', r => r.fulfill({ json:
    new URL(r.request().url()).searchParams.has('alt') ? { hforge_plan: 1, name: 'Phone plan', routines: [richState.routines[0]] } : { parents: ['athlete'] } }))
  await openApp({ realApi: true, guest: false, state: 'empty', route: '/plan' })
  await page.getByRole('button', { name: 'Load from Google Drive' }).click()
  await expect(page).toHaveURL('https://accounts.google.com/test-picker')
  await page.getByRole('link', { name: 'Select plan' }).click()
  await expect(page.getByRole('heading', { name: /Import.*Phone plan/ })).toBeVisible()
  await assertNoHorizontalOverflow(page)
})

test('responsive navigation reaches every primary view', async ({ page, openApp }) => {
  await openApp({ state: 'rich' })
  const journeys = [
    ['Plan', 'Plan'],
    ['Stats', 'Stats'],
    ['Exercises', 'Exercises'],
    ['Home', 'Hforge'],
  ]
  for (const [button, heading] of journeys) {
    await page.locator('#tabbar').getByRole('button', { name: button, exact: true }).click()
    await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible()
    await expect(page.locator('#tabbar button[aria-current="page"]')).toContainText(button)
    await assertNoHorizontalOverflow(page)
  }
})

test('nutrition is opt-in and switching workspaces preserves the active workout', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await openApp({ route: '/nutrition', state: 'active' })
  await expect(page).toHaveURL(/#\/home$/)
  const nutrition = page.getByRole('button', { name: 'Nutrition', exact: true })
  await expect(nutrition).toHaveCount(0)
  await page.getByRole('button', { name: 'Settings' }).click()
  const toggle = page.getByRole('switch', { name: 'Nutrition' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await page.locator('.hdr').getByRole('button', { name: 'Home' }).click()
  await nutrition.click()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Food diary', exact: true })).toBeVisible()
  await expect(page.locator('#tabbar')).toHaveCount(0)
  await page.locator('.nutrition-details summary').click()
  await page.getByRole('button', { name: 'Per 100 ml' }).click()
  await page.getByLabel('Energy (kcal)', { exact: true }).fill('46')
  await page.getByLabel('Protein (g)', { exact: true }).fill('3,2')
  await page.getByLabel('Amount (ml)', { exact: true }).fill('250')
  await expect(page.locator('dd')).toHaveText(['115 kcal', '8 g', '—', '—'])
  await assertNoHorizontalOverflow(page)
  await page.getByRole('button', { name: 'Training', exact: true }).click()
  await expect(page.locator('#tabbar').getByRole('button', { name: 'Resume' })).toBeVisible()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(saved.active).toEqual(normalizeExerciseIds(activeState).active)
  await page.getByRole('button', { name: 'Settings' }).click()
  await toggle.click()
  await page.goto('/#/nutrition')
  await expect(page).toHaveURL(/#\/home$/)
  await expect(nutrition).toHaveCount(0)
})

test('a saved recipe goes from weekly menu to groceries and a persistent diary entry', async ({page, openApp}) => {
  await page.setViewportSize({width:375,height:812})
  await openApp({route:'/settings',state:'empty'})
  await page.getByRole('switch',{name:'Nutrition'}).click()
  await page.goto('/#/nutrition')
  const nav = page.getByRole('navigation',{name:'Nutrition'})
  await nav.getByRole('button',{name:'Products'}).click()
  await page.getByRole('button',{name:'New product'}).click()
  await page.getByLabel('Product name').fill('Test yogurt')
  await page.getByLabel('Energy (kcal)',{exact:true}).fill('96')
  await page.getByLabel('Protein (g)',{exact:true}).fill('4')
  await page.getByRole('button',{name:'Save product'}).click()
  await nav.getByRole('button',{name:'Meals',exact:true}).click()
  await page.getByRole('button',{name:'New meal'}).click()
  await page.getByLabel('Meal name').fill('Yogurt bowl')
  await page.getByLabel('Servings prepared').fill('2')
  await page.getByLabel('Amount (g)').fill('250')
  await page.getByRole('button',{name:'Save meal'}).click()
  await nav.getByRole('button',{name:'Weekly menu'}).click()
  await page.getByRole('button',{name:'Plan a meal'}).click()
  await page.getByLabel('Food or meal').selectOption({label:'Yogurt bowl'})
  await page.getByRole('button',{name:'Save',exact:true}).click()
  await nav.getByRole('button',{name:'Shopping'}).click()
  await expect(page.getByText('125 g',{exact:true})).toBeVisible()
  await page.getByLabel('Test yogurt').check()
  await page.reload()
  await expect(page.getByLabel('Test yogurt')).toBeChecked()
  await nav.getByRole('button',{name:'Weekly menu'}).click()
  await page.getByRole('button',{name:'Log in diary'}).click()
  await expect(page.getByText('Logged in diary',{exact:true})).toBeVisible()
  await nav.getByRole('button',{name:'Food diary'}).click()
  await expect(page.locator('.nutrition-intake strong')).toHaveText('120')
  await expect(page.getByText('5 g',{exact:true})).toBeVisible()
  await page.reload()
  await expect(page.getByText('Yogurt bowl',{exact:true})).toBeVisible()
  await assertNoHorizontalOverflow(page)
})

test('library search, filters, and detail overlay remain interactive', async ({ page, openApp }) => {
  await openApp({ route: '/library', state: 'rich' })
  const search = page.getByRole('textbox', { name: 'Search…' })
  await search.fill('bench press')
  await expect(page.getByText('Bench Press (Barbell)', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Filters' }).click()
  await expect(page.getByRole('group', { name: 'Filters' })).toBeVisible()
  await page.getByText('Bench Press (Barbell)', { exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await assertCriticalVisible(dialog)
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('settings interaction persists across reload and keyboard focus is visible', async ({ page, openApp }) => {
  await openApp({ route: '/settings', state: 'rich' })
  const sounds = page.getByRole('switch', { name: 'Sounds' })
  await expect(sounds).toHaveAttribute('aria-checked', 'false')
  await sounds.click()
  await expect(sounds).toHaveAttribute('aria-checked', 'true')
  await page.reload()
  await expect(page.getByRole('switch', { name: 'Sounds' })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Tab')
  const focus = page.locator(':focus')
  await expect(focus).toBeVisible()
  expect(await focus.evaluate(element => getComputedStyle(element).outlineStyle !== 'none' || getComputedStyle(element).boxShadow !== 'none')).toBe(true)
})

test('active workout records a set without overflow', async ({ page, openApp }) => {
  await openApp({ route: '/workout', state: 'active' })
  const pending = page.getByRole('checkbox', { name: /Sets 2$/ }).first()
  await pending.check()
  await expect(pending).toBeChecked()
  await assertNoHorizontalOverflow(page)
})

for (const [label, name] of [
  ['long', 'Estética W1 · Martes · Pecho, hombro y tríceps'],
  ['unbroken', 'Entrenamiento'.repeat(20)],
]) {
  test(`active workout keeps header actions visible with a ${label} name`, async ({ page, openApp }) => {
    await openApp({ route: '/workout', state: 'active' })
    await page.evaluate(name => {
      const state = JSON.parse(localStorage.getItem('gym_state_v1'))
      state.active.name = name
      localStorage.setItem('gym_state_v1', JSON.stringify(state))
    }, name)
    await page.reload()
    const header = page.locator('.workout-sticky-head .hdr')
    await expect(header.getByRole('heading', { name, exact: true })).toBeVisible()

    for (const width of [320, 375, 414, 440, 1440]) {
      await page.setViewportSize({ width, height: 896 })
      const discard = await header.getByRole('button', { name: 'Discard', exact: true }).boundingBox()
      const finish = await header.getByRole('button', { name: 'Finish', exact: true }).boundingBox()
      const title = await header.getByRole('heading').boundingBox()
      // Firefox can report 43.999998 px for a 44 px CSS box.
      expect(Math.round(discard.width)).toBeGreaterThanOrEqual(44)
      expect(Math.round(finish.width)).toBeGreaterThanOrEqual(44)
      expect(Math.round(discard.height)).toBeGreaterThanOrEqual(44)
      expect(Math.round(finish.height)).toBeGreaterThanOrEqual(44)
      expect(Math.abs(discard.y - finish.y)).toBeLessThanOrEqual(1)
      expect(discard.x + discard.width).toBeLessThanOrEqual(title.x)
      expect(title.x + title.width).toBeLessThanOrEqual(finish.x)
      expect(finish.x + finish.width).toBeLessThanOrEqual(width)
      const lineHeight = await header.getByRole('heading').evaluate(el => parseFloat(getComputedStyle(el).lineHeight))
      expect(title.height).toBeLessThanOrEqual(lineHeight * 2 + 1)
      await expect(header.locator('.sub')).toBeVisible()
      await assertNoHorizontalOverflow(page)
    }

    await page.setViewportSize({ width: 320, height: 896 })
    await header.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Discard workout?', exact: true })).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
    await header.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Finish early?', exact: true })).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  })
}

test('active workout sticky band covers the viewport edge after scrolling', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await openApp({ route: '/workout', state: 'active' })
  await page.evaluate(() => {
    // Exercise the same safe-area math on a deterministic non-zero inset; the
    // production browser supplies --sat through env(safe-area-inset-top).
    document.documentElement.style.setProperty('--sat', '24px')
    window.scrollTo(0, 320)
  })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)

  const band = page.locator('.workout-sticky-head')
  const progress = page.locator('.wprog')
  await expect(band).toBeVisible()
  const metrics = await band.evaluate(el => {
    const box = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    const app = getComputedStyle(document.querySelector('#app'))
    const point = document.elementFromPoint(box.left + box.width / 2, 1)
    return {
      top: box.top,
      background: style.backgroundColor,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      position: style.position,
      zIndex: style.zIndex,
      isolation: style.isolation,
      appPaddingTop: app.paddingTop,
      marginTop: style.marginTop,
      paddingTop: style.paddingTop,
      pointWithinBand: point === el || point?.closest('.workout-sticky-head') === el,
    }
  })
  expect(metrics.top).toBeGreaterThanOrEqual(-1)
  expect(metrics.top).toBeLessThanOrEqual(1)
  expect(metrics.background).toBe(metrics.bodyBackground)
  expect(metrics.position).toBe('sticky')
  expect(metrics.zIndex).toBe('20')
  expect(metrics.isolation).toBe('isolate')
  expect(metrics.appPaddingTop).toBe('32px')
  expect(metrics.marginTop).toBe('-32px')
  expect(metrics.paddingTop).toBe('32px')
  expect(metrics.pointWithinBand).toBe(true)

  const progressStyles = await progress.evaluate(el => {
    const style = getComputedStyle(el)
    return {
      position: style.position,
      zIndex: style.zIndex,
      transform: style.transform,
      backfaceVisibility: style.backfaceVisibility,
      willChange: style.willChange,
      height: style.height,
    }
  })
  expect(progressStyles.position).toBe('static')
  expect(progressStyles.zIndex).toBe('auto')
  expect(progressStyles.transform).toBe('none')
  expect(progressStyles.backfaceVisibility).toBe('visible')
  expect(progressStyles.willChange).toBe('auto')
  expect(progressStyles.height).toBe('4px')
})

test('iOS workout dock uses the visible height and counts the bottom inset once', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 440, height: 956 })
  await openApp({ route: '/workout', state: 'active' })
  const dock = page.locator('#tabbar')
  await expect(dock).toBeVisible()

  await page.evaluate(() => {
    const root = document.documentElement
    root.style.setProperty('--sat', '62px')
    root.style.setProperty('--sab', '34px')
    // Exercise the production iOS rules in desktop CI with simulated insets.
    if (!CSS.supports('-webkit-touch-callout', 'none')) {
      const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules))
      const ios = rules.find(rule => rule.conditionText?.replace(/\s/g, '') === '(-webkit-touch-callout:none)'
        && rule.cssText.includes('.workout-scroll'))
      const style = document.createElement('style')
      style.textContent = Array.from(ios.cssRules, rule => rule.cssText).join('\n')
      document.head.append(style)
    }
  })

  const dockBottom = () => dock.evaluate(element => Math.round(element.getBoundingClientRect().bottom))
  await expect.poll(dockBottom).toBe(930)
  const buttonBottom = await dock.getByRole('button', { name: 'Resume', exact: true }).evaluate(button => button.getBoundingClientRect().bottom)
  expect(buttonBottom).toBeLessThanOrEqual(956 - 34)
  await assertNoHorizontalOverflow(page)

  // Reproduce a CSS viewport shorter than the height exposed by VisualViewport.
  await page.setViewportSize({ width: 440, height: 894 })
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 956 })
    window.dispatchEvent(new Event('pageshow'))
  })
  await expect.poll(dockBottom).toBe(930)

  await page.locator('.workout-scroll input').first().focus()
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 600 })
    window.visualViewport.dispatchEvent(new Event('resize'))
  })
  await expect(dock).toBeHidden()
  await expect(page.locator('#root')).toHaveCSS('height', '600px')

  await page.evaluate(() => {
    document.activeElement.blur()
    delete window.visualViewport.height
    window.visualViewport.dispatchEvent(new Event('resize'))
  })
  await expect.poll(dockBottom).toBe(868)
  await page.getByRole('button', { name: /Finish workout early/ }).click()
  const finish = page.getByRole('dialog')
  await expect(finish.getByRole('heading', { name: 'Finish early?', exact: true })).toBeVisible()
  await finish.getByRole('button', { name: 'Cancel', exact: true }).click()

  await page.setViewportSize({ width: 667, height: 375 })
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--sat', '0px')
    document.documentElement.style.setProperty('--sab', '0px')
  })
  await expect.poll(dockBottom).toBe(367)
  await assertNoHorizontalOverflow(page)
})

test('active workout routine picker excludes the current routine and cancels cleanly', async ({ page, openApp }) => {
  await openApp({ route: '/workout', state: 'active' })
  const themeColor = page.locator('meta[name="theme-color"]')
  await page.getByRole('button', { name: 'Add exercise', exact: true }).click()

  const exercisePicker = page.getByRole('dialog').last()
  await expect(exercisePicker.getByRole('heading', { name: 'Add exercise', exact: true })).toBeVisible()
  await expect(themeColor).toHaveAttribute('content', '#999999')
  await exercisePicker.getByRole('button', { name: 'Add exercises from another routine', exact: true }).click()

  const routinePicker = page.getByRole('dialog').last()
  await expect(routinePicker.getByRole('heading', { name: 'Add from another routine', exact: true })).toBeVisible()
  await expect(themeColor).toHaveAttribute('content', '#5c5c5c')
  await expect(routinePicker.getByRole('button', { name: /Push Day/ })).toHaveCount(0)
  await expect(routinePicker.getByRole('button', { name: /Pull Day/ })).toBeVisible()

  await routinePicker.getByRole('button', { name: 'Close', exact: true }).click()
  const restoredPicker = page.getByRole('dialog').last()
  await expect(restoredPicker.getByRole('heading', { name: 'Add exercise', exact: true })).toBeVisible()
  await expect(themeColor).toHaveAttribute('content', '#999999')
  await restoredPicker.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(themeColor).toHaveAttribute('content', '#ffffff')
  await assertNoHorizontalOverflow(page)
})

test('active workout imports a selected routine through the rendered picker', async ({ page, openApp }) => {
  await openApp({ route: '/workout', state: 'active' })
  await page.getByRole('button', { name: 'Add exercise', exact: true }).click()
  await page.getByRole('dialog').last().getByRole('button', { name: 'Add exercises from another routine', exact: true }).click()
  await page.getByRole('dialog').last().getByRole('button', { name: /Pull Day/ }).click()

  const confirm = page.getByRole('dialog').last()
  await expect(confirm.getByRole('heading', { name: 'Add routine to workout?', exact: true })).toBeVisible()
  await confirm.getByRole('button', { name: 'Add exercises', exact: true }).click()

  await expect(page.getByText('3 exercises added to this workout', { exact: true })).toBeVisible()
  await expect(page.locator('.session-card')).toHaveCount(5)
  await expect(page.locator('.session-card h2')).toHaveCount(5)
  await expect(page.locator('.session-card h2').first()).toBeVisible()
  await assertNoHorizontalOverflow(page)
})

test('starting a routine keeps fresh exercise weights at the routine values', async ({ page, openApp }) => {
  await openApp({ route: '/workout', state: 'rich' })
  await page.getByText('Push Day', { exact: true }).click()

  const confirm = page.getByRole('dialog').last()
  await expect(confirm.getByRole('heading', { name: 'Start workout?', exact: true })).toBeVisible()
  await confirm.getByRole('button', { name: 'Start', exact: true }).click()

  const checkIn = page.getByRole('dialog').last()
  await expect(checkIn.getByRole('heading', { name: 'Quick check-in', exact: true })).toBeVisible()
  await checkIn.getByRole('button', { name: 'Start without weighing in', exact: true }).click()

  await expect(page.locator('.session-card h2')).toHaveCount(3)
  await expect(page.locator('.session-card h2').first()).toBeVisible()
  const weights = page.locator('input[aria-label^="Sets "][aria-label$="Weight (kg)"]')
  await expect(weights).toHaveCount(10)
  expect(await weights.evaluateAll(inputs => inputs.map(input => input.value))).toEqual(Array(10).fill('0'))
  expect(await weights.evaluateAll(inputs => inputs.map(input => input.placeholder))).toEqual(Array(10).fill(''))
  await expect(page.locator('.history-hint.weight-history-hint')).toHaveCount(0)
  const reps = page.locator('input[aria-label^="Sets "][aria-label$="Reps"]')
  await expect(reps).toHaveCount(10)
  expect(await reps.evaluateAll(inputs => inputs.map(input => ({ value: input.value, placeholder: input.placeholder })))).toEqual([
    ...Array(4).fill({ value: '', placeholder: '8' }),
    ...Array(6).fill({ value: '', placeholder: '10' }),
  ])
  await assertNoHorizontalOverflow(page)
})

test('imports a backup through the file chooser without replacing local data', async ({ page, openApp }) => {
  await openApp({ route: '/settings', state: 'rich' })
  const imported = JSON.parse(JSON.stringify(richState))
  imported.routines = [imported.routines[0]]
  imported.week = { 1: imported.routines[0].id }
  imported.workouts = [imported.workouts[0], { ...imported.workouts[1], id: 'historical-import', d: '2025-01-01' }]
  imported.bodyweight = imported.bodyweight.slice(0, 1)
  imported.active = null

  const chooserPromise = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import backup', exact: true }).click()
  const chooser = await chooserPromise
  await chooser.setFiles({
    name: 'hforge-test-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported)),
  })

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Import backup?', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()

  await page.goto('/#/history')
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible()
  await expect(page.getByText('13 workouts', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Push Day/ }).first()).toBeVisible()
})

test('finishing early creates history that survives reload', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 440, height: 896 })
  await openApp({ route: '/workout', state: 'active' })
  await page.getByRole('button', { name: /Finish workout early/ }).click()

  const confirm = page.getByRole('dialog')
  await expect(confirm.getByRole('heading', { name: 'Finish early?', exact: true })).toBeVisible()
  await confirm.getByRole('button', { name: 'Finish workout', exact: true }).click()

  const summary = page.getByRole('dialog')
  await expect(summary.getByRole('heading', { name: 'Workout complete!', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(153, 153, 153)')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#999999')
  const backdrop = await page.locator('#modal-root .mback').boundingBox()
  expect(backdrop.y + backdrop.height).toBeCloseTo(896, 0)
  await summary.getByRole('button', { name: 'Nice!', exact: true }).click()
  await expect(summary).toHaveCount(0)
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff')
  await page.goto('/#/history')
  await expect(page.getByRole('button', { name: /Push Day/ }).first()).toBeVisible()
  await page.reload()
  await expect(page.getByText('13 workouts', { exact: true })).toBeVisible()
})

test('discarding an active workout clears it without touching history', async ({ page, openApp }) => {
  await openApp({ route: '/workout', state: 'active' })
  await page.getByRole('button', { name: 'Discard', exact: true }).click()

  const confirm = page.getByRole('dialog')
  await expect(confirm.getByRole('heading', { name: 'Discard workout?', exact: true })).toBeVisible()
  await confirm.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(page).toHaveURL(/#\/home$/)
  await expect(page.getByRole('heading', { name: 'Hforge', exact: true }).first()).toBeVisible()

  await page.goto('/#/history')
  await expect(page.getByText('12 workouts', { exact: true })).toBeVisible()
  await page.goto('/#/workout')
  await expect(page.getByRole('heading', { name: 'Start workout', exact: true })).toBeVisible()
})

test('history opens a workout detail dialog', async ({ page, openApp }) => {
  await openApp({ route: '/history', state: 'rich' })
  await page.getByRole('button', { name: /Push Day/ }).first().click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Push Day', exact: true })).toBeVisible()
  const benchPress = dialog.getByText('Bench Press (Barbell)', { exact: true })
  await expect(benchPress).toBeVisible()
  await expect(benchPress.locator('..').getByText('PR', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Delete workout', exact: true })).toBeVisible()
})

test('historical workout opens the time-only editor without changing the route', async ({ page, openApp }) => {
  await openApp({ route: '/history', state: 'rich' })
  await page.getByRole('button', { name: /Push Day/ }).first().click()
  const detail = page.getByRole('dialog')
  await expect(detail.getByText('Only this completed history record will change.')).toBeVisible()
  await detail.getByRole('button', { name: 'Edit workout', exact: true }).click()

  await expect(page).toHaveURL(/#\/history$/)
  await expect(detail.locator('input[type="time"]')).toHaveCount(2)
  await expect(detail.locator('input[type="datetime-local"]')).toHaveCount(0)
  await expect(detail.getByText('Only the time changes. The date stays the same.', { exact: true })).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Save changes', exact: true })).toBeVisible()
  await detail.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(detail.getByRole('button', { name: 'Edit workout', exact: true })).toBeVisible()
  await assertNoHorizontalOverflow(page)
})

test('historical workout saves edited times and reports local persistence failures', async ({ page, openApp }) => {
  await openApp({ route: '/history', state: 'rich' })
  await page.getByRole('button', { name: /Push Day/ }).first().click()
  const detail = page.getByRole('dialog')
  const original = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).workouts.find(workout => workout.name === 'Push Day' && workout.d === '2026-08-24'))
  await detail.getByRole('button', { name: 'Edit workout', exact: true }).click()
  await detail.locator('input[type="time"]').nth(1).fill('20:00')
  await detail.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(page.getByText('Workout timestamps updated', { exact: true })).toBeVisible()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).workouts.find(workout => workout.name === 'Push Day' && workout.d === '2026-08-24'))
  expect(saved.d).toBe(original.d)
  expect(saved.start).toBe(original.start)
  expect(saved.end).not.toBe(original.end)

  await detail.getByRole('button', { name: 'Edit workout', exact: true }).click()
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'gym_state_v1') throw new Error('quota')
      return original.call(this, key, value)
    }
  })
  await detail.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(detail.getByRole('alert')).toContainText('Could not save your workout')
})

test('historical time editing preserves an already active workout', async ({ page, openApp }) => {
  await openApp({ route: '/history', state: 'active' })
  await page.getByRole('button', { name: /Push Day/ }).first().click()
  const detail = page.getByRole('dialog')
  await detail.getByRole('button', { name: 'Edit workout', exact: true }).click()
  await expect(detail.locator('input[type="time"]')).toHaveCount(2)
  await detail.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(page.getByText('Workout timestamps updated', { exact: true })).toBeVisible()

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(saved.active).toEqual(normalizeExerciseIds(activeState).active)
})

test('historical time editing cannot add exercises or mutate protected state', async ({ page, openApp }) => {
  await openApp({ route: '/history', state: 'rich' })
  await page.getByRole('button', { name: /Push Day/ }).first().click()
  const detail = page.getByRole('dialog')
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  await detail.getByRole('button', { name: 'Edit workout', exact: true }).click()
  await expect(detail.locator('input[type="time"]')).toHaveCount(2)
  await expect(detail.getByRole('button', { name: 'Add exercise', exact: true })).toHaveCount(0)
  await detail.locator('input[type="time"]').nth(1).fill('20:00')
  await detail.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(page.getByText('Workout timestamps updated', { exact: true })).toBeVisible()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(saved.routines).toEqual(normalizeExerciseIds(before).routines)
  expect(saved.active).toBeNull()
  expect(saved.workouts.find(workout => workout.name === 'Push Day' && workout.d === '2026-08-24').entries)
    .toEqual(normalizeExerciseIds(before).workouts.find(workout => workout.name === 'Push Day' && workout.d === '2026-08-24').entries)
})

test('active workout stays within a narrow mobile viewport', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await openApp({ route: '/workout', state: 'active' })
  await expect(page.locator('.session-card h2')).toHaveCount(2)
  await expect(page.locator('.session-card h2').first()).toBeVisible()
  await assertNoHorizontalOverflow(page)
})

test('routine variant selection preserves historical and active exercise identities', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await openApp({ route: '/plan/r/routine-push', state: 'active' })
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  await page.getByText('Bench Press (Barbell)', { exact: true }).click()
  const editor = page.getByRole('dialog').last()
  await expect(editor.getByLabel('Variant / specific execution')).not.toBeChecked()
  await editor.getByLabel('Variant / specific execution').check()
  await editor.getByLabel('Choose a variant').selectOption('hf-bp-pause-2s')
  await expect(editor.getByText('Base exercise reference — the variant condition is not demonstrated.', { exact: true })).toBeVisible()
  await assertNoHorizontalOverflow(page)
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Bench Press · 2-second chest pause', { exact: true })).toBeVisible()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(saved.routines.find(r => r.id === 'routine-push').ex[0]).toMatchObject({ id: 'hf-bp-pause-2s', sets: 4, reps: 8, weight: 0 })
  // The shared fixture contains legacy IDs; persistence already canonicalized them before
  // variants existed. Compare the same identities, not the old serialization vocabulary.
  expect(saved.active).toEqual(normalizeExerciseIds(before).active)
  expect(saved.workouts.map(w => w.entries)).toEqual(normalizeExerciseIds(before).workouts.map(w => w.entries))
  await page.reload()
  await expect(page.getByText('Bench Press · 2-second chest pause', { exact: true })).toBeVisible()
  await assertNoHorizontalOverflow(page)
})

test('personal variants validate conditions and reuse their ID without a trainer catalog export', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openApp({ route: '/plan/r/routine-push', state: 'rich' })
  await page.getByText('Bench Press (Barbell)', { exact: true }).click()
  const editor = page.getByRole('dialog').last()
  await editor.getByLabel('Variant / specific execution').check()
  await editor.getByLabel('Choose a variant').selectOption('new')
  await editor.getByLabel('Pause duration (seconds)').fill('4')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Check the variant condition, position and numeric values.', { exact: true })).toBeVisible()
  await expect(editor).toBeVisible()
  await editor.getByLabel('Position / height reference').fill('chest')
  await editor.getByLabel('Variant name (optional)').fill('Bench pause four seconds')
  await assertNoHorizontalOverflow(page)
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Bench pause four seconds', { exact: true }).click()
  await editor.getByLabel('Choose a variant').selectOption('new')
  await editor.getByLabel('Pause duration (seconds)').fill('4')
  await editor.getByLabel('Position / height reference').fill('chest')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(saved.customEx).toHaveLength(1)
  const variant = saved.customEx[0]
  expect(variant).toMatchObject({ baseId: '79D0BB3A', variant: { kind: 'pause', durationSec: 4, position: 'chest' } })
  expect(saved.routines.find(r => r.id === 'routine-push').ex[0].id).toBe(variant.id)
  await page.locator('#tabbar').getByRole('button', { name: 'Exercises', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Exercises', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Export catalog for your trainer', exact: true })).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Search…', exact: true }).fill('Bench pause four seconds')
  await expect(page.getByText('Bench Press (Barbell)', { exact: true })).toBeVisible()
  await expect(page.getByText('Bench pause four seconds', { exact: true })).toHaveCount(0)
  await assertNoHorizontalOverflow(page)
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(after.customEx).toEqual(saved.customEx)
  expect(after.workouts).toEqual(saved.workouts)
})

test('grouped catalog finds variants through their base and adds the chosen execution to a workout', async ({ page, openApp }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await openApp({ route: '/library', state: 'active' })
  const variantName = 'Bench Press · 2-second chest pause'
  await page.getByRole('textbox', { name: 'Search…', exact: true }).fill(variantName)
  await expect(page.locator('.list .item')).toHaveCount(2) // Create custom + one base.
  await expect(page.getByText(variantName, { exact: true })).toHaveCount(0)
  await expect(page.locator('.list img.thumb')).toHaveAttribute('src', 'img/79D0BB3A.jpg')
  await page.locator('#tabbar').getByRole('button', { name: 'Resume', exact: true }).click()
  // Initialize derived records and canonical IDs through the existing persistence path
  // before taking the snapshot; the raw synthetic seed has intentionally empty PRs.
  const before = await page.evaluate(async () => {
    const { useStore } = await import('/src/store/useStore.js')
    useStore.getState().update(() => {}, false)
    return JSON.parse(localStorage.getItem('gym_state_v1'))
  })
  await page.getByRole('button', { name: 'Add exercise', exact: true }).click()
  const picker = page.getByRole('dialog').last()
  await picker.getByRole('button', { name: /Chosen/ }).click()
  await picker.getByRole('textbox').fill(variantName)
  await expect(picker.getByRole('button', { name: 'Add Bench Press (Barbell)', exact: true })).toBeVisible()
  await picker.getByRole('button', { name: 'Add Bench Press (Barbell)', exact: true }).click()
  const editor = page.getByRole('dialog').last()
  await editor.getByLabel('Variant / specific execution').check()
  await editor.getByLabel('Choose a variant').selectOption('hf-bp-pause-2s')
  await editor.getByRole('button', { name: 'Add exercise', exact: true }).click()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(saved.active.entries.at(-1).id).toBe('hf-bp-pause-2s')
  expect(saved.active.entries.slice(0, -1)).toEqual(before.active.entries)
  expect(saved.workouts).toEqual(before.workouts)
  expect(saved.routines).toEqual(before.routines)
  await assertNoHorizontalOverflow(page)
})
test('restores workout viewport geometry after returning and dismissing the keyboard', async ({ page, openApp }) => {
  await openApp({ route: '/workout', state: 'active' })
  const field = page.locator('.session-card input.weight-input').first()
  await page.evaluate(() => {
    Object.defineProperties(window.visualViewport, {
      height: { configurable: true, get: () => window.innerHeight - 300 },
      offsetTop: { configurable: true, get: () => 70 },
    })
    window.dispatchEvent(new Event('pageshow'))
  })
  await field.focus()
  await expect(page.locator('body')).toHaveClass(/kb-open/)
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--workout-viewport-top'))).toBe('70px')
  await field.blur()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('body')).not.toHaveClass(/kb-open/)
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--workout-viewport-top'))).toBe('')
})

test('keeps the planned load as a placeholder across resume and preserves an entered weight', async ({ page, openApp }) => {
  await openApp({ route: '/workout', state: 'active' })
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('gym_state_v1'))
    const entry = state.active.entries[0]
    entry.target.estimatedWeightBySet = entry.sets.map(() => 87.5)
    entry.sets[1].w = 0
    localStorage.setItem('gym_state_v1', JSON.stringify(state))
  })
  await page.reload()
  const field = page.locator('.session-card').first().locator('input.weight-input').nth(1)
  await expect(field).toHaveValue('')
  await expect(field).toHaveAttribute('placeholder', /87[.,]5/)
  await field.fill('85')
  await field.blur()
  await expect(field).toHaveValue('85')
})

