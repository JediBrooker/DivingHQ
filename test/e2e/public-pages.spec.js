// The public, signed-out surface a new club sees first: the legal pages, the
// consent line on both sign-up forms, and the support contact in the
// footers. No fixtures, nothing to clean up, so it's safe to run alongside
// anything.

const { test, expect } = require("@playwright/test");

test.describe("legal pages", () => {
  test("/privacy and /terms render the docs, with a footer between them", async ({ page }) => {
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { level: 1, name: "DivingHQ Privacy Policy" })).toBeVisible();
    // The claims clause is the part clubs most need to find.
    await expect(page.getByRole("heading", { name: /Clubs that join before their federation/ })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("[Legal entity name]");
    await expect(page.locator("body")).not.toContainText("your-domain.example");

    const footer = page.locator(".legal-footer");
    await expect(footer.getByRole("link", { name: "Contact" })).toHaveAttribute("href", "/support");
    await footer.getByRole("link", { name: "Terms of Service" }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(page.getByRole("heading", { level: 1, name: "DivingHQ Terms of Service" })).toBeVisible();

    // The in-text link back to the policy stays inside the SPA.
    await page.locator(".md-article a[href='/privacy']").first().click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole("heading", { level: 1, name: "DivingHQ Privacy Policy" })).toBeVisible();
  });

  test("readers can switch between translated terms and the authoritative English original", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("locale", "de"));
    await page.goto("/terms");
    const ui = require('../../translations/ui/de.json');
    const article = require('../../translations/articles/de.json');
    const heading = page.locator('.md-article h1');
    const switchLanguage = page.locator('.legal-lang-note button');
    await expect(page.locator('.legal-lang-note')).toContainText(ui['This translation is for convenience. The original English text applies.']);
    await expect(heading).toHaveText(article['DivingHQ Terms of Service']);
    await expect(heading).not.toHaveText('DivingHQ Terms of Service');
    await switchLanguage.click();
    await expect(heading).toHaveText('DivingHQ Terms of Service');
    await expect(page.locator('.md-article')).toHaveAttribute('lang', 'en');
    await switchLanguage.click();
    await expect(heading).toHaveText(article['DivingHQ Terms of Service']);
    await expect(page.locator(".legal-footer")).toContainText("Datenschutzerklärung");
  });

  for (const path of ["/register", "/register-org"]) {
    test(`${path} carries the consent line under the submit button`, async ({ page }) => {
      await page.goto(path);
      const consent = page.getByTestId("legal-consent");
      await expect(consent).toContainText("By creating an account you agree to the");
      // New tab, so reading the policy doesn't lose a half-filled form.
      await expect(consent.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
      await expect(consent.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("target", "_blank");
      await expect(consent.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    });
  }
});

test.describe("support contact", () => {
  test("store support and deletion links work without an account or the app", async ({ page }) => {
    await page.goto("/delete-account");
    await expect(page).toHaveURL(/\/delete-account$/);
    await expect(page.getByRole("heading", { level: 1, name: "Delete your DivingHQ account" })).toBeVisible();
    const requestLink = page.getByRole("link", { name: "Request account deletion by email" });
    await expect(requestLink).toHaveAttribute("href", "mailto:support@divinghq.app?subject=DivingHQ%20account%20deletion");
    await expect(requestLink).toBeInViewport();
    await expect(page.locator(".md-article")).toContainText("does not automatically delete");
    await expect(page.locator(".md-article")).toContainText("We remove your name from the account and hide it on results");
    await expect(page.locator(".md-article")).toContainText("For up to 30 days after deletion");
    await expect(page.locator(".md-article")).toContainText("same name, verified email, and organisation");
    await expect(page.locator(".md-article")).toContainText("five weeks");
    await expect(page.locator(".md-article")).toContainText("only administrator");
    await page.locator(".legal-footer").getByRole("link", { name: "Contact", exact: true }).click();
    await expect(page).toHaveURL(/\/support$/);
    await expect(page.getByRole("heading", { level: 1, name: "DivingHQ Support" })).toBeVisible();
    await expect(page.getByRole("link", { name: "email support@divinghq.app", exact: true })).toHaveAttribute("href", "mailto:support@divinghq.app");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "DivingHQ Support" })).toBeVisible();
  });

  test("the public config names the support inbox", async ({ request }) => {
    const res = await request.get("/api/public-config");
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ support_email: "support@divinghq.app" });
  });

  test("sign-in and home footers link to support and the legal pages", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByTestId("login-support")).toHaveAttribute("href", "mailto:support@divinghq.app");
    await expect(page.getByTestId("login-support")).toContainText("support@divinghq.app");
    await expect(page.locator(".legal-links").getByRole("link", { name: "Privacy Policy" })).toBeVisible();

    await page.goto("/");
    const footer = page.locator(".site-footer");
    await expect(footer.getByTestId("home-contact")).toHaveAttribute("href", "mailto:support@divinghq.app");
    await expect(footer.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    await expect(footer.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
  });
});

