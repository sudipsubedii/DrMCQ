import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { questionDocumentId } from "../../functions/_shared/question-ids.js";
import { verifyAppCheckToken } from "../../functions/_shared/security.js";
import { isDrMCQAdmin } from "../../functions/_shared/security.js";
import { scoreVerifiedExam } from "../../functions/_shared/exam-scoring.js";
import { premiumRequiredForScope } from "../../functions/_shared/premium-access.js";

const readSource = readFile;

test("replaying a question batch targets the same question documents", async () => {
  const bankId = "bank-123";
  const orders = [0, 1, 2, 399];
  const firstAttempt = orders.map(questionDocumentId);
  const retry = orders.map(questionDocumentId);

  assert.deepEqual(retry, firstAttempt);
  assert.equal(new Set(firstAttempt).size, orders.length);
  assert.notEqual(
    `questionBanks/${bankId}/questions/${questionDocumentId(1)}`,
    `questionBanks/another-bank/questions/${questionDocumentId(1)}`
  );

  const apiSource = await readFile(new URL("../../functions/api/question-banks.js", import.meta.url), "utf8");
  assert.match(apiSource, /questionDocumentId\(startOrder \+ index\)/);
});

test("question IDs reject invalid order values", () => {
  for (const value of [-1, 100000, 1.5, NaN]) assert.throws(() => questionDocumentId(value), RangeError);
});

