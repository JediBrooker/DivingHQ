const { test, expect } = require('@playwright/test')

async function preview(page, enabled = true) {
  await page.route('**/api/features', (r) => r.fulfill({ json: { diving_game: enabled } }))
  await page.goto('/game')
}
test('An unavailable game sends a guest home', async ({ page }) => {
  await preview(page, false)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('canvas')).toHaveCount(0)
})
test('The enabled prototype has no links on the home or guide pages', async ({ page }) => {
  await page.route('**/api/features', (r) => r.fulfill({ json: { diving_game: true } }))
  for (const url of ['/', '/guide']) {
    await page.goto(url)
    await expect(page.locator(url === '/' ? '.hero-links' : '.guide-preview')).toBeVisible()
    await expect(page.locator('a[href="/game"], a[href="/game/"], a[href="/play"]')).toHaveCount(0)
  }
})
test('A guest can edit each event, detect duplicate numbers and reset the list', async ({ page }) => {
  await preview(page)
  await page.getByRole('button', { name: 'Dive lists' }).click()
  const dialog = page.getByRole('dialog')
  for (const [id, n, sum] of [
    ['w3', 5, '15.1'],
    ['w10', 5, '15.9'],
    ['m10', 6, '21.1'],
    ['m3', 6, '21.3'],
  ]) {
    await dialog.getByTestId(id).click()
    await expect(dialog.getByTestId('sum')).toHaveText(sum)
    await expect(dialog.locator('select')).toHaveCount(n)
  }
  await dialog.locator('select').first().selectOption('407C')
  await expect(dialog.getByRole('alert')).toContainText('number')
  await expect(dialog.getByText('Save dive list')).toBeDisabled()
  await dialog.getByText('Reset').click()
  await dialog.getByText('Save dive list').click()
  await expect(dialog).toBeHidden()
})
for (const height of [3, 10])
  test('107B practice, replay and retry on ' + height + ' m', async ({ page }) => {
    const writes = []
    page.on('request', (r) => {
      if (r.method() === 'POST') writes.push(r.url())
    })
    await page.clock.install()
    await preview(page)
    await page.getByTestId('height-' + height).click()
    await expect(page.getByTestId('dd')).toHaveText(height === 3 ? '3.1' : '3.0')
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
    await page.keyboard.down('Space')
    await page.clock.runFor(height === 3 ? 4000 : 2275)
    await page.keyboard.up('Space')
    await page.keyboard.down('p')
    await page.clock.runFor(height === 3 ? 4630 : 5110)
    await expect(page.getByText('Release Pike in green.')).toBeVisible()
    await page.keyboard.up('p')
    await page.clock.runFor(3800)
    await expect(page.getByTestId('result')).toContainText('Vertical entry!')
    await expect(page.getByTestId('result')).toBeVisible()
    await page.getByRole('button', { name: 'Replay', exact: true }).click()
    await expect(page.getByRole('slider')).toBeVisible()
    await page.clock.runFor(750)
    const zoom = page.getByRole('button', { name: 'Close-up' })
    await expect(zoom).toHaveAttribute('aria-pressed', 'true')
    await zoom.click()
    await expect(zoom).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: 'Entry', exact: true }).click()
    await expect(page.getByText(/Vertical entry!/)).toBeVisible()
    await page.getByRole('button', { name: 'Replay −' }).click()
    await expect(page.getByText(/Vertical entry!/)).toBeHidden()
    await page.getByTestId('close-replay').click()
    await page.clock.runFor(32)
    await page.getByText('Same take-off').click()
    await expect(page.getByTestId('pike')).toBeEnabled()
    await page.clock.runFor(1100)
    await page.keyboard.down('p')
    await page.clock.runFor(500)
    await page.keyboard.press('Escape')
    await page.keyboard.up('p')
    await expect(page.getByText('Resume', { exact: true })).toBeVisible()
    await page.clock.runFor(32)
    await page.getByTestId('reset').click()
    await expect(page.getByTestId('drive')).toBeEnabled()
    expect(writes).toEqual([])
  })

test('Releasing Pike outside the pad opens the dive and extends the arms automatically', async ({ page }) => {
  await page.clock.install()
  await preview(page)
  await expect(page.getByTestId('drive')).toBeVisible()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
  async function hold(pad, ms) {
    const rect = await page.getByTestId(pad).boundingBox()
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await page.mouse.down()
    await page.clock.runFor(ms)
    await page.mouse.move(rect.x, rect.y - 45)
    await page.mouse.up()
  }
  await hold('drive', 4000)
  await page.clock.runFor(120)
  await expect(page.getByTestId('pike')).toBeEnabled()
  await hold('pike', 4510)
  await page.clock.runFor(3800)
  await expect(page.getByTestId('result')).toContainText('Vertical entry!')
})

test('Watch 107B lets a guest inspect both entries and go straight back to practice', async ({
  page,
  hasTouch,
}) => {
  await preview(page)
  for (const height of [3, 10]) {
    await page.getByTestId('height-' + height).click()
    const watch = page.getByTestId('demo')
    if (hasTouch) await watch.tap()
    else await watch.click()
    await expect(page.getByRole('slider')).toBeVisible()
    await page.getByRole('button', { name: 'Drive', exact: true }).click()
    await expect(page.getByRole('slider')).toHaveValue(height === 3 ? '480' : '274')
    await page.getByRole('button', { name: 'Replay +', exact: true }).click()
    await expect(page.getByRole('slider')).toHaveValue(height === 3 ? '481' : '275')
    await page.getByRole('button', { name: 'Entry', exact: true }).click()
    await expect(page.getByText('Vertical entry!', { exact: false })).toBeVisible()
    await page.getByTestId('close-replay').click()
    await expect(page.getByTestId('drive')).toBeEnabled()
    await expect(page.getByTestId('result')).toHaveCount(0)
  }
})
