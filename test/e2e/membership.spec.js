// Real sessions exercise the separate destination decisions and refresh
// the displayed affiliation from /auth/me between each change.
const { test, expect } = require("@playwright/test");
const setup = require("./_setup");
const { INDEPENDENT_ORG_ID } = require("../../lib/admin-org");

async function signIn(page, username) {
  const response = await page.request.post("/api/auth/login", {
    data: { username, password: setup.TEST_PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(200);
  await page.goto("/profile");
  await expect(page.getByTestId("membership")).toBeVisible();
}

test("a transfer keeps the old club until acceptance and leaves the new club to decide", async ({ page, request }) => {
  test.setTimeout(60_000);
  await setup.bypassRoleTour(page);
  const home = await setup.createOrgAndAdmin(request);
  const next = await setup.createOrgAndAdmin(request);
  const panel = page.getByTestId("membership");
  const inbox = page.locator('[data-test-id="join-requests"]');
  try {
    const old = await setup.insertClub({ orgId: home.orgId, name: "Old Club" });
    const club = await setup.insertClub({ orgId: next.orgId, name: "New Club" });
    const diver = await setup.insertUser({ orgId: home.orgId, role: "diver", clubId: old.clubId });
    const reviewer = await setup.insertUser({ orgId: next.orgId, role: "spectator" });
    await setup.pool.query("INSERT INTO club_admins (club_id, user_id, org_id) VALUES ($1,$2,$3)",
      [club.clubId, reviewer.userId, next.orgId]);
    for (const [username, label] of [[next.username, /incoming transfers/], [reviewer.username, /new club members/]]) {
      await signIn(page, username);
      await panel.getByText("Membership settings", { exact: true }).click();
      await panel.getByRole("checkbox", { name: label }).uncheck();
      const saved = page.waitForResponse(r => r.url().endsWith("/api/membership/settings") && r.request().method() === "PUT");
      await panel.getByRole("button", { name: "Save settings" }).click();
      expect((await saved).ok()).toBeTruthy();
    }
    await signIn(page, diver.username);
    await panel.getByRole("button", { name: /Change club/ }).click();
    await panel.getByLabel("Destination federation").selectOption(next.orgId);
    await panel.getByLabel("Destination club").selectOption(club.clubId);
    const submit = panel.getByRole("button", { name: "Submit request" });
    await expect(submit).toBeDisabled();
    await panel.getByRole("checkbox", { name: /I consent/ }).check();
    await submit.click();
    await expect(panel.getByText("Cancel request")).toBeVisible();
    await expect(panel).toContainText("Old Club");

    await signIn(page, next.username);
    await expect(inbox).toContainText(diver.username);
    await inbox.getByRole("button", { name: "Approve" }).click();
    await expect(inbox).toHaveCount(0);
    await signIn(page, diver.username);
    await expect(panel).toContainText("No club set");
    await expect(panel).toContainText("Waiting for the new club");
    await signIn(page, reviewer.username);
    await page.goto("/club");
    await expect(inbox).toContainText(diver.username);
    await inbox.getByRole("button", { name: "Approve" }).click();
    await expect(inbox).toHaveCount(0);
    await signIn(page, diver.username);
    await expect(panel.locator('[data-test-id="my-club-current"]')).toHaveText("New Club");
  } finally {
    await setup.deleteOrg(next.orgId);
    await setup.deleteOrg(home.orgId);
  }
});

test("an independent diver saves a personal list and can apply to a federation without a club", async ({ page, request }) => {
  await setup.bypassRoleTour(page);
  const next = await setup.createOrgAndAdmin(request);
  const diver = await setup.insertUser({ orgId: INDEPENDENT_ORG_ID, role: "diver" });
  const panel = page.getByTestId("membership");
  try {
    await setup.pool.query("UPDATE organisations SET auto_approve_registrations = false WHERE id = $1", [next.orgId]);
    await signIn(page, diver.username);
    await panel.getByRole("link", { name: "Prepare a personal dive list" }).click();
    await expect(page.getByRole("heading", { name: "Personal dive list" })).toBeVisible();
    await page.locator(".dive-row").first().click();
    await page.locator(".result-item").first().click();
    await page.getByRole("button", { name: "Save current as template" }).click();
    await page.locator(".template-save-form input").fill("My practice list");
    await page.locator(".template-save-form button").click();
    await expect(page.locator(".template-name")).toHaveText("My practice list");
    await page.reload();
    await expect(page.locator(".template-name")).toHaveText("My practice list");
    await panel.getByRole("button", { name: "Join a federation" }).click();
    await panel.getByLabel("Destination federation").selectOption(next.orgId);
    await panel.getByRole("button", { name: "Submit request" }).click();
    await panel.getByRole("button", { name: "Cancel request" }).click();
    await expect(panel.getByRole("button", { name: "Join a federation" })).toBeVisible();
  } finally {
    await setup.pool.query("DELETE FROM users WHERE id=$1", [diver.userId]);
    await setup.deleteOrg(next.orgId);
  }
});

test("reporting a club and claiming it need two separate decisions", async ({ page, request }) => {
  await setup.bypassRoleTour(page);
  const home = await setup.createOrgAndAdmin(request);
  const box = page.getByTestId("directory");
  try {
    const diver = await setup.insertUser({ orgId: home.orgId, role: "diver" });
    await signIn(page, diver.username);
    await box.locator("summary").click();
    await box.getByRole("button", { name: "Missing club" }).click();
    await box.getByLabel("Club name").fill("High Water");
    const submit = box.getByRole("button", { name: "Submit request" });
    await expect(submit).toBeDisabled();
    await box.getByRole("checkbox").check();
    await submit.click();
    await expect(box).toContainText("Pending");
    await signIn(page, home.username);
    await expect(box).toContainText("High Water");
    const approve = box.getByRole("button", { name: "Approve" });
    await approve.click();
    await expect(box).not.toContainText("High Water");
    await signIn(page, diver.username);
    await box.getByRole("button", { name: /Claim this club/ }).click();
    await box.getByLabel(/Explain your role/).fill("Club secretary");
    await submit.click();
    await expect(box).toContainText("Pending");
    await signIn(page, home.username);
    await expect(box).toContainText("Club secretary");
    await approve.click();
    await box.getByRole("button", { name: "Revoke" }).click();
    await expect(box).not.toContainText("Club secretary");
    await signIn(page, diver.username);
    await expect(box).toContainText("Revoked");
  } finally {
    await setup.deleteOrg(home.orgId);
  }
});

test("a suggested spelling match waits for the diver to confirm the existing club", async ({ page, request }) => {
  const home = await setup.createOrgAndAdmin(request);
  const box = page.getByTestId("directory");
  const panel = page.getByTestId("membership");
  try {
    await setup.bypassRoleTour(page);
    const diver = await setup.insertUser({ orgId: home.orgId, role: "diver" });
    const club = await setup.insertClub({ orgId: home.orgId, name: "Springboard Divers" });
    await signIn(page, diver.username);
    await box.locator("summary").click();
    await box.getByRole("button", { name: "Missing club" }).click();
    await box.getByLabel("Club name").fill("Spring Board Divers");
    await box.getByRole("checkbox").check();
    await box.getByRole("button", { name: "Submit request" }).click();
    await expect(box).toContainText("Pending");
    await signIn(page, home.username);
    await box.getByRole("button", { name: /Destination club/ }).click();
    await box.getByLabel("Destination club").selectOption(club.clubId);
    await box.getByRole("button", { name: "Approve" }).click();
    await expect(box).not.toContainText("Spring Board Divers");
    await signIn(page, diver.username);
    const current = panel.locator('[data-test-id="my-club-current"]');
    await expect(current).toHaveText("No club set");
    await panel.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(current).toHaveText("Springboard Divers");
  } finally {
    await setup.deleteOrg(home.orgId);
  }
});