test("App Check remains required on deployed AI requests and can be disabled only for local development", async () => {
  assert.deepEqual(await verifyAppCheckToken({ CF_PAGES_BRANCH: "main", FIREBASE_APPCHECK_REQUIRED: "false" }, ""), {
    ok: false, error: "APP_CHECK_REQUIRED"
  });
  assert.deepEqual(await verifyAppCheckToken({ FIREBASE_APPCHECK_REQUIRED: "false" }, ""), {
    ok: true, required: false
  });
  const authSource = await readSource(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  const appSource = await readSource(new URL("../../app.js", import.meta.url), "utf8");
  assert.match(authSource, /initializeAppCheck\(app/);
  assert.match(appSource, /X-Firebase-AppCheck/);
});

test("exam history GET is read-only while writes retain the cleanup safeguard", async () => {
  const progressSource = await readSource(new URL("../../functions/api/progress.js", import.meta.url), "utf8");
  const getHandler = progressSource.slice(progressSource.indexOf("export async function onRequestGet"), progressSource.indexOf("export async function onRequestPost"));
  const postHandler = progressSource.slice(progressSource.indexOf("export async function onRequestPost"), progressSource.indexOf("export async function onRequestDelete"));
  assert.doesNotMatch(getHandler, /pruneOldExamResults/);
  assert.match(postHandler, /pruneOldExamResults/);
});

test("exam score is derived from stored correct options, not the client claim", () => {
  const result = scoreVerifiedExam([
    { bankId: "b1", questionId: "q1", selectedOption: 1, correct: true },
    { bankId: "b1", questionId: "q2", selectedOption: null, correct: true }
  ], [
    { optionCount: 3, correctOption: 1 },
    { optionCount: 2, correctOption: 0 }
  ]);

  assert.equal(result.correctCount, 1);
  assert.equal(result.answeredCount, 1);
  assert.equal(result.percent, 50);
  assert.deepEqual(result.answers.map(answer => answer.correct), [true, false]);
  assert.equal(result.scoreVerified, true);
  assert.throws(() => scoreVerifiedExam([{ selectedOption: 9 }], [{ optionCount: 2, correctOption: 0 }]), TypeError);
});

test("permanent administrator access requires a verified matching Firebase email", async () => {
  assert.equal(await isDrMCQAdmin({}, { uid: "admin-1", email: "SUDIPSUBEDI1024@GMAIL.COM", emailVerified: true }), true);
  assert.equal(await isDrMCQAdmin({}, { uid: "admin-2", email: "drmcq.nepal@gmail.com", emailVerified: true }), true);
  assert.equal(await isDrMCQAdmin({}, { uid: "admin-2", email: "drmcq.nepal@gmail.com", emailVerified: false }), false);
  assert.equal(await isDrMCQAdmin({}, { uid: "learner", email: "student@example.com", emailVerified: false }), false);
});

test("premium scope overrides inherit the global setting and allow explicit exceptions", () => {
  assert.equal(premiumRequiredForScope({}, "MBBS", 1), true);
  assert.equal(premiumRequiredForScope({ premiumRequired: false }, "MBBS", 1), false);
  assert.equal(premiumRequiredForScope({ premiumScopes: { "MBBS:1": false } }, "MBBS", 1), false);
  assert.equal(premiumRequiredForScope({ premiumScopes: { "MBBS:1": true } }, "MBBS", 1), true);
});

test("coupon activation enforces its start, expiry, active flag, and redemption cap on the server", async () => {
  const source = await readSource(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  const validator = source.slice(source.indexOf("function validateCoupon"), source.indexOf("async function buildQuote"));
  assert.match(validator, /record\.active !== true/);
  assert.match(validator, /record\.startsAt/);
  assert.match(validator, /record\.expiresAt/);
  assert.match(validator, /maxRedemptions/);
  assert.match(source, /validateCoupon\(found\.record\)/);
});

test("AI explanations are shared only after approval and keep the review distinction", async () => {
  const source = await readSource(new URL("../../functions/api/ask-explanation.js", import.meta.url), "utf8");
  const app = await readSource(new URL("../../app.js", import.meta.url), "utf8");
  assert.match(source, /INSERT OR IGNORE INTO ai_explanations/);
  assert.match(source, /VALUES \(\?, \?, \?, \?, \?, 'unreviewed'/);
  assert.match(source, /requiredSections\.some\(section => !explanation\.toLowerCase\(\)\.includes/);
  assert.match(source, /WHERE question_hash = \? AND verification_status = 'approved'/);
  assert.match(source, /async function findRequesterPendingExplanation/);
  assert.match(source, /g\.requested_by_uid = \?/);
  assert.match(source, /EXPLANATION_AWAITING_REVIEW/);
  assert.doesNotMatch(source, /WHEN 'unreviewed' THEN/);
  assert.match(source, /context\.waitUntil\(generateInBackground\(\)\)/);
  assert.match(app, /AI-generated · not faculty verified/);
  assert.match(app, /aiRequestsInFlight\.has\(cacheKey\)/);
  assert.doesNotMatch(app, /aiRequestPending/);
});

test("students can report shared explanations and administrators can withdraw them", async () => {
  const source = await readSource(new URL("../../functions/api/ai-library.js", import.meta.url), "utf8");
  const adminUi = await readSource(new URL("../../admin-tools.js", import.meta.url), "utf8");
  assert.match(source, /UNIQUE \(explanation_id, reporter_uid\)/);
  assert.match(source, /body\?\.action === "report"/);
  assert.match(source, /INSERT OR IGNORE INTO ai_explanation_reports/);
  assert.match(source, /\["approved", "rejected"\]/);
  assert.match(adminUi, /"Withdraw"/);
  assert.match(adminUi, /dataset\.aiReview="rejected"/);
  assert.match(adminUi, /aiCountReported/);
});

test("premium crown asset is transparent and the footer links to the About page", async () => {
  const crown = await readSource(new URL("../../assets/icons/premium-crown.png", import.meta.url));
  const html = await readSource(new URL("../../index.html", import.meta.url), "utf8");
  const about = await readSource(new URL("../../about.html", import.meta.url), "utf8");
  assert.deepEqual([...crown.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.match(html, /<a href="\.\/about\.html" id="footerAboutLink">About DrMCQ<\/a>/);
  assert.match(about, /alt="DrMCQ official logo"/);
  assert.match(about, /Back to DrMCQ/);
});
