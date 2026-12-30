const { test, expect } = require('@playwright/test')

// Keep the arcade silent in every browser, including WebKit and Firefox.
// Exercise the menu's no-audio fallback without changing device volume.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.AudioContext = undefined
  })
})

// In Firefox the new app can be running while Playwright is still waiting
// for the reload lifecycle event. Trigger a real refresh and wait for the
// new app's feature request, then check the expected controls at each call.
async function reloadApp(page) {
  const features = page.waitForResponse('**/api/features')
  await page.evaluate(() => window.location.reload())
  expect((await features).ok()).toBe(true)
}

async function openPractice(page) {
  // Only the setup menus. Arcade tests still exercise the animated intro,
  // and practice mounts outside #cabinet with normal motion and touch input.
  await page.addStyleTag({ content: '#cabinet::before, #cabinet * { animation: none !important }' })
  await page.getByTestId('begin').click()
  await page.getByTestId('practice').click()
}

async function preview(page, enabled = true) {
  await page.route('**/api/features', (r) => r.fulfill({ json: { diving_game: enabled } }))
  await page.goto('/game')
  if (enabled) await openPractice(page)
}
test('An unavailable game sends a guest home', async ({ page }) => {
  await preview(page, false)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByTestId('hero-start-club')).toBeVisible()
  await expect(page.locator('a[href="/game"]')).toHaveCount(0)
  await expect(page.locator('canvas')).toHaveCount(0)
})
test('The guide stays independent of the game', async ({ page }) => {
  await page.route('**/api/features', (r) => r.fulfill({ json: { diving_game: true } }))
  await page.goto('/guide')
  await expect(page.locator('.guide-preview')).toBeVisible()
  await expect(page.locator('a[href="/game"], a[href="/game/"], a[href="/play"]')).toHaveCount(0)
})
test('A guest can edit each event, detect duplicate numbers and reset the list', async ({ page }) => {
  // This checks the editor, so use the game's static intro and idle scene.
  await page.emulateMedia({ reducedMotion: 'reduce' })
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
    await elapse(page, height === 3 ? 4000 : 2275)
    await page.keyboard.up('Space')
    await page.keyboard.down('p')
    await elapse(page, height === 3 ? 4630 : 5110)
    await expect(page.getByText('Release Pike in green.')).toBeVisible()
    await page.keyboard.up('p')
    await elapse(page, 3800)
    await expect(page.getByTestId('result')).toContainText('Vertical entry!')
    await expect(page.getByTestId('result')).toBeVisible()
    // The last step can mount the scorecard. Click on a new frame so Vue
    // doesn't discard an event timestamped before the handler was mounted.
    await page.clock.runFor(32)
    await page.getByRole('button', { name: 'Replay', exact: true }).click()
    const timeline = page.getByRole('slider')
    await expect(timeline).toBeVisible()
    // Advance the replay in the same bounded steps as the dive. WebKit
    // otherwise repaints every intermediate frame before testing zoom.
    await elapse(page, 750)
    await expect(timeline).not.toHaveValue('0')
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
    await elapse(page, 1100)
    await page.keyboard.down('p')
    await elapse(page, 500)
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
    await elapse(page, ms)
    await page.mouse.move(rect.x, rect.y - 45)
    await page.mouse.up()
  }
  await hold('drive', 4000)
  await page.clock.runFor(120)
  await expect(page.getByTestId('pike')).toBeEnabled()
  await hold('pike', 4510)
  await elapse(page, 3800)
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

for (const [height, code, launch, drive, twist, open] of [
  [3, '109C', 502, 480, 0, 641],
  [3, '205B', 264, 239, 0, 383],
  [3, '5152B', 502, 480, 610, 645],
  [3, '5154B', 502, 480, 622, 657],
  [3, '5156B', 502, 480, 631, 661],
  [3, '5337D', 502, 480, 636, 669],
  [10, '5237D', 232, 220, 379, 416],
  [10, '5253B', 232, 220, 310, 383],
  // Exercise the actual keyboard release either side of the projected stop.
  [3, '5353B', 502, 480, 576, 638],
  [10, '5255B', 232, 220, 338, 390],
  [10, '6243D', 260, 243, 338, 371],
  [10, '6245D', 260, 243, 359, 402],
])
  test('Play ' + code + ' from the picker through entry and retry', async ({ page }) => {
    await page.clock.install()
    await preview(page)
    await page.getByTestId('height-' + height).click()
    const picker = page.getByLabel('Dive code', { exact: true })
    await expect(picker.locator('option')).toHaveCount(height === 3 ? 14 : 12)
    await picker.selectOption(code)
    const fullSpeed = ['205B', '5237D', '5253B', '5255B'].includes(code)
    if (fullSpeed) await page.getByRole('button', { name: '1×', exact: true }).click()
    await expect(page.getByTestId('demo')).toHaveText('Watch ' + code)
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
    // Check a standing dive at full speed as well as slowed flights.
    let elapsed = 0
    async function until(tick) {
      const ms = Math.round(((tick + (fullSpeed ? 0 : 3 * Math.max(0, tick - launch))) * 1000) / 120)
      if (ms > elapsed) await elapse(page, ms - elapsed)
      elapsed = ms
    }
    await page.keyboard.down('Space')
    await until(drive)
    await page.keyboard.up('Space')
    const key = code.endsWith('C') ? 't' : 'p'
    if (twist) {
      await page.keyboard.down('Shift')
      await expect(page.getByTestId('pike')).toBeDisabled()
      await until(twist)
      await expect(page.getByText('Release Twist in green.')).toBeVisible()
      await page.keyboard.up('Shift')
      await expect(page.getByTestId('pike')).toBeEnabled()
      await expect(page.getByTestId('pike')).toContainText('Pike')
      await expect(page.getByText('Tap Pike in green to open.')).toBeVisible()
      await until(open)
      if (code === '5152B') {
        const button = page.getByTestId('pike')
        if (test.info().project.use.hasTouch) await button.tap()
        else await button.click()
      } else {
        const openKey = code === '5353B' ? 'Space' : height === 3 ? 'x' : 'k'
        await page.keyboard.down(openKey)
        await expect(page.getByTestId('pike')).toBeDisabled()
        await page.keyboard.up(openKey)
      }
    } else {
      await page.keyboard.down(key)
      await until(open)
      await expect(page.getByText('Release ' + (key === 't' ? 'Tuck' : 'Pike') + ' in green.')).toBeVisible()
      await page.keyboard.up(key)
    }
    await elapse(page, 3900)
    const result = page.getByTestId('result')
    await expect(result).toBeVisible()
    await expect(result).not.toContainText('Failed dive')
    if (twist) await expect(result).toContainText('Twist')
    if (code === '5353B') await expect(result).toContainText('1.50 / 1.5')
    if (code === '5255B') await expect(result).toContainText('2.50 / 2.5')
    await expect(picker).toHaveValue(code)
    await page.clock.runFor(32)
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
    await elapse(page, driveMs)
    await page.keyboard.up('Space')
    await page.keyboard.down(key)
    await elapse(page, nearWaterMs - driveMs)
    const instruction = 'Release ' + action + ' in green.'
    await expect(page.getByText(instruction)).toBeVisible()
    await expect(page.getByTestId(action.toLowerCase())).toHaveClass(/held/)
    await elapse(page, 600)
    // Pausing during immersion requires no new press to finish the dive.
    await page.keyboard.press('Escape')
    await page.keyboard.up(key)
    await page.keyboard.press('Escape')
    await elapse(page, 3000)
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
    await elapse(page, 2000)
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

test.describe('Checkpoint recovery', () => {
  // The preview supplies its flag through page.route. A service worker
  // can take over that request after reload and see the server's OFF flag.
  test.use({ serviceWorkers: 'block' })
  test('Competition submits an edited list, uses the draw, and resumes the next turn after a refresh', async ({
    page,
  }) => {
    test.setTimeout(60000)
    await page.clock.install()
    await preview(page)
    await page.getByTestId('competition').click()
    const box = page.getByRole('dialog')
    await box.getByTestId('event-m10').click()
    await box.getByTestId('full').click()
    await box.getByTestId('edit-preliminary').click()
    await box.getByRole('button', { name: 'Move down' }).first().click()
    await box.getByRole('button', { name: 'Save dive list' }).click()
    await box.getByTestId('use-list').click()
    await box.getByTestId('start-event').click()
    await expect(box.getByTestId('standing')).toHaveCount(24)
    if (await box.getByTestId('skip').isVisible()) await box.getByTestId('skip').click()
    await expect(box.getByTestId('my-turn')).toContainText('407C')
    const order = await box.getByTestId('standing').allTextContents()
    await reloadApp(page)
    await openPractice(page)
    await page.getByTestId('competition').click()
    await expect(box.getByTestId('standing')).toHaveText(order)
    // Software-rendered WebKit can pause between paints long enough
    // to trigger the game's suspended-tab guard. Step the same live
    // clock as the other competition tests during the timed turn.
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
    await box.getByTestId('my-turn').click()
    await elapse(page, 850)
    await expect(page.getByTestId('signal')).toContainText('Go')
    await expect(page.getByTestId('reset')).toHaveCount(0)
    await expect(page.locator('.meter')).toHaveCount(0)
    await expect(page.getByTestId('demo')).toHaveCount(0)
    await page.keyboard.press('r')
    await page.keyboard.press('Space')
    await elapse(page, 8000)
    await expect(page.getByTestId('result')).toBeVisible()
    await page.clock.resume()
    await expect(page.getByText('Same take-off')).toHaveCount(0)
    await page.getByTestId('to-standings').click()
    await expect(box.getByTestId('standing')).toHaveCount(24)
    await reloadApp(page)
    await openPractice(page)
    await page.getByTestId('competition').click()
    await expect(box.getByTestId('skip')).toBeVisible()
  })
})
// Drive the browser's real input handlers. Fast-forward only short intervals
// so a suspended-tab pause cannot change the player's time of release.
async function competitionClock(page, match) {
  await page.clock.install()
  await preview(page)
  await page.evaluate((m) => localStorage.setItem('divinghq.game.competition', JSON.stringify(m)), match)
  await reloadApp(page)
  await openPractice(page)
  await page.getByTestId('competition').click()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
}
// Run every simulation tick but paint fewer intermediate frames during long
// holds. A 250 ms step stays below the 350 ms suspension threshold even on
// software-rendered WebKit. Short interactions still use the normal clock.
async function elapse(page, ms) {
  while (ms > 300) {
    await page.clock.fastForward(250)
    ms -= 250
  }
  if (ms > 0) await page.clock.fastForward(ms)
}
async function compete(page, inputs) {
  await page.getByTestId('my-turn').click()
  await expect(page.getByTestId('drive')).toBeDisabled()
  await page.clock.runFor(850)
  await playInputs(page, inputs)
}
async function playInputs(page, inputs) {
  await page.keyboard.down('Space')
  const buttons = { driveUp: 'Space', tuck: 'k', pike: 'k', twist: 'j', square: 'j' }
  const twisting = inputs.some(({ action }) => action === 'twist')
  let time = 0,
    hold
  for (const { action, tick } of inputs) {
    const when = Math.ceil((1000 * tick) / 120)
    await elapse(page, when - time)
    time = when
    if (twisting && action === 'pike') continue // Automatic on Twist release.
    if (twisting && action === 'open') await page.keyboard.press('k')
    else if (action === 'open') await page.keyboard.up(hold)
    else if (action === 'driveUp' || action === 'square') await page.keyboard.up(buttons[action])
    else {
      hold = buttons[action]
      await page.keyboard.down(hold)
    }
  }
  await elapse(page, inputs.length ? 2500 : 8000)
  if (!inputs.length) await page.keyboard.up('Space')
  await expect(page.getByTestId('result')).toBeVisible()
}
for (const [delta, award, outcome] of [
  [0, '100.70', 'Gold'],
  [1, '98.80', 'Silver'],
]) {
  test('109C gold chase with ' + award, async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'Single-clock acceptance case')
    const { createCompetition, currentTurn, record } = await import('../../src/game/competition.js')
    const m = createCompetition('m3', 'final', {}, 132)
    for (let i = 0; i < 71; i++) {
      const t = currentTurn(m)
      record(m, t.key, t.id === 1 ? 8500 : t.id ? 6600 : 8200)
    }
    await competitionClock(page, m)
    await expect(page.getByTestId('gold-gap')).toHaveText('-100.00')
    await compete(page, [
      { action: 'driveUp', tick: 480 },
      { action: 'tuck', tick: 480 },
      { action: 'open', tick: 641 + delta },
    ])
    await expect(page.getByTestId('result')).toContainText(award)
    await page.getByTestId('to-standings').click()
    await expect(page.getByTestId('outcome')).toHaveText(outcome)
  })
}

async function skipToPlayer(page) {
  await page.clock.runFor(48)
  if (await page.getByTestId('skip').isVisible()) {
    await page.getByTestId('skip').click()
    await page.clock.runFor(460)
  }
}
for (const event of ['w3', 'w10', 'm3', 'm10']) {
  test('Finish the full individual competition on ' + event, async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'Long event and ranking coverage')
    test.setTimeout(120000)
    const { createCompetition } = await import('../../src/game/competition.js')
    const { demonstration } = await import('../../src/game/replay.js')
    const { events } = await import('../../src/game/lists.js')
    const { height, preset } = events[event]
    await competitionClock(page, createCompetition(event, 'full', {}, 4578))
    for (const count of [24, 18, 12]) {
      await expect(page.getByTestId('standing')).toHaveCount(count)
      for (const code of preset) {
        await skipToPlayer(page)
        await expect(page.getByTestId('my-turn')).toContainText(code)
        await compete(page, demonstration(height, code).log.inputs)
        await page.getByTestId('to-standings').click()
      }
      await skipToPlayer(page)
      if (count !== 12) {
        await expect(page.getByTestId('outcome')).toHaveText('Qualified')
        await page.getByTestId('advance').click()
      }
    }
    await expect(page.getByTestId('outcome')).toHaveText(/Gold|Silver|Bronze/)
    await expect(page.getByTestId('standing')).toHaveCount(0)
    const checkpoint = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('divinghq.game.competition')),
    )
    expect(checkpoint.history.map((s) => s.scores.length)).toEqual([24 * preset.length, 18 * preset.length])
    expect(checkpoint.scores).toHaveLength(12 * preset.length)
  })
}
test('Watch a rival and finish an unsuccessful preliminary without retries', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Long event and ranking coverage')
  test.setTimeout(60000)
  const { createCompetition } = await import('../../src/game/competition.js')
  await competitionClock(page, createCompetition('w3', 'full', {}, 4578))
  await page.getByTestId('watch-rival').click()
  await expect(page.getByRole('slider')).toBeVisible()
  await page.clock.runFor(48)
  await page.getByTestId('close-replay').click()
  await page.clock.runFor(48)
  await page.getByTestId('to-standings').click()
  for (let i = 0; i < 5; i++) {
    await skipToPlayer(page)
    await compete(page, [])
    await page.getByTestId('to-standings').click()
  }
  await skipToPlayer(page)
  await expect(page.getByTestId('outcome')).toHaveText('Eliminated')
  await expect(page.getByTestId('advance')).toHaveCount(0)
  await page.getByRole('button', { name: 'New event' }).click()
  await expect(page.getByTestId('start-event')).toBeVisible()
})

