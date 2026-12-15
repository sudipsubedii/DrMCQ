import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { activeEntitlements, addCalendarMonths, createSubscriptionEntitlement, subscriptionRecords } from "../../functions/_shared/premium-entitlements.js";

test("legacy and current subscription records are both preserved and deduplicated", () => {
  const current = { status: "active", program: "BDS", year: 1, paymentRequestId: "paid-request", expiresAt: "2027-01-01T00:00:00.000Z" };
  const fields = { subscriptions: [current], subscription: { ...current } };
  assert.equal(subscriptionRecords(fields).length, 1);
  assert.deepEqual(activeEntitlements(fields, Date.parse("2026-12-01T00:00:00.000Z")), [current]);
  assert.deepEqual(activeEntitlements(fields, Date.parse(current.expiresAt)), []);
});

test("renewal extends from the latest valid same-scope expiry and removes duplicate scope records", () => {
  const now = "2026-12-01T00:00:00.000Z";
  const records = [
    { status: "active", program: "BDS", year: 1, expiresAt: "2027-01-01T00:00:00.000Z" },
    { status: "active", program: "BDS", year: 1, expiresAt: "2027-03-01T00:00:00.000Z" },
    { status: "active", program: "MBBS", year: 2, expiresAt: "2027-02-01T00:00:00.000Z" }
  ];
  const result = createSubscriptionEntitlement(records, { program: "BDS", year: 1, durationMonths: 1 }, "new-payment", now);
  assert.equal(result.entitlement.expiresAt, "2027-04-01T00:00:00.000Z");
  assert.equal(result.subscriptions.filter(item => item.program === "BDS" && item.year === 1).length, 1);
  assert.equal(result.subscriptions.some(item => item.program === "MBBS"), true);
});

test("replaying the same approval request does not extend entitlement twice", () => {
  const prior = { status: "active", program: "BDS", year: 1, paymentRequestId: "same-request", expiresAt: "2027-01-01T00:00:00.000Z" };
  const result = createSubscriptionEntitlement([prior], { program: "BDS", year: 1, durationMonths: 1 }, "same-request", "2026-12-01T00:00:00.000Z");
  assert.equal(result.entitlement, prior);
  assert.deepEqual(result.subscriptions, [prior]);
});

test("calendar-month expiry clamps to the last day and remains on UTC boundaries", () => {
  assert.equal(addCalendarMonths("2027-01-31T00:00:00.000Z", 1), "2027-02-28T00:00:00.000Z");
  assert.equal(addCalendarMonths("2028-01-31T00:00:00.000Z", 1), "2028-02-29T00:00:00.000Z");
});

test("admin payments use separate searchable sections while backend audit writes remain enabled", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const payments = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  assert.match(html, /id="paymentAdminPendingPanel"/);
  assert.match(html, /id="paymentAdminReviewedPanel"/);
  assert.match(html, /id="paymentAdminSettingsPanel"/);
  assert.match(html, /id="paymentAdminSearch"/);
  assert.doesNotMatch(html, /id="adminAuditList"|Administrator audit trail/);
  assert.match(payments, /request\.transactionReference/);
  assert.match(api, /appendAdminAuditEvent/);
});

test("one fixed ten-question sample replaces per-course preview quotas", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const banks = await readFile(new URL("../../functions/api/question-banks.js", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  assert.match(app, /const openYear=\(\)=>renderSubjects\(program,String\(y\)\)/);
  assert.match(app, /function createFreeSamplePanel\(\)/);
  assert.match(app, /async function startFreeSamplePreview\(\)/);
  assert.match(app, /loadFreeSampleQuestions\(\)/);
  assert.match(banks, /const FREE_SAMPLE_QUESTION_LIMIT = 10/);
  assert.match(banks, /action === "free-sample"/);
  assert.match(banks, /slice\(0, FREE_SAMPLE_QUESTION_LIMIT\)/);
  assert.doesNotMatch(banks, /DEMO_PREVIEW_LIMIT|preview-year|demoAccess/);
  assert.match(auth, /freeSampleCacheExpiresAt = Date\.now\(\) \+ 60000/);
});

test("approved subscription status and expiry are surfaced in the student profile", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const payments = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  assert.match(html, /id="accountSubscriptionSummary"/);
  assert.match(payments, /function renderAccountSubscriptionSummary\(\)/);
  assert.match(payments, /mySubscriptionHistory/);
  assert.match(payments, /Expires /);
  assert.match(payments, /Expired /);
  assert.match(payments, /pendingPaymentSyncDelay = 5000/);
  assert.match(api, /subscriptionHistory/);
});

