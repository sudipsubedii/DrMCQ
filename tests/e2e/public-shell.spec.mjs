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

test("premium crown uses a visible stroked SVG when shown", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("drmcq-device-access-ready"));
    await window.drmcqPaymentsReady;
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false, resolved: true } }));
  });
  const crown = page.locator("#paymentOpenBtn .premium-crown-icon");
  await expect(crown).toBeVisible();
  const style = await crown.evaluate(element => ({
    stroke: getComputedStyle(element).stroke,
    fill: getComputedStyle(element).fill,
    pathCount: element.querySelectorAll("path").length
  }));
  expect(style.stroke).not.toBe("none");
  expect(style.fill).toBe("none");
  expect(style.pathCount).toBeGreaterThan(0);
  await page.locator("#studyGreeting").evaluate(element => element.classList.remove("hidden"));
  await page.locator("#studyPremiumBadge").evaluate(element => element.classList.remove("hidden"));
  await expect(page.locator("#studyPremiumBadge .premium-crown-icon")).toBeVisible();
});