test('A failed canvas can be retried without leaving the game', async ({ page }) => {
  await page.addInitScript(() => {
    const create = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (...args) {
      if (this.closest('.arena') && args[0] === '2d') {
        HTMLCanvasElement.prototype.getContext = create
        return null
      }
      return create.apply(this, args)
    }
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await preview(page)
  const retry = page.getByRole('alert').getByRole('button', { name: 'Try again' })
  await expect(retry).toBeVisible()
  await expect(retry).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(retry).toBeHidden()
  await page.getByTestId('demo').click()
  await expect(page.getByRole('slider')).toBeVisible()
  expect(errors).toEqual([])
})

test('Losing the drawing surface mid-dive pauses the hold until the player resumes', async ({ page }) => {
  await page.clock.install()
  await preview(page)
  await page.getByTestId('drive').waitFor()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
  await page.keyboard.down('Space')
  await elapse(page, 450)
  await page.locator('.arena canvas').dispatchEvent('contextlost')
  await page.keyboard.up('Space')
  await page.clock.fastForward(97000)
  await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click({ timeout: 3000 })
  await page.clock.runFor(32)
  await page.getByText('Resume', { exact: true }).click()
  await page.clock.runFor(64)
  await expect(page.getByTestId('drive')).toBeEnabled()
  await page.keyboard.down('Space')
  await elapse(page, 3550)
  await page.keyboard.up('Space')
  await expect(page.getByTestId('pike')).toBeEnabled()
})

test('A short landscape phone keeps all four controls and the draw button on screen', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('locale', 'de'))
  await page.setViewportSize({ width: 320, height: 568 })
  await preview(page)
  await page.locator('.picker select').selectOption('5353B')
  await page.setViewportSize({ width: 568, height: 320 })
  for (const action of ['drive', 'twist', 'pike', 'demo'])
    await expect(page.getByTestId(action)).toBeInViewport({ ratio: 1 })
  await page.getByTestId('competition').click()
  await page.getByTestId('full').click()
  await expect(page.getByTestId('start-event')).toBeInViewport({ ratio: 1 })
  await page.getByTestId('use-list').click()
  await page.getByTestId('start-event').click()
  await expect(page.getByTestId('standing')).toHaveCount(24)
  await expect(page.getByTestId('skip').or(page.getByTestId('my-turn'))).toBeInViewport({ ratio: 1 })
})

