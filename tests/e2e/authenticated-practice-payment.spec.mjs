import { test, expect } from "@playwright/test";

const email = process.env.DRMCQ_E2E_EMAIL;
const password = process.env.DRMCQ_E2E_PASSWORD;
const enabled = Boolean(process.env.DRMCQ_E2E_BASE_URL && email && password);

test("sign in, complete a practice set, and open the payment form", async ({ page }) => {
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
  await page.locator("#autoNextToggle").check();
  await page.locator(".option").first().click();
  await expect(page.locator("#questionCount")).toContainText("QUESTION 2", { timeout: 6000 });
  await page.locator("#autoNextToggle").uncheck();
  for (let question = 0; question < 10; question++) {
    const options = page.locator(".option");
    await expect(options.first()).toBeVisible();
    await options.first().click();
    await page.locator("#nextQuestion").click();
    if (question < 9) await expect(page.locator(".option").first()).toBeVisible();
  }
  await expect(page.locator("#questionCount")).toContainText("SET COMPLETE");
  await page.evaluate(() => window.drmcqPayments.openSubscription("MBBS", 1));
  await expect(page.locator("#paymentDialog")).toBeVisible();
  await expect(page.locator("#paymentPayerName")).toBeVisible();
  await expect(page.locator("#paymentReference")).toBeVisible();
  await page.locator("#paymentPayerName").fill("DrMCQ E2E Test");
  await page.locator("#paymentReference").fill("E2E-TEST-REFERENCE");
  await expect(page.locator("#paymentSubmitBtn")).toBeVisible();
});
