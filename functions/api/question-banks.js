import {
  authorizeRegisteredRequest, firestoreFetch, json, enforceUserRateLimit,
  requireFirebaseProjectId
} from "../_shared/security.js";
import { questionDocumentId } from "../_shared/question-ids.js";

const MAX_BANK_ID = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_QUESTION_ID = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_IMPORT_QUESTIONS = 400;
const MAX_REQUEST_CHARS = 2_000_000;

function decodeValue(value) {
  if (!value || typeof value !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(value, "nullValue")) return null;
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.booleanValue === "boolean") return value.booleanValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (typeof value.timestampValue === "string") return value.timestampValue;
  if (value.referenceValue) return value.referenceValue;
  if (Array.isArray(value.arrayValue?.values)) return value.arrayValue.values.map(decodeValue);
  if (value.mapValue?.fields) return decodeFields(value.mapValue.fields);
  return undefined;
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}

function decodeDocument(document) {
  const id = String(document?.name || "").split("/").pop();
  return { id, ...decodeFields(document?.fields) };
}

function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isInteger(value)
    ? { integerValue: String(value) }
    : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === "object") return { mapValue: { fields: encodeFields(value) } };
  return { stringValue: String(value) };
}

function encodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [
    key,
    (key === "createdAt" || key === "updatedAt") && typeof value === "string"
      ? { timestampValue: value }
      : encodeValue(value)
  ]));
}

function firestoreDocumentName(env, path) {
  const projectId = requireFirebaseProjectId(env);
  return `projects/${projectId}/databases/(default)/documents/${path}`;
}

function safeError(error) {
  if (error?.status === 404) return "The requested Firestore record was not found.";
  if (error?.status === 400) return "Firestore rejected the request. Check the data and retry.";
  return "The protected question service could not complete this request.";
}

async function getAdminStatus(env, uid, email = null, emailVerified = false) {
  const allowedEmails = String(env.DRMCQ_ADMIN_EMAILS || "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
  if (emailVerified === true && email && allowedEmails.includes(email.toLowerCase())) return true;
  try {
    const doc = await firestoreFetch(env, "admins/" + encodeURIComponent(uid));
    const record = decodeFields(doc?.fields);
    return record.role === "admin" && record.active === true;
  } catch (error) {
    // A missing admins/{uid} document means this user is NOT an administrator.
    // Never fail open: returning true here grants admin access to every account
    // whose admin record is absent.
    if (error?.status === 404) return false;
    throw error;
  }
}

async function requireAdmin(env, uid, email = null, emailVerified = false) {
  if (!(await getAdminStatus(env, uid, email, emailVerified))) {
    return json({ error: "ADMIN_REQUIRED", message: "An active DrMCQ administrator account is required for this action." }, 403);
  }
  return null;
}

async function listCollection(env, path, { pageSize = 1000, orderBy = null } = {}) {
  const documents = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({ pageSize: String(pageSize) });
    if (pageToken) params.set("pageToken", pageToken);
    if (orderBy) params.set("orderBy", orderBy);
    const result = await firestoreFetch(env, path + "?" + params.toString());
    documents.push(...(result?.documents || []));
    pageToken = result?.nextPageToken || "";
  } while (pageToken);
  return documents;
}

async function queryCollection(env, structuredQuery) {
  const rows = await firestoreFetch(env, ":runQuery", {
    method: "POST",
    body: { structuredQuery }
  });
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row.document)
    .map(row => row.document);
}

