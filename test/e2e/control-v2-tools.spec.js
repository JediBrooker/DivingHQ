// Meet-day tools (#9) on the V2 board: per-card referee actions, score
// correction from the focused History column, and announce from the
// Standings column. Flag-on only (V2 surface)
const { test, expect } = require("@playwright/test");
const setup = require("./_setup");
const { roomWatcher, emitAck } = require("./_meetday");

test.describe.configure({ mode: "serial" });

async function signIn(page, username) {
  await page.goto("/login");
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(setup.TEST_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/dashboard$/, { timeout: 10_000 });
}

async function liveEvent(request, { orgId, adminToken, name }) {
  const event = await setup.createEvent(request, {
    adminToken, name, total_rounds: 2, number_of_judges: 5, height: "3m",
  });
  const diveId = await setup.pickDiveId({ height: 3.0, dive_code: "101", position: "B" });
  const divers = [];
  for (const dn of ["AAA Diver", "ZZZ Diver"]) {
    const d = await setup.insertUser({ orgId, role: "diver", fullName: dn });
    await setup.insertDiveList({ eventId: event.id, competitorId: d.userId, dives: [{ round_number: 1, dive_id: diveId }] });
    divers.push(d);
  }
  const judges = [];
  for (let i = 1; i <= 5; i++) {
    const j = await setup.insertUser({ orgId, role: "judge", fullName: `${name} J${i}` });
    const login = await setup.loginAs(request, j.username);
    judges.push({ ...j, token: login.token });
  }
  await setup.assignJudges(request, { adminToken, eventId: event.id, judgeIds: judges.map((j) => j.userId) });
  await setup.setEventStatus(request, { adminToken, eventId: event.id, status: "Live" });
  return { event, diveId, divers, judges };
}

test("per-card referee actions render and fire without error", async ({ request, page }) => {
  test.setTimeout(120_000);
  const { orgId, username, adminToken } = await setup.createOrgAndAdmin(request, { countryCode: "AUS", orgName: "Tools Ref" });
  await setup.insertClub({ orgId, name: "TR Club", shortCode: "TRC" });
  await liveEvent(request, { orgId, adminToken, name: "Ref Event" });

  const errors = setup.collectApiErrors(page);
  await signIn(page, username);
  await page.goto("/control");
  await page.waitForLoadState("networkidle");
  await setup.selectControlEvent(page, "Ref Event");

  // The three referee calls render on the live card
  await expect(page.locator(".cv2-ref-btn")).toHaveCount(3);
  // Firing one emits to the server without throwing on the client
  await page.locator(".cv2-ref-failed").click();
  await page.waitForTimeout(500);
  await expect(page.locator(".cv2-ref-btn")).toHaveCount(3);
  expect(errors).toEqual([]);
});

test("score correction opens from a completed History dive and saves", async ({ request, page, baseURL }) => {
  test.setTimeout(120_000);
  const { orgId, username, adminToken } = await setup.createOrgAndAdmin(request, { countryCode: "AUS", orgName: "Tools Correct" });
  await setup.insertClub({ orgId, name: "TC Club", shortCode: "TCC" });
  const { event, diveId, divers, judges } = await liveEvent(request, { orgId, adminToken, name: "Correct Event" });

  await signIn(page, username);
  await page.goto("/control");
  await page.waitForLoadState("networkidle");
  await setup.selectControlEvent(page, "Correct Event");

  // Complete AAA's dive, it lands in the History column as a clickable card
  await setup.submitPanelScores({
    baseURL, judges, eventId: event.id, competitorId: divers[0].userId, roundNumber: 1, diveId,
  });
  const histCard = page.locator(".cv2-hcard.is-clickable", { hasText: "AAA Diver" });
  await expect(histCard).toBeVisible({ timeout: 8_000 });

  // Open the amend modal, change J1's score, save, modal should close
  await histCard.click();
  await expect(page.getByText("Amend Score")).toBeVisible();
  await page.locator(".lb-body .input[type=number]").fill("6.0");
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(page.getByText("Amend Score")).toHaveCount(0, { timeout: 6_000 });
});

