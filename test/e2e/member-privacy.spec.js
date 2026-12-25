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