async function getBank(env, bankId) {
  try {
    return await firestoreFetch(env, "questionBanks/" + encodeURIComponent(bankId));
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

async function countCollection(env, path) {
  let pageToken = "";
  let total = 0;
  do {
    const params = new URLSearchParams({ pageSize: "1000" });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await firestoreFetch(env, path + "?" + params.toString());
    total += (page?.documents || []).length;
    pageToken = page?.nextPageToken || "";
  } while (pageToken);
  return total;
}

async function deleteCollection(env, path) {
  let total = 0;
  while (true) {
    // Always delete the first page so deleting rows cannot invalidate a later cursor.
    const page = await firestoreFetch(env, path + "?pageSize=400");
    const documents = page?.documents || [];
    if (!documents.length) break;
    await commitWrites(env, documents.map(document => ({ delete: document.name })));
    total += documents.length;
  }
  return total;
}

async function premiumAccessRequired(env) {
  try {
    const doc = await firestoreFetch(env, "paymentSettings/default");
    // Premium is required unless an administrator explicitly disables it.
    // Missing or malformed settings must never open the question bank.
    return decodeValue(doc?.fields?.premiumRequired) !== false;
  } catch (error) {
    if (error?.status === 404) return true;
    throw error;
  }
}

async function getUserEntitlements(env, uid) {
  try {
    const doc = await firestoreFetch(env, "users/" + encodeURIComponent(uid));
    const fields = decodeFields(doc?.fields || {});
    const modern = Array.isArray(fields.subscriptions) ? fields.subscriptions : [];
    const records = modern.length ? modern : (fields.subscription ? [fields.subscription] : []);
    return records.filter(item =>
      item && item.status === "active" &&
      Number.isFinite(Date.parse(item.expiresAt || "")) &&
      Date.parse(item.expiresAt) > Date.now()
    );
  } catch (error) {
    if (error?.status === 404) return [];
    throw error;
  }
}

function hasScopeEntitlement(entitlements, program, year) {
  return entitlements.some(item =>
    String(item.program || "") === String(program || "") &&
    String(item.year || "") === String(year || "") &&
    item.status === "active" &&
    Date.parse(item.expiresAt || "") > Date.now()
  );
}

async function checkPremiumAccess(env, uid, program, year, email = null, emailVerified = false) {
  if (!(await premiumAccessRequired(env))) return null;
  if (await getAdminStatus(env, uid, email, emailVerified)) return null;
  const entitlements = await getUserEntitlements(env, uid);
  if (hasScopeEntitlement(entitlements, program, year)) return null;
  return json({
    error: "PREMIUM_REQUIRED",
    program,
    year: Number(year),
    message: "This course and academic year require an active DrMCQ Premium subscription. Subscribe for this exact course/year, or use the 10-question preview."
  }, 402);
}

async function checkBankReadAccess(env, uid, bankId, userEmail = null, emailVerified = false) {
  if (!MAX_BANK_ID.test(bankId || "")) return { error: json({ error: "INVALID_BANK_ID" }, 400) };
  const bank = await getBank(env, bankId);
  if (!bank) return { error: json({ error: "BANK_NOT_FOUND" }, 404) };
  if (decodeValue(bank.fields?.published) === true) {
    return { bank };
  }
  const adminFailure = await requireAdmin(env, uid, userEmail, emailVerified);
  if (adminFailure) return { error: json({ error: "BANK_NOT_AVAILABLE", message: "This question bank is not published." }, 404) };
  return { bank };
}


const DEMO_PREVIEW_LIMIT = 10;
const DEMO_PROGRAMS = ["MBBS", "BDS", "BSC_NURSING", "BMLT", "BPT"];
function demoRecordPath(uid, program, year) {
  return "users/" + encodeURIComponent(uid) + "/demoAccess/" + program + "_" + year;
}
async function getDemoRecord(env, uid, program, year) {
  try { return await firestoreFetch(env, demoRecordPath(uid, program, year)); }
  catch (error) { if (error?.status === 404) return null; throw error; }
}
function validDemoScope(program, year) {
  return DEMO_PROGRAMS.includes(program) && Number.isInteger(year) && year >= 1 && year <= 5;
}
function normalizeDemoRefs(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const refs = [];
  for (const item of value) {
    const bankId = String(item?.bankId || "");
    const questionId = String(item?.questionId || "");
    const subject = String(item?.subject || "").slice(0, 120);
    const topic = String(item?.topic || "").slice(0, 160);
    const key = bankId + "::" + questionId;
    if (!MAX_BANK_ID.test(bankId) || !MAX_QUESTION_ID.test(questionId) || !subject || !topic || seen.has(key)) continue;
    seen.add(key);
    refs.push({ bankId, questionId, subject, topic });
    if (refs.length >= DEMO_PREVIEW_LIMIT) break;
  }
  return refs;
}
async function loadDemoQuestions(env, program, year, refs) {
  const bankLookups = new Map();
  const getBankOnce = bankId => {
    if (!bankLookups.has(bankId)) bankLookups.set(bankId, getBank(env, bankId));
    return bankLookups.get(bankId);
  };
  const rows = await Promise.all(refs.map(async ref => {
    try {
      const bankDocument = await getBankOnce(ref.bankId);
      if (!bankDocument) return null;
      const bank = decodeFields(bankDocument.fields || {});
      if (bank.published !== true || String(bank.program) !== program || Number(bank.year) !== year) return null;
      const document = await firestoreFetch(env,
        "questionBanks/" + encodeURIComponent(ref.bankId) + "/questions/" + encodeURIComponent(ref.questionId)
      );
      return {
        ...decodeDocument(document),
        bankId: ref.bankId,
        questionId: ref.questionId,
        program,
        year,
        subject: ref.subject || bank.subject,
        topic: ref.topic || bank.topic
      };
    } catch (error) {
      if (error?.status === 404) return null;
      throw error;
    }
  }));
  return rows.filter(Boolean);
}
async function demoPreviewPayload(env, uid, program, year, document = null, includeQuestions = false) {
  const fields = decodeFields(document?.fields || {});
  const refs = normalizeDemoRefs(fields.questionRefs);
  const questions = includeQuestions ? await loadDemoQuestions(env, program, year, refs) : [];
  return {
    program,
    year,
    limit: DEMO_PREVIEW_LIMIT,
    usedCount: refs.length,
    remainingCount: Math.max(0, DEMO_PREVIEW_LIMIT - refs.length),
    questions
  };
}
function shufflePreviewRefs(items) {
  const output = [...items];
  for (let i = output.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [output[i], output[j]] = [output[j], output[i]];
  }
  return output;
}
function isDemoWriteConflict(error) {
  const status = String(error?.data?.error?.status || error?.data?.status || "");
  return error?.status === 409 || ["ABORTED", "FAILED_PRECONDITION", "ALREADY_EXISTS"].includes(status);
}
async function getPreviewStatus(env, uid, program, year, includeQuestions = false) {
  const document = await getDemoRecord(env, uid, program, year);
  return demoPreviewPayload(env, uid, program, year, document, includeQuestions);
}
async function issueDemoPreview(env, user, body) {
  const program = String(body.program || "");
  const year = Number(body.year);
  if (!validDemoScope(program, year)) {
    return json({ error: "INVALID_SUBSCRIPTION_SCOPE", message: "Choose a valid course and year." }, 400);
  }
  const selectedTopics = Array.isArray(body.topics) ? body.topics : [];
  if (selectedTopics.length > 100) {
    return json({ error: "TOO_MANY_TOPICS", message: "Select up to 100 topics at a time." }, 400);
  }
  const normalizedTopics = [];
  const topicKeys = new Set();
  for (const entry of selectedTopics) {
    const subject = String(entry?.subject || "").trim().slice(0, 120);
    const topic = String(entry?.topic || "").trim().slice(0, 160);
    if (!subject || !topic) return json({ error: "INVALID_TOPIC_SELECTION", message: "Each selected topic must include a subject and topic name." }, 400);
    const key = subject + "::" + topic;
    if (!topicKeys.has(key)) {
      topicKeys.add(key);
      normalizedTopics.push({ subject, topic });
    }
  }

  const entitlements = await getUserEntitlements(env, user.uid);
  if (hasScopeEntitlement(entitlements, program, year)) {
    return json({ error: "PREMIUM_ACTIVE", message: "This course and year already have Premium access. Open the full question bank instead of using the free preview." }, 409);
  }

  const path = demoRecordPath(user.uid, program, year);
  for (let attempt = 0; attempt < 3; attempt++) {
    const existingDocument = await getDemoRecord(env, user.uid, program, year);
    const existingFields = decodeFields(existingDocument?.fields || {});
    const currentRefs = normalizeDemoRefs(existingFields.questionRefs);
    const capacity = Math.max(0, DEMO_PREVIEW_LIMIT - currentRefs.length);
    let newRefs = [];

    if (capacity > 0 && normalizedTopics.length > 0) {
      const selected = new Set(normalizedTopics.map(item => item.subject + "::" + item.topic));
      const bankDocuments = await queryCollection(env, {
        from: [{ collectionId: "questionBanks" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              { fieldFilter: { field: { fieldPath: "published" }, op: "EQUAL", value: { booleanValue: true } } },
              { fieldFilter: { field: { fieldPath: "program" }, op: "EQUAL", value: { stringValue: program } } },
              { fieldFilter: { field: { fieldPath: "year" }, op: "EQUAL", value: { integerValue: String(year) } } }
            ]
          }
        }
      });
      const banks = bankDocuments
        .map(decodeDocument)
        .filter(bank => bank.published === true && String(bank.program) === program &&
          Number(bank.year) === year && selected.has(String(bank.subject) + "::" + String(bank.topic)));
      const known = new Set(currentRefs.map(item => item.bankId + "::" + item.questionId));
      const candidates = [];
      for (const bank of banks) {
        const pageSize = DEMO_PREVIEW_LIMIT * 2;
        const page = await firestoreFetch(env,
          "questionBanks/" + encodeURIComponent(bank.id) + "/questions?pageSize=" + pageSize + "&orderBy=order"
        );
        for (const document of page?.documents || []) {
          const questionId = String(document?.name || "").split("/").pop();
          const key = bank.id + "::" + questionId;
          if (!MAX_QUESTION_ID.test(questionId) || known.has(key)) continue;
          known.add(key);
          candidates.push({
            bankId: bank.id,
            questionId,
            subject: String(bank.subject),
            topic: String(bank.topic)
          });
        }
      }
      newRefs = shufflePreviewRefs(candidates).slice(0, capacity);
    }

    if (!newRefs.length) {
      const current = await demoPreviewPayload(env, user.uid, program, year, existingDocument, true);
      return json(current);
    }

    const now = new Date().toISOString();
    const nextRefs = currentRefs.concat(newRefs).slice(0, DEMO_PREVIEW_LIMIT);
    const record = {
      program,
      year,
      limit: DEMO_PREVIEW_LIMIT,
      questionsUsed: nextRefs.length,
      questionRefs: nextRefs,
      createdAt: existingFields.createdAt || now,
      updatedAt: now
    };
    const documentName = firestoreDocumentName(env, path);
    const write = {
      update: { name: documentName, fields: encodeFields(record) },
      updateMask: { fieldPaths: ["program", "year", "limit", "questionsUsed", "questionRefs", "createdAt", "updatedAt"] },
      currentDocument: existingDocument ? { updateTime: existingDocument.updateTime } : { exists: false }
    };
    try {
      await commitWrites(env, [write]);
      const savedDocument = { fields: encodeFields(record) };
      return json(await demoPreviewPayload(env, user.uid, program, year, savedDocument, true));
    } catch (error) {
      if (isDemoWriteConflict(error) && attempt < 2) continue;
      if (isDemoWriteConflict(error)) {
        return json({ error: "DEMO_PREVIEW_BUSY", message: "Your preview is being updated on another device. Refresh the preview and try again." }, 409);
      }
      throw error;
    }
  }
  return json({ error: "DEMO_PREVIEW_BUSY", message: "Your preview is being updated. Try again." }, 409);
}

async function handleGet(request, env, user) {
  const url = new URL(request.url);
  const action = url.searchParams.get("action") || "published";
  if (action === "admin-status") {
    return json({ isAdmin: await getAdminStatus(env, user.uid, user.email, user.emailVerified) });
  }
  if (action === "published" || action === "admin-list") {
    if (action === "admin-list") {
      const denied = await requireAdmin(env, user.uid, user.email, user.emailVerified);
      if (denied) return denied;
    }
    const docs = action === "admin-list"
      ? await listCollection(env, "questionBanks")
      : await queryCollection(env, {
        from: [{ collectionId: "questionBanks" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "published" },
            op: "EQUAL",
            value: { booleanValue: true }
          }
        }
      });
    const banks = docs.map(decodeDocument).filter(bank => action === "admin-list" || bank.published === true);
    if (action === "admin-list") return json({ banks });
    const settingsRequired = await premiumAccessRequired(env);
    if (!settingsRequired || await getAdminStatus(env, user.uid, user.email, user.emailVerified)) {
      return json({ banks: banks.map(bank => ({ ...bank, premiumLocked: false })) });
    }
    const entitlements = await getUserEntitlements(env, user.uid);
    return json({
      banks: banks.map(bank => ({
        ...bank,
        premiumLocked: !hasScopeEntitlement(entitlements, bank.program, bank.year)
      }))
    });
  }

  if (action === "preview-year") {
    const program = String(url.searchParams.get("program") || "");
    const year = Number(url.searchParams.get("year"));
    if (!validDemoScope(program, year)) {
      return json({ error: "INVALID_SUBSCRIPTION_SCOPE", message: "Choose a valid course and year." }, 400);
    }
    return json(await getPreviewStatus(env, user.uid, program, year, url.searchParams.get("includeQuestions") === "true"));
  }

  const bankId = url.searchParams.get("bankId") || "";
  const access = await checkBankReadAccess(env, user.uid, bankId, user.email, user.emailVerified);
  if (access.error) return access.error;

  if (action === "questions") {
    const premiumFailure = await checkPremiumAccess(
      env, user.uid, decodeValue(access.bank.fields?.program),
      decodeValue(access.bank.fields?.year), user.email, user.emailVerified
    );
    if (premiumFailure) return premiumFailure;
    const docs = await listCollection(env, "questionBanks/" + encodeURIComponent(bankId) + "/questions");
    const questions = docs.map(document => ({ ...decodeDocument(document), bankId }));
    questions.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    return json({ questions });
  }
  if (action === "question") {
    const questionId = url.searchParams.get("questionId") || "";
    if (!MAX_QUESTION_ID.test(questionId)) return json({ error: "INVALID_QUESTION_ID" }, 400);
    const premiumFailure = await checkPremiumAccess(
      env, user.uid, decodeValue(access.bank.fields?.program),
      decodeValue(access.bank.fields?.year), user.email, user.emailVerified
    );
    if (premiumFailure) return premiumFailure;
    try {
      const document = await firestoreFetch(env, "questionBanks/" + encodeURIComponent(bankId) + "/questions/" + encodeURIComponent(questionId));
      return json({ question: { ...decodeDocument(document), bankId } });
    } catch (error) {
      if (error?.status === 404) return json({ error: "QUESTION_NOT_FOUND", message: "A question from this old exam is no longer available in its original bank." }, 404);
      throw error;
    }
  }
  return json({ error: "INVALID_ACTION" }, 400);
}