test('Changing reduced motion while practising disables the close-up on the next replay', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await preview(page)
  await expect(page.getByTestId('demo')).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByTestId('demo').click()
  await expect(page.getByRole('button', { name: 'Close-up' })).toHaveAttribute('aria-pressed', 'false')
})

test('An ignored press cannot steer a one-finger armstand off balance', async ({ page }) => {
  await page.clock.install()
  await preview(page)
  await page.getByTestId('height-10').click()
  await page.locator('.picker select').selectOption('6245D')
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
  const drive = page.getByTestId('drive')
  const box = await drive.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await drive.dispatchEvent('pointerdown', { button: 2, pointerId: 99, clientX: x + 25 })
  await page.mouse.move(x + 1, y)
  await elapse(page, 2025)
  await page.mouse.up()
  await expect(page.getByTestId('twist')).toBeEnabled()
})

test.describe('Game access', () => {
  test.use({ serviceWorkers: 'block' })
  const gameAsset = /\/assets\/DivingGameView-[^/]+\.(?:js|css)$/

  for (const signedIn of [false, true]) {
    const route = signedIn ? '/dashboard' : '/'
    test(`The game link on ${route} opens the game only when enabled`, async ({ page, request }) => {
      if (signedIn) {
        const setup = require('./_setup')
        const { orgId } = await setup.createOrgAndAdmin(request)
        const { username, password } = await setup.insertUser({ orgId, role: 'diver' })
        await setup.bypassRoleTour(page)
        const login = await page.request.post('/api/auth/login', { data: { username, password } })
        expect(login.ok()).toBe(true)
      }
      const assets = []
      page.on('request', (r) => {
        if (gameAsset.test(r.url())) assets.push(r.url())
      })
      let enabled = false
      await page.route('**/api/features', (r) => r.fulfill({ json: { diving_game: enabled } }))
      await page.goto(route)
      const header = page.locator(signedIn ? '.header-inner' : '.hero')
      await expect(header).toBeVisible()
      await expect(page.locator('a[href="/game"]')).toHaveCount(0)
      enabled = true
      await reloadApp(page)
      const link = header.getByRole('link', { name: 'Play the diving game' })
      await expect(link).toHaveAttribute('href', '/game')
      await expect(link).toBeInViewport({ ratio: 1 })
      expect(assets).toEqual([])
      await link.click()
      await expect(page).toHaveURL(/\/game$/)
      await expect(page.getByTestId('begin')).toBeVisible()
      await expect(page.getByTestId('drive')).toHaveCount(0)
    })
  }

  test('A missing switch blocks the game before downloading any game assets', async ({ page }) => {
    const assets = []
    page.on('request', (r) => {
      if (gameAsset.test(r.url())) assets.push(r.url())
    })
    await page.route('**/api/features', (r) => r.fulfill({ json: {} }))
    await page.goto('/game')
    await expect(page.locator('.hero-links')).toBeVisible()
    expect(assets).toEqual([])
  })

  test('The scoreboard stays independent of game downloads even when play is enabled', async ({ page }) => {
    const assets = []
    page.on('request', (r) => {
      if (gameAsset.test(r.url())) assets.push(r.url())
    })
    await page.route('**/api/features', (r) => r.fulfill({ json: { diving_game: true } }))
    await page.goto('/scoreboard')
    await expect(page.locator('.meets-mode')).toBeVisible()
    expect(assets).toEqual([])
    await page.goto('/game')
    await expect(page.getByTestId('begin')).toBeVisible()
    expect(assets.some((url) => url.endsWith('.js'))).toBe(true)
  })

  test('The game waits for a slow switch and recovers from a superseded script', async ({ page }) => {
    const gate = Promise.withResolvers()
    const scripts = []
    page.on('request', (request) => {
      if (gameAsset.test(request.url()) && request.url().endsWith('.js')) scripts.push(request.url())
    })
    await page.route('**/api/features', async (route) => {
      await gate.promise
      await route.fulfill({ json: { diving_game: true } })
    })
    // A real deploy changes both hashes. A second request for the exact
    // same failed module can stay in WebKit's cache even after a reload.
    await page.route(
      '**/game',
      async (route) => {
        const response = await route.fetch()
        const body = (await response.text()).replace(/\/assets\/index-[\w-]+\.js/, '$&?previous')
        await route.fulfill({ response, body })
      },
      { times: 1 },
    )
    await page.route(/\/assets\/index-[\w-]+\.js\?previous$/, async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replace(/DivingGameView-[\w-]+\.js/g, 'DivingGameView-old.js')
      await route.fulfill({ response, body })
    })
    const pending = page.waitForRequest('**/api/features')
    await page.goto('/game', { waitUntil: 'commit' })
    await pending
    expect(scripts).toEqual([])
    gate.resolve()
    await expect(page.getByTestId('begin')).toBeVisible({ timeout: 10000 })
    expect(scripts).toHaveLength(2)
    expect(scripts[0]).toContain('DivingGameView-old.js')
    expect(scripts[1]).not.toEqual(scripts[0])
  })
})

