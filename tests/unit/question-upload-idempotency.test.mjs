import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { questionDocumentId } from "../../functions/_shared/question-ids.js";
import { readFile as readSource } from "node:fs/promises";
import { verifyAppCheckToken } from "../../functions/_shared/security.js";
import { scoreVerifiedExam } from "../../functions/_shared/exam-scoring.js";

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
