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
  assert.match(payments, /mySubscriptions\.filter/);
  assert.match(payments, /Expires /);
  assert.doesNotMatch(payments, /detail\.textContent = Number\.isFinite\(expiry\)[\s\S]*?Expired /);
  assert.match(payments, /pendingPaymentSyncDelay = 30000/);
  assert.match(api, /subscriptionHistory/);
});

test("admin queue queries payment states so old reviewed records cannot hide pending requests", async () => {
  const api = await readFile(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  const payments = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  assert.match(api, /byStatus\("pending"\), byStatus\("approved"\), byStatus\("rejected"\)/);
  assert.match(api, /limit: 1000/);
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
  assert.match(serviceWorker, /const CACHE_NAME = "drmcq-static-v28"/);
  assert.match(serviceWorker, /const cached = await cache\.match\(request\)/);
  assert.doesNotMatch(serviceWorker, /event\.waitUntil\(networkResponse/);
  assert.doesNotMatch(styles, /@import/);
  assert.match(auth, /setInterval\(periodicDeviceVerification, 60000\)/);
  assert.match(auth, /if \(document\.hidden \|\| !auth\?\.currentUser/);
});


test("homepage dashboard keeps progress and bookmarks in a responsive one-column card stack", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  assert.match(html, /id="homeStudyDashboard"/);
  assert.match(html, /id="homeStudyProgressSummary"/);
  assert.match(html, /id="homeBookmarkPlaylistList"/);
  assert.match(html, /id="statsRow"/);
  assert.ok(html.indexOf('id="homeStudyDashboard"') < html.indexOf('id="statsRow"'));
  assert.match(app, /async function loadHomeDashboard/);
  assert.match(app, /listMyExamResults\(\)/);
  assert.match(app, /listMyBookmarks\(\)/);
  assert.match(styles, /\.home-study-dashboard\{\s*display:grid;\s*grid-template-columns:minmax\(0,1fr\)/);
  assert.match(styles, /\.home-study-layout\{\s*display:grid;\s*grid-template-columns:minmax\(0,1\.1fr\) minmax\(280px,\.9fr\)/);
  assert.match(styles, /@media\(max-width:760px\)\{[\s\S]*?\.home-study-layout\{grid-template-columns:1fr/);
  assert.match(html, /#homeStudyDashboard\{\s*display:grid!important;\s*grid-template-columns:minmax\(0,1fr\)!important/);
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
  assert.match(html, /class="[^"]*\bhome-bookmark-card\b[^"]*"/);
  assert.doesNotMatch(html, /id="viewProgressBtn"|id="studyProgressPanel"/);
  assert.match(app, /function renderHomeStudyTrend\(results\)/);
  assert.match(app, /results\.slice\(0,10\)\.slice\(\)\.reverse\(\)/);
  assert.match(app, /if\(item\.scoreVerified!==true\)return null/);
  assert.match(app, /home-study-trend-line/);
  assert.match(app, /renderHomeStudyTrend\(results\)/);
  assert.match(exam, /drmcq-study-progress-updated/);
  assert.match(styles, /\.home-dashboard-card\{[\s\S]*?border-radius:22px/);
  assert.match(styles, /\.home-study-layout\{[\s\S]*?grid-template-columns:minmax\(0,1\.1fr\) minmax\(280px,\.9fr\)/);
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
  const sharedLookup = api.slice(api.indexOf("async function findSharedExplanation"), api.indexOf("async function findRequesterPendingExplanation"));
  assert.match(sharedLookup, /verification_status = 'approved'/);
  assert.doesNotMatch(sharedLookup, /prompt_version\s*=/);
  assert.match(api, /EXPLANATION_AWAITING_REVIEW/);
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
  assert.match(html, /styles\.css\?v=20261216-payment-history-5/);
  assert.match(html, /app\.js\?v=20261216-payment-history-5/);
  assert.match(html, /id="home-dashboard-critical-styles"/);
  assert.ok(html.includes("grid-template-columns:minmax(0,1fr)!important"));
  assert.ok(html.includes("border-radius:24px!important"));
  assert.ok(html.includes("minmax(280px,.9fr)"));
  assert.ok(build.includes("const stylesLinkPattern = /"));
  assert.ok(build.includes("const appScriptPattern = /"));
  assert.match(serviceWorker, /drmcq-static-v28/);
});

test("verified percentage trend falls back to the verified score ratio and draws a marker for one exam", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.match(app, /if\(item\.scoreVerified!==true\)return null/);
  assert.match(app, /value=\(correct\/total\)\*100/);
  assert.match(app, /home-study-trend-point/);
  assert.match(app, /segment\.forEach\(point=>/);
});


test("approved shared explanations survive prompt revisions while pending answers stay private", async () => {
  const api = await readFile(new URL("../../functions/api/ask-explanation.js", import.meta.url), "utf8");
  const lookup = api.slice(api.indexOf("async function findSharedExplanation"), api.indexOf("async function findRequesterPendingExplanation"));
  assert.match(lookup, /WHERE question_hash = \? AND verification_status = 'approved'/);
  assert.doesNotMatch(lookup, /prompt_version\s*=/);
  assert.match(api, /async function findRequesterPendingExplanation/);
  assert.match(api, /g\.requested_by_uid = \?/);
  assert.match(api, /EXPLANATION_AWAITING_REVIEW/);
});

test("AI entitlements merge legacy and modern subscriptions and keep administrator bypass separate", async () => {
  const api = await readFile(new URL("../../functions/api/ask-explanation.js", import.meta.url), "utf8");
  const entitlements = await readFile(new URL("../../functions/_shared/premium-entitlements.js", import.meta.url), "utf8");
  assert.match(api, /import \{ subscriptionRecords \} from "\.\.\/_shared\/premium-entitlements\.js"/);
  assert.match(api, /if \(isAdmin\) return true/);
  assert.match(api, /subscriptionRecords\(fields\)\.some/);
  assert.doesNotMatch(api, /modern\.length \? modern/);
  assert.match(entitlements, /\.\.\.\(Array\.isArray\(userFields\.subscriptions\) \? userFields\.subscriptions : \[\]\)/);
  assert.match(entitlements, /userFields\.subscription \? \[userFields\.subscription\] : \[\]/);
});

test("homepage shows all ten exams in a scrollable list with bookmarks directly below progress", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  assert.match(app, /results\.slice\(0,10\)\.forEach\(result=>/);
  assert.match(styles, /\.home-exam-history-list\{[\s\S]*?max-height:252px[\s\S]*?overflow-y:auto/);
  assert.ok(html.indexOf('class="home-dashboard-card home-study-card"') < html.indexOf('class="home-dashboard-card home-bookmark-card"'));
  assert.match(html, /styles\.css\?v=20261216-payment-history-5/);
  assert.match(html, /app\.js\?v=20261216-payment-history-5/);
});


test("Dr Saab supplied artwork is installed with high-resolution, correctly typed image assets", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const profile = await readFile(new URL("../../assets/images/dr-saab-profile-v4.webp", import.meta.url));
  const icon = await readFile(new URL("../../assets/icons/dr-saab-icon-v4.png", import.meta.url));
  assert.ok(app.includes('src="./assets/icons/dr-saab-icon.svg?v=20261216-practice-controls-2"'));
  assert.ok(html.includes("dr-saab-profile-v4.webp?v=20261216-user-image-v4"));
  assert.ok(profile.length > 9000);
  assert.deepEqual([...profile.subarray(0, 4)], [82, 73, 70, 70]);
  assert.deepEqual([...icon.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(icon.readUInt32BE(16), 331);
  assert.equal(icon.readUInt32BE(20), 384);
  assert.ok(html.includes("dr-saab-icon.svg?v=20261216-practice-controls-2"));
});

test("wallet QR images stay visible even when subscription prices are not configured", async () => {
  const client = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const esewa = await readFile(new URL("../../payment-qr/esewa.png", import.meta.url));
  const khalti = await readFile(new URL("../../payment-qr/khalti.png", import.meta.url));
  assert.ok(client.includes('const QR_ASSET_VERSION = "20261216-wallet-qr-v2"'));
  assert.ok(client.includes('image.classList.remove("hidden")'));
  assert.ok(client.includes("paymentMethods = normalizePaymentMethods(data.paymentMethods)"));
  assert.ok(api.includes('if (typeof value === "string" && value.trim()) method[field] = value.trim()'));
  assert.ok(api.includes("settings.configured && program"));
  assert.ok(html.includes("payment-qr/esewa.png?v=20261216-wallet-qr-v2"));
  assert.deepEqual([...esewa.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual([...khalti.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
});

test("unresolved account identity is never rendered as a Free account", async () => {
  const client = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  assert.ok(client.includes("Checking whether this account is Free or Premium"));
  assert.ok(client.includes("Free account · no active Premium subscription"));
  assert.ok(client.includes("Administrator account · full course access"));
  assert.ok(client.includes("paymentIdentityError = error?.message"));
  assert.ok(api.includes("getPaymentSettingsForRead(env)"));
  assert.ok(api.includes("getMySubscription(env, user.uid)"));
  assert.ok(auth.includes("12 * 60 * 60 * 1000"));
  assert.ok(auth.includes("This tab cache is written only after a successful server device bootstrap."));
  assert.ok(!auth.includes('roleProbe = await deviceApiRequest(user, "")'));
  assert.ok(client.includes("PAYMENT_IDENTITY_CACHE_TTL_MS"));
  assert.ok(client.includes("restorePaymentIdentityCache(uid)"));
  assert.ok(client.includes("if (!code) {"));
  assert.ok(client.includes('paymentApi("mine")'));
  assert.ok(client.includes("refreshPaymentHistory({ force: true })"));
});


test("practice mode supports Previous and preserves selected answers while navigating", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const exam = await readFile(new URL("../../exam-mode.js", import.meta.url), "utf8");
  assert.ok(app.includes("let practiceAnswers = {};"));
  assert.ok(app.includes("practiceAnswers[questionIndex]"));
  assert.ok(app.includes('$("#prevQuestion").classList.toggle("hidden",questionIndex===0)'));
  assert.ok(exam.includes("if(ctx.questionIndex>0&&ctx.activeQuestions?.length)"));
});

test("bulk practice view provides interactive choices and saves answers by question", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.ok(app.includes("function selectBulkPracticeOption(questionNumber,optionIndex)"));
  assert.ok(app.includes('row.addEventListener("click",()=>selectBulkPracticeOption(index,optionIndex))'));
  assert.ok(app.includes("Object.prototype.hasOwnProperty.call(practiceAnswers,index)"));
  assert.ok(app.includes("practiceAnswers[questionNumber]=optionIndex"));
});

test("Exam Mode flags unanswered questions and lets students jump to any question", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  assert.ok(html.includes('id="examQuestionNavigator"'));
  assert.ok(html.includes('id="examQuestionNavigatorGrid"'));
  assert.ok(app.includes("function renderExamQuestionNavigator()"));
  assert.ok(app.includes('hasAnswer?"is-answered":"is-unanswered"'));
  assert.ok(app.includes('status.textContent=hasAnswer?"✓":"!"'));
  assert.ok(styles.includes(".exam-question-nav-item.is-unanswered"));
  assert.ok(styles.includes(".exam-question-nav-item.is-answered"));
});

test("Dr Saab icon uses transparent SVG and remains visible in dark mode", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  const icon = await readFile(new URL("../../assets/icons/dr-saab-icon.svg", import.meta.url), "utf8");
  assert.ok(html.includes("dr-saab-icon.svg?v=20261216-practice-controls-2"));
  assert.ok(app.includes("dr-saab-icon.svg?v=20261216-practice-controls-2"));
  assert.ok(icon.includes('fill="#111111"'));
  assert.ok(styles.includes("body.dark .ask-drsaab-icon{filter:invert(1)}"));
});


test("Previous uses a synchronous practice handler and is rebound on every question render", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.ok(app.includes("function previousQuestion(){"));
  assert.ok(app.includes('$("#prevQuestion").onclick=previousQuestion;'));
  assert.ok(app.includes("if(questionIndex<=0||!activeQuestions.length)return;"));
  assert.ok(app.includes("questionIndex--;"));
});

test("bulk practice immediately highlights correct and incorrect options without a show-answers toggle", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  assert.ok(app.includes("const answerRevealed=isSubmittedReview||selected!==null;"));
  assert.ok(app.includes('row.classList.add("is-incorrect")'));
  assert.ok(app.includes("if(isSubmittedReview||selected!==null)"));
  assert.ok(!html.includes('id="bulkShowAnswersToggle"'));
  assert.ok(!app.includes('$("#bulkShowAnswersToggle").addEventListener'));
});

test("exam question navigator uses a compact responsive footprint", async () => {
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
  assert.ok(styles.includes(".exam-question-nav-item{min-height:23px;height:23px"));
  assert.ok(styles.includes("grid-template-columns:repeat(16,minmax(0,1fr))"));
  assert.ok(styles.includes("grid-template-columns:repeat(10,minmax(0,1fr))"));
});


test("payment plan selection is local unless a coupon needs server validation", async () => {
  const client = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const open = client.slice(client.indexOf("async function openPaymentDialog"), client.indexOf("function openSubscriptionFor"));
  const quote = client.slice(client.indexOf("async function refreshQuote"), client.indexOf("function populateYearOptions"));
  assert.ok(quote.includes("if (!code)"));
  assert.ok(quote.includes("baseAmountNPR"));
  assert.ok(!open.includes("await refreshPaymentData()"));
  assert.ok(open.includes("refreshPaymentHistory()"));
});

test("account panel displays only active subscriptions and does not re-check role on open", async () => {
  const payments = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const auth = await readFile(new URL("../../firebase-auth.js", import.meta.url), "utf8");
  const summary = payments.slice(payments.indexOf("function renderAccountSubscriptionSummary"), payments.indexOf("function renderPremiumBadge"));
  const accountButton = auth.slice(auth.indexOf('$("#authOpenBtn").addEventListener'), auth.indexOf("function setAuthMode"));
  assert.ok(summary.includes("mySubscriptions.filter"));
  assert.ok(summary.includes('state.textContent = "Active"'));
  assert.ok(!summary.includes('"Expired "'));
  assert.ok(!accountButton.includes("updateAdminVisibility(auth.currentUser)"));
  assert.ok(!accountButton.includes("refreshRegisteredDevices({ quiet: true })"));
  assert.ok(payments.includes("if (paymentIdentityResolved && lastPaymentIdentityUid === uid)"));
});

test("homepage dashboard reuses a five-minute per-tab cache on About-to-Home navigation", async () => {
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.ok(app.includes("HOME_DASHBOARD_CACHE_TTL_MS = 5 * 60 * 1000"));
  assert.ok(app.includes("sessionStorage.setItem(HOME_DASHBOARD_CACHE_KEY"));
  assert.ok(app.includes("if(!force)"));
  assert.ok(app.includes("loadHomeDashboard()"));
});


test("bookmark dashboard does not render a duplicate sign-in button and hides stale CTA on cache reuse", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../../app.js", import.meta.url), "utf8");
  assert.doesNotMatch(html, /id="homeBookmarkSignIn"/);
  assert.doesNotMatch(app, /homeBookmarkSignIn/);
  const dashboard = app.slice(app.indexOf("async function loadHomeDashboard"), app.indexOf("async function clearBookmarkPlaylist"));
  assert.ok(dashboard.indexOf('$("#homeStudySignIn")?.classList.add("hidden")') <
    dashboard.indexOf("if(!force&&homeDashboardLastUid===uid"));
});

test("reviewed payment history has working one-week, one-month and six-month date windows", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
  const payments = await readFile(new URL("../../payments.js", import.meta.url), "utf8");
  const api = await readFile(new URL("../../functions/api/payments.js", import.meta.url), "utf8");
  for (const range of ["week", "month", "six-months"]) {
    assert.ok(html.includes('data-payment-history-range="' + range + '"'));
    assert.ok(payments.includes('"' + range + '"'));
  }
  assert.ok(payments.includes("function reviewedHistoryCutoff"));
  assert.ok(payments.includes("request.reviewedAt || request.createdAt ||"));
  assert.ok(payments.includes("reviewedHistoryRange = button.dataset.paymentHistoryRange"));
  assert.ok(payments.includes("Older statements remain securely stored, but are hidden from this view."));
  assert.ok(api.includes("limit: 1000"));
});