test("admin queue queries payment states so old reviewed records cannot hide pending requests", async () => {
  const api = await readFile(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  const payments = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  assert.match(api, /byStatus\("pending"\), byStatus\("approved"\), byStatus\("rejected"\)/);
  assert.match(api, /status === "pending" \? 1000 : 100/);
  assert.match(payments, /scheduleAdminQueueRefresh\(\)/);
  assert.match(payments, /replaceChildrenIfPresent/);
});

test("topic question counts are indexed once instead of rescanning every bank per topic", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.match(app, /function rebuildTopicQuestionCountIndex\(\)/);
  assert.match(app, /if\(!topicQuestionCountIndexReady\)rebuildTopicQuestionCountIndex\(\)/);
  assert.match(app, /function invalidateTopicQuestionCounts\(\)/);
});


test("cached static assets are served without redundant background network requests", async () => {
  const serviceWorker = await readFile(new URL("../../sw.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  assert.match(serviceWorker, /const CACHE_NAME = "drmcq-static-v17"/);
  assert.match(serviceWorker, /const cached = await cache\.match\(request\)/);
  assert.doesNotMatch(serviceWorker, /event\.waitUntil\(networkResponse/);
  assert.doesNotMatch(styles, /@import/);
  assert.match(auth, /setInterval\(periodicDeviceVerification, 60000\)/);
  assert.match(auth, /if \(document\.hidden \|\| !auth\?\.currentUser/);
});


test("homepage dashboard reuses private progress and bookmarks in two responsive panels", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  assert.match(html, /id="homeStudyDashboard"/);
  assert.match(html, /id="homeStudyProgressSummary"/);
  assert.match(html, /id="homeBookmarkPlaylistList"/);
  assert.match(html, /id="statsRow"/);
  assert.ok(html.indexOf('id="homeStudyDashboard"') < html.indexOf('id="statsRow"'));
  assert.match(app, /async function loadHomeDashboard/);
  assert.match(app, /listMyExamResults()/);
  assert.match(app, /listMyBookmarks()/);
  assert.match(styles, /\.home-study-dashboard\{[\s\S]*?grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(styles, /@media\(max-width:760px\)\{[\s\S]*?\.home-study-dashboard\{grid-template-columns:1fr/);
});

test("bookmark playlist clearing requires confirmation and deletes only matching saved MCQs", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../../functions/api/bookmarks.js", import.meta.url), "utf8");
  assert.match(app, /async function clearBookmarkPlaylist/);
  assert.match(app, /if\(!window\.confirm\(message\)\)return/);
  assert.match(app, /This action cannot be undone/);
  assert.match(auth, /async function clearMyBookmarkPlaylist/);
  assert.match(api, /clearPlaylist/);
  assert.match(api, /batch\.map\(document=>\(\{delete:document\.name\}\)\)/);
  assert.match(app, /The playlist has been removed/);
});

test("Dr Saab admin queue only lists student reports and supports editing, approval and withdrawal", async () => {
  const api = await readFile(new URL("../../functions/api/ai-library.js", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  const admin = await readFile(new URL("../../admin-tools.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  assert.match(api, /const allowedStatuses = \["reported"\]/);
  assert.match(api, /EXISTS \(SELECT 1 FROM ai_explanation_reports/);
  assert.match(api, /reports: reportMap\.get/);
  assert.match(api, /body\?\.action === "edit"/);
  assert.match(auth, /async function editAiExplanation/);
  assert.match(admin, /Student reports \(/);
  assert.match(admin, /data-ai-edit/);
  assert.match(admin, /Approve & keep visible/);
  assert.match(admin, /Withdraw/);
  assert.match(html, /Student reports only/);
  assert.doesNotMatch(html, /Published, not reviewed/);
});

test("About, Privacy and Terms are built as official full-page resources", async () => {
  const build = await readFile(new URL("../../scripts/build.mjs", import.meta.url), "utf8");
  for (const file of ["about.html", "privacy.html", "terms.html"]) {
    const html = await readFile(new URL("../../" + file, import.meta.url), "utf8");
    assert.match(html, /alt="DrMCQ official logo"/);
    assert.match(html, /Back to DrMCQ/);
    assert.match(html, /href="\.\/"/);
    assert.match(build, new RegExp('"'+file.replace(".","\\.")+'"'));
  }
});