test('A sustained slow display reduces canvas resolution without changing the replay clock', async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(window, 'devicePixelRatio', { value: 2 }))
  await page.clock.install()
  await preview(page)
  await page.getByTestId('demo').waitFor()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
  const ratio = () => page.locator('.arena canvas').evaluate((c) => c.width / c.clientWidth)
  await page.getByTestId('demo').click()
  await page.clock.fastForward(100)
  expect(await ratio()).toBeCloseTo(2, 1)
  for (let i = 0; i < 30; i++) await page.clock.fastForward(40)
  expect(await ratio()).toBeCloseTo(1, 1)
  // 1.3 seconds at quarter speed and 120 simulation ticks per second.
  expect(Number(await page.getByRole('slider').inputValue())).toBeCloseTo(39, 0)
})

test('Background time does not use up a competition turn or submit any results', async ({ page }) => {
  const writes = []
  page.on('request', (r) => {
    if (['PUT', 'POST', 'PATCH', 'DELETE'].includes(r.method())) writes.push(r.url())
  })
  await page.clock.install()
  await preview(page)
  await page.getByTestId('competition').click()
  await page.getByTestId('use-list').click()
  await page.getByTestId('start-event').click()
  if (await page.getByTestId('skip').isVisible()) await page.getByTestId('skip').click()
  await expect(page.getByTestId('my-turn')).toBeVisible()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
  await page.getByTestId('my-turn').click()
  const background = (hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await background(true)
  await page.clock.fastForward(120000)
  await background(false)
  await page.clock.runFor(100)
  await expect(page.getByTestId('drive')).toBeDisabled()
  await elapse(page, 750)
  await expect(page.getByTestId('drive')).toBeEnabled()
  await page.keyboard.down('Space')
  await page.clock.runFor(250)
  await background(true)
  await page.keyboard.up('Space')
  await page.clock.fastForward(60000)
  await background(false)
  await expect(page.getByText('Resume', { exact: true })).toBeVisible()
  await page.getByText('Resume', { exact: true }).click()
  await page.keyboard.press('Space')
  await elapse(page, 8000)
  await expect(page.getByTestId('result')).toBeVisible()
  await page.getByTestId('to-standings').click()
  await expect(page.getByTestId('standing')).toHaveCount(12)
  expect(writes).toEqual([])
})

test('Arabic labels preserve the direction of qualification and the landing area stays clear', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('locale', 'ar'))
  await page.setViewportSize({ width: 568, height: 320 })
  await preview(page)
  await page.getByTestId('drive').waitFor()
  const advice = await page.locator('.coach').boundingBox()
  // In landscape the diver enters just beyond the middle of the canvas.
  expect.soft(advice.x + advice.width).toBeLessThan(284)
  await page.getByTestId('competition').click()
  const progression = page.getByText('24 → 18 → 12')
  await expect(progression).toHaveCSS('direction', 'ltr')
})

