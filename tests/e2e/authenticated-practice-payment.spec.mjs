import { test, expect } from "@playwright/test";

const email = process.env.DRMCQ_E2E_EMAIL;
const password = process.env.DRMCQ_E2E_PASSWORD;
const enabled = Boolean(process.env.DRMCQ_E2E_BASE_URL && email && password);

test("sign in, use the available learning path, and open Premium plans", async ({ page }) => {
  test.skip(!enabled, "Set DRMCQ_E2E_BASE_URL, DRMCQ_E2E_EMAIL and DRMCQ_E2E_PASSWORD to enable authenticated staging tests.");
  await page.goto("/");
  if (await page.locator("#authDialog").isVisible().catch(() => false)) {
    await page.locator("#authEmail").fill(email);
    await page.locator("#authPassword").fill(password);
    await page.locator("#emailAuthBtn").click();
  }
  await page.waitForFunction(() => window.drmcqAuth?.isDeviceAuthorized?.() === true, null, { timeout: 60000 });
  await page.locator('[data-program="MBBS"]').click();
  await page.locator(".year-card").first().click();
  await page.locator(".subject-card").first().click();

  const demoRows = page.locator(".demo-topic-row");
  if (await demoRows.count()) {
    let selected = false;
    for (let index = 0; index < await demoRows.count(); index++) {
      const availability = (await demoRows.nth(index).locator("small").textContent()) || "";
      if (/^[1-9]\d* published questions$/.test(availability.trim())) {
        await demoRows.nth(index).locator("input").check();
        selected = true;
        break;
      }
    }
    test.skip(!selected, "The selected course/year has no published topic questions for demo testing.");
    await page.getByRole("button", { name: /Preview selected topics/ }).click();
    await expect(page.locator(".option").first()).toBeVisible({ timeout: 45000 });
    await expect(page.locator("#demoPremiumBtn")).toBeVisible();
    await page.locator("#demoPremiumBtn").click();
  } else {
    await page.getByRole("button", { name: /Set up Exam Mode/ }).click();
    await expect(page.locator("#examSetupDialog")).toBeVisible();
    await expect(page.locator("#examAvailable")).not.toContainText("Request failed");
    await expect(page.locator("#examSetupMessage")).not.toContainText("forEach");
    await expect(page.locator("#startExamBtn")).toBeEnabled({ timeout: 45000 });
    await page.locator("#cancelExamSetup").click();
    await page.getByRole("button", { name: /My bookmark playlists/ }).click();
    await expect(page.locator("#bookmarkDialog")).toBeVisible();
    await expect(page.locator("#bookmarkQuestionList")).toBeVisible();
    await page.locator("#closeBookmarkDialog").click();
    await page.locator(".topic-card").first().click();
    await expect(page.locator(".option").first()).toBeVisible({ timeout: 45000 });
    await page.evaluate(() => window.drmcqPayments.openSubscription("MBBS", 1));
  }

  await expect(page.locator("#paymentDialog")).toBeVisible();
  await expect(page.locator("#paymentPayerName")).toBeVisible();
  await expect(page.locator("#paymentReference")).toBeVisible();
  await page.locator("#paymentPayerName").fill("DrMCQ E2E Test");
  await page.locator("#paymentReference").fill("E2E-TEST-REFERENCE");
  await expect(page.locator("#paymentSubmitBtn")).toBeVisible();
});