async function readJson(request) {
  const raw = await request.text();
  if (raw.length > MAX_REQUEST_CHARS) throw Object.assign(new Error("REQUEST_TOO_LARGE"), { status: 413 });
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_JSON");
    return body;
  } catch {
    throw Object.assign(new Error("INVALID_JSON"), { status: 400 });
  }
}

async function commitWrites(env, writes) {
  if (!Array.isArray(writes) || writes.length > 450) throw Object.assign(new Error("INVALID_WRITE_BATCH"), { status: 400 });
  if (!writes.length) return;
  await firestoreFetch(env, ":commit", {
    method: "POST",
    body: { writes }
  });
}

async function handlePost(request, env, user) {
  let body;
  try { body = await readJson(request); }
  catch (error) { return json({ error: error.message, message: error.status === 413 ? "This request is too large. Upload a smaller question batch." : "Send a valid JSON request." }, error.status || 400); }
  const action = body.action;
  if (action === "preview-year") return issueDemoPreview(env, user, body);

  if (["create-bank", "upload-questions", "publish", "set-published", "delete"].includes(action)) {
    const denied = await requireAdmin(env, user.uid, user.email, user.emailVerified);
    if (denied) return denied;
  } else {
    return json({ error: "INVALID_ACTION" }, 400);
  }

  const now = new Date().toISOString();
  if (action === "create-bank") {
    const program = String(body.program || "").slice(0, 20);
    const year = Number(body.year);
    const subject = String(body.subject || "").trim().slice(0, 120);
    const topic = String(body.topic || "").trim().slice(0, 160);
    const filename = String(body.filename || "question-bank.json").slice(0, 200);
    const questionCount = Number(body.questionCount);
    if (!["MBBS", "BDS", "BSC_NURSING", "BMLT", "BPT"].includes(program) || !Number.isInteger(year) || year < 1 || year > 20 ||
      !subject || !topic || !Number.isInteger(questionCount) || questionCount < 1 || questionCount > 100000) {
      return json({ error: "INVALID_BANK_METADATA", message: "Check the programme, year, subject, topic, and question count." }, 400);
    }
    const bankId = crypto.randomUUID().replace(/-/g, "");
    const fields = {
      program, year, subject, topic, filename, questionCount, published: false,
      createdBy: user.uid, createdAt: now, updatedAt: now
    };
    try {
      await firestoreFetch(env, "questionBanks?documentId=" + encodeURIComponent(bankId), { method: "POST", body: { fields: encodeFields(fields) } });
      return json({ id: bankId, ...fields });
    } catch (error) { return json({ error: "BANK_CREATE_FAILED", message: safeError(error) }, error.status === 409 ? 409 : 502); }
  }

  const bankId = String(body.bankId || "");
  if (!MAX_BANK_ID.test(bankId)) return json({ error: "INVALID_BANK_ID" }, 400);

  if (action === "upload-questions") {
    if (!Array.isArray(body.questions) || body.questions.length < 1 || body.questions.length > MAX_IMPORT_QUESTIONS) {
      return json({ error: "INVALID_QUESTION_BATCH", message: "Upload between 1 and 400 questions per batch." }, 400);
    }
    const bank = await getBank(env, bankId);
    if (!bank || decodeValue(bank.fields?.createdBy) !== user.uid || decodeValue(bank.fields?.published) !== false) {
      return json({ error: "BANK_NOT_FOUND", message: "The draft question bank was not found or cannot be modified." }, 404);
    }
    const startOrder = body.startOrder === undefined ? 0 : body.startOrder;
    const bankTopic = String(decodeValue(bank.fields?.topic) || "");
    if (!Number.isSafeInteger(startOrder) || startOrder < 0 || startOrder + body.questions.length > 100000) {
      return json({ error: "INVALID_QUESTION_ORDER", message: "The question batch order is invalid." }, 400);
    }
    let writes;
    try {
      writes = body.questions.map((question, index) => {
      if (!question || typeof question !== "object" || Array.isArray(question)) throw new Error("INVALID_QUESTION");
      if (typeof question.question !== "string" || !question.question.trim() || question.question.length > 12000) throw new Error("INVALID_QUESTION");
      if (!Array.isArray(question.options) || question.options.length < 2 || question.options.length > 10 ||
          !question.options.every(value => typeof value === "string" && value.trim().length > 0 && value.length <= 3000)) throw new Error("INVALID_QUESTION");
      const normalizedOptions = question.options.map(value => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en"));
      if (new Set(normalizedOptions).size !== normalizedOptions.length) throw new Error("INVALID_QUESTION");
      if (!Number.isInteger(question.correct_option) || question.correct_option < 0 || question.correct_option >= question.options.length) throw new Error("INVALID_QUESTION");
      if (question.topic !== undefined && (typeof question.topic !== "string" || question.topic.length > 160 || (question.topic.trim() && question.topic.trim() !== bankTopic))) throw new Error("INVALID_QUESTION");
      if (question.explanation !== undefined && (typeof question.explanation !== "string" || question.explanation.length > 12000)) throw new Error("INVALID_QUESTION");
      if (question.difficulty !== undefined && (typeof question.difficulty !== "string" || question.difficulty.length > 80)) throw new Error("INVALID_QUESTION");
      if (question.source !== undefined && (typeof question.source !== "string" || question.source.length > 1000)) throw new Error("INVALID_QUESTION");
      // Stable per-bank order IDs make retrying a successful-but-timed-out
      // batch overwrite the same documents instead of duplicating questions.
      const id = questionDocumentId(startOrder + index);
      const row = {
        question: question.question.trim(),
        options: question.options.map(value => value.trim()),
        correct_option: question.correct_option,
        explanation: String(question.explanation || "").slice(0, 12000),
        difficulty: String(question.difficulty || "Standard").slice(0, 80),
        topic: bankTopic,
        order: startOrder + index
      };
      if (question.source) row.source = question.source.trim();
      return { update: { name: firestoreDocumentName(env, "questionBanks/" + bankId + "/questions/" + id), fields: encodeFields(row) } };
      });
    } catch {
      return json({ error: "INVALID_QUESTION", message: "One or more questions have invalid text, options, or correct-answer indexes." }, 400);
    }
    try {
      await commitWrites(env, writes);
      return json({ uploaded: writes.length });
    } catch (error) { return json({ error: "QUESTION_UPLOAD_FAILED", message: safeError(error) }, 502); }
  }

  if (action === "publish" || action === "set-published") {
    const published = action === "publish" ? true : body.published === true;
    const bank = await getBank(env, bankId);
    if (!bank || (action === "publish" && decodeValue(bank.fields?.createdBy) !== user.uid)) {
      return json({ error: "BANK_NOT_FOUND" }, 404);
    }
    if (published) {
      try {
        const actual = await countCollection(env, "questionBanks/" + encodeURIComponent(bankId) + "/questions");
        const expected = Number(decodeValue(bank.fields?.questionCount)) || 0;
        if (expected < 1 || actual !== expected) {
          return json({
            error: "BANK_INCOMPLETE",
            message: `This bank contains ${actual} of ${expected} expected questions. It remains unpublished until the import is complete.`
          }, 409);
        }
      } catch (error) {
        return json({ error: "BANK_VALIDATION_FAILED", message: safeError(error) }, 502);
      }
    }
    try {
      await firestoreFetch(env, "questionBanks/" + encodeURIComponent(bankId) + "?updateMask.fieldPaths=published&updateMask.fieldPaths=updatedAt", {
        method: "PATCH",
        body: { fields: encodeFields({ published, updatedAt: now }) }
      });
      return json({ id: bankId, published });
    } catch (error) { return json({ error: "BANK_UPDATE_FAILED", message: safeError(error) }, 502); }
  }

  if (action === "delete") {
    const bank = await getBank(env, bankId);
    if (!bank) return json({ error: "BANK_NOT_FOUND" }, 404);
    try {
      await firestoreFetch(env, "questionBanks/" + encodeURIComponent(bankId) + "?updateMask.fieldPaths=published&updateMask.fieldPaths=updatedAt", {
        method: "PATCH",
        body: { fields: encodeFields({ published: false, updatedAt: now }) }
      });
      const count = await deleteCollection(env, "questionBanks/" + encodeURIComponent(bankId) + "/questions");
      await firestoreFetch(env, "questionBanks/" + encodeURIComponent(bankId), { method: "DELETE" });
      return json({ id: bankId, deletedQuestions: count });
    } catch (error) { return json({ error: "BANK_DELETE_FAILED", message: safeError(error) }, 502); }
  }
  return json({ error: "INVALID_ACTION" }, 400);
}

async function appendQuestionBankAuditEvent(env, user, action, body) {  if (!env.DB || typeof env.DB.prepare !== "function") throw new Error("ADMIN_AUDIT_UNAVAILABLE");
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS admin_audit_events (
      event_id TEXT PRIMARY KEY,
      actor_uid TEXT NOT NULL,
      actor_email TEXT,
      action TEXT NOT NULL,
      resource_type TEXT,
      resource_id TEXT,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `).run();
  await env.DB.prepare(`
    INSERT INTO admin_audit_events
      (event_id, actor_uid, actor_email, action, resource_type, resource_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    crypto.randomUUID(),
    user.uid,
    String(user.email || "").slice(0, 254),
    "question-bank." + String(action || "").slice(0, 60),
    "question-bank",
    String(body.bankId || body.filename || "").slice(0, 120),
    JSON.stringify({
      program: String(body.program || "").slice(0, 20),
      year: Number.isSafeInteger(Number(body.year)) ? Number(body.year) : null,
      subject: String(body.subject || "").slice(0, 120),
      topic: String(body.topic || "").slice(0, 160),
      questionCount: Number.isSafeInteger(Number(body.questionCount)) ? Number(body.questionCount) : (Array.isArray(body.questions) ? body.questions.length : null),
      published: typeof body.published === "boolean" ? body.published : null
    }).slice(0, 2000),
    new Date().toISOString()
  ).run();
  return true;
}

export async function onRequestGet({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured." }, 503);
  const rate = await enforceUserRateLimit(env, "question-read:" + auth.user.uid, 180, 60);
  if (!rate.allowed) return json({ error: rate.error || "RATE_LIMITED", message: "Too many question-bank requests. Wait briefly and try again." }, rate.status || 429);
  try { return await handleGet(request, env, auth.user); }
  catch (error) {
    return json({ error: "QUESTION_SERVICE_UNAVAILABLE", message: safeError(error) }, error.status === 400 ? 400 : 502);
  }
}

export async function onRequestPost({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured." }, 503);
  const rate = await enforceUserRateLimit(env, "question-write:" + auth.user.uid, 600, 3600);
  if (!rate.allowed) return json({ error: rate.error || "RATE_LIMITED", message: "Too many question-bank changes. Wait and retry." }, rate.status || 429);
  let auditPayload = null;
  try {
    const raw = await request.clone().text();
    if (raw.length > MAX_REQUEST_CHARS) {
      return json({ error: "REQUEST_TOO_LARGE", message: "This request is too large. Upload a smaller question batch." }, 413);
    }
    auditPayload = JSON.parse(raw);
  } catch {
    // The normal request parser below returns the appropriate malformed-JSON response.
  }
  const adminActions = new Set(["create-bank", "upload-questions", "publish", "set-published", "delete"]);
  if (auditPayload && adminActions.has(auditPayload.action)) {
    const denied = await requireAdmin(env, auth.user.uid, auth.user.email, auth.user.emailVerified);
    if (denied) return denied;
    try {
      await appendQuestionBankAuditEvent(env, auth.user, auditPayload.action, auditPayload);
    } catch {
      return json({ error: "ADMIN_AUDIT_UNAVAILABLE", message: "The administrator audit log is unavailable. No question-bank change was made." }, 503);
    }
  }
  try { return await handlePost(request, env, auth.user); }
  catch (error) {
    return json({ error: "QUESTION_SERVICE_UNAVAILABLE", message: safeError(error) }, error.status === 400 ? 400 : 502);
  }
}