test('Keyboard hints at the edge of a narrow screen remain readable', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await preview(page)
  await page.getByTestId('reset').focus()
  await expect(page.getByRole('tooltip', { name: /Reset/ })).toBeInViewport({ ratio: 1 })
  // WebKit includes buttons in the focus sequence with Option-Tab.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(page.getByTestId('drive')).toBeFocused()
})

test('Long stage names leave the close button inside the competition dialog', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('locale', 'ru'))
  await page.setViewportSize({ width: 320, height: 568 })
  await preview(page)
  await page.getByTestId('competition').click()
  await page.getByTestId('full').click()
  await page.getByTestId('use-list').click()
  await page.getByTestId('start-event').click()
  await expect(page.getByTestId('standing')).toHaveCount(24)
  const cup = page.getByTestId('cup')
  expect(await cup.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await expect(cup.locator('header .close')).toBeInViewport({ ratio: 1 })
})

async function startDive(page, height, code) {
  await page.clock.install()
  await preview(page)
  await page.getByTestId('height-' + height).click()
  await page.locator('.picker select').selectOption(code)
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
}
test('Hold Pike before releasing Drive without losing the handover', async ({ page }) => {
  await startDive(page, 3, '107B')
  await page.keyboard.down('Space')
  await elapse(page, 3930)
  await page.keyboard.down('p')
  await elapse(page, 70)
  await expect(page.getByTestId('pike')).toHaveClass(/prepared/)
  await expect(page.getByTestId('drive')).toHaveClass(/held/)
  await page.keyboard.up('Space')
  await expect(page.getByTestId('pike')).toHaveClass(/held/)
  await elapse(page, 4630)
  await page.keyboard.up('p')
  await elapse(page, 4150)
  await expect(page.getByTestId('result')).toContainText('Vertical entry!')
})
test('Pausing in automatic pike resumes without a hold and missing the Pike tap keeps the pike', async ({ page }) => {
  await startDive(page, 3, '5353B')
  await page.keyboard.down('Space')
  await elapse(page, 4000)
  await page.keyboard.up('Space')
  await page.keyboard.down('j')
  await elapse(page, 2717)
  await page.keyboard.up('j')
  await elapse(page, 1000)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByText('Tap Pike in green to open.')).toBeVisible()
  await elapse(page, 6500)
  await expect(page.getByTestId('result')).toContainText('Tap Pike in green to open.')
})

test('Overlapping Drive and Twist works but a pre-held X cannot open a twisting dive', async ({ page }) => {
  await startDive(page, 3, '5353B')
  await page.keyboard.down('Space')
  await elapse(page, 3900)
  await page.keyboard.down('z')
  await elapse(page, 100)
  await page.keyboard.up('Space')
  await expect(page.getByTestId('twist')).toHaveClass(/held/)
  await elapse(page, 2627)
  await page.keyboard.down('x')
  await elapse(page, 90)
  await expect(page.getByTestId('twist')).toHaveClass(/held/)
  await page.keyboard.up('z')
  await expect(page.getByTestId('pike')).not.toHaveClass(/held/)
  await page.keyboard.up('x')
  await expect(page.getByText('Tap Pike in green to open.')).toBeVisible()
  await elapse(page, 2000)
  await page.keyboard.press('x')
  await elapse(page, 4100)
  await expect(page.getByTestId('result')).toContainText('94.05')
})
test('Sliding from Drive to Twist still requires a fresh Pike press to open', async ({ page }) => {
  await startDive(page, 10, '6245D')
  async function over(id) {
    const box = await page.getByTestId(id).boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  }
  await over('drive')
  await page.mouse.down()
  await elapse(page, 2025)
  await over('twist')
  await expect(page.getByTestId('twist')).toHaveClass(/held/)
  await elapse(page, 3442)
  await over('pike')
  await expect(page.getByTestId('twist')).toHaveClass(/held/)
  await page.mouse.up()
  await expect(page.getByText('Tap Pike in green to open.')).toBeVisible()
  await elapse(page, 1433)
  await page.getByTestId('pike').click()
  await elapse(page, 4200)
  await expect(page.getByTestId('result')).toContainText('102.60')
})