test.describe("home page", () => {
  test("leads with starting a club, federations get the quieter link", async ({ page }) => {
    await page.goto("/");
    const primary = page.locator(".hero-cta .btn-primary");
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText("Start your club");
    await expect(primary).toHaveAttribute("href", "/register");
    await expect(page.locator(".lede")).toContainText("No federation needed to start");
    await expect(page.getByTestId("hero-federation")).toHaveAttribute("href", "/register-org");
    await expect(page.getByTestId("for-clubs")).toContainText("Invite divers and judges");
    await expect(page.getByTestId("footer-federation")).toHaveText("For federations & state bodies");
  });

  test("public feature gallery follows How a meet runs and previews screenshots without signing in", async ({ page }) => {
    await page.goto("/");
    const gallery = page.locator(".how + #features");
    await expect(gallery.getByRole("heading", { name: "Explore DivingHQ" })).toBeVisible();
    const images = gallery.locator("img");
    const total = await images.count();
    expect(total).toBeGreaterThanOrEqual(24);
    await expect(gallery.getByRole("link", { name: "Features by role" })).toHaveAttribute("href", "/guide/features");
    await images.evaluateAll(all => Promise.all(all.map(img => {
      img.loading = "eager";
      return img.decode();
    })));
    await gallery.getByRole("button", { name: "Meet day", exact: true }).first().click();
    await expect(gallery.locator("img[src$='/control-room-simultaneous.png']")).toBeVisible();
    await expect(gallery.locator("img[src$='/coach.png']")).toHaveCount(0);
    const open = gallery.getByRole("button", { name: "Control Room", exact: true });
    await open.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Control Room" })).toBeVisible();
    await expect(dialog.locator("img")).toHaveAttribute("src", "/guide-screenshots/control-room-simultaneous.png");
    await page.keyboard.press("ArrowRight");
    await expect(dialog.locator("img")).not.toHaveAttribute("src", "/guide-screenshots/control-room-simultaneous.png");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
    await gallery.getByRole("button", { name: "All", exact: true }).click();
    await expect(images).toHaveCount(total);
    await expect(page).toHaveURL(/\/$/);
  });

  test("public feature gallery respects feature flags and fits a phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 690 });
    for (const enabled of [false, true]) {
      await page.route("**/api/features", route => route.fulfill({ json: { payments: enabled, classes: enabled, signups: true } }));
      if (enabled) await page.reload();
      else await page.goto("/#features");
      const gallery = page.locator("#features");
      await expect(gallery).toBeInViewport();
      for (const name of ["payments-admin-overview", "classes-manage"]) {
        await expect(gallery.locator(`img[src$="/${name}.png"]`)).toHaveCount(enabled ? 1 : 0);
      }
      expect(await gallery.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await gallery.getByRole("button", { name: "Records", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.locator("img")).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
  });

  test("demo meet Control Room uses live scoring, amendments and referee calls locally", async ({ page }) => {
    const writes = [];
    page.on("request", req => {
      if (req.method() !== "GET" && req.url().includes("/api/")) writes.push(req.url());
    });
    page.on("websocket", ws => ws.on("framesent", ({ payload }) => {
      if (/meet_hold|referee_|submit_score|set_active_diver|claim_event_control|announce_score/.test(String(payload))) writes.push("socket");
    }));
    await page.goto("/#demo-meet");
    const demo = page.locator("#demo-meet");
    const card = demo.locator(".cv2-pool");
    const board = demo.getByRole("table");
    await expect(card.locator(".cv2-primary")).toBeDisabled();
    await card.getByRole("button", { name: "Take control", exact: true }).click();
    await expect(card.locator(".cv2-shotclock")).toHaveText(/\d+s/);
    await card.getByText("Collect scores").click();
    await expect(card.locator(".cv2-blocker-partial")).toBeVisible();
    await card.locator(".cv2-pool-hold").click();
    await expect(card.locator(".cv2-pool-heldbar")).toBeVisible();
    await expect(card.locator(".cv2-primary")).toBeDisabled();
    await card.locator(".cv2-pool-hold").click();
    await expect(board).toContainText("54.00");
    await demo.locator(".demo-history button").first().click();
    const modal = page.getByRole("dialog");
    await modal.locator("select").selectOption({ index: 2 });
    await modal.locator('input[type="number"]').fill("6");
    await modal.locator('input[type="text"]').fill("Check with judge");
    await expect(modal.locator(".preview-points")).toContainText("51.60");
    await modal.getByText("Save correction").click();
    await expect(board).toContainText("51.60");
    await card.getByText("Cap 2.0").click();
    await expect(board).toContainText("14.40");
    await card.getByText("Re-dive").click();
    await expect(board).not.toContainText("14.40");
    await expect(card.locator(".cv2-tile.scored")).toHaveCount(0);
    await card.getByText("Failed", { exact: true }).click();
    await expect(board).toContainText("0.00");
    await card.locator(".cv2-primary").click();
    await card.getByText("Skip", { exact: true }).click();
    await modal.getByText("Confirm").click();
    await expect(card).toContainText("Ava Chen");
    await card.getByText("Collect scores").click();
    await card.locator(".cv2-primary.is-finalise").click();
    await modal.getByText("Confirm").click();
    await expect(demo.getByRole("heading", { name: /Final standings/ })).toBeVisible();
    await expect(board.locator("tbody tr").first()).toContainText("57.40");
    await demo.getByText("Undo finalisation").click();
    await expect(card.locator(".cv2-primary.is-finalise")).toBeVisible();
    await demo.getByText("Replay meet").click();
    await expect(board).not.toContainText("57.40");
    expect(writes).toEqual([]);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes("auto_advance")))).toEqual([]);
  });

  test("demo meet starts a second event and keeps holds, rounds and totals separate", async ({ page }) => {
    await page.goto("/#demo-meet");
    const demo = page.locator("#demo-meet");
    const first = demo.locator('[data-event-id="demo-3"]');
    const second = demo.locator('[data-event-id="demo-1"]');
    await first.getByRole("button", { name: "Take control", exact: true }).click();
    await first.locator(".cv2-pool-hold").click();
    await demo.getByRole("button", { name: /1 m.*Set up/ }).click();
    await expect(demo.getByRole("button", { name: "Start event", exact: true })).toBeDisabled();
    for (const name of ["Check in divers", "Draw start order", "Referee sign-off", "Start event"]) {
      await demo.getByRole("button", { name, exact: true }).click();
    }
    await second.getByRole("button", { name: "Take control", exact: true }).click();
    await expect(first.locator(".cv2-pool-heldbar")).toBeVisible();
    await expect(second.locator(".cv2-pool-heldbar")).toHaveCount(0);
    await second.locator(".cv2-split-aside").click();
    await second.getByText("5 seconds", { exact: true }).click();
    await second.getByText("J3 · Signal Referee").click();
    await second.getByText("Collect scores").click();
    await expect(second.locator(".cv2-tile.scored")).toHaveCount(5);
    await expect(second.locator(".cv2-blocker-signal")).toBeVisible();
    await expect(second.locator(".cv2-autopill")).toHaveCount(0);
    await second.getByText("J3 · Clear").click();
    await expect(second.locator(".cv2-autopill")).toBeVisible();
    await second.locator(".cv2-pool-hold").click();
    await expect(second.locator(".cv2-autopill")).toHaveCount(0);
    await second.locator(".cv2-pool-hold").click();
    await second.locator(".cv2-primary").click();
    for (let i = 0; i < 2; i++) {
      await second.getByText("Collect scores").click();
      await second.locator(".cv2-primary").click();
    }
    await expect(second).toContainText("Round 2 / 2");
    const history3 = demo.getByRole("complementary", { name: "Dive history · 3 m" });
    const history1 = demo.getByRole("complementary", { name: "Dive history · 1 m" });
    await expect(history1.getByRole("button")).toHaveCount(3);
    await expect(history3).toBeVisible();
    await expect(first).toContainText("Mia Park");
    await first.locator(".cv2-pool-title").click();
    await expect(history3.getByRole("button")).toHaveCount(0);
    await expect(history1.getByRole("button")).toHaveCount(3);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes("auto_advance")))).toEqual([]);
  });

  test("demo meet shows both events and corrects a dive in the unfocused pool", async ({ page }) => {
    await page.goto("/#demo-meet");
    const demo = page.locator("#demo-meet");
    await demo.getByRole("button", { name: /1 m.*Set up/ }).click();
    for (const name of ["Check in divers", "Draw start order", "Referee sign-off", "Start event"]) {
      await demo.getByRole("button", { name, exact: true }).click();
    }
    const board3 = demo.getByRole("table", { name: "Standings · 3 m" });
    const board1 = demo.getByRole("table", { name: "Standings · 1 m" });
    await expect(board3).toBeVisible();
    await expect(board1).toBeVisible();
    for (const height of [3, 1]) {
      const pool = demo.locator(`[data-event-id="demo-${height}"]`);
      await pool.getByRole("button", { name: "Take control" }).click();
      await pool.getByText("Collect scores").click();
    }
    const history3 = demo.getByRole("complementary", { name: "Dive history · 3 m" });
    const history1 = demo.getByRole("complementary", { name: "Dive history · 1 m" });
    await expect(history3).toContainText("54.00");
    await expect(history1.getByRole("button")).toHaveCount(1);
    await expect(board3).toContainText("Mia Park");
    await expect(board1).not.toContainText("Mia Park");
    const otherScores = await board1.innerText();
    await history3.getByRole("button", { name: /Mia Park/ }).click();
    const modal = page.getByRole("dialog");
    await modal.locator("select").selectOption({ index: 2 });
    await modal.locator('input[type="number"]').fill("6");
    await modal.getByText("Save correction").click();
    await expect(history3).toContainText("51.60");
    await expect(board3).toContainText("51.60");
    expect(await board1.innerText()).toBe(otherScores);
    await page.setViewportSize({ width: 320, height: 700 });
    for (const panel of [history3, board3, history1, board1]) await expect(panel).toBeVisible();
    expect(await demo.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test("demo meet check-in sets both rounds and keeps the first round in the total", async ({ page }) => {
    await page.goto("/#demo-meet");
    const demo = page.locator("#demo-meet");
    await demo.getByRole("button", { name: /1 m.*Set up/ }).click();
    await demo.getByRole("checkbox", { name: /Luis Lima/ }).uncheck();
    await demo.getByRole("checkbox", { name: /Noah Tan/ }).uncheck();
    for (const name of ["Check in divers", "Draw start order", "Referee sign-off", "Start event"]) {
      await demo.getByRole("button", { name, exact: true }).click();
    }
    const card = demo.locator('[data-event-id="demo-1"]');
    await card.getByRole("button", { name: "Take control" }).click();
    await card.getByText("Collect scores").click();
    await card.locator(".cv2-primary").click();
    await expect(card).toContainText("Round 2 / 2");
    await expect(card).toContainText("Kai Reed");
    await card.getByText("Collect scores").click();
    const board1 = demo.getByRole("table", { name: "Standings · 1 m" });
    await expect(board1).toContainText("87.50");
    await expect(board1).not.toContainText("Luis Lima");
    await demo.getByRole("button", { name: "Replay meet" }).click();
    await expect(demo.locator(".cv2-pool")).toHaveCount(1);
    await expect(demo.getByRole("button", { name: "Take control" })).toBeVisible();
  });

  test("demo meet shares standings between judge and operator without sending scores", async ({ page }) => {
    const writes = [];
    page.on("request", request => {
      if (request.method() !== "GET" && request.url().includes("/api/")) writes.push(request.url());
    });
    await page.goto("/");
    await page.getByRole("link", { name: "Try a demo meet" }).click();
    const demo = page.locator("#demo-meet");
    const button = name => demo.getByRole("button", { name, exact: true });
    const board = demo.getByRole("table");
    await expect(demo).toBeInViewport();
    await button("Judge").click();
    await expect(button("Submit Score")).toBeDisabled();
    await button("7").click();
    await button("½").click();
    await button("Submit Score").click();
    await expect(board).toContainText("54.00");
    await expect(demo.locator("s")).toHaveText(["6.5", "8.5"]);
    await button("Next Diver").click();

    await button("Control Room").click();
    await button("Take control").click();
    await button("Collect scores").click();
    await expect(board).toContainText("54.00");
    await expect(board).not.toContainText("55.00");
    await expect(button("Judge")).toBeDisabled();
    await expect(board.locator("tbody tr").first()).toContainText("55.00");
    await button("Publish result").click();
    await expect(page.getByRole("dialog")).toContainText("55.00");
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await demo.locator(".cv2-primary").click();
    await button("Judge").click();
    await button("0").click();
    await button("Submit Score").click();
    await expect(board).toContainText("54.00");
    await expect(board).toContainText("55.00");
    await expect(demo.getByRole("link", { name: "Start your club" })).toHaveAttribute("href", "/register");
    await button("Replay meet").click();
    await expect(board).not.toContainText("54.00");
    await expect(button("Submit Score")).toBeDisabled();
    expect(writes).toEqual([]);
  });

  test("demo meet works on a small phone and caps a half mark at ten", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 650 });
    await page.goto("/guide");
    await page.getByRole("link", { name: "Try a demo meet" }).click();
    const demo = page.locator("#demo-meet");
    const button = name => demo.getByRole("button", { name, exact: true });
    await expect(demo).toBeInViewport();
    await expect(page.locator(".nav .locale-select")).toBeInViewport({ ratio: 1 });
    await button("Judge").click();
    await button("½").click();
    await button("10").click();
    await expect(button("½")).toBeDisabled();
    await button("Submit Score").click();
    await expect(demo.locator("s")).toHaveText(["6.5", "10.0"]);
    await expect(demo.getByRole("table")).toContainText("56.40");
    await button("Next Diver").click();
    await button("Control Room").click();
    await button("Take control").click();
    await button("Collect scores").click();
    expect(await demo.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.reload();
    await button("Judge").click();
    await expect(button("Submit Score")).toBeDisabled();
    await expect(demo.getByRole("table")).not.toContainText("56.40");
  });

  test("the guide keeps the translated demo meet link inside a narrow screen", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 650 });
    await page.addInitScript(() => localStorage.setItem("locale", "pt"));
    await page.goto("/guide");
    const link = page.getByRole("link", { name: "Experimentar uma competição de demonstração" });
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeInViewport({ ratio: 1 });
  });

  // The strip's pill used to pulse red on every visit. Pin both states by
  // answering the live-events query ourselves, so what the shared test DB
  // happens to have running doesn't matter.
  const pulse = (page) => page.locator(".live-pill").evaluate((el) => getComputedStyle(el, "::before").animationName);

  test("the LIVE pill stays quiet when nothing is live", async ({ page }) => {
    await page.route("**/api/events?status=Live*", (route) => route.fulfill({ json: [] }));
    await page.goto("/");
    const strip = page.getByTestId("live-strip");
    await expect(strip).toHaveAttribute("data-live", "no");
    await expect(strip.locator(".live-pill")).toHaveText("Live scores");
    await expect(strip.getByRole("link")).toHaveText("Browse results →");
    expect(await pulse(page)).toBe("none");
  });

  test("the LIVE pill pulses while an event is live", async ({ page }) => {
    await page.route("**/api/events?status=Live*", (route) => route.fulfill({
      json: [{ id: "00000000-0000-0000-0000-000000000abc", name: "Women 3m", status: "Live" }],
    }));
    await page.goto("/");
    const strip = page.getByTestId("live-strip");
    await expect(strip).toHaveAttribute("data-live", "yes");
    await expect(strip.locator(".live-pill")).toHaveText("LIVE");
    await expect(strip.getByRole("link")).toHaveText("Watch Live →");
    // Scoped styles suffix the keyframes name with the component's hash.
    expect(await pulse(page)).toMatch(/^pulse-red/);
  });
});

