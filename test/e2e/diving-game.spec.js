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

test('Practise an armstand straight from the platform list and inspect its twist', async ({
  page,
  hasTouch,
}) => {
  await preview(page)
  const lists = page.getByRole('button', { name: 'Dive lists' })
  await lists.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByTestId('m10').click()
  const play = dialog.getByRole('button', { name: 'Practise 6245D' })
  if (hasTouch) await play.tap()
  else await play.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('height-10')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('dd')).toHaveText('3.6')
  await expect(page.getByText(/Balance with/)).toBeVisible()
  await page.getByRole('button', { name: 'Watch 6245D' }).click()
  await page.getByRole('button', { name: 'Drive', exact: true }).click()
  const angle = page.getByRole('button', { name: 'Change camera angle' })
  await angle.click()
  await expect(angle).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Entry', exact: true }).click()
  await expect(page.getByText(/Vertical entry!/)).toBeVisible()
  await page.getByTestId('close-replay').click()
  await expect(page.getByTestId('twist')).toBeDisabled()
  await lists.click()
  await expect(dialog.getByTestId('m10')).toHaveAttribute('aria-pressed', 'true')
  await dialog.locator('select').nth(3).selectOption('6243D')
  await dialog.getByRole('button', { name: 'Practise 6243D' }).click()
  await expect(page.getByTestId('dd')).toHaveText('3.2')
  await expect(page.getByTestId('demo')).toHaveText('Watch 6243D')
  await lists.click()
  await expect(dialog.locator('select').nth(3)).toHaveValue('6243D')
  await dialog.getByRole('button', { name: 'Save dive list' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('demo')).toHaveText('Watch 6243D')
})

for (const [height, code, launch, drive, twist, fold, open] of [
  [3, '109C', 502, 480, 0, 480, 641],
  [3, '205B', 264, 242, 0, 242, 382],
  [3, '5156B', 502, 480, 631, 639, 661],
  [3, '5353B', 502, 480, 564, 572, 638],
  [10, '6243D', 260, 243, 338, 346, 371],
  [10, '6245D', 260, 243, 359, 367, 402],
])
  test('Play ' + code + ' from the picker through entry and retry', async ({ page }) => {
    await page.clock.install()
    await preview(page)
    await page.getByTestId('height-' + height).click()
    const picker = page.getByLabel('Dive code', { exact: true })
    await expect(picker.locator('option')).toHaveCount(height === 3 ? 13 : 11)
    await picker.selectOption(code)
    await expect(page.getByTestId('demo')).toHaveText('Watch ' + code)
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
    // The approach runs at speed and flight runs at quarter speed.
    let elapsed = 0
    async function until(tick) {
      const ms = Math.round(((tick + 3 * Math.max(0, tick - launch)) * 1000) / 120)
      if (ms > elapsed) await page.clock.runFor(ms - elapsed)
      elapsed = ms
    }
    await page.keyboard.down('Space')
    await until(drive)
    await page.keyboard.up('Space')
    if (twist) {
      await page.keyboard.down('Shift')
      await until(twist)
      await expect(page.getByText('Release Twist in green.')).toBeVisible()
      await page.keyboard.up('Shift')
    }
    await until(fold)
    const key = code.endsWith('C') ? 't' : 'p'
    await page.keyboard.down(key)
    await until(open)
    await expect(page.getByText('Release ' + (key === 't' ? 'Tuck' : 'Pike') + ' in green.')).toBeVisible()
    await page.keyboard.up(key)
    await page.clock.runFor(3900)
    const result = page.getByTestId('result')
    await expect(result).toBeVisible()
    await expect(result).not.toContainText('Failed dive')
    if (twist) await expect(result).toContainText('Twist')
    await expect(picker).toHaveValue(code)
    await page.getByText('Same take-off').click()
    await expect(page.getByTestId(twist ? 'twist' : key === 't' ? 'tuck' : 'pike')).toBeEnabled()
  })

