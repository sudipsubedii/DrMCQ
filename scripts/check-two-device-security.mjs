import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [rules, auth, questionApi, progressApi, aiApi, firebaseConfigApi, shared, payments, runtime] = await Promise.all([
  read("../firestore.rules"),
  read("../firebase-auth.js"),
  read("../functions/api/question-banks.js"),
  read("../functions/api/progress.js"),
  read("../functions/api/ask-explanation.js"),
  read("../functions/api/firebase-config.js"),
  read("../functions/_shared/security.js"),
  read("../functions/api/payments.js"),
  read("../runtime.js")
]);

assert.match(rules, /match \/admins\/{adminUid}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/questionBanks\/{bankId}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/questions\/{questionId}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/users\/{userId}\/examResults\/{attemptId}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/{document=\*\*}\s*\{\s*allow read, write: if false;/);

assert.doesNotMatch(auth, /firebase-firestore\.js/);
assert.match(auth, /protectedApiRequest\("\/api\/question-banks\?action=published"/);
assert.match(auth, /protectedApiRequest\("\/api\/progress"/);
assert.match(auth, /fetchWithRetry\("\/api\/firebase-config"/);

for (const [name, source] of [["question-bank API", questionApi], ["progress API", progressApi]]) {
  assert.match(source, /authorizeRegisteredRequest\(request, env\)/, name + " must verify Firebase and device credentials");
  assert.match(source, /FIREBASE_SERVICE_ACCOUNT_JSON/, name + " must fail closed without server Firestore credentials");
  assert.match(source, /firestoreFetch\(/, name + " must use server-side Firestore access");
}

assert.match(aiApi, /verifyRegisteredDevice\(env, user\.uid, deviceCredential\)/);
assert.match(aiApi, /FIREBASE_SERVICE_ACCOUNT_JSON/);
assert.match(aiApi, /firestoreFetch\(/);
assert.match(shared, /FIREBASE_SERVICE_ACCOUNT_JSON/);
assert.match(shared, /DRMCQ_DEVICE_REGISTRY/);
assert.match(shared, /path\.startsWith\(":"\)/, "Firestore REST action URLs must be formed correctly");
assert.match(firebaseConfigApi, /PUBLIC_FIELDS/);
assert.match(firebaseConfigApi, /FIREBASE_CONFIG_MISMATCH/);
assert.match(payments, /requestId = String\(body\.requestId \|\| ""\)/, "Payment writes must accept a stable idempotency key.");
assert.match(payments, /prior\.userUid !== user\.uid/, "Idempotency keys must be scoped to the authenticated user.");
assert.match(auth, /fetchWithRetry\(/, "Authentication API calls must use bounded retry handling.");
assert.match(runtime, /Boolean\(new Headers\(init\.headers\)\.get\("Idempotency-Key"\)\)/, "Unsafe HTTP methods may only retry with an idempotency key.");

console.log("Two-device security invariants passed.");
