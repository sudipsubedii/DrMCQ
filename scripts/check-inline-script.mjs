import fs from "node:fs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

const html = fs.readFileSync("index.html", "utf8");
for (const file of ["app.js", "exam-mode.js", "admin-tools.js", "payments-loader.js", "firebase-auth.js", "runtime.js", "json-import-worker.js", "functions/api/bookmarks.js", "functions/api/question-banks.js", "functions/api/ai-library.js", "functions/api/ask-explanation.js"]) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) throw new Error("Syntax check failed for " + file + ": " + (result.stderr || result.stdout));
}

const selectorIterationFiles = ["app.js", "admin-tools.js", "exam-mode.js", "payments.js", "firebase-auth.js"];
const singleElementForEachPattern = /(?<!\$)(?:ctx\.)?\$\([^)]*\)\s*\.forEach\s*\(/;
if (!singleElementForEachPattern.test('ctx.$("#tabs").forEach(run)') ||
    singleElementForEachPattern.test('ctx.$$("#tabs").forEach(run)')) {
  throw new Error("The selector regression check is not distinguishing $() from $$().");
}
for (const file of selectorIterationFiles) {
  const source = fs.readFileSync(file, "utf8");
  if (singleElementForEachPattern.test(source)) {
    throw new Error(file + " calls .forEach() on the single-element $() selector. Use $$() for collections.");
  }
}
const aiLibraryApiSource = fs.readFileSync("functions/api/ai-library.js", "utf8");
const aiLibraryAdminSource = fs.readFileSync("admin-tools.js", "utf8");
const aiLibraryHtmlSource = fs.readFileSync("index.html", "utf8");
if (!aiLibraryApiSource.includes('action === "folders"') ||
    !aiLibraryApiSource.includes("GROUP BY q.program, q.academic_year, q.subject, q.topic") ||
    !aiLibraryApiSource.includes("LIMIT ? OFFSET ?") ||
    !aiLibraryAdminSource.includes('event.target.closest("[data-ai-folder]")') ||
    !aiLibraryAdminSource.includes('ctx.$("#aiLibraryBreadcrumbs")?.addEventListener("click"') ||
    !aiLibraryAdminSource.includes('event.target.closest("[data-ai-load-more]")') ||
    !aiLibraryHtmlSource.includes('id="aiLibraryBreadcrumbs"')) {
  throw new Error("The AI explanation library must use Programme > Year > Subject > Topic folders with paginated topic results and working breadcrumbs.");
}
const askAiQuotaSource = fs.readFileSync("functions/api/ask-explanation.js", "utf8");
if (!askAiQuotaSource.includes("FREE_DAILY_GENERATION_LIMIT = 5") ||
    !askAiQuotaSource.includes("PREMIUM_DAILY_GENERATION_LIMIT = 100") ||
    !askAiQuotaSource.includes("const dailyLimit = isAdmin ? Number.MAX_SAFE_INTEGER : (premiumAccess ? PREMIUM_DAILY_GENERATION_LIMIT : FREE_DAILY_GENERATION_LIMIT);") ||
    !askAiQuotaSource.includes("isAdmin ? { request_count: 0 } : await reserveUserGeneration(env.DB, kathmanduDate, user.uid, dailyLimit)")) {
  throw new Error("AI explanations must enforce five new generations for Free, 100 for Premium, and bypass per-user quotas for verified admins.");
}
if (!askAiQuotaSource.includes("if (cached)") || askAiQuotaSource.indexOf("if (cached)") > askAiQuotaSource.indexOf("const dailyLimit")) {
  throw new Error("Saved AI explanations must be returned before applying new-generation quotas.");
}
const aiLibraryMarkup = fs.readFileSync("index.html", "utf8");
const premiumModalMarkup = aiLibraryMarkup.slice(aiLibraryMarkup.indexOf('id="paymentDialog"'));
if (!premiumModalMarkup.includes("Up to 100 new Dr Saab explanations per day") ||
    !premiumModalMarkup.includes("shared free AI capacity")) {
  throw new Error("Premium checkout must disclose its daily AI explanation allowance and shared free-capacity constraint.");
}
const aiLibraryFilterStart = aiLibraryMarkup.indexOf('id="aiLibraryStatusFilter"');
const aiLibraryFilterEnd = aiLibraryMarkup.indexOf("</select>", aiLibraryFilterStart);
const aiLibraryFilterMarkup = aiLibraryFilterStart >= 0 && aiLibraryFilterEnd > aiLibraryFilterStart
  ? aiLibraryMarkup.slice(aiLibraryFilterStart, aiLibraryFilterEnd)
  : "";
if (!aiLibraryFilterMarkup.includes('<option value="reported" selected>Student reports only</option>') ||
    aiLibraryFilterMarkup.includes('value="all"') ||
    !aiLibraryHtmlSource.includes("Student-reported explanations")) {
  throw new Error("The Dr Saab admin library must show only student-reported explanations.");
}
const aiLibraryApi = fs.readFileSync("functions/api/ai-library.js", "utf8");
const aiLibraryAdmin = fs.readFileSync("admin-tools.js", "utf8");
if (!aiLibraryApi.includes('const allowedStatuses = ["reported"]') ||
    !aiLibraryApi.includes("reports: reportMap.get") ||
    !aiLibraryApi.includes('body?.action === "edit"') ||
    !aiLibraryAdmin.includes("ctx.editAiExplanation") ||
    !aiLibraryAdmin.includes("Approve & keep visible") ||
    !aiLibraryAdmin.includes("Withdraw")) {
  throw new Error("Reported Dr Saab explanations must support admin editing, approval, and withdrawal.");
}
const homepageAppSource = fs.readFileSync("app.js", "utf8");
const bookmarkApi = fs.readFileSync("functions/api/bookmarks.js", "utf8");
if (!bookmarkApi.includes('url.searchParams.get("clearPlaylist")==="true"') ||
    !bookmarkApi.includes("batch.map(document=>({delete:document.name}))") ||
    !homepageAppSource.includes("async function clearBookmarkPlaylist") ||
    !homepageAppSource.includes("This action cannot be undone")) {
  throw new Error("Bookmark playlist clearing must be confirmed by the student and deleted securely on the server.");
}
if (!aiLibraryMarkup.includes('id="homeStudyDashboard"') ||
    !aiLibraryMarkup.includes('id="homeStudyProgressSummary"') ||
    !aiLibraryMarkup.includes('id="homeBookmarkPlaylistList"') ||
    !homepageAppSource.includes("async function loadHomeDashboard") ||
    !homepageAppSource.includes("drmcq-study-progress-updated")) {
  throw new Error("Homepage study progress and bookmark playlists must reuse the signed-in student's saved data.");
}
if (!aiLibraryMarkup.includes('href="./about.html"') ||
    !fs.existsSync("about.html") ||
    !fs.readFileSync("about.html", "utf8").includes('alt="DrMCQ official logo"') ||
    !fs.readFileSync("privacy.html", "utf8").includes('alt="DrMCQ official logo"') ||
    !fs.readFileSync("terms.html", "utf8").includes('alt="DrMCQ official logo"')) {
  throw new Error("About, Privacy and Terms must be full pages with the official DrMCQ logo.");
}
const productionAiMigration = fs.readFileSync("migrations/0001_production_ai_library.sql", "utf8");
const previewAiMigration = fs.readFileSync("migrations/0001_preview_ai_library.sql", "utf8");
for (const [name, migration] of [["Production", productionAiMigration], ["Preview", previewAiMigration]]) {
  if (!/INSERT OR IGNORE INTO ai_service_config\s*\(config_id\)\s*VALUES\s*\(1\)/i.test(migration)) {
    throw new Error(name + " D1 migration must seed the default AI service configuration row.");
  }
}
const sharedAiSource = fs.readFileSync("functions/api/ask-explanation.js", "utf8");
if (sharedAiSource.includes("OPENAI_API_KEY") || sharedAiSource.includes("api.openai.com")) {
  throw new Error("The shared DrMCQ AI route must not depend on a paid OpenAI API.");
}
if (!sharedAiSource.includes('const MODEL = "@cf/zai-org/glm-4.7-flash"') ||
    !sharedAiSource.includes("env.AI.run(MODEL") ||
    !sharedAiSource.includes("findSharedExplanation") ||
    !sharedAiSource.includes("ai_explanations")) {
  throw new Error("The shared explanation route must use Workers AI and the D1 answer library.");
}
if (!sharedAiSource.includes("premiumAccess = await hasActiveCourseYearAccess") ||
    sharedAiSource.indexOf("if (cached)") > sharedAiSource.indexOf("premiumAccess = await hasActiveCourseYearAccess")) {
  throw new Error("Cached shared explanations must be returned before verifying Premium for new generation.");
}
let checked = 0;
for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
  const attributes = match[1] || "";
  const source = match[2] || "";
  if (/\bsrc\s*=/.test(attributes)) continue;
  if (/\btype\s*=\s*["']application\/json["']/i.test(attributes)) continue;
  new vm.Script(source, { filename: "index.html:inline-script-" + (++checked) });
}
if (!checked) console.log("No inline JavaScript scripts remain; app.js syntax checked separately.");

const appSource = fs.readFileSync("app.js", "utf8");
const indexSource = fs.readFileSync("index.html", "utf8");
const curriculumSource = fs.readFileSync("curriculum.json", "utf8");
const curriculumData = JSON.parse(curriculumSource);
const appCssSource = fs.readFileSync("app.css", "utf8");
if (!appSource.includes("function courseAccessState(program,year)") ||
    !appSource.includes('if(accessState==="checking")') ||
    !appSource.includes('if(!["admin","premium","included"].includes(accessState))') ||
    !appSource.includes("openSubscription(program,String(year))") ||
    appSource.includes("activeQuestions=hasFullAccess?[...pool]:randomSample(pool,10)")) {
  throw new Error("Course access must resolve Admin, Premium, included, checking and Free states without granting a Free fallback while account status is unresolved.");
}
if (!appSource.includes("async function startFreeSamplePreview") ||
    !appSource.includes("window.drmcqFirestore.loadFreeSampleQuestions()")) {
  throw new Error("The free experience must use the shared, repeatable ten-question sample.");
}
const questionBankApi = fs.readFileSync("functions/api/question-banks.js", "utf8");
if (!questionBankApi.includes("FREE_SAMPLE_QUESTION_LIMIT = 10") ||
    !questionBankApi.includes('action === "free-sample"') ||
    !questionBankApi.includes("questions.length !== FREE_SAMPLE_QUESTION_LIMIT") ||
    questionBankApi.includes("DEMO_PREVIEW_LIMIT") ||
    questionBankApi.includes("demoAccess/")) {
  throw new Error("The single free sample must be limited to exactly ten questions on the server.");
}
if (!appSource.includes("Repeat anytime")) {
  throw new Error("Students must be able to repeat the same free sample.");
}
if (!["MBBS", "BDS", "BSC_NURSING", "BMLT", "BPT"].every(program => curriculumData[program])) {
  throw new Error("The external curriculum asset is missing one or more supported programmes.");
}
const stylesheetIsLinked = indexSource.includes("./styles.css") ||
  (indexSource.includes("./app.css") && indexSource.includes("./app-enhancements.css"));
if (!stylesheetIsLinked || !appSource.includes('fetch("./curriculum.json"') || curriculumSource.length < 1000) {
  throw new Error("Cacheable app styles and curriculum assets must be linked from the page.");
}
if (!appCssSource.includes(".study-premium-badge.hidden{display:none!important}")) {
  throw new Error("The premium crown hidden state must override its visible layout rule.");
}

console.log(`Checked syntax for ${checked} inline JavaScript script(s) and premium access UI guards.`);
