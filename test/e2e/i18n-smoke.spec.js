// Locale smoke coverage.
//
// The goal isn't translation quality, it's to catch broken
// dictionaries, raw key leakage, blank pages, and RTL boot issues
// across representative public + authenticated routes.

const { test, expect } = require("@playwright/test");
const setup = require("./_setup");

const RAW_KEY_RE = /\b(?:auth|common|dashboard|manager|home|coach|scoreboard|nav)\.[a-z0-9_.-]+\b/i;

async function assertHealthyPage(page, label) {
  await expect(page.locator("body"), label).toBeVisible();
  // Poll rather than sample once: right after goto() the route's lazy
  // chunk and /api/auth/me may still be in flight, and a single read can
  // land on the blank frame before the view mounts. A page that never
  // renders still fails, just after the timeout instead of instantly.
  await expect
    .poll(async () => (await page.locator("body").innerText()).trim().length,
      { message: `${label} rendered text`, timeout: 10_000 })
    .toBeGreaterThan(40);
  const text = (await page.locator("body").innerText()).trim();
  expect(text, `${label} raw i18n key`).not.toMatch(RAW_KEY_RE);
}

for (const locale of ["es", "de", "ar"]) {
  test(`locale smoke: ${locale}`, async ({ request, page }) => {
    test.setTimeout(60_000);

    const { orgId, username } = await setup.createOrgAndAdmin(request, {
      countryCode: locale === "de" ? "DEU" : locale === "es" ? "ESP" : "UAE",
      orgName: `Locale ${locale.toUpperCase()} Federation`,
    });
    try {
      const adminLogin = await setup.loginAs(request, username);
      await setup.insertClub({
        orgId,
        name: `Locale ${locale.toUpperCase()} Diving Club`,
        shortCode: locale.toUpperCase(),
      });
      await setup.createEvent(request, {
        adminToken: adminLogin.token,
        name: `Locale ${locale.toUpperCase()} Event`,
        total_rounds: 2,
        number_of_judges: 5,
        height: "3m",
      });

      const apiErrors = setup.collectApiErrors(page);
      await page.addInitScript((code) => {
        localStorage.setItem("locale", code);
        localStorage.setItem("setup.wizardCompleted.v1", "1");
        localStorage.setItem("setup.wizardDismissed.v1", "1");
      }, locale);

      await page.goto("/");
      await assertHealthyPage(page, `${locale} home`);

      const copy = require('../../translations/ui/' + locale + '.json')
      await expect(page.locator('#demo-meet .cv2-live-round').first()).toContainText(copy.Round)
      await expect(page.locator('#demo-meet .cv2-tiles').first()).toHaveAttribute('aria-label', copy['Judge scores'])
      await page.goto("/login");
      await assertHealthyPage(page, `${locale} login`);
      await expect(page.locator('input[autocomplete="username"]')).toBeVisible();
      await expect(page.locator('input[autocomplete="current-password"]')).toBeVisible();
      await expect(page.locator('button[type="submit"]')).toBeVisible();

      await page.locator('input[autocomplete="username"]').fill(username);
      await page.locator('input[autocomplete="current-password"]').fill(setup.TEST_PASSWORD);
      await page.locator('button[type="submit"]').click();
      await page.waitForURL(/\/dashboard$/, { timeout: 10_000 });
      await assertHealthyPage(page, `${locale} dashboard`);

      await page.goto("/manager");
      await assertHealthyPage(page, `${locale} manager`);
      const newEvent = page.getByTestId('manager-create-event')
      await expect(newEvent).toHaveText(copy['+ New event'])
      await expect(newEvent).not.toHaveText('+ New event')
      await newEvent.click()
      await expect(page.locator('.wizard-steps')).toContainText(copy['Schedule & rules'])

      const dir = await page.evaluate(() => document.documentElement.getAttribute("dir"));
      expect(dir).toBe(locale === "ar" ? "rtl" : "ltr");
      expect(apiErrors).toEqual([]);
    } finally {
      await setup.deleteOrg(orgId);
    }
  });
}
