import { authorizeRegisteredRequest, firestoreFetch, json, requireFirebaseProjectId } from "../_shared/security.js";
import { scoreVerifiedExam } from "../_shared/exam-scoring.js";

function decodeValue(value) {
  if (!value || typeof value !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(value, "nullValue")) return null;
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.booleanValue === "boolean") return value.booleanValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (typeof value.timestampValue === "string") return value.timestampValue;
  if (Array.isArray(value.arrayValue?.values)) return value.arrayValue.values.map(decodeValue);
  if (value.mapValue?.fields) return decodeFields(value.mapValue.fields);
  return undefined;
}
function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}
function decodeDocument(document) {
  return { id: String(document?.name || "").split("/").pop(), ...decodeFields(document?.fields) };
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
function documentName(env, uid, resultId) {
  const project = requireFirebaseProjectId(env);
  return `projects/${project}/databases/(default)/documents/users/${uid}/examResults/${resultId}`;
}
function safeError(error) {
  if (error?.status === 404) return "That exam result could not be found.";
  return "The protected study-progress service could not complete this request.";
}
async function pruneOldExamResults(env, uid) {
  const collectionPath = `users/${encodeURIComponent(uid)}/examResults`;
  const documents = [];
  let nextPageToken = null;
  do {
    const params = new URLSearchParams({ pageSize: "1000", orderBy: "createdAt desc" });
    if (nextPageToken) params.set("pageToken", nextPageToken);
    const page = await firestoreFetch(env, `${collectionPath}?${params.toString()}`);
    documents.push(...(page?.documents || []));
    nextPageToken = page?.nextPageToken || null;
  } while (nextPageToken);

  const olderDocuments = documents.slice(10);
  for (let offset = 0; offset < olderDocuments.length; offset += 10) {
    const batch = olderDocuments.slice(offset, offset + 10);
    await Promise.all(batch.map(document => {
      const id = String(document?.name || "").split("/").pop();
      if (!id) return Promise.resolve();
      return firestoreFetch(env, `${collectionPath}/${encodeURIComponent(id)}`, { method: "DELETE" });
    }));
  }
  return olderDocuments.length;
}
async function readJson(request) {
  const raw = await request.text();
  if (raw.length > 100_000) throw Object.assign(new Error("REQUEST_TOO_LARGE"), { status: 413 });
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_JSON");
    return body;
  } catch {
    throw Object.assign(new Error("INVALID_JSON"), { status: 400 });
  }
}
async function mapWithLimit(items, limit, mapper) {
  const output = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await mapper(items[index], index);
    }
  }));
  return output;
}
async function verifyExamAnswers(env, result, submittedAnswers) {
  const program = String(result.program || "");
  const year = Number(result.year);
  const maxYear = ({ MBBS: 5, BDS: 5, BSC_NURSING: 4, BMLT: 4, BPT: 4 })[program] || 0;
  if (!maxYear || !Number.isInteger(year) || year < 1 || year > maxYear) throw new TypeError("The exam programme or year is invalid.");
  const seen = new Set();
  for (const answer of submittedAnswers) {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(answer.bankId) || !/^[A-Za-z0-9_-]{1,160}$/.test(answer.questionId)) {
      throw new TypeError("The exam contains an invalid question reference.");
    }
    const key = answer.bankId + ":" + answer.questionId;
    if (seen.has(key)) throw new TypeError("The exam contains a duplicate question reference.");
    seen.add(key);
  }
  const bankIds = [...new Set(submittedAnswers.map(answer => answer.bankId))];
  const banks = new Map();
  await mapWithLimit(bankIds, 8, async bankId => {
    const path = "questionBanks/" + encodeURIComponent(bankId);
    const document = await firestoreFetch(env, path);
    const bank = decodeFields(document?.fields || {});
    if (bank.published !== true || String(bank.program) !== program || Number(bank.year) !== year) {
      throw new TypeError("An exam question is not from the published course and year.");
    }
    banks.set(bankId, bank);
  });
  const questions = await mapWithLimit(submittedAnswers, 12, async answer => {
    const document = await firestoreFetch(env,
      "questionBanks/" + encodeURIComponent(answer.bankId) + "/questions/" + encodeURIComponent(answer.questionId)
    );
    const fields = decodeFields(document?.fields || {});
    const options = Array.isArray(fields.options) ? fields.options : [];
    const bank = banks.get(answer.bankId);
    if (typeof fields.question !== "string" || options.length < 2 || options.length > 10 ||
        (result.subject !== "Bookmark Exam" && String(bank.subject) !== String(result.subject)) ||
        String(fields.topic || bank.topic || "") === "") {
      throw new TypeError("An exam question could not be matched to its stored question bank.");
    }
    return { optionCount: options.length, correctOption: fields.correct_option };
  });
  return scoreVerifiedExam(submittedAnswers, questions);
}
export async function onRequestGet({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured." }, 503);
  try {
    const params = new URLSearchParams({ pageSize: "10", orderBy: "createdAt desc" });
    const result = await firestoreFetch(env, `users/${encodeURIComponent(auth.user.uid)}/examResults?${params.toString()}`);
    const rows = (result?.documents || []).map(decodeDocument);
    return json({ results: rows });
  } catch (error) {
    return json({ error: "PROGRESS_SERVICE_UNAVAILABLE", message: safeError(error) }, 502);
  }
}
export async function onRequestPost({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured." }, 503);
  let body;
  try { body = await readJson(request); }
  catch (error) {
    return json({ error: error.message, message: error.status === 413 ? "The exam result is too large." : "Send a valid exam result." }, error.status || 400);
  }
  if (body.action !== "save") return json({ error: "INVALID_ACTION" }, 400);
  const result = body.result;
  if (!result || typeof result !== "object" || !Number.isInteger(result.totalQuestions) ||
      result.totalQuestions < 1 || result.totalQuestions > 100 ||
      !["MBBS", "BDS", "BSC_NURSING", "BMLT", "BPT"].includes(result.program) ||
      !Array.isArray(result.answers) || result.answers.length > 100) {
    return json({ error: "INVALID_EXAM_RESULT", message: "The exam result data is invalid." }, 400);
  }
  const maxYear = ({ MBBS: 5, BDS: 5, BSC_NURSING: 4, BMLT: 4, BPT: 4 })[result.program] || 0;
  if (!Number.isInteger(Number(result.year)) || Number(result.year) < 1 || Number(result.year) > maxYear) {
    return json({ error: "INVALID_EXAM_RESULT", message: "The exam programme or year is invalid." }, 400);
  }
  const sourceAnswers = result.reviewAvailable === true ? result.answers.map(item => ({
    bankId: typeof item?.bankId === "string" ? item.bankId : "",
    questionId: typeof item?.questionId === "string" ? item.questionId : "",
    selectedOption: item?.selectedOption === null || Number.isInteger(item?.selectedOption) ? item.selectedOption : undefined
  })) : [];
  if (result.reviewAvailable === true && sourceAnswers.length !== result.totalQuestions) {
    return json({ error: "INVALID_EXAM_RESULT", message: "The answer list does not match the exam question count." }, 400);
  }
  let verifiedScore = null;
  if (sourceAnswers.length === result.totalQuestions) {
    try { verifiedScore = await verifyExamAnswers(env, result, sourceAnswers); }
    catch (error) {
      console.warn("DrMCQ exam score verification unavailable:", error);
    }
  }
  const scoreFields = verifiedScore ? {
    answeredCount: verifiedScore.answeredCount,
    correctCount: verifiedScore.correctCount,
    incorrectCount: verifiedScore.incorrectCount,
    unansweredCount: verifiedScore.unansweredCount,
    percent: verifiedScore.percent,
    scoreVerified: true,
    reviewAvailable: true,
    answers: verifiedScore.answers
  } : {
    answeredCount: null,
    correctCount: null,
    incorrectCount: null,
    unansweredCount: result.totalQuestions,
    percent: null,
    scoreVerified: false,
    reviewAvailable: false,
    answers: []
  };
  const record = {
    uid: auth.user.uid,
    program: result.program,
    year: Number(result.year) || 0,
    subject: String(result.subject || "").slice(0, 120),
    totalQuestions: result.totalQuestions,
    ...scoreFields,
    endReason: result.endReason === "time expired" ? "time expired" : "submitted",
    durationSeconds: Math.max(0, Number(result.durationSeconds) || 0),
    createdAt: new Date().toISOString()
  };
  const resultId = crypto.randomUUID().replace(/-/g, "");
  try {
    await firestoreFetch(env, `users/${encodeURIComponent(auth.user.uid)}/examResults?documentId=${encodeURIComponent(resultId)}`, {
      method: "POST", body: { fields: encodeFields(record) }
    });
    let prunedCount = 0;
    try {
      prunedCount = await pruneOldExamResults(env, auth.user.uid);
    } catch (retentionError) {
      console.error("DrMCQ exam-history retention failed:", retentionError);
      return json({
        id: resultId, ...record,
        retentionApplied: false,
        retentionWarning: "The exam was saved, but older history could not be cleaned up. Please retry from Study progress."
      }, 201);
    }
    return json({ id: resultId, ...record, retentionApplied: true, prunedCount }, 201);
  } catch (error) {
    return json({ error: "PROGRESS_SAVE_FAILED", message: safeError(error) }, 502);
  }
}
export async function onRequestDelete({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured." }, 503);
  const resultId = new URL(request.url).searchParams.get("resultId") || "";
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(resultId)) return json({ error: "INVALID_RESULT_ID" }, 400);
  try {
    await firestoreFetch(env, `users/${encodeURIComponent(auth.user.uid)}/examResults/${encodeURIComponent(resultId)}`, { method: "DELETE" });
    return json({ ok: true });
  } catch (error) {
    return json({ error: "PROGRESS_DELETE_FAILED", message: safeError(error) }, error.status === 404 ? 404 : 502);
  }
}
