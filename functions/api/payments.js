import { authorizeRegisteredRequest, firestoreFetch, json } from "../_shared/security.js";

const MAX_BODY_CHARS = 16000;
const MAX_REFERENCE_LENGTH = 120;
const MAX_NAME_LENGTH = 100;
const SETTINGS_PATH = "paymentSettings/default";
const TIMESTAMP_FIELDS = new Set(["createdAt", "updatedAt", "reviewedAt", "startedAt", "expiresAt"]);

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
async function getDocument(env, path) {
  try { return await firestoreFetch(env, path); }
  catch (error) { if (error?.status === 404) return null; throw error; }
}
async function queryDocuments(env, structuredQuery) {
  const rows = await firestoreFetch(env, ":runQuery", { method: "POST", body: { structuredQuery } });
  return (Array.isArray(rows) ? rows : []).filter(row => row.document).map(row => row.document);
}
async function listCollection(env, path, limit = 100) {
  const rows = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({ pageSize: String(Math.min(100, Math.max(1, limit))) });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await firestoreFetch(env, path + "?" + params.toString());
    rows.push(...(page?.documents || []));
    pageToken = page?.nextPageToken || "";
  } while (pageToken && rows.length < limit);
  return rows.slice(0, limit).map(decodeDocument);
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
  if (!(await isAdmin(env, user))) return json({ error: "ADMIN_REQUIRED", message: "This account is not authorized to manage DrMCQ payments." }, 403);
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
async function getPaymentSettings(env) {
  const doc = await getDocument(env, SETTINGS_PATH);
  const stored = decodeFields(doc?.fields || {});
  const amount = Number(stored.amountNPR ?? env.DRMCQ_PREMIUM_PRICE_NPR ?? 1);
  const duration = Number(stored.durationDays ?? env.DRMCQ_PREMIUM_DURATION_DAYS ?? 30);
  const valid = Number.isSafeInteger(amount) && amount >= 1 && amount <= 1000000 &&
    Number.isSafeInteger(duration) && duration >= 1 && duration <= 3650;
  return {
    configured: valid,
    planId: "premium",
    planName: String(stored.planName || env.DRMCQ_PREMIUM_PLAN_NAME || "DrMCQ Premium").slice(0, 80),
    amountNPR: valid ? amount : 1,
    durationDays: valid ? duration : 30,
    premiumRequired: typeof stored.premiumRequired === "boolean" ? stored.premiumRequired : true
  };
}
async function getCoupon(env, code) {
  if (!code) return null;
  if (!/^[A-Z0-9-]{4,24}$/.test(code)) return null;
  const doc = await getDocument(env, "paymentCoupons/" + encodeURIComponent(code));
  return doc ? { doc, record: decodeFields(doc.fields) } : null;
}
function couponDiscount(coupon, baseAmount) {
  let discount = 0;
  if (!coupon) return discount;
  if (coupon.discountType === "free") discount = baseAmount;
  else if (coupon.discountType === "percent") discount = Math.round(baseAmount * Math.min(100, Math.max(0, Number(coupon.discountValue) || 0)) / 100);
  else if (coupon.discountType === "fixed") discount = Math.min(baseAmount, Math.max(0, Number(coupon.discountValue) || 0));
  return Math.min(baseAmount, Math.max(0, discount));
}
function validateCoupon(record) {
  if (!record || record.active !== true) return "This coupon is unavailable or has been disabled.";
  if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) return "This coupon has expired.";
  if (Number(record.maxRedemptions) > 0 && Number(record.redemptions || 0) >= Number(record.maxRedemptions)) return "This coupon has reached its redemption limit.";
  return "";
}
async function buildQuote(env, couponCode = "") {
  const settings = await getPaymentSettings(env);
  const baseAmountNPR = settings.amountNPR;
  let coupon = null;
  if (couponCode) {
    const found = await getCoupon(env, couponCode);
    if (!found) return { error: "COUPON_NOT_FOUND", message: "That coupon code was not found." };
    const problem = validateCoupon(found.record);
    if (problem) return { error: "COUPON_NOT_AVAILABLE", message: problem };
    coupon = { ...found.record, id: couponCode };
  }
  const discountNPR = coupon ? couponDiscount(coupon, baseAmountNPR) : 0;
  return {
    settings,
    baseAmountNPR,
    discountNPR,
    payableAmountNPR: Math.max(0, baseAmountNPR - discountNPR),
    coupon: coupon ? { code: coupon.id, title: coupon.title || coupon.id, discountType: coupon.discountType, discountValue: coupon.discountValue } : null
  };
}
async function getMySubscription(env, uid) {
  const userDoc = await getDocument(env, "users/" + encodeURIComponent(uid));
  const subscription = decodeFields(userDoc?.fields || {}).subscription || null;
  const expires = Date.parse(subscription?.expiresAt || "");
  const active = subscription?.status === "active" && Number.isFinite(expires) && expires > Date.now();
  return { subscription, isActive: active };
}
async function makeSubscriptionWrite(env, uid, requestRecord, requestId, now) {
  const userPath = "users/" + encodeURIComponent(uid);
  const userDoc = await getDocument(env, userPath);
  const previousSubscription = decodeFields(userDoc?.fields || {}).subscription || null;
  const previousExpiry = previousSubscription?.status === "active" ? Date.parse(previousSubscription.expiresAt) : NaN;
  const renewalBase = Number.isFinite(previousExpiry) && previousExpiry > Date.now() ? previousExpiry : Date.now();
  const durationDays = Math.max(1, Math.min(3650, Number(requestRecord.durationDays) || 30));
  const expiresAt = new Date(renewalBase + durationDays * 86400000).toISOString();
  const subscription = {
    status: "active",
    planId: String(requestRecord.planId || "premium"),
    planName: String(requestRecord.planName || "DrMCQ Premium"),
    amountNPR: Number(requestRecord.payableAmountNPR ?? requestRecord.amountNPR) || 0,
    durationDays,
    paymentMethod: String(requestRecord.method || ""),
    transactionReference: String(requestRecord.transactionReference || ""),
    couponCode: String(requestRecord.couponCode || ""),
    paymentRequestId: requestId,
    startedAt: now,
    expiresAt
  };
  return {
    update: {
      name: documentName(env, userPath),
      fields: encodeFields({ subscription }),
      updateMask: { fieldPaths: ["subscription"] }
    },
    currentDocument: userDoc ? { updateTime: userDoc.updateTime } : { exists: false }
  };
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function handleGet(request, env, user) {
  const url = new URL(request.url);
  const action = url.searchParams.get("action") || "";
  if (action === "config") {
    const settings = await getPaymentSettings(env);
    return json({ ...settings, adminContactConfigured: Boolean(env.DRMCQ_ADMIN_EMAILS) });
  }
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
    const requests = rows.map(decodeDocument).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))).slice(0, 10);
    return json({ requests, ...subscription });
  }
  if (action === "quote") {
    const code = String(url.searchParams.get("coupon") || "").trim().toUpperCase();
    const quote = await buildQuote(env, code);
    if (quote.error) return json({ error: quote.error, message: quote.message }, 400);
    return json({
      baseAmountNPR: quote.baseAmountNPR,
      discountNPR: quote.discountNPR,
      payableAmountNPR: quote.payableAmountNPR,
      durationDays: quote.settings.durationDays,
      planName: quote.settings.planName,
      coupon: quote.coupon
    });
  }
  if (action === "admin-list") {
    const denied = await requireAdmin(env, user);
    if (denied) return denied;
    return json({ requests: await listCollection(env, "paymentRequests", 100) });
  }
  if (action === "admin-coupons") {
    const denied = await requireAdmin(env, user);
    if (denied) return denied;
    return json({ coupons: await listCollection(env, "paymentCoupons", 100) });
  }
  return json({ error: "INVALID_ACTION" }, 400);
}
async function createPaymentRequest(env, user, body) {
  const couponCode = String(body.couponCode || "").trim().toUpperCase();
  const quote = await buildQuote(env, couponCode);
  if (quote.error) return json({ error: quote.error, message: quote.message }, 400);
  const settings = quote.settings;
  const payerName = String(body.payerName || user.email || "Student").trim().slice(0, MAX_NAME_LENGTH);
  const payerPhone = String(body.payerPhone || "").trim().slice(0, 24);
  const payable = quote.payableAmountNPR;
  const isCouponOnly = payable === 0 && Boolean(couponCode);
  const method = isCouponOnly ? "coupon" : String(body.method || "").toLowerCase();
  const reference = String(body.transactionReference || "").trim().slice(0, MAX_REFERENCE_LENGTH);
  if (payerName.length < 2 || (!isCouponOnly && !["esewa", "khalti"].includes(method)) || (!isCouponOnly && (reference.length < 4 || reference.length > MAX_REFERENCE_LENGTH))) {
    return json({ error: "INVALID_PAYMENT_DETAILS", message: isCouponOnly ? "Enter your name before redeeming this coupon." : "Choose a wallet, enter your payer name, and provide the transaction reference." }, 400);
  }
  let referenceLockId = "";
  if (!isCouponOnly) {
    referenceLockId = await sha256Hex(method + ":" + reference.toUpperCase());
    if (await getDocument(env, "paymentReferenceLocks/" + referenceLockId)) {
      return json({ error: "REFERENCE_ALREADY_USED", message: "This transaction reference has already been submitted. Check the reference or contact the administrator." }, 409);
    }
  }

  let couponDoc = null;
  let couponRecord = null;
  if (couponCode) {
    const found = await getCoupon(env, couponCode);
    if (!found) return json({ error: "COUPON_NOT_FOUND", message: "That coupon code was not found." }, 400);
    const problem = validateCoupon(found.record);
    if (problem) return json({ error: "COUPON_NOT_AVAILABLE", message: problem }, 400);
    couponDoc = found.doc;
    couponRecord = found.record;
  }

  const id = crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();
  const autoApproved = isCouponOnly;
  const fields = {
    userUid: user.uid,
    userEmail: String(user.email || "").slice(0, 254),
    payerName,
    payerPhone,
    method,
    planId: settings.planId,
    planName: settings.planName,
    amountNPR: quote.baseAmountNPR,
    discountNPR: quote.discountNPR,
    payableAmountNPR: payable,
    durationDays: settings.durationDays,
    couponCode,
    transactionReference: reference,
    referenceLockId,
    status: autoApproved ? "approved" : "pending",
    createdAt: now,
    updatedAt: now,
    ...(autoApproved ? { reviewedAt: now, reviewedBy: "coupon-redemption" } : {})
  };
  const writes = [{
    update: { name: documentName(env, "paymentRequests/" + id), fields: encodeFields(fields) },
    currentDocument: { exists: false }
  }];
  if (referenceLockId) {
    writes.push({
      update: {
        name: documentName(env, "paymentReferenceLocks/" + referenceLockId),
        fields: encodeFields({ requestId: id, method, reference, createdAt: now })
      },
      currentDocument: { exists: false }
    });
  }
  if (couponDoc) {
    writes.push({
      update: {
        name: couponDoc.name,
        fields: encodeFields({ redemptions: Number(couponRecord.redemptions || 0) + 1, updatedAt: now }),
        updateMask: { fieldPaths: ["redemptions", "updatedAt"] }
      },
      currentDocument: { updateTime: couponDoc.updateTime }
    });
  }
  if (autoApproved) writes.push(await makeSubscriptionWrite(env, user.uid, fields, id, now));

  try {
    await firestoreFetch(env, ":commit", { method: "POST", body: { writes } });
  } catch (error) {
    if (error?.status === 409 || error?.status === 400) {
      return json({ error: couponDoc ? "COUPON_OR_PAYMENT_CONFLICT" : "PAYMENT_REFERENCE_CONFLICT", message: "This coupon or transaction was just used by another request. Refresh and try again." }, 409);
    }
    throw error;
  }
  return json({ id, ...fields, autoApproved }, 201);
}
async function createCoupon(env, user, body) {
  const title = String(body.title || "").trim().slice(0, 80);
  let code = String(body.code || "").trim().toUpperCase();
  if (!code) code = "DRMCQ-" + Array.from(crypto.getRandomValues(new Uint8Array(5)), b => (b % 36).toString(36)).join("").toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(code) || !title) return json({ error: "INVALID_COUPON", message: "Enter a coupon title and a code of 4–24 letters, numbers or hyphens." }, 400);
  const discountType = String(body.discountType || "").toLowerCase();
  const discountValue = discountType === "free" ? 100 : Number(body.discountValue);
  const maxRedemptions = Number(body.maxRedemptions || 0);
  if (!["percent", "fixed", "free"].includes(discountType) ||
      !Number.isSafeInteger(discountValue) || discountValue < 1 ||
      (discountType === "percent" && discountValue > 100) ||
      (discountType === "fixed" && discountValue > 1000000) ||
      !Number.isSafeInteger(maxRedemptions) || maxRedemptions < 0 || maxRedemptions > 1000000) {
    return json({ error: "INVALID_COUPON", message: "Check the discount and redemption limit." }, 400);
  }
  let expiresAt = "";
  if (body.expiresAt) {
    const parsed = new Date(String(body.expiresAt).length === 10 ? String(body.expiresAt) + "T23:59:59.999+05:45" : body.expiresAt);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) return json({ error: "INVALID_COUPON_EXPIRY", message: "Coupon expiry must be a future date." }, 400);
    expiresAt = parsed.toISOString();
  }
  const now = new Date().toISOString();
  const fields = {
    code, title, discountType, discountValue, maxRedemptions, redemptions: 0,
    expiresAt: expiresAt || null, active: true, createdAt: now, updatedAt: now,
    createdBy: user.uid
  };
  try {
    await firestoreFetch(env, "paymentCoupons?documentId=" + encodeURIComponent(code), { method: "POST", body: { fields: encodeFields(fields) } });
  } catch (error) {
    if (error?.status === 409) return json({ error: "COUPON_CODE_EXISTS", message: "That coupon code already exists. Choose another code." }, 409);
    throw error;
  }
  return json(fields, 201);
}
async function setCouponActive(env, body) {
  const code = String(body.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(code)) return json({ error: "INVALID_COUPON_CODE" }, 400);
  const doc = await getDocument(env, "paymentCoupons/" + encodeURIComponent(code));
  if (!doc) return json({ error: "COUPON_NOT_FOUND" }, 404);
  const active = body.active === true;
  await firestoreFetch(env, "paymentCoupons/" + encodeURIComponent(code) + "?updateMask.fieldPaths=active&updateMask.fieldPaths=updatedAt", {
    method: "PATCH",
    body: { fields: encodeFields({ active, updatedAt: new Date().toISOString() }) }
  });
  return json({ code, active });
}
async function saveSettings(env, body) {
  const amountNPR = Number(body.amountNPR);
  const durationDays = Number(body.durationDays);
  const planName = String(body.planName || "DrMCQ Premium").trim().slice(0, 80);
  if (!Number.isSafeInteger(amountNPR) || amountNPR < 1 || amountNPR > 1000000 ||
      !Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 3650 || !planName) {
    return json({ error: "INVALID_PAYMENT_SETTINGS", message: "Price must be NPR 1–1,000,000 and validity must be 1–3,650 days." }, 400);
  }
  if (typeof body.premiumRequired !== "boolean") return json({ error: "INVALID_PAYMENT_SETTINGS", message: "Choose whether Premium access is required." }, 400);
  const existing = await getDocument(env, SETTINGS_PATH);
  const now = new Date().toISOString();
  const fields = { amountNPR, durationDays, planName, premiumRequired: body.premiumRequired, updatedAt: now, updatedBy: body.updatedBy || "" };
  await firestoreFetch(env, SETTINGS_PATH + (existing ? "?updateMask.fieldPaths=amountNPR&updateMask.fieldPaths=durationDays&updateMask.fieldPaths=planName&updateMask.fieldPaths=premiumRequired&updateMask.fieldPaths=updatedAt" : ""), {
    method: existing ? "PATCH" : "PATCH",
    body: {
      fields: encodeFields(fields),
      ...(existing ? {} : {})
    }
  }).catch(async error => {
    if (existing || error?.status !== 404) throw error;
    await firestoreFetch(env, "paymentSettings?documentId=default", { method: "POST", body: { fields: encodeFields(fields) } });
  });
  return json({ amountNPR, durationDays, planName, premiumRequired: body.premiumRequired });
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
  if (requestRecord.status !== "pending") return json({ error: "PAYMENT_ALREADY_REVIEWED", message: "This payment request is no longer pending." }, 409);

  const now = new Date().toISOString();
  const requestWrite = {
    update: {
      name: requestDoc.name,
      fields: encodeFields({
        status: decision, reviewedAt: now, reviewedBy: user.uid,
        reviewedByEmail: String(user.email || "").slice(0, 254), updatedAt: now
      }),
      updateMask: { fieldPaths: ["status", "reviewedAt", "reviewedBy", "reviewedByEmail", "updatedAt"] }
    },
    currentDocument: { updateTime: requestDoc.updateTime }
  };
  const writes = [requestWrite];
  if (decision === "approved") {
    writes.push(await makeSubscriptionWrite(env, requestRecord.userUid, requestRecord, id, now));
  } else {
    if (requestRecord.couponCode) {
      const couponDoc = await getDocument(env, "paymentCoupons/" + encodeURIComponent(requestRecord.couponCode));
      if (couponDoc) {
        const coupon = decodeFields(couponDoc.fields);
        writes.push({
          update: {
            name: couponDoc.name,
            fields: encodeFields({ redemptions: Math.max(0, Number(coupon.redemptions || 0) - 1), updatedAt: now }),
            updateMask: { fieldPaths: ["redemptions", "updatedAt"] }
          },
          currentDocument: { updateTime: couponDoc.updateTime }
        });
      }
    }
    if (requestRecord.referenceLockId) {
      const lock = await getDocument(env, "paymentReferenceLocks/" + encodeURIComponent(requestRecord.referenceLockId));
      if (lock) writes.push({ delete: lock.name, currentDocument: { updateTime: lock.updateTime } });
    }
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
  const denied = await requireAdmin(env, user);
  if (denied) return denied;
  if (action === "review") return reviewPayment(env, user, body);
  if (action === "create-coupon") return createCoupon(env, user, body);
  if (action === "set-coupon-active") return setCouponActive(env, body);
  if (action === "save-settings") return saveSettings(env, body);
  return json({ error: "INVALID_ACTION" }, 400);
}
async function authorizeAndRun({ request, env }, handler) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "SERVER_CONFIGURATION_ERROR", message: "Protected Firestore server access is not configured for payments." }, 503);
  try { return await handler(request, env, auth.user); }
  catch (error) { return json({ error: "PAYMENT_SERVICE_UNAVAILABLE", message: safeError() }, 502); }
}
export async function onRequestGet(context) {
  return authorizeAndRun(context, handleGet);
}
export async function onRequestPost(context) {
  return authorizeAndRun(context, handlePost);
}