for (const [height, code, key, action, driveMs, nearWaterMs] of [
  [3, '109C', 't', 'Tuck', 3600, 9600],
  [10, '6245D', 'Shift', 'Twist', 1650, 7500],
])
  test('A weak ' + code + ' keeps ' + action + ' held until impact', async ({ page }) => {
    await page.clock.install()
    await preview(page)
    await page.getByTestId('height-' + height).click()
    await page.getByLabel('Dive code', { exact: true }).selectOption(code)
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
    await page.keyboard.down('Space')
    await page.clock.runFor(driveMs)
    await page.keyboard.up('Space')
    await page.keyboard.down(key)
    await page.clock.runFor(nearWaterMs - driveMs)
    const instruction = 'Release ' + action + ' in green.'
    await expect(page.getByText(instruction)).toBeVisible()
    await expect(page.getByTestId(action.toLowerCase())).toHaveClass(/held/)
    await page.clock.runFor(600)
    // Pausing during immersion requires no new press to finish the dive.
    await page.keyboard.press('Escape')
    await page.keyboard.up(key)
    await page.keyboard.press('Escape')
    await page.clock.runFor(3000)
    await expect(page.getByTestId('result')).toContainText(instruction)
    await page.getByRole('button', { name: 'Replay', exact: true }).click()
    await page.clock.runFor(100)
    await page.getByRole('button', { name: 'Entry', exact: true }).click()
    await expect(page.getByText(instruction, { exact: false })).toBeVisible()
  })

test('Inspect each judge, trim, and the replay frame behind a practice mark', async ({ page }) => {
  await preview(page)
  await page.getByTestId('demo').click()
  await page.getByTestId('scorecard').click()
  const card = page.getByTestId('result')
  await expect(card.getByTestId('award')).toHaveCount(7)
  await expect(card.locator('s')).toHaveCount(4)
  await expect(card).toContainText('27.0 × DD 3.1 = 83.70')
  await card.getByTestId('award').first().click()
  await expect(card).toContainText('Judge 1')
  await expect(card).toContainText('Dropped by trim')
  const finding = card.getByTestId('evidence').first()
  const tick = await finding.getAttribute('data-tick')
  await expect(finding).toContainText('10.6.2')
  await finding.click()
  await expect(page.getByRole('slider')).toHaveValue(tick)
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('slider')).toHaveValue(String(Number(tick) - 1))
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible()
  await page.getByTestId('close-replay').click()
  await expect(card).toBeVisible()
  await expect(card).not.toContainText('Best')
  await page.getByRole('button', { name: 'Practise 107B' }).click()
  await expect(page.getByTestId('demo')).toBeEnabled()
})

test('A stopped armstand earns one restart and a second interruption fails the dive', async ({ page }) => {
  await page.clock.install()
  await preview(page)
  await page.getByTestId('height-10').click()
  await page.getByLabel('Dive code', { exact: true }).selectOption('6245D')
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
  const card = page.getByTestId('result')
  for (let attempt = 1; attempt <= 2; attempt++) {
    await page.keyboard.down('Space')
    await page.keyboard.down('ArrowLeft')
    await page.clock.runFor(2000)
    await page.keyboard.up('ArrowLeft')
    await page.keyboard.up('Space')
    await expect(card).toBeVisible()
    if (attempt === 1) {
      await expect(card).toContainText('8.6.2')
      await expect(card).toContainText('−2.0')
      await card.getByTestId('evidence').first().click()
      // Newly mounted Vue listeners ignore clicks stamped with the same
      // frozen time as the preceding click on the parent.
      await page.clock.runFor(32)
      await expect(page.getByRole('button', { name: 'Entry', exact: true })).toHaveCount(0)
      await page.getByTestId('close-replay').click()
      await page.clock.runFor(32)
      await expect(card).toBeVisible()
      await page.getByRole('button', { name: 'Restart', exact: true }).click()
    }
  }
  await expect(card).toContainText('8.6.5.1')
  await expect(card).toContainText('Failed dive')
  await expect(card).toContainText('0.00')
  await expect(page.getByText('Same take-off')).toHaveCount(0)
})
