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

test("premium crown is hidden until subscription status is confirmed", async ({ page }) => {
  await page.goto("/");
  const display = await page.locator("#studyPremiumBadge").evaluate(element => getComputedStyle(element).display);
  expect(display).toBe("none");
});

test("premium crown loads the detailed gold SVG when shown", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("drmcq-device-access-ready"));
    await window.drmcqPaymentsReady;
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false, resolved: true } }));
  });
  const crown = page.locator("#paymentOpenBtn .premium-crown-icon");
  await expect(crown).toBeVisible();
  const loaded = await crown.evaluate(element => element.complete && element.naturalWidth > 0 && element.naturalHeight > 0);
  expect(loaded).toBe(true);
  const svg = await (await page.request.get("/assets/icons/premium-crown.svg")).text();
  expect((svg.match(/<circle /g) || []).length).toBeGreaterThanOrEqual(10);
  await page.locator("#studyGreeting").evaluate(element => element.classList.remove("hidden"));
  await page.locator("#studyPremiumBadge").evaluate(element => element.classList.remove("hidden"));
  await expect(page.locator("#studyPremiumBadge .premium-crown-icon")).toBeVisible();
});

test("About DrMCQ footer link opens a keyboard-accessible dialog", async ({ page }) => {
  await page.goto("/");
  if (await page.locator("#authDialog").isVisible()) await page.locator("#authCloseBtn").click();
  await page.locator("#footerAboutLink").click();
  const dialog = page.locator("#aboutDialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("MBBS");
  await expect(dialog).toContainText("B.Sc. Nursing");
  await expect(dialog).toContainText("Exam Mode");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