test('Drive keeps control when Tuck is tapped early, and pause clears a held overlap', async ({ page }) => {
  await startDive(page, 3, '109C')
  await page.keyboard.down('Space')
  const tuck = page.getByTestId('tuck')
  await page.keyboard.press('t')
  await expect(tuck).not.toHaveClass(/prepared/)
  await page.keyboard.down('t')
  await expect(tuck).toHaveClass(/prepared/)
  await page.keyboard.press('Escape')
  await page.keyboard.up('t')
  await page.keyboard.up('Space')
  await page.keyboard.press('Escape')
  await expect(tuck).toBeDisabled()
  await page.keyboard.down('Space')
  await elapse(page, 3910)
  await page.keyboard.down('t')
  await elapse(page, 90)
  await page.keyboard.up('Space')
  await expect(tuck).toHaveClass(/held/)
  await elapse(page, 4817)
  await page.keyboard.up('t')
  await elapse(page, 4100)
  await expect(page.getByTestId('result')).toContainText('Vertical entry!')
})

test('Sliding after toe-off still takes control of the shape', async ({ page }) => {
  await startDive(page, 3, '109C')
  await page.getByTestId('drive').hover()
  await page.mouse.down()
  await elapse(page, 4240)
  const tuck = page.getByTestId('tuck')
  await tuck.hover({ force: true })
  await expect(tuck).toHaveClass(/held/)
  await page.mouse.up()
})

// Quarter-speed timings in milliseconds, measured from pressing Drive.
for (const [height, code, driveMs, openMs] of [
  [3, '405B', 2460, 7865],
  [10, '407C', 2430, 6915],
  [3, '205B', 2665, 7465],
]) {
  test('Time ' + code + ' on the last dip without a Drive meter', async ({ page }) => {
    await startDive(page, height, code)
    await expect(page.locator('.coach')).toContainText('final dip')
    await expect(page.locator('.meter')).toHaveCount(0)
    await page.keyboard.down('Space')
    await elapse(page, driveMs)
    await expect(page.locator('.meter')).toHaveCount(0)
    const key = 'x'
    await page.keyboard.down(key)
    await page.keyboard.up('Space')
    await expect(page.locator('.meter')).toBeVisible()
    await elapse(page, openMs - driveMs)
    await page.keyboard.up(key)
    await elapse(page, 5200)
    await expect(page.getByTestId('result')).toContainText('Vertical entry!')
  })
}

test('Space on Try again resets once and waits for a fresh Drive press', async ({ page }) => {
  await startDive(page, 3, '107B')
  await page.keyboard.press('Space')
  await elapse(page, 14000)
  await expect(page.getByTestId('result')).toBeVisible()
  await page.keyboard.down('Space')
  await page.keyboard.down('Space') // key repeat
  await page.keyboard.up('Space')
  await elapse(page, 1500)
  await expect(page.getByTestId('demo')).toBeEnabled()
  await expect(page.getByTestId('drive')).toBeEnabled()
  await page.keyboard.down('Space')
  await expect(page.getByTestId('drive')).toHaveClass(/held/)
  await page.keyboard.up('Space')
})

test('The right-hand K key opens a twisting pike and still holds a plain tuck', async ({ page }) => {
  await startDive(page, 3, '5353B')
  const twist = page.getByTestId('twist')
  await expect(twist).toContainText('J')
  await expect(page.getByTestId('pike')).toContainText('K')
  await page.keyboard.down('Space')
  await elapse(page, 3900)
  await page.keyboard.down('j')
  await page.keyboard.up('Space')
  await expect(twist).toHaveClass(/held/)
  await elapse(page, 2200)
  await page.keyboard.up('j')
  await expect(page.getByTestId('pike')).toBeEnabled()
  await page.keyboard.down('k')
  await expect(page.getByTestId('pike')).toBeDisabled()
  await page.keyboard.up('k')
  await page.clock.runFor(32)
  await page.getByTestId('reset').click()
  await page.locator('.picker select').selectOption('109C')
  await page.keyboard.down('Space')
  await page.keyboard.down('k')
  await expect(page.getByTestId('tuck')).toHaveClass(/prepared/)
  await page.keyboard.up('Space')
  await page.keyboard.up('k')
})

test('Choose the actual five or six rounds before a draw and lock the order', async ({ page }) => {
  await preview(page)
  await page.getByTestId('competition').click()
  const box = page.getByTestId('cup')
  const start = box.getByTestId('start-event')
  for (const [event, rounds] of [
    ['w3', 5],
    ['m10', 6],
    ['w10', 5],
    ['m3', 6],
  ]) {
    await box.getByTestId('event-' + event).click()
    await expect(box.locator('select')).toHaveCount(rounds)
    await expect(start).toBeDisabled()
  }
  const codes = ['107B', '205B', '305B', '405B', '5152B', '5154B']
  for (const [i, code] of codes.entries()) {
    await expect(start).toBeDisabled()
    await box.locator('select').nth(i).selectOption(code)
  }
  await expect(start).toBeEnabled()
  await box.locator('select').last().selectOption('107B')
  await expect(start).toBeDisabled()
  await expect(box.getByRole('alert')).toContainText('number')
  await box.locator('select').last().selectOption('5154B')
  await box.getByRole('button', { name: 'Move down' }).first().click()
  await start.click()
  await expect(box.locator('select')).toHaveCount(0)
  const order = await page.evaluate(
    () => JSON.parse(localStorage.getItem('divinghq.game.competition')).field[0].lists.final,
  )
  expect(order).toEqual(['205B', '107B', '305B', '405B', '5152B', '5154B'])
})

