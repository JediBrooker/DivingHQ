const { test, expect } = require("@playwright/test");
const setup = require("./_setup");

async function signIn(page, username) {
  await page.goto("/login?next=/profile");
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(setup.TEST_PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
}

test("a diver can hide results and follow a privacy request from their profile", async ({ page, request }) => {
  const org = await setup.createOrgAndAdmin(request);
  try {
    const diver = await setup.insertUser({ orgId: org.orgId, role: "diver", fullName: "Privacy Fixture" });
    await signIn(page, diver.username);
    const privacy = page.getByTestId("result-privacy");
    await privacy.locator("summary").click();
    await privacy.getByRole("button", { name: "Hide my name now" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
    await expect(privacy.getByText(/Your name is hidden/)).toBeVisible();
    await privacy.getByRole("button", { name: "Request deletion" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
    await expect(privacy.getByRole("button", { name: "Request deletion" })).toBeDisabled();
    await expect(privacy.getByText("Request deletion · Pending")).toBeVisible();
  } finally {
    await setup.deleteOrg(org.orgId);
  }
});

test("enrolment and recovery on next sign-in", async ({ page, request }) => {
  test.skip(
    process.env.TOTP_REQUIRED_FOR_ADMINS !== "true",
    "Requires a server with privileged enrolment enabled",
  );
  const org = await setup.createOrgAndAdmin(request);
  try {
    await signIn(page, org.username);
    const modal = page.locator(".tfa-modal");
    await expect(modal).toContainText("Two-factor authentication is required");
    const response = page.waitForResponse((r) => r.url().endsWith("/api/auth/2fa/setup"));
    await modal.getByRole("button", { name: "Enable 2FA" }).click();
    const { base32, recovery_codes } = await (await response).json();
    await modal
      .locator('input[autocomplete="one-time-code"]')
      .fill(require("speakeasy").totp({ secret: base32, encoding: "base32" }));
    await modal.getByRole("button", { name: "Confirm + Enable" }).click();
    await expect(page).toHaveURL(/\/login$/, { timeout: 10000 });
    await signIn(page, org.username);
    await page.locator('input[autocomplete="one-time-code"]').fill(recovery_codes[0]);
    await page.getByRole("button", { name: /verify code/i }).click();
    await expect(page.getByTestId("result-privacy")).toBeVisible();
  } finally {
    await setup.deleteOrg(org.orgId);
  }
});

test("a parent's history switch keeps live names and clubs and updates an open recap", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  const { orgId, adminToken, countryCode } = await setup.createOrgAndAdmin(request);
  const spectator = await browser.newPage();
  try {
    const name = "Junior History Fixture";
    const parent = await setup.insertUser({ orgId, role: "diver", fullName: "Parent Fixture" });
    const { event, diveId, divers, judges } = await require("./_meetday").liveEvent(request, {
      orgId, adminToken, name: "History Test", diverNames: [name],
    });
    const diver = divers[0].userId;
    const club = await setup.insertClub({ orgId, name: "Harbour Diving Club", shortCode: "HDC" });
    await setup.pool.query(
      "UPDATE competitor_dive_lists SET rep_club_id=$1 WHERE event_id=$2 AND competitor_id=$3",
      [club.clubId, event.id, diver],
    );
    await setup.pool.query("UPDATE users SET date_of_birth=current_date-interval '14 years' WHERE id=$1", [diver]);
    await setup.pool.query(
      "INSERT INTO guardians(guardian_user_id,dependent_user_id,org_id,status) VALUES($1,$2,$3,'approved')",
      [parent.userId, diver, orgId],
    );
    for (const judge of judges)
      await setup.insertScore({ eventId: event.id, competitorId: diver, judgeId: judge.userId, diveId, roundNumber: 1, score: 7 });

    await signIn(page, parent.username);
    const profile = page.getByTestId("result-privacy");
    await profile.locator("summary").click();
    const toggle = profile.getByRole("region", { name }).getByRole("switch", { name: "Hide name in past results" });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await page.reload();
    await profile.locator("summary").click();
    await expect(toggle).toBeChecked();

    await spectator.goto("/scoreboard/" + event.id);
    await expect(spectator.locator(".sb-col-standings")).toContainText(name);
    await expect(spectator.locator(".sb-col-standings .standing-club")).toHaveText(club.name);
    await expect(spectator.getByRole("link", { name })).toHaveCount(0);
    await spectator.waitForLoadState("networkidle");
    await setup.setEventStatus(request, { adminToken, eventId: event.id, status: "Completed" });
    const recap = spectator.locator(".sb-completed");
    await expect(recap).toContainText(/Diver [A-F0-9]{6}/);
    await expect(recap).not.toContainText(name);
    await expect(recap).not.toContainText(club.name);
    const medals = recap.locator(".medal-row");
    await expect(medals.locator(".medal-country")).toHaveText([countryCode]);
    await expect(medals.locator(".medal-cell")).toHaveText(["1", "0", "0"]);
    const csv = await request.get("/api/events/" + event.id + "/results.csv");
    expect(csv.ok()).toBe(true);
    expect(await csv.text()).not.toContain(name);
    expect(await csv.text()).toMatch(/Diver [A-F0-9]{6}/);
    await toggle.click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
    await expect(toggle).not.toBeChecked();
    await expect(recap).toContainText(name);
    await expect(recap).toContainText(club.name);
    await expect(recap.getByRole("link", { name })).toHaveCount(0);
    await expect(medals.locator(".medal-country")).toHaveText([countryCode]);
    await expect(medals.locator(".medal-cell")).toHaveText(["1", "0", "0"]);
  } finally {
    await spectator.close();
    await setup.deleteOrg(orgId);
  }
});