test.describe("titles and link previews", () => {
  test("each public page names itself in the tab", async ({ page }) => {
    for (const [path, title] of [
      ["/", "DivingHQ · Diving competition software for clubs and federations"],
      ["/login", "Sign In · DivingHQ"],
      ["/privacy", "Privacy Policy · DivingHQ"],
      ["/terms", "Terms of Service · DivingHQ"],
      ["/support", "Contact · DivingHQ"],
      ["/delete-account", "Delete account · DivingHQ"],
      ["/guide", "User Guide · DivingHQ"],
      ["/guide/faq", "FAQ & Troubleshooting · DivingHQ"],
    ]) {
      await page.goto(path);
      await expect(page, path).toHaveTitle(title);
    }
    // A client-side hop between topics retitles too.
    await page.locator(".gt-sidebar").getByRole("link", { name: "Quick Start" }).click();
    await expect(page).toHaveTitle("Quick Start · DivingHQ");
  });

  // Jumping to a heading, or Back from one, is a navigation too, so the
  // router's afterEach fires with the route's generic "User Guide" title.
  // The topic has to put its own name back each time.
  test("a guide topic keeps its title when you jump to a heading and back", async ({ page }) => {
    await page.goto("/guide/faq");
    await expect(page).toHaveTitle("FAQ & Troubleshooting · DivingHQ");
    await page.locator(".md-article a[href='#authentication']").first().click();
    await expect(page).toHaveURL(/#authentication$/);
    await expect(page).toHaveTitle("FAQ & Troubleshooting · DivingHQ");
    await page.goBack();
    await expect(page).toHaveURL(/\/guide\/faq$/);
    await expect(page).toHaveTitle("FAQ & Troubleshooting · DivingHQ");
  });

  test("titles follow the language", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("locale", "de"));
    await page.goto("/login");
    await expect(page).toHaveTitle("Anmelden · DivingHQ");
  });

  test("the served shell carries preview tags and a canonical URL for the page asked for", async ({ request }) => {
    const res = await request.get("/guide/faq");
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toMatch(/<link rel="canonical" href="https?:\/\/[^"]+\/guide\/faq">/);
    expect(html).toMatch(/<meta property="og:url" content="https?:\/\/[^"]+\/guide\/faq">/);
    expect(html).toMatch(/<meta property="og:image" content="https?:\/\/[^"]+\/og-image\.png">/);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');

    const home = await (await request.get("/")).text();
    expect(home).toMatch(/<link rel="canonical" href="https?:\/\/[^"/]+\/">/);

    const img = await request.get("/og-image.png");
    expect(img.status()).toBe(200);
    expect(img.headers()["content-type"]).toBe("image/png");
  });

  test("robots.txt and sitemap.xml aren't the SPA shell", async ({ request }) => {
    const robots = await request.get("/robots.txt");
    expect(robots.headers()["content-type"]).toMatch(/^text\/plain/);
    // The origin is APP_BASE_URL's when the server has one (lib/spa-shell.js),
    // so don't pin divinghq.app, just that both files agree on it.
    const origin = (await robots.text()).match(/^Sitemap: (https?:\/\/[^/\s]+)\/sitemap\.xml$/m)?.[1];
    expect(origin).toBeTruthy();
    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.headers()["content-type"]).toMatch(/xml/);
    expect(await sitemap.text()).toContain(`<loc>${origin}/privacy</loc>`);
  });
});