test("announce prompts spectators to refresh the focused pool and toasts", async ({ request, page, baseURL }) => {
  test.setTimeout(120_000);
  const { orgId, username, adminToken } = await setup.createOrgAndAdmin(request, { countryCode: "AUS", orgName: "Tools Announce" });
  await setup.insertClub({ orgId, name: "TA Club", shortCode: "TAC" });
  const { event, diveId, divers, judges } = await liveEvent(request, { orgId, adminToken, name: "Announce Event" });
  // Listen in on the room. The toast alone passed for months while the
  // server refused every announce for want of an event_id.
  const spectator = await setup.openSocket(baseURL, "spectator");
  const announced = [];
  spectator.on("final_score_announced", (d) => { if (d.event_id === event.id) announced.push(d); });
  spectator.emit("subscribe_event", { event_id: event.id });

  await signIn(page, username);
  await page.goto("/control");
  await page.waitForLoadState("networkidle");
  await setup.selectControlEvent(page, "Announce Event");

  // A scored dive populates standings, so Announce enables
  await setup.submitPanelScores({
    baseURL, judges, eventId: event.id, competitorId: divers[0].userId, roundNumber: 1, diveId,
  });
  const announce = page.locator(".cv2-announce");
  await expect(announce).toBeEnabled({ timeout: 8_000 });
  await announce.click();
  await expect(page.locator(".notify-bar")).toContainText(/Announced/i, { timeout: 6_000 });
  await expect.poll(() => announced.length, { timeout: 6_000 }).toBeGreaterThan(0);
  // The control room's private standings never go to the public room.
  expect(announced[0]).toEqual({ event_id: event.id });
  const board = await request.get('/api/scoreboard/' + event.id);
  expect((await board.json()).standings.length).toBeGreaterThan(0);
  spectator.disconnect();
});

// History and Standings used to refresh straight after the correction
// dialog closed, while the PUT was still sitting in the outbox, so they
// usually re-read the old scores. A referee Failed from another operator
// didn't refresh them at all, and Announce then pushed the stale totals.
test("History follows a score correction and a referee Failed", async ({ request, page, baseURL }) => {
  test.setTimeout(120_000);
  const { orgId, username, adminToken } = await setup.createOrgAndAdmin(request, { countryCode: "AUS", orgName: "Tools Stale" });
  const { event, diveId, divers, judges } = await liveEvent(request, { orgId, adminToken, name: "Stale Event" });
  const room = await roomWatcher(baseURL, event.id);

  await signIn(page, username);
  await page.goto(`/control?event=${event.id}`);
  await page.getByRole("button", { name: "Take control", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Release control", exact: true }).first()).toBeVisible();
  await expect(page.locator(".cv2-live-diver")).toContainText("AAA Diver", { timeout: 10_000 });
  await expect.poll(() => room.seen.state.length, { timeout: 8_000 }).toBeGreaterThan(0);

  await setup.submitPanelScores({
    baseURL, judges, eventId: event.id, competitorId: divers[0].userId, roundNumber: 1, diveId,
    scores: [7.0, 7.0, 7.0, 7.0, 7.0],
  });
  const histCard = page.locator(".cv2-hcard.is-clickable", { hasText: "AAA Diver" });
  await expect(histCard.locator(".cv2-hcard-total")).toHaveText("31.50", { timeout: 8_000 });

  await histCard.click();
  await page.locator(".lb-body .input[type=number]").fill("2.0");
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(histCard.locator(".j-score").first()).toHaveText("2.0", { timeout: 8_000 });

  expect(await emitAck(baseURL, adminToken, "referee_failed_dive", {
    event_id: event.id, competitor_id: divers[0].userId, round_number: 1,
  })).toMatchObject({ ok: true });
  await expect(histCard.locator(".cv2-hcard-total")).toHaveText("0.00", { timeout: 8_000 });
  await expect(page.locator(".cv2-srow-total").first()).toHaveText("0.00");
  room.close();
});