test.describe('High score entry', () => {
  // Keep all requests in the page so WebKit routes the POST to the test fixture.
  test.use({ serviceWorkers: 'block' })
  test('A guest can inspect the four high score boards without entering a competition', async ({ page }) => {
    await page.route('**/api/game/high-scores/*', (route) =>
      route.fulfill({
        json: {
          scores: route.request().url().endsWith('m10')
            ? [
                { id: 'ace', initials: 'ACE', total: 44010 },
                { id: 'sea', initials: 'SEA', total: 44010 },
                { id: 'dip', initials: 'DIP', total: 41200 },
              ]
            : [],
        },
      }),
    )
    await preview(page)
    await page.getByTestId('competition').click()
    await page.getByTestId('high-scores').click()
    await expect(page.getByTestId('score-row')).toHaveCount(0)
    await page.getByTestId('board-m10').click()
    await expect(page.getByTestId('score-row')).toHaveCount(3)
    await expect(page.getByTestId('score-row').first()).toContainText('440.10')
    await expect(page.getByTestId('score-rank')).toHaveText(['1', '1', '3'])
    await expect(page.getByTestId('initials')).toHaveCount(0)
    await page.getByTestId('board-w3').click()
    await expect(page.getByTestId('score-row')).toHaveCount(0)
    await page.getByTestId('back-to-event').click()
    await expect(page.getByTestId('start-event')).toBeDisabled()
  })

  test('A completed final is private until the player posts initials, and a network failure can be retried', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'chromium', 'Single-clock acceptance case')
    test.setTimeout(45000)
    const { demonstration } = await import('../../src/game/replay.js')
    const { verifyFinal } = await import('../../src/game/highScores.js')
    const posts = []
    await page.route('**/api/game/high-scores/*', (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { scores: [] } })
      posts.push(route.request().postDataJSON())
      if (posts.length === 1) return route.abort()
      return route.fulfill({ json: { posted: true, scores: [{ initials: 'SKY', total: 41370 }] } })
    })
    await page.clock.install()
    await preview(page)
    await page.getByTestId('competition').click()
    await page.getByTestId('use-list').click()
    await page.getByTestId('start-event').click()
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
    for (const code of ['405B', '205B', '305B', '107B', '5152B']) {
      await skipToPlayer(page)
      await expect(page.getByTestId('post-final')).toHaveCount(0)
      await compete(page, demonstration(3, code).log.inputs)
      await page.getByTestId('to-standings').click()
    }
    await skipToPlayer(page)
    await expect(page.getByTestId('outcome')).toBeVisible()
    await page.getByTestId('post-final').click()
    const input = page.getByTestId('initials')
    await input.fill('a?')
    await expect(page.getByTestId('post-score')).toBeDisabled()
    await input.fill('sky')
    expect(posts.length).toBe(0)
    await page.getByTestId('post-score').click()
    await expect(page.getByRole('alert')).toBeVisible()
    await page.getByTestId('post-score').click()
    await expect(page.getByTestId('score-row')).toContainText('SKY')
    await expect(page.getByTestId('score-row')).toContainText('413.70')
    expect(posts.length).toBe(2)
    expect(posts[1].initials).toBe('SKY')
    expect(posts[1].dives.map((d) => d.code)).toEqual(['405B', '205B', '305B', '107B', '5152B'])
    expect(posts[1].field).toBeUndefined()
    expect(verifyFinal('w3', posts[1])).toBe(41370)
    await page.getByTestId('back-to-event').click()
    await expect(page.getByTestId('post-final')).toHaveCount(0)
  })

  test('A nickname can be posted, reported, and deleted without a member profile', async ({
    page,
  }) => {
    const { createCompetition, currentTurn, record, finishPlayer } =
      await import('../../src/game/competition.js')
    const { demonstration } = await import('../../src/game/replay.js')
    const m = createCompetition('w3', 'final', {}, 11)
    for (let t; (t = currentTurn(m));) {
      if (t.id) record(m, t.key, 6200)
      else finishPlayer(m, t.key, demonstration(3, t.code))
    }
    const posts = []
    const nickname = 'PikeMaster_2026'
    const row = { id: 'one', nickname, total: 41370 }
    const requests = []
    await page.route('**/api/game/high-scores/**', (route) => {
      const request = route.request()
      const { pathname, search } = new URL(request.url())
      const method = request.method()
      requests.push(method + ' ' + pathname + search)
      if (method === 'GET') return route.fulfill({ json: { scores: posts.length ? [row] : [] } })
      const data = request.postDataJSON()
      if (pathname.endsWith('/report')) {
        expect(data).toEqual({})
        return route.fulfill({ status: 204 })
      }
      if (pathname.endsWith('/mine') || method === 'DELETE') {
        expect(data).toEqual({ removalKey: posts[0].removalKey })
        if (method === 'DELETE') return route.fulfill({ status: 204 })
        return route.fulfill({ json: { scores: [row] } })
      }
      posts.push(data)
      return route.fulfill({ json: { posted: true, scores: [row] } })
    })
    await page.setViewportSize({ width: 320, height: 660 })
    await page.addInitScript((match) => {
      localStorage.setItem('divinghq.game.competition', JSON.stringify(match))
    }, m)
    await preview(page)
    await page.getByTestId('competition').click()
    await page.getByTestId('post-final').click()
    await expect(page.getByTestId('initials')).toBeVisible()
    await expect(page.getByText(/Full name/)).toHaveCount(0)
    await page.getByTestId('nickname-mode').click()
    const input = page.getByTestId('nickname')
    await expect(input).toHaveValue('')
    await expect(input).toHaveAttribute('maxlength', '16')
    await expect(page.getByText(/Never use your real name/)).toBeVisible()
    for (const value of ['Real Name', 'not@a.name', 'sh1t']) {
      await input.fill(value)
      await expect(page.getByTestId('post-score')).toBeDisabled()
    }
    await input.fill(nickname)
    expect(posts).toHaveLength(0)
    await page.getByTestId('post-score').click()
    const result = page.getByTestId('score-row')
    await expect(result).toContainText(nickname)
    expect(posts[0].nickname).toBe(nickname)
    expect(posts[0].removalKey).toMatch(/^[a-f0-9]{64}$/)
    expect(posts[0]).not.toHaveProperty('initials')
    expect(posts[0]).not.toHaveProperty('fullName')
    expect(await page.locator('.arcade').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    for (const period of ['monthly', 'weekly']) {
      await page.getByTestId('period-' + period).click()
      await expect(result).toContainText(nickname)
      expect(requests).toContain('GET /api/game/high-scores/w3?period=' + period)
    }
    await page.getByTestId('report-score').click()
    await page.getByTestId('confirm-score-action').click()
    await expect(page.getByText('Report received.')).toBeVisible()
    expect(requests).toContain('POST /api/game/high-scores/w3/one/report')
    await page.getByTestId('my-scores').click()
    await page.getByTestId('remove-score').click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    expect(requests.some(r => r.startsWith('DELETE'))).toBe(false)
    await page.getByTestId('remove-score').click()
    await page.getByTestId('confirm-score-action').click()
    await expect(result).toHaveCount(0)
    expect(requests).toContain('DELETE /api/game/high-scores/w3/one')
  })
})

