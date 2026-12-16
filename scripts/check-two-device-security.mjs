import assert from "node:assert/strict";
import { buildQuestionUploadBatches } from "../question-upload-batches.js";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [rules, auth, questionApi, progressApi, aiApi, firebaseConfigApi, shared, payments, runtime, devicesApi, paymentClient, html, middleware, aiLibrary, app, staticHeaders] = await Promise.all([
  read("../firestore.rules"),
  read("../firebase-auth.js"),
  read("../functions/api/question-banks.js"),
  read("../functions/api/progress.js"),
  read("../functions/api/ask-explanation.js"),
  read("../functions/api/firebase-config.js"),
  read("../functions/_shared/security.js"),
  read("../functions/api/payments.js"),
  read("../runtime.js"),
  read("../functions/api/devices.js"),
  read("../payments.js"),
  read("../index.html"),
  read("../functions/_middleware.js"),
  read("../functions/api/ai-library.js"),
  read("../app.js"),
  read("../_headers")
]);

assert.match(rules, /match \/admins\/{adminUid}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/questionBanks\/{bankId}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/questions\/{questionId}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/users\/{userId}\/examResults\/{attemptId}\s*\{\s*allow read, write: if false;/);
assert.match(rules, /match \/{document=\*\*}\s*\{\s*allow read, write: if false;/);

assert.doesNotMatch(auth, /firebase-firestore\.js/);
assert.match(devicesApi, /DEVICE_CREDENTIAL_REQUIRED/,
  "The device API must distinguish the missing credential in the admin probe from a malformed credential.");
assert.match(auth,
  /adminStatus = await deviceApiRequest\(user, ""\)[\s\S]*?if \(error\.code !== "DEVICE_CREDENTIAL_REQUIRED"\) throw error;/,
  "A normal user's credential-less admin probe must continue to the browser credential registration flow.");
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

// Security regressions covered by the Preview hardening work.
assert.match(questionApi, /return premiumRequiredForScope\(decodeFields\(doc\?\.fields \|\| \{\}\), program, year\)/);
assert.match(shared, /sudipsubedi1024@gmail\.com/);
assert.match(shared, /drmcq\.nepal@gmail\.com/);
assert.match(shared, /permanentAdmins\.has\(email\)/, "Permanent administrator emails must be checked only after Firebase verifies their email claim.");
assert.match(questionApi, /async function checkPremiumAccess\(env, user, program, year\)[\s\S]*?if \(user\?\.isAdmin === true\) return null;/, "Server-verified administrators must bypass every course/year Premium gate.");
assert.match(questionApi, /async function requireAdmin\(user\)[\s\S]*?user\?\.isAdmin !== true/, "Administrative writes must use the server-verified role only.");
assert.match(questionApi, /if \(error\?\.status === 404\) return true;/, "Missing payment settings must not disable Premium access.");
assert.match(questionApi, /new Set\(normalizedOptions\)/, "Question upload must reject duplicate options.");
assert.match(questionApi, /enforceUserRateLimit/);
assert.match(shared, /export async function verifyAppCheckToken/);
assert.match(aiApi, /verifyAppCheckToken\(env, request\.headers\.get\("X-Firebase-AppCheck"\)/);
assert.match(firebaseConfigApi, /appCheckSiteKey/);
assert.ok(shared.includes("return !allowUnverifiedLocal;"), "Only isolated local development may bypass verified-email enforcement.");
assert.match(shared, /export function isEmailVerificationRequired/);
assert.match(shared, /const deployed = Boolean\(String\(env\?\.CF_PAGES_BRANCH/);
assert.match(shared, /!deployed &&/);
assert.match(shared, /FIREBASE_SERVER_API_KEY/);
assert.match(shared, /export function requireFirebaseProjectId/);
assert.match(shared, /FIREBASE_PROJECT_ID must identify the Firebase project/);
assert.ok(shared.includes("serviceAccount.project_id !== configuredProjectId"), "Service-account project must match the configured Firebase project.");
assert.match(shared, /PRODUCTION_FIREBASE_PROJECT_ID/);
assert.match(shared, /branch && branch !== "main"/, "Non-production branches must reject the live Firebase project.");
assert.doesNotMatch(shared + questionApi + payments + progressApi, /FIREBASE_PROJECT_ID\s*\|\|\s*["']drmcq-fe509["']/, "Protected APIs must never fall back to the production Firebase project.");
assert.match(firebaseConfigApi, /FIREBASE_PROJECT_ID_REQUIRED/);
assert.match(shared, /RATE_LIMIT_DATABASE_UNAVAILABLE/, "Rate limits must fail closed when D1 is unavailable.");
assert.match(devicesApi, /FIREBASE_SERVER_API_KEY/);
assert.match(aiApi, /FIREBASE_SERVER_API_KEY/);
assert.ok(payments.includes("feature/personal-qr-payments"), "Preview price floor should be limited to the intended Preview branch.");
assert.match(shared, /global-api:/, "Protected APIs need an account-scoped rate limit.");
assert.match(shared, /protected-api-ip:/, "Protected APIs need a network-level rate limit as well as account limits.");
assert.match(devicesApi, /device-api-ip:/, "Device registration needs a network-level rate limit.");
assert.match(aiApi, /ai-generation-ip:/, "AI generation needs a network-level rate limit.");
assert.match(auth, /initializeAppCheck\(app/);
assert.match(auth, /ReCaptchaEnterpriseProvider\(firebaseConfig\.appCheckSiteKey\)/);
assert.match(auth, /getAppCheckToken: getRequiredAppCheckToken/);
assert.match(app, /headers\["X-Firebase-AppCheck"\]=appCheckToken/);
assert.match(devicesApi, /requestedAction === "list"[\s\S]*?credentialRequired: true/,
  "The credential-less admin probe must return a successful regular-user bootstrap response.");
assert.match(app, /hasPremiumAccess=window\.drmcqPayments\?\.hasAccess\?\.\(program,String\(year\)\)===true/, "Only the matching active Premium entitlement or admin bypass may load a full topic bank.");
assert.match(app, /if\(!hasPremiumAccess\)[\s\S]*?openSubscription/, "Locked topic banks must route non-Premium students to subscription plans.");
assert.match(app, /loadFreeSampleQuestions\(\)/, "Students must access the shared free sample rather than randomized per-topic questions.");
assert.match(questionApi, /const FREE_SAMPLE_QUESTION_LIMIT = 10/);
assert.match(questionApi, /action === "free-sample"/);
assert.match(questionApi, /slice\(0, FREE_SAMPLE_QUESTION_LIMIT\)/);
assert.doesNotMatch(questionApi, /DEMO_PREVIEW_LIMIT|preview-year|demoAccess/);
assert.match(auth, /freeSampleCacheExpiresAt = Date\.now\(\) \+ 60000/);
assert.match(auth, /minimumPasswordLength = authMode === "signup" \? 12 : 8/);
assert.match(devicesApi, /enforceUserRateLimit/);
assert.match(aiApi, /enforceUserRateLimit/);
assert.ok(aiApi.indexOf("verifyRegisteredDevice(env, user.uid") < aiApi.indexOf('enforceUserRateLimit(env, "ai-request:"'), "AI quota throttle must only be consumed after registered-device verification.");
assert.match(payments, /couponRedemptionLocks/);
assert.match(payments, /enforceUserRateLimit/);
assert.match(payments, /admin_audit_events/);
assert.ok(payments.indexOf("await appendAdminAuditEvent") < payments.indexOf('if (action === "review") return reviewPayment'), "Audit and throttle must run before every payment admin mutation.");
assert.match(questionApi, /appendQuestionBankAuditEvent/);
assert.match(aiLibrary, /appendAiReviewAuditEvent/);
assert.match(auth, /sendEmailVerification/);
assert.match(shared, /\(!user\.email \|\| user\.emailVerified !== true\)/, "Protected APIs must reject accounts without a verified email address.");
assert.match(devicesApi, /\(!user\.email \|\| user\.emailVerified !== true\)/);
assert.match(aiApi, /\(!user\.email \|\| user\.emailVerified !== true\)/);
assert.match(auth, /resendVerificationBtn/);
assert.match(payments, /qrPath: "\/payment-qr\/esewa\.png"/);
assert.match(payments, /qrPath: "\/payment-qr\/khalti\.png"/);
assert.match(payments, /walletId: "9745997040"/);
assert.match(payments, /paymentQrConfigured = true/);
assert.doesNotMatch(payments, /DRMCQ_PAYMENT_METHODS_JSON|DRMCQ_PAYMENT_QR|env\.ASSETS\.fetch/);
assert.match(paymentClient, /image\.setAttribute\("src", imageUrl\)/, "Wallet QR URLs must be cache-busted and assigned by the render helper.");
assert.doesNotMatch(paymentClient, /api\/payment-qr|createObjectURL/);
const paymentDialog = html.match(/<dialog[^>]+id="paymentDialog"[\s\S]*?<\/dialog>/)?.[0] || "";
assert.doesNotMatch(paymentDialog, /9745997040|Sandeep Subedi|assets\/payments\//, "Wallet details and QR paths must not be embedded in the payment dialog.");
assert.doesNotMatch(paymentClient, /Sandeep Subedi|assets\/payments\//, "Personal wallet holder names and public QR paths must not be embedded in client code.");
assert.match(middleware, /X-Content-Type-Options/);
assert.match(middleware, /Strict-Transport-Security/);
assert.match(middleware, /FIREBASE_PROJECT_ID/);
assert.doesNotMatch(middleware + staticHeaders, /drmcq-fe509/, "Preview security headers must not embed the production Firebase project.");
assert.match(middleware, /Referrer-Policy/);
assert.match(middleware, /Permissions-Policy/);
assert.match(middleware, /Content-Security-Policy-Report-Only/);
assert.match(middleware, /X-Robots-Tag/);



const sessionWorker = await read("../device-registry-worker/src/index.js");
assert.match(sessionWorker, /CREATE TABLE IF NOT EXISTS active_sessions/);
assert.match(sessionWorker, /activate-session/);
assert.match(sessionWorker, /check-session/);
assert.match(sessionWorker, /release-session/);
assert.match(sessionWorker, /SESSION_REPLACED/);
assert.match(sessionWorker, /bootstrap-session/, "The first trusted device must be able to claim an uninitialized account session.");
assert.match(sessionWorker, /sessionReleased/, "Sign-out must leave a release marker so another signed-in browser cannot silently reclaim access.");
assert.match(sessionWorker, /sessionActive:\s*result\.sessionActive/, "The device list response must return the active-session status consumed by the frontend.");
assert.match(shared, /action: "check-session"/, "Every protected API request must verify that this registered device owns the active session.");
assert.match(shared, /export async function isDrMCQAdmin/, "Admin exemption must be determined server-side.");
assert.match(shared, /verifyRegisteredDevice\(env, user\.uid, credential, isAdmin\)/, "Verified admins must bypass device-session enforcement.");
assert.match(shared, /user: \{ \.\.\.user, isAdmin \}/, "Protected APIs must carry server-verified admin status.");
assert.match(devicesApi, /auth\.user\.isAdmin\) return json\(\{ ok: true, admin: true, maximumDevices: null/, "Admins must have unlimited devices and concurrent sessions.");
assert.match(aiApi, /isAdmin \? \{ ok: true \} : await verifyRegisteredDevice/, "AI explanations must honor the verified admin exemption.");
assert.match(aiApi, /isAdmin \? \{ request_count: 0 \} : await reserveUserGeneration/, "Administrators must bypass the student per-user AI quota.");
assert.match(payments, /if \(user\.isAdmin\) return json\(\{ error: "ADMIN_PURCHASE_DISABLED"/, "Administrator accounts must not submit Premium purchases.");
assert.match(payments, /record\.startsAt/);
assert.match(payments, /planEnabled/);
assert.match(payments, /premiumScopes/);
assert.match(sessionWorker, /activeDeviceLabel/, "Normal users must be told which registered device currently owns the active session.");
assert.match(sessionWorker, /isActive: row\.credential_hash === activeCredentialHash/, "The device list must identify the active registered device.");
assert.match(auth, /currently connected on " \+ data\.activeDeviceLabel/, "Device switching must name the active device and request confirmation.");
assert.match(auth, /data\.admin === true/, "Admins must bypass device registration and single-session activation.");
assert.match(auth, /DEVICE_ACCESS_TAB_CACHE_TTL_MS = 12 \* 60 \* 60 \* 1000/, "The trusted tab marker should survive same-tab navigation.");
assert.match(auth, /This tab cache is written only after a successful server device bootstrap/, "Cached role restoration must originate from a prior server-verified session.");
assert.doesNotMatch(auth, /roleProbe = await deviceApiRequest\(user, ""\)/, "Routine same-tab restoration must not repeat admin-role lookup.");
assert.match(devicesApi, /requestedAction === "check-session" && CREDENTIAL_PATTERN\.test\(suppliedCredential\)/, "Periodic session heartbeat uses the registered credential without a separate admin lookup.");
assert.match(devicesApi, /if \(!skipAdminLookup\)/, "The server still verifies the admin role during actual sign-in/bootstrap.");
assert.match(auth, /SESSION_SWITCH_CANCELLED/, "Cancelling a device switch must preserve the current session.");
assert.match(devicesApi, /bootstrap-session/, "The Pages device API must expose the one-time session bootstrap action.");
assert.match(devicesApi, /check-session/, "The Pages device API must expose periodic active-session verification.");
assert.match(auth, /action: "activate-session"/, "An explicit sign-in must take over the single active session.");
assert.match(auth, /action: "bootstrap-session"/, "A pre-existing account without a session must be initialized safely.");
assert.match(auth, /action: "release-session"/, "Sign-out must release the active session without deleting the device registration.");
assert.match(auth, /action: "check-session"/, "The browser must periodically detect when another device takes over.");
const authStateListener = auth.slice(auth.indexOf("onAuthStateChanged(auth, async user =>"));
assert.match(auth, /allowSessionBootstrap = false/, "Device restoration must not silently bootstrap an inactive session.");
assert.match(authStateListener, /allowRegistration: takeover/, "Auth restoration must not silently register a new device.");
assert.match(authStateListener, /allowSessionBootstrap: takeover/, "Auth restoration must not silently claim an inactive session.");
assert.match(auth, /!takeover && allowRegistration/, "A restored session must not show an unexpected device-switch confirmation.");
assert.match(auth, /body: \{ action: "activate-session" \} \}\);\s*data = await deviceApiRequest\(user, currentDeviceCredential\)/, "An explicitly confirmed device switch must actually activate this device.");
assert.match(auth, /allowRegistration: true, takeover, allowSessionBootstrap: true/, "Only an explicit device retry may register or bootstrap after auth restoration.");
assert.match(auth, /code === "SESSION_REPLACED"/, "The UI must block a device whose active session was replaced.");
assert.match(auth, /code === "SESSION_NOT_ACTIVE"/, "A released session must require a fresh explicit sign-in or takeover.");


const uploadQuestions = Array.from({ length: 1001 }, (_, index) => ({
  question: "Question " + index,
  options: ["Option A", "Option B", "Option C", "Option D"],
  correct_option: index % 4
}));
const uploadBatches = buildQuestionUploadBatches({
  bankId: "x".repeat(32),
  questions: uploadQuestions,
  topic: "Regression topic"
});
assert.equal(uploadBatches.length, 3, "A 1,001-question import should split into 400, 400 and 201-question batches.");
let nextUploadOrder = 0;
for (const batch of uploadBatches) {
  assert.ok(batch.questions.length <= 400, "A batch must not exceed the server question-count limit.");
  assert.equal(batch.startOrder, nextUploadOrder, "Question batches must retain contiguous order offsets.");
  assert.ok(new TextEncoder().encode(JSON.stringify(batch)).byteLength <= 1_800_000, "A batch must stay below the safe UTF-8 Pages request-body limit.");
  nextUploadOrder += batch.questions.length;
}
assert.equal(nextUploadOrder, uploadQuestions.length, "Batching must preserve every question.");

assert.equal(uploadBatches.flatMap(batch => batch.questions).at(-1).topic, "Regression topic");
const unicodeQuestions = Array.from({ length: 180 }, (_, index) => ({
  question: "नेपाल चिकित्सा प्रश्न ".repeat(220) + index,
  options: ["विकल्प क", "विकल्प ख", "विकल्प ग", "विकल्प घ"],
  correct_option: index % 4
}));
const unicodeBatches = buildQuestionUploadBatches({
  bankId: "x".repeat(32),
  questions: unicodeQuestions,
  topic: "नेपाली विषय"
});
assert.ok(unicodeBatches.length > 1, "Multibyte question text must be split by UTF-8 byte size.");
for (const batch of unicodeBatches) {
  assert.ok(new TextEncoder().encode(JSON.stringify(batch)).byteLength <= 1_800_000,
    "A multilingual upload batch must stay below the UTF-8 request-body limit.");
}
assert.equal(unicodeBatches.flatMap(batch => batch.questions).length, unicodeQuestions.length,
  "Multilingual batching must preserve every question.");

assert.throws(
  () => buildQuestionUploadBatches({
    bankId: "x".repeat(32),
    questions: [{ question: "x".repeat(1_900_000), options: ["A", "B"], correct_option: 0 }],
    topic: "Too large"
  }),
  /too large for a safe upload request/,
  "A single oversized question must be rejected before creating a draft bank."
);
assert.match(auth, /buildQuestionUploadBatches/);
assert.match(auth, /plannedBatches\.map\(batch => \(\{ \.\.\.batch, bankId: created\.id \}\)\)/);

console.log("DrMCQ security invariants passed.");
