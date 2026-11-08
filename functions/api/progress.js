import { authorizeRegisteredRequest, firestoreFetch, json, requireFirebaseProjectId } from "../_shared/security.js";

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
export async function onRequestGet({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured." }, 503);
  try {
    try {
      await pruneOldExamResults(env, auth.user.uid);
    } catch (retentionError) {
      console.error("DrMCQ exam-history retention during read failed:", retentionError);
    }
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
  const answers = result.reviewAvailable === true ? result.answers.map(item => ({
    bankId: typeof item?.bankId === "string" ? item.bankId.slice(0, 160) : "",
    questionId: typeof item?.questionId === "string" ? item.questionId.slice(0, 160) : "",
    selectedOption: Number.isInteger(item?.selectedOption) ? item.selectedOption : null,
    correct: typeof item?.correct === "boolean" ? item.correct : null
  })) : [];
  const record = {
    uid: auth.user.uid,
    program: result.program,
    year: Number(result.year) || 0,
    subject: String(result.subject || "").slice(0, 120),
    totalQuestions: result.totalQuestions,
    answeredCount: Math.max(0, Math.min(result.totalQuestions, Number(result.answeredCount) || 0)),
    correctCount: Math.max(0, Math.min(result.totalQuestions, Number(result.correctCount) || 0)),
    incorrectCount: Math.max(0, Math.min(result.totalQuestions, Number(result.incorrectCount) || 0)),
    unansweredCount: Math.max(0, Math.min(result.totalQuestions, Number(result.unansweredCount) || 0)),
    percent: Math.max(0, Math.min(100, Number(result.percent) || 0)),
    endReason: result.endReason === "time expired" ? "time expired" : "submitted",
    durationSeconds: Math.max(0, Number(result.durationSeconds) || 0),
    reviewAvailable: result.reviewAvailable === true && answers.length === result.totalQuestions && answers.every(item => item.bankId && item.questionId),
    answers: result.reviewAvailable === true && answers.length === result.totalQuestions && answers.every(item => item.bankId && item.questionId) ? answers : [],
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
