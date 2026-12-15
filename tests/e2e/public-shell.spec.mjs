import { test, expect } from "@playwright/test";

test("public study shell is responsive and keyboard reachable", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#hero")).toBeVisible();
  await expect(page.locator("#searchInput")).toBeVisible();
  await expect(page.locator('[data-program="MBBS"]')).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toBeVisible();
  // A signed-out visitor should be able to use the public shell without the registered-device gate.
  await expect(page.locator("#deviceAccessGate")).toBeHidden();
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(page.locator("#hero")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
});

test("reduced-motion preference is respected", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const reduced = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
  expect(reduced).toBe("auto");
});

test("BDS year preview navigates through subjects and topics without a blocking refresh", async ({ page }) => {
  await page.goto("/");
  await page.locator('[data-program="BDS"]').click();
  await expect(page.locator("#browseTitle")).toHaveText("Choose a year");
  const firstYear = page.locator(".year-access-card").first();
  await expect(firstYear.locator(".year-cta-button")).toContainText("Preview");
  await firstYear.locator(".year-cta-button").click();
  await expect(page.locator("#browseTitle")).toHaveText("Explore subjects");
  await expect(page.locator(".demo-preview-allowance")).toHaveText("10 questions · Repeat anytime");
  await page.locator(".subject-card").first().click();
  await expect(page.locator(".demo-topic-row").first()).toBeVisible();
  await expect(page.locator("#backBtn")).toHaveText("← Subjects");
});

test("premium crown is hidden until subscription status is confirmed", async ({ page }) => {
  await page.goto("/");
  const display = await page.locator("#studyPremiumBadge").evaluate(element => getComputedStyle(element).display);
  expect(display).toBe("none");
});

test("premium crown loads the transparent reference PNG when shown", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.drmcqPaymentsReady));
  await page.evaluate(async () => {
    window.dispatchEvent(new CustomEvent("drmcq-auth-session-changed", { detail: { signedIn: false, uid: "" } }));
    // The loader listens for the first event and imports payments.js.
    window.dispatchEvent(new Event("drmcq-device-access-ready"));
    await window.drmcqPaymentsReady;
    // payments.js now has its own listener; fire device-ready again to settle the guest role.
    window.dispatchEvent(new Event("drmcq-device-access-ready"));
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false, resolved: true } }));
  });
  const crown = page.locator("#paymentOpenBtn .premium-crown-icon");
  await expect(crown).toBeVisible();
  await expect.poll(() => crown.evaluate(element => element.complete && element.naturalWidth > 0 && element.naturalHeight > 0)).toBe(true);
  const png = await page.evaluate(async () => {
    const image = new Image();
    image.src = "/assets/icons/premium-crown.png";
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      backgroundAlpha: context.getImageData(0, 0, 1, 1).data[3],
      crownAlpha: context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height * 0.8), 1, 1).data[3]
    };
  });
  expect(png.width).toBeGreaterThan(0);
  expect(png.backgroundAlpha).toBe(0);
  expect(png.crownAlpha).toBeGreaterThan(0);
  await page.locator("#studyGreeting").evaluate(element => element.classList.remove("hidden"));
  await page.locator("#studyPremiumBadge").evaluate(element => element.classList.remove("hidden"));
  await expect(page.locator("#studyPremiumBadge .premium-crown-icon")).toBeVisible();
});

test("homepage stacks boxed Study progress above bookmarks, keeps the green chart right and scrolls all ten recent exams", async ({ page }) => {
  await page.goto("/");
  const dashboard = page.locator("#homeStudyDashboard");
  await expect(dashboard).toBeVisible();
  await expect(page.locator("#homeStudyProgressSummary")).toBeVisible();
  await expect(page.locator("#homeStudyTrendChart")).toBeVisible();
  await expect(page.locator("#homeBookmarkPlaylistList")).toBeVisible();
  await expect(page.locator("#viewProgressBtn")).toHaveCount(0);
  const desktop = await page.evaluate(() => {
    const dashboard = document.querySelector("#homeStudyDashboard");
    const stats = document.querySelector("#statsRow");
    const study = dashboard.querySelector(".home-study-card");
    const bookmarks = dashboard.querySelector(".home-bookmark-card");
    const layout = study.querySelector(".home-study-layout");
    const main = layout.querySelector(".home-study-main");
    const trend = layout.querySelector(".home-study-trend");
    const history = study.querySelector(".home-exam-history-list");
    return {
      dashboardColumns: getComputedStyle(dashboard).gridTemplateColumns.split(" ").length,
      studyColumns: getComputedStyle(layout).gridTemplateColumns.split(" ").length,
      trendRightOfSummary: trend.getBoundingClientRect().left >= main.getBoundingClientRect().right - 1,
      studyRounded: parseFloat(getComputedStyle(study).borderTopLeftRadius) >= 16,
      bookmarkRounded: parseFloat(getComputedStyle(bookmarks).borderTopLeftRadius) >= 16,
      bookmarksBelowStudy: bookmarks.getBoundingClientRect().top >= study.getBoundingClientRect().bottom - 1,
      historyMaxHeight: parseFloat(getComputedStyle(history).maxHeight),
      historyOverflowY: getComputedStyle(history).overflowY,
      dashboardBottom: dashboard.getBoundingClientRect().bottom,
      statsTop: stats.getBoundingClientRect().top
    };
  });
  expect(desktop.dashboardColumns).toBe(1);
  expect(desktop.studyColumns).toBe(2);
  expect(desktop.trendRightOfSummary).toBe(true);
  expect(desktop.studyRounded).toBe(true);
  expect(desktop.bookmarkRounded).toBe(true);
  expect(desktop.bookmarksBelowStudy).toBe(true);
  expect(desktop.historyMaxHeight).toBe(248);
  expect(desktop.historyOverflowY).toBe("auto");
  expect(desktop.statsTop).toBeGreaterThan(desktop.dashboardBottom);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await page.evaluate(() => ({
    dashboardColumns: getComputedStyle(document.querySelector("#homeStudyDashboard")).gridTemplateColumns.split(" ").length,
    studyColumns: getComputedStyle(document.querySelector(".home-study-layout")).gridTemplateColumns.split(" ").length
  }));
  expect(mobile.dashboardColumns).toBe(1);
  expect(mobile.studyColumns).toBe(1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
});

test("About, Privacy and Terms are full responsive pages with the official logo and a home link", async ({ page }) => {
  for (const [path, title] of [
    ["/about.html", "About DrMCQ"],
    ["/privacy.html", "Privacy Policy"],
    ["/terms.html", "Terms of Use"]
  ]) {
    await page.goto(path);
    await expect(page.locator("h1")).toContainText(title);
    await expect(page.locator('img[alt="DrMCQ official logo"]')).toBeVisible();
    const back = page.locator(".back-link");
    await expect(back).toHaveAttribute("href", "./");
    await expect(back).toContainText("Back to DrMCQ");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
  }
  await page.goto("/about.html");
  await expect(page.locator("body")).toContainText("Dr Saab explanations");
  await expect(page.locator("body")).toContainText("Bookmark playlists");
});