test.describe("guide", () => {
  test("Quick Start is written for divinghq.app, with no bootstrap login", async ({ page }) => {
    await page.goto("/guide/quick-start");
    const article = page.locator(".md-article");
    await expect(page.getByRole("heading", { name: "1. Create your account and your club" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Federations and state bodies" })).toBeVisible();
    await expect(article).not.toContainText("fresh DivingHQ install");
    await expect(article).not.toContainText(/password\s+admin/i);

    await page.goto("/guide/faq");
    await expect(page.locator(".md-article")).not.toContainText("gen_salt");
    await expect(page.getByRole("heading", { name: "Clubs and federations" })).toBeVisible();
  });

  // marked stopped writing heading ids, so every "#section" link in the
  // guide went nowhere. src/lib/markdown.js puts them back.
  test("links to a heading land on it, across topics and within one", async ({ page }) => {
    await page.goto("/guide/quick-start");
    await page.locator(".md-article a[href='/guide/roles-and-permissions#claims']").click();
    await expect(page).toHaveURL(/\/guide\/roles-and-permissions#claims$/);
    await expect(page.locator("h2#claims")).toBeInViewport();

    await page.goto("/guide/faq");
    await page.locator(".md-article a[href='#authentication']").first().click();
    await expect(page.locator("h2#authentication")).toBeInViewport();
  });

  test("a shared link with a heading opens scrolled to it", async ({ page }) => {
    await page.goto("/guide/roles-and-permissions#divers-represent");
    await expect(page.locator("h2#divers-represent")).toBeInViewport();
  });

  test("the primer's FAQ names the support address", async ({ page }) => {
    await page.goto("/guide");
    const account = page.locator(".guide-faq-item").filter({ hasText: "delete my account" });
    await account.locator("summary").click();
    await expect(account.locator(".guide-faq-body")).toContainText("support@divinghq.app");
  });
});
