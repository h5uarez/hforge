import { test, expect, assertNoHorizontalOverflow } from './fixtures.js'

const phones = [
  { name: 'iPhone 18 Pro Max', width: 440, height: 956, top: 62, bottom: 34 },
  { name: 'iPhone 13', width: 390, height: 844, top: 47, bottom: 34 },
  { name: 'compact phone', width: 375, height: 667, top: 20, bottom: 0 },
]

test('workout navigation stays centered when scrolling down and back up', async ({ page, openApp }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await openApp({ route: '/workout', state: 'active' })
  const dock = page.locator('#tabbar')
  const checkCenter = () => expect.poll(() => dock.evaluate(el => {
    const box = el.getBoundingClientRect()
    return Math.abs(box.left + box.width / 2 - document.documentElement.clientWidth / 2)
  })).toBeLessThan(1)
  for (const width of [390, 440, 979, 1000, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    await checkCenter()
    const maxDrift = await dock.evaluate(async el => {
      el.style.setProperty('transition', 'scale 150ms linear', 'important')
      window.scrollTo(0, 350)
      const start = performance.now()
      let drift = 0
      do {
        await new Promise(resolve => requestAnimationFrame(resolve))
        const box = el.getBoundingClientRect()
        drift = Math.max(drift, Math.abs(box.left + box.width / 2 - document.documentElement.clientWidth / 2))
      } while (performance.now() - start < 250)
      return drift
    })
    expect(maxDrift).toBeLessThan(1)
    await expect(dock).toHaveClass(/is-compact/)
    await expect(dock).toHaveCSS('scale', '0.88')
    await checkCenter()
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(dock).not.toHaveClass(/is-compact/)
    await checkCenter()
  }
})

for (const phone of phones) {
  test(phone.name + ' keeps the entire workout dock usable across resume, keyboard and rotation', async ({ page, openApp }) => {
    await page.setViewportSize({ width: phone.width, height: phone.height })
    await page.addInitScript(({ height }) => {
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
      Object.defineProperty(screen, 'height', { configurable: true, value: height })
    }, phone)
    await openApp({ route: '/plan', state: 'rich' })
    await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute('content', 'default')
    await page.evaluate(({ top, bottom }) => {
      const root = document.documentElement
      root.style.setProperty('--sat', top + 'px')
      root.style.setProperty('--sab', bottom + 'px')
      // Windows WebKit can lack the iOS-only CSS feature query.
      if (!CSS.supports('-webkit-touch-callout', 'none')) {
        const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules))
        const group = rules.find(rule => rule.conditionText?.replace(/\s/g, '') === '(-webkit-touch-callout:none)' && rule.cssText.includes('.workout-scroll'))
        const style = document.createElement('style')
        style.textContent = Array.from(group.cssRules, rule => rule.cssText).join('\n')
        document.head.append(style)
      }
    }, phone)

    const dock = page.locator('#tabbar')
    const planDock = await dock.boundingBox()
    const planGap = phone.height - planDock.y - planDock.height
    await dock.getByRole('button', { name: 'Start workout', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click()
    await page.getByRole('button', { name: 'Start without weighing in', exact: true }).click()
    await expect(page.locator('.workout-scroll')).toBeVisible()
    await expect(dock).toHaveCSS('position', 'fixed')
    await expect.poll(async () => (await dock.boundingBox()).height).toBe(planDock.height)
    const field = page.locator('.workout-scroll input.weight-input').nth(1)
    const verifyDock = async (height, bottomInset) => {
      await expect(dock).toBeVisible()
      await expect.poll(() => dock.evaluate(el => Math.round(el.getBoundingClientRect().bottom)))
        .toBe(height - (planGap - phone.bottom + bottomInset))
      const buttons = dock.getByRole('button')
      await expect(buttons).toHaveCount(5)
      for (const button of await buttons.all()) {
        const rect = await button.boundingBox()
        expect(rect.y + rect.height).toBeLessThanOrEqual(height - bottomInset)
        await button.click({ trial: true })
      }
      await assertNoHorizontalOverflow(page)
    }
    const reportHeight = async (height, offsetTop = 0) => {
      await page.evaluate(({ height, offsetTop }) => {
        Object.defineProperties(window.visualViewport, {
          height: { configurable: true, value: height },
          offsetTop: { configurable: true, value: offsetTop },
        })
        window.visualViewport.dispatchEvent(new Event('resize'))
      }, { height, offsetTop })
    }
    await verifyDock(phone.height, phone.bottom)
    const available = phone.height - phone.top
    // A stale visual height must not lift the dock inside a full-size window.
    await reportHeight(available)
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await verifyDock(phone.height, phone.bottom)
    // A genuinely smaller window still needs all five controls on screen.
    await page.setViewportSize({ width: phone.width, height: available })
    await verifyDock(available, phone.bottom)

    await field.focus()
    await reportHeight(available - 270, 35)
    await expect(dock).toBeHidden()
    await expect(page.locator('#root')).toHaveCSS('position', 'static')
    await field.fill('72')
    await field.blur()
    await reportHeight(available)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await verifyDock(available, phone.bottom)
    await expect(field).toHaveValue('72')

    await page.setViewportSize({ width: phone.height, height: phone.width })
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--sat', '0px')
      document.documentElement.style.setProperty('--sab', '0px')
    })
    await reportHeight(phone.width)
    await verifyDock(phone.width, 0)
    await dock.getByRole('button', { name: 'Plan', exact: true }).click()
    await expect(page).toHaveURL(/#\/plan/)
  })
}
