import { authorizeRegisteredRequest, firestoreFetch, json } from "../_shared/security.js";

const MAX_BODY_CHARS = 12000;
const MAX_REFERENCE_LENGTH = 120;
const MAX_NAME_LENGTH = 100;

function decodeValue(value) {
  if (!value || typeof value !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(value, "nullValue")) return null;
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.booleanValue === "boolean") return value.booleanValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (typeof value.timestampValue === "string") return value.timestampValue;
  if (value.mapValue?.fields) return decodeFields(value.mapValue.fields);
  if (Array.isArray(value.arrayValue?.values)) return value.arrayValue.values.map(decodeValue);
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
  if (typeof value === "number") return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === "object") return { mapValue: { fields: encodeFields(value) } };
  return { stringValue: String(value) };
}
const TIMESTAMP_FIELDS = new Set(["createdAt", "updatedAt", "reviewedAt", "startedAt", "expiresAt"]);
function encodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [
    key,
    TIMESTAMP_FIELDS.has(key) && typeof value === "string" ? { timestampValue: value } : encodeValue(value)
  ]));
}
function documentName(env, path) {
  const projectId = env.FIREBASE_PROJECT_ID || "drmcq-fe509";
  return "projects/" + projectId + "/databases/(default)/documents/" + path;
}
function safeError() {
  return "The DrMCQ payment service could not complete this request. Please retry.";
}
function planConfig(env) {
  const amount = Number(String(env.DRMCQ_PREMIUM_PRICE_NPR || "").trim());
  const duration = Number(String(env.DRMCQ_PREMIUM_DURATION_DAYS || "30").trim());
  const configured = Number.isSafeInteger(amount) && amount > 0 && amount <= 1000000 &&
    Number.isSafeInteger(duration) && duration > 0 && duration <= 3650;
  return {
    configured,
    planId: "premium",
    planName: String(env.DRMCQ_PREMIUM_PLAN_NAME || "DrMCQ Premium").slice(0, 80),
    amountNPR: configured ? amount : null,
    durationDays: configured ? duration : null
  };
}
async function getDocument(env, path) {
  try { return await firestoreFetch(env, path); }
  catch (error) { if (error?.status === 404) return null; throw error; }
}
async function queryDocuments(env, structuredQuery) {
  const rows = await firestoreFetch(env, ":runQuery", { method: "POST", body: { structuredQuery } });
  return (Array.isArray(rows) ? rows : []).filter(row => row.document).map(row => row.document);
}
async function listPaymentRequests(env, limit = 100) {
  const rows = await queryDocuments(env, {
    from: [{ collectionId: "paymentRequests" }],
    orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
    limit: Math.min(100, Math.max(1, limit))
  });
  return rows.map(decodeDocument);
}
async function isAdmin(env, user) {
  const allowedEmails = String(env.DRMCQ_ADMIN_EMAILS || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  if (user.email && user.emailVerified === true && allowedEmails.includes(user.email.toLowerCase())) return true;
  const doc = await getDocument(env, "admins/" + encodeURIComponent(user.uid));
  if (!doc) return false;
  const record = decodeFields(doc.fields);
  return record.role === "admin" && record.active === true;
}
async function requireAdmin(env, user) {
  if (!(await isAdmin(env, user))) return json({ error: "ADMIN_REQUIRED", message: "This account is not authorized to review DrMCQ payments." }, 403);
  return null;
}
async function readBody(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) throw Object.assign(new Error("REQUEST_TOO_LARGE"), { status: 413 });
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_JSON");
    return value;
  } catch {
    throw Object.assign(new Error("INVALID_JSON"), { status: 400 });
  }
}
async function getMySubscription(env, uid) {
  const userDoc = await getDocument(env, "users/" + encodeURIComponent(uid));
  const subscription = decodeFields(userDoc?.fields || {}).subscription || null;
  const now = Date.now();
  const active = subscription?.status === "active" && Number.isFinite(Date.parse(subscription.expiresAt)) && Date.parse(subscription.expiresAt) > now;
  return { subscription, isActive: active };
}
async function handleGet(request, env, user) {
  const action = new URL(request.url).searchParams.get("action") || "";
  if (action === "config") return json(planConfig(env));
  if (action === "admin-status") return json({ isAdmin: await isAdmin(env, user) });
  if (action === "mine") {
    const [rows, subscription] = await Promise.all([
      queryDocuments(env, {
        from: [{ collectionId: "paymentRequests" }],
        where: { fieldFilter: { field: { fieldPath: "userUid" }, op: "EQUAL", value: { stringValue: user.uid } } },
        limit: 1000
      }),
      getMySubscription(env, user.uid)
    ]);
    const requests = rows.map(decodeDocument)
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, 10);
    return json({ requests, ...subscription });
  }
  if (action === "admin-list") {
    const denied = await requireAdmin(env, user);
    if (denied) return denied;
    return json({ requests: await listPaymentRequests(env, 100) });
  }
  return json({ error: "INVALID_ACTION" }, 400);
}
async function createPaymentRequest(env, user, body) {
  const plan = planConfig(env);
  if (!plan.configured) return json({
    error: "PAYMENT_PLAN_NOT_CONFIGURED",
    message: "The DrMCQ administrator must configure the premium price in Cloudflare Pages before payment requests can be submitted."
  }, 503);

  const method = String(body.method || "").toLowerCase();
  const payerName = String(body.payerName || "").trim().slice(0, MAX_NAME_LENGTH);
  const payerPhone = String(body.payerPhone || "").trim().slice(0, 24);
  const reference = String(body.transactionReference || "").trim().slice(0, MAX_REFERENCE_LENGTH);
  if (!["esewa", "khalti"].includes(method) || payerName.length < 2 || reference.length < 4) {
    return json({ error: "INVALID_PAYMENT_DETAILS", message: "Choose a wallet, enter the payer name, and provide a transaction reference of at least four characters." }, 400);
  }

  const duplicateRows = await queryDocuments(env, {
    from: [{ collectionId: "paymentRequests" }],
    where: { fieldFilter: { field: { fieldPath: "transactionReference" }, op: "EQUAL", value: { stringValue: reference } } },
    limit: 20
  });
  const duplicate = duplicateRows.map(decodeDocument).find(row =>
    row.status === "pending" || row.status === "approved"
  );
  if (duplicate) return json({
    error: "REFERENCE_ALREADY_USED",
    message: "This transaction reference is already attached to another pending or approved payment request. Check the reference and contact the administrator if it is correct."
  }, 409);

  const id = crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();
  const fields = {
    userUid: user.uid,
    userEmail: String(user.email || "").slice(0, 254),
    payerName,
    payerPhone,
    method,
    planId: plan.planId,
    planName: plan.planName,
    amountNPR: plan.amountNPR,
    durationDays: plan.durationDays,
    transactionReference: reference,
    status: "pending",
    createdAt: now,
    updatedAt: now
  };
  await firestoreFetch(env, "paymentRequests?documentId=" + encodeURIComponent(id), {
    method: "POST", body: { fields: encodeFields(fields) }
  });
  return json({ id, ...fields }, 201);
}
async function reviewPayment(env, user, body) {
  const denied = await requireAdmin(env, user);
  if (denied) return denied;
  const id = String(body.requestId || "");
  const decision = String(body.decision || "").toLowerCase();
  if (!/^[A-Za-z0-9_-]{12,80}$/.test(id) || !["approved", "rejected"].includes(decision)) {
    return json({ error: "INVALID_REVIEW", message: "Choose a valid payment request and approval decision." }, 400);
  }

  const requestDoc = await getDocument(env, "paymentRequests/" + encodeURIComponent(id));
  if (!requestDoc) return json({ error: "PAYMENT_REQUEST_NOT_FOUND" }, 404);
  const requestRecord = decodeFields(requestDoc.fields);
  if (requestRecord.status !== "pending") {
    return json({ error: "PAYMENT_ALREADY_REVIEWED", message: "This payment request is no longer pending." }, 409);
  }

  const now = new Date().toISOString();
  const requestWrite = {
    update: {
      name: requestDoc.name,
      fields: encodeFields({
        status: decision,
        reviewedAt: now,
        reviewedBy: user.uid,
        reviewedByEmail: String(user.email || "").slice(0, 254),
        updatedAt: now
      }),
      updateMask: { fieldPaths: ["status", "reviewedAt", "reviewedBy", "reviewedByEmail", "updatedAt"] }
    },
    currentDocument: { updateTime: requestDoc.updateTime }
  };
  const writes = [requestWrite];

  if (decision === "approved") {
    const durationDays = Math.max(1, Math.min(3650, Number(requestRecord.durationDays) || 30));
    const userPath = "users/" + encodeURIComponent(requestRecord.userUid);
    const userDoc = await getDocument(env, userPath);
    const previousSubscription = decodeFields(userDoc?.fields || {}).subscription || null;
    const previousExpiry = previousSubscription?.status === "active" ? Date.parse(previousSubscription.expiresAt) : NaN;
    const renewalBase = Number.isFinite(previousExpiry) && previousExpiry > Date.now() ? previousExpiry : Date.now();
    const expiresAt = new Date(renewalBase + durationDays * 86400000).toISOString();
    const subscription = {
      status: "active",
      planId: String(requestRecord.planId || "premium"),
      planName: String(requestRecord.planName || "DrMCQ Premium"),
      amountNPR: Number(requestRecord.amountNPR) || 0,
      durationDays,
      paymentMethod: String(requestRecord.method || ""),
      transactionReference: String(requestRecord.transactionReference || ""),
      paymentRequestId: id,
      startedAt: now,
      expiresAt
    };
    writes.push({
      update: {
        name: documentName(env, userPath),
        fields: encodeFields({ subscription }),
        updateMask: { fieldPaths: ["subscription"] }
      },
      currentDocument: userDoc ? { updateTime: userDoc.updateTime } : { exists: false }
    });
  }

  try {
    await firestoreFetch(env, ":commit", { method: "POST", body: { writes } });
  } catch (error) {
    if (error?.status === 409 || error?.status === 400) {
      return json({ error: "PAYMENT_REVIEW_CONFLICT", message: "The payment changed while you were reviewing it. Refresh the queue and try again." }, 409);
    }
    throw error;
  }
  return json({ id, status: decision });
}
async function handlePost(request, env, user) {
  let body;
  try { body = await readBody(request); }
  catch (error) { return json({ error: error.message, message: "Send a valid payment request." }, error.status || 400); }
  const action = String(body.action || "");
  if (action === "create-request") return createPaymentRequest(env, user, body);
  if (action === "review") return reviewPayment(env, user, body);
  return json({ error: "INVALID_ACTION" }, 400);
}

async function authorizeAndRun({ request, env }, handler) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured for payments." }, 503);
  }
  try { return await handler(request, env, auth.user); }
  catch (error) {
    return json({ error: "PAYMENT_SERVICE_UNAVAILABLE", message: safeError(error) }, 502);
  }
}
export async function onRequestGet(context) {
  return authorizeAndRun(context, handleGet);
}
export async function onRequestPost(context) {
  return authorizeAndRun(context, handlePost);
}