test.describe('Arcade', () => {
  test.use({ serviceWorkers: 'block' })
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/features', (r) => r.fulfill({ json: { diving_game: true } }))
  })

  test('The arcade links directly to the DivingHQ app on a small phone', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto('/game')
    const link = page.getByRole('link', { name: /Open DivingHQ app/i })
    await expect(link).toBeInViewport({ ratio: 1 })
    await expect(link).toHaveAttribute('href', '/')
    await link.click()
    await expect(page.getByTestId('hero-start-club')).toBeVisible()
  })

  test('The title opens live boards and a valid list starts from the last preview', async ({ page }) => {
    await page.route('**/api/game/high-scores/**', (route) =>
      route.fulfill({ json: { scores: [{ id: 'one', initials: 'ACE', total: 39225 }] } }),
    )
    await page.goto('/game')
    await expect(page.locator('.hud')).toContainText('392.25')
    await expect(page.locator('canvas')).toHaveCount(0)
    await page.getByTestId('leaderboard').click()
    await expect(page.getByTestId('score-row')).toContainText('ACE')
    await page.getByTestId('period-weekly').click()
    await page.getByTestId('board-m10').click()
    await page.getByRole('button', { name: 'Begin' }).click()
    await page.getByTestId('choose-m10').click()
    await expect(page.locator('select')).toHaveCount(6)
    const start = page.getByTestId('start-game')
    await expect(start).toBeDisabled()
    await page.getByTestId('quick-pick').click()
    await page.locator('select').first().selectOption('407C')
    await expect(start).toBeDisabled()
    await page.locator('select').first().selectOption('305C')
    await page.getByTestId('preview-list').click()
    for (let i = 1; i < 6; i++) await page.getByTestId('preview-next').click()
    await expect(page.getByTestId('preview-next')).toHaveCount(0)
    await start.click()
    await expect(page.locator('.identity')).toContainText('305C')
    await expect(page.getByTestId('drive')).toBeEnabled()
    await reloadApp(page)
    await page.getByTestId('arcade-resume').click()
    await expect(page.locator('.identity')).toContainText('305C')
  })

  test('A full arcade final posts a verifiable replay only with consent', async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'Single-clock acceptance case')
    test.setTimeout(60000)
    const { demonstration } = await import('../../src/game/replay.js')
    const { verifyFinal } = await import('../../src/game/highScores.js')
    const posts = []
    await page.route('**/api/game/high-scores/**', (route) => {
      if (route.request().method() === 'POST') posts.push(route.request().postDataJSON())
      return route.fulfill({
        json: { posted: true, scores: [{ id: 'first', nickname: 'SpringStar', total: 45000 }] },
      })
    })
    await page.clock.install()
    await page.goto('/game')
    await page.getByTestId('begin').click()
    await page.getByTestId('choose-w3').click()
    await page.getByTestId('quick-pick').click()
    await page.getByTestId('start-game').click()
    await expect(page.getByTestId('drive')).toBeEnabled()
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 500))
    for (const code of ['405B', '205B', '305B', '107B', '5152B']) {
      await expect(page.locator('.identity')).toContainText(code)
      await playInputs(page, demonstration(3, code).log.inputs)
      await page.getByTestId('next-round').click()
    }
    await page.clock.resume()
    await expect(page.getByTestId('final-total')).toHaveText('413.70')
    await expect(page.getByTestId('score-row')).toHaveCount(1)
    await expect(page.getByTestId('score-row')).toContainText('SpringStar')
    await expect(page.locator('.standing')).toHaveCount(0)
    const final = await page.evaluate(() => JSON.parse(localStorage.getItem('divinghq.game.arcade')))
    expect(final.field).toHaveLength(1)
    expect(final.scores).toHaveLength(5)
    await page.getByTestId('initials').fill('ABC')
    expect(posts).toHaveLength(0)
    await page.getByTestId('post-score').click()
    await expect(page.getByTestId('post-score')).toHaveCount(0)
    expect(posts).toHaveLength(1)
    expect(verifyFinal('w3', posts[0])).toBe(41370)
    await page.getByTestId('back-to-event').click()
    await page.getByTestId('leaderboard').click()
    await expect(page.getByTestId('score-row')).toHaveCount(1)
    await expect(page.getByTestId('score-row')).toContainText('SpringStar')
  })
})
