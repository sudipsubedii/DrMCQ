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
  assert.match(serviceWorker, /const CACHE_NAME = "drmcq-static-v20"/);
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
  assert.match(styles, /\.home-study-dashboard\{[\s\S]*?grid-template-columns:minmax\(0,1fr\)/);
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


test("homepage study progress is boxed and graphs the ten most recent verified exam percentages", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const exam = await readFile(new URL("../../exam-mode.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  assert.match(html, /id="homeStudyTrendChart"/);
  assert.match(html, /class="home-study-layout"/);
  assert.match(html, /class="home-bookmark-card"/);
  assert.doesNotMatch(html, /id="viewProgressBtn"|id="studyProgressPanel"/);
  assert.match(app, /function renderHomeStudyTrend\(results\)/);
  assert.match(app, /results\.slice\(0,10\)\.slice\(\)\.reverse\(\)/);
  assert.match(app, /item\.scoreVerified===true&&Number\.isFinite\(value\)/);
  assert.match(app, /home-study-trend-line/);
  assert.match(app, /renderHomeStudyTrend\(results\)/);
  assert.match(exam, /drmcq-study-progress-updated/);
  assert.match(styles, /\.home-dashboard-card\{[\s\S]*?border-radius:22px/);
  assert.match(styles, /\.home-study-layout\{[\s\S]*?grid-template-columns:minmax\(0,1\.2fr\) minmax\(215px,\.8fr\)/);
  assert.match(styles, /\.home-study-trend-line\{[\s\S]*?stroke:var\(--green\)/);
  assert.match(styles, /\.home-bookmark-playlist-row\{[\s\S]*?border-radius:12px/);
});

test("the account panel no longer contains a separate study-progress control", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.doesNotMatch(html, /id="viewProgressBtn"|id="studyProgressPanel"|id="refreshExamHistory"/);
  assert.doesNotMatch(app, /viewProgressBtn|studyProgressPanel|refreshExamHistory/);
});

test("Dr Saab looks up shared explanations before reserving a new AI generation", async () => {
  const api = await readFile(new URL("../../functions/api/ask-explanation.js", import.meta.url), "utf8");
  const cached = api.indexOf("cached = await findSharedExplanation");
  const cachedReturn = api.indexOf("if (cached)");
  const quotaReservation = api.indexOf("await reserveUserGeneration", cachedReturn);
  const modelCall = api.indexOf("env.AI.run(MODEL", cachedReturn);
  assert.ok(cached >= 0 && cachedReturn > cached, "The saved explanation lookup and cached response must exist.");
  assert.ok(quotaReservation > cachedReturn, "Shared library results must be returned before new-generation quota reservation.");
  assert.ok(modelCall > cachedReturn, "Shared library results must be returned before calling the AI model.");
  assert.match(api, /WHERE question_hash = \? AND prompt_version = \?/);
  assert.match(api, /INSERT OR IGNORE INTO ai_explanations/);
  assert.match(api, /if \(cached\?\.rejected\)/);
});

test("homepage bookmark clear asks for confirmation and refreshes its saved-count message after deletion", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../../functions/api/bookmarks.js", import.meta.url), "utf8");
  assert.match(app, /async function clearBookmarkPlaylist/);
  assert.match(app, /if\(!window\.confirm\(message\)\)return/);
  assert.match(app, /clearMyBookmarkPlaylist\(program,year,subject\)/);
  assert.match(app, /homeBookmarkMessage/);
  assert.match(auth, /async function clearMyBookmarkPlaylist/);
  assert.match(api, /url\.searchParams\.get\("clearPlaylist"\)==="true"/);
  assert.match(api, /batch\.map\(document=>\(\{delete:document\.name\}\)\)/);
});


test("dashboard critical CSS and asset versioning prevent a stale service worker from hiding the cards and chart", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const build = await readFile(new URL("../../scripts/build.mjs", import.meta.url), "utf8");
  const serviceWorker = await readFile(new URL("../../sw.js", import.meta.url), "utf8");
  assert.match(html, /styles\.css\?v=20261215-dashboard-cards-3/);
  assert.match(html, /app\.js\?v=20261215-dashboard-chart-3/);
  assert.match(html, /id="home-dashboard-critical-styles"/);
  assert.ok(html.includes("grid-template-columns:repeat(2,minmax(0,1fr))!important"));
  assert.ok(html.includes("border-radius:24px!important"));
  assert.ok(html.includes("minmax(225px,.8fr)"));
  assert.ok(build.includes("const stylesLinkPattern = /"));
  assert.ok(build.includes("const appScriptPattern = /"));
  assert.match(serviceWorker, /drmcq-static-v20/);
});

test("verified percentage trend falls back to the verified score ratio and draws a marker for one exam", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.match(app, /if\(item\.scoreVerified!==true\)return null/);
  assert.match(app, /value=\(correct\/total\)\*100/);
  assert.match(app, /home-study-trend-point/);
  assert.match(app, /segment\.forEach\(point=>/);
});


test("AI entitlement checks include legacy records even when modern subscriptions exist for another scope", () => {
  const now = "2026-12-15T00:00:00.000Z";
  const fields = {
    subscriptions: [{ status: "active", program: "MBBS", year: 2, expiresAt: "2027-06-01T00:00:00.000Z" }],
    subscription: { status: "active", program: "BDS", year: 1, expiresAt: "2027-04-01T00:00:00.000Z" }
  };
  const active = activeEntitlements(fields, Date.parse(now));
  assert.equal(active.some(item => item.program === "MBBS" && item.year === 2), true);
  assert.equal(active.some(item => item.program === "BDS" && item.year === 1), true);
});

test("legacy and modern Premium entitlements use the same resolver in Dr Saab and course access", async () => {
  const ask = await readFile(new URL("../../functions/api/ask-explanation.js", import.meta.url), "utf8");
  const banks = await readFile(new URL("../../functions/api/question-banks.js", import.meta.url), "utf8");
  assert.match(ask, /import \{ activeEntitlements \} from "\.\.\/\_shared\/premium-entitlements\.js"/);
  assert.match(ask, /activeEntitlements\(fields\)\.some/);
  assert.doesNotMatch(ask, /const records = modern\.length/);
  assert.match(banks, /return activeEntitlements\(fields\)/);
});

test("account role stays in a checking state until bootstrap resolves Admin, Premium or Free", async () => {
  const payments = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.match(payments, /function getScopeAccessState\(program, year\)/);
  assert.match(payments, /if \(uid && \(!paymentIdentityResolved \|\| paymentIdentityUid !== uid\)\) return "checking"/);
  assert.match(payments, /paymentIdentityResolved = Boolean\(paymentIdentityUid\)/);
  assert.match(payments, /paymentIdentityUid = currentUser\?\.uid \|\| ""/);
  assert.doesNotMatch(payments, /paymentIdentityResolved = true;\s*renderPremiumBadge\(\)/);
  assert.match(payments, /getAccessState: \(program, year\) => getScopeAccessState/);
  assert.match(payments, /if \(!uid\) \{[\s\S]*?paymentIdentityResolved = true;[\s\S]*?renderPremiumBadge\(\);/);
  assert.match(auth, /document\.documentElement\.dataset\.drmcqPaymentsAdmin = "false"/);
  assert.match(auth, /const knownAdmin = Boolean/);
  assert.match(app, /function courseAccessState\(program,year\)/);
  assert.match(app, /accessState==="checking"/);
  assert.match(app, /const visibleBanks=isAdmin\?adminBanks:cloudBanks/);
});

test("admin approval resolves reports but leaves approved explanations reusable by students", async () => {
  const library = await readFile(new URL("../../functions/api/ai-library.js", import.meta.url), "utf8");
  const ask = await readFile(new URL("../../functions/api/ask-explanation.js", import.meta.url), "utf8");
  assert.match(library, /review_state TEXT NOT NULL DEFAULT 'open'/);
  assert.match(library, /ALTER TABLE ai_explanation_reports ADD COLUMN review_state/);
  assert.match(library, /review_state = 'open'/);
  assert.match(library, /review_state = 'resolved'/);
  assert.match(library, /env\.DB\.batch\(\[/);
  assert.match(library, /ON CONFLICT \(explanation_id, reporter_uid\) DO UPDATE SET/);
  assert.match(library, /reportsResolved/);
  const lookup = ask.slice(ask.indexOf("async function findSharedExplanation"), ask.indexOf("async function readUserDailyUsage"));
  assert.match(lookup, /verification_status === "rejected"/);
  assert.match(lookup, /approved.*active, reusable library entry/);
  assert.match(lookup, /return parseExplanationRow\(row\)/);
});

test("dashboard keeps recent exams scrollable and places bookmarks below Study progress", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  const worker = await readFile(new URL("../../sw.js", import.meta.url), "utf8");
  assert.match(app, /results\.slice\(0,10\)\.forEach\(result=>\{/);
  assert.match(html, /styles\.css\?v=20261215-role-review-scroll-4/);
  assert.match(html, /app\.js\?v=20261215-role-review-access-4/);
  assert.match(html, /grid-template-columns:minmax\(0,1fr\)!important/);
  assert.match(html, /max-height:248px!important/);
  assert.ok(html.indexOf('class="home-study-card"') < html.indexOf('class="home-bookmark-card"'));
  assert.match(styles, /\.home-study-dashboard\{[\s\S]*?grid-template-columns:minmax\(0,1fr\)/);
  assert.match(styles, /\.home-exam-history-list\{[\s\S]*?max-height:248px/);
  assert.match(worker, /drmcq-static-v20/);
});
