const encoder = new TextEncoder();
let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function b64text(value) { return b64url(encoder.encode(value)); }
function pemBytes(pem) {
  const raw = atob(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, ""));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}
function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (value && typeof value === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encodeValue(item)])) } };
  return { nullValue: null };
}
function encodeFields(record) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, encodeValue(value)]));
}
function decodeValue(value) {
  if (!value) return null;
  if (Object.hasOwn(value, "nullValue")) return null;
  if (Object.hasOwn(value, "stringValue")) return value.stringValue;
  if (Object.hasOwn(value, "booleanValue")) return value.booleanValue;
  if (Object.hasOwn(value, "integerValue")) return Number(value.integerValue);
  if (Object.hasOwn(value, "doubleValue")) return value.doubleValue;
  if (Object.hasOwn(value, "timestampValue")) return value.timestampValue;
  if (Object.hasOwn(value, "arrayValue")) return (value.arrayValue.values || []).map(decodeValue);
  if (Object.hasOwn(value, "mapValue")) return Object.fromEntries(Object.entries(value.mapValue.fields || {}).map(([key, item]) => [key, decodeValue(item)]));
  return null;
}
export function decodeDocument(document) {
  if (!document || !document.fields) return null;
  return Object.fromEntries(Object.entries(document.fields).map(([key, value]) => [key, decodeValue(value)]));
}
function serviceAccount(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error("Missing Cloudflare secret FIREBASE_SERVICE_ACCOUNT_JSON.");
  let account;
  try { account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON); }
  catch { throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON must contain the full service-account JSON."); }
  if (!account.client_email || !account.private_key || !account.project_id) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing required fields.");
  return account;
}
async function accessToken(env) {
  if (cachedAccessToken && Date.now() < cachedAccessTokenExpiresAt) return cachedAccessToken;
  const account = serviceAccount(env);
  const now = Math.floor(Date.now() / 1000);
  const header = b64text(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64text(JSON.stringify({
    iss: account.client_email,
    sub: account.client_email,
    aud: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/datastore",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + "." + payload;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(account.private_key), {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: unsigned + "." + b64url(new Uint8Array(signature))
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error("Firebase service-account authentication failed.");
  cachedAccessToken = data.access_token;
  cachedAccessTokenExpiresAt = Date.now() + Math.max(60, Number(data.expires_in || 3600) - 120) * 1000;
  return cachedAccessToken;
}
function projectId(env) { return env.FIREBASE_PROJECT_ID || serviceAccount(env).project_id; }
function encodedPath(path) { return path.split("/").map(encodeURIComponent).join("/"); }
function documentsUrl(path, env) {
  return "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId(env)) +
    "/databases/(default)/documents/" + encodedPath(path);
}
function documentName(path, env) {
  return "projects/" + projectId(env) + "/databases/(default)/documents/" + encodedPath(path);
}
async function authorizedFetch(url, init, env) {
  const token = await accessToken(env);
  return fetch(url, {
    ...init,
    headers: { Authorization: "Bearer " + token, ...(init && init.headers ? init.headers : {}) }
  });
}
export async function verifyFirebaseUser(idToken, env) {
  if (!env.FIREBASE_API_KEY) throw new Error("Missing Cloudflare variable FIREBASE_API_KEY.");
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(env.FIREBASE_API_KEY), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken })
  });
  if (!response.ok) return null;
  const data = await response.json();
  const user = data.users && data.users[0];
  return user && user.localId ? { uid: user.localId, email: user.email || null, emailVerified: user.emailVerified === true } : null;
}
export async function getDocument(path, env) {
  const response = await authorizedFetch(documentsUrl(path, env), {}, env);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Firestore read failed (" + response.status + ").");
  return await response.json();
}
export async function listDocuments(path, env, pageSize = 100, maxDocuments = 2000) {
  const all = [];
  let pageToken = "";
  while (all.length < maxDocuments) {
    const url = new URL(documentsUrl(path, env));
    url.searchParams.set("pageSize", String(Math.min(200, pageSize, maxDocuments - all.length)));
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await authorizedFetch(url.toString(), {}, env);
    if (!response.ok) throw new Error("Firestore list failed (" + response.status + ").");
    const page = await response.json();
    all.push(...(page.documents || []));
    pageToken = page.nextPageToken || "";
    if (!pageToken || !(page.documents || []).length) break;
  }
  return all;
}
export async function createDocument(path, id, record, env) {
  const url = new URL(documentsUrl(path, env));
  url.searchParams.set("documentId", id);
  const response = await authorizedFetch(url.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: encodeFields(record) })
  }, env);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data.error && data.error.message) || "Firestore create failed (" + response.status + ").");
  }
  return await response.json();
}
export async function patchDocument(path, fields, updateTime, env) {
  const url = new URL(documentsUrl(path, env));
  for (const key of Object.keys(fields)) url.searchParams.append("updateMask.fieldPaths", key);
  if (updateTime) url.searchParams.set("currentDocument.updateTime", updateTime);
  const response = await authorizedFetch(url.toString(), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: encodeFields(fields) })
  }, env);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data.error && data.error.message) || "Firestore update failed (" + response.status + ").");
  }
  return await response.json();
}
export async function commitExamResult(sessionId, sessionDocument, uid, result, env) {
  if (!sessionDocument || !sessionDocument.updateTime) throw new Error("Exam session has no concurrency version.");
  const root = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId(env)) + "/databases/(default)/documents";
  const sessionPath = "examSessions/" + sessionId;
  const resultPath = "users/" + uid + "/examResults/" + sessionId;
  const writes = [
    {
      update: { name: documentName(sessionPath, env), fields: encodeFields({ status: "submitted", resultId: sessionId, submittedAt: new Date().toISOString() }) },
      updateMask: { fieldPaths: ["status", "resultId", "submittedAt"] },
      currentDocument: { updateTime: sessionDocument.updateTime }
    },
    {
      update: { name: documentName(resultPath, env), fields: encodeFields(result) },
      currentDocument: { exists: false }
    }
  ];
  const response = await authorizedFetch(root + ":commit", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ writes })
  }, env);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data.error && data.error.message) || "Exam session was already submitted or changed.");
  }
  return await response.json();
}
export async function getQuestion(bankId, questionId, env) {
  const [bankRaw, questionRaw, answerRaw] = await Promise.all([
    getDocument("questionBanks/" + bankId, env),
    getDocument("questionBanks/" + bankId + "/questions/" + questionId, env),
    getDocument("questionBanks/" + bankId + "/answers/" + questionId, env)
  ]);
  const bank = decodeDocument(bankRaw), question = decodeDocument(questionRaw), answer = decodeDocument(answerRaw);
  if (!bank || bank.published !== true || !question || !answer) return null;
  if (!Number.isInteger(answer.correct_option) || answer.correct_option < 0 ||
      answer.correct_option >= (Array.isArray(question.options) ? question.options.length : 0)) return null;
  return {
    bank, question: {
      question: String(question.question || "").slice(0, 1800),
      options: Array.isArray(question.options) ? question.options.slice(0, 6).map(value => String(value).slice(0, 450)) : [],
      difficulty: String(question.difficulty || "Standard").slice(0, 40),
      topic: String(question.topic || bank.topic || "").slice(0, 160),
      order: Number(question.order) || 0,
      source: typeof question.source === "string" ? question.source.slice(0, 200) : ""
    },
    answer: { correct_option: answer.correct_option, explanation: String(answer.explanation || "").slice(0, 1800) },
    version: String(questionRaw.updateTime || "") + "|" + String(answerRaw.updateTime || "")
  };
}
export async function getOwnedExamResult(uid, attemptId, env) {
  const raw = await getDocument("users/" + uid + "/examResults/" + attemptId, env);
  const record = decodeDocument(raw);
  return record && record.uid === uid ? { ...record, id: attemptId } : null;
}
export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
export async function dailyKeySuffix(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
export function decodeIdFromName(name) { return String(name || "").split("/").at(-1) || ""; }
