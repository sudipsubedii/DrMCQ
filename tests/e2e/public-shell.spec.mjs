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

test("premium crown loads the transparent reference PNG when shown", async ({ page }) => {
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
