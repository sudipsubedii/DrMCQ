import { authorizeRegisteredRequest, firestoreFetch, json, enforceUserRateLimit, requireFirebaseProjectId } from "../_shared/security.js";
import { activeEntitlements, createSubscriptionEntitlement, subscriptionRecords } from "../_shared/premium-entitlements.js";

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
  const projectId = requireFirebaseProjectId(env);
  return "projects/" + projectId + "/databases/(default)/documents/" + path;
}
function safeError() {
  return "The DrMCQ payment service could not complete this request. Please retry.";
}
async function rateLimitError(env, key, max, seconds) {
  const result = await enforceUserRateLimit(env, key, max, seconds);
  if (result.allowed) return null;
  const status = result.status === 503 ? 503 : 429;
  return json({
    error: result.error || "RATE_LIMITED",
    message: status === 429 ? "Too many requests. Please wait before trying again." : "The security rate-limit service is unavailable."
  }, status);
}
async function appendAdminAuditEvent(env, user, action, details = {}) {  if (!env.DB || typeof env.DB.prepare !== "function") throw new Error("ADMIN_AUDIT_UNAVAILABLE");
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
    String(action || "").slice(0, 80),
    String(details.resourceType || "").slice(0, 80),
    String(details.resourceId || "").slice(0, 120),
    JSON.stringify(details.metadata || {}).slice(0, 2000),
    new Date().toISOString()
  ).run();
  return true;
}
function getPaymentMethods(settings = {}) {
  const defaults = {
    esewa: { label: "eSewa", walletId: "9745997040", holder: "Sandeep Subedi", qrPath: "/payment-qr/esewa.png" },
    khalti: { label: "Khalti", walletId: "9745997040", holder: "Sandeep Subedi", qrPath: "/payment-qr/khalti.png" }
  };
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
    const saved = settings.paymentMethods?.[key] || {};
    const method = { ...fallback };
    // Empty strings from an incomplete settings save must not erase the
    // working server defaults. Non-empty administrator values override them.
    for (const field of ["walletId", "holder", "qrPath"]) {
      const value = saved[field];
      if (typeof value === "string" && value.trim()) method[field] = value.trim();
    }
    const safeQrPath = typeof method.qrPath === "string" && /^\/(?:payment-qr|assets\/payments)\/[A-Za-z0-9._-]+\.(?:png|webp|svg)$/i.test(method.qrPath);
    method.configured = Boolean(String(method.walletId || "").trim() && String(method.holder || "").trim() && safeQrPath);
    return [key, method];
  }));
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
  // authorizeRegisteredRequest already verified this role server-side.
  return user?.isAdmin === true;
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
  const legacyAmount = Number(stored.amountNPR ?? 0);
  const configuredMinimum = Number(env.DRMCQ_MIN_PRICE_NPR);
  const branchMinimum = String(env.CF_PAGES_BRANCH || "") === "feature/personal-qr-payments" ? 1 : 100;
  const minimumPrice = Number.isSafeInteger(configuredMinimum) && configuredMinimum >= branchMinimum
    ? configuredMinimum
    : branchMinimum;
  const validPrice = value => Number.isSafeInteger(Number(value)) && Number(value) >= minimumPrice && Number(value) <= 1000000;
  const prices = {
    "1m": validPrice(stored.prices?.["1m"]) ? Number(stored.prices["1m"]) : (validPrice(stored.price1MonthNPR) ? Number(stored.price1MonthNPR) : legacyAmount),
    "6m": validPrice(stored.prices?.["6m"]) ? Number(stored.prices["6m"]) : (validPrice(stored.price6MonthsNPR) ? Number(stored.price6MonthsNPR) : legacyAmount),
    "12m": validPrice(stored.prices?.["12m"]) ? Number(stored.prices["12m"]) : (validPrice(stored.price12MonthsNPR) ? Number(stored.price12MonthsNPR) : legacyAmount)
  };
  const valid = stored.pricingConfigured === true && Object.values(prices).every(validPrice);
  const planEnabled = Object.fromEntries(["1m", "6m", "12m"].map(code => [code,
    typeof stored.planEnabled?.[code] === "boolean" ? stored.planEnabled[code] : true
  ]));
  return {
    configured: valid,
    planId: "premium",
    planName: String(stored.planName || env.DRMCQ_PREMIUM_PLAN_NAME || "DrMCQ Premium").slice(0, 80),
    prices,
    amountNPR: prices["1m"],
    durationDays: 30,
    premiumRequired: typeof stored.premiumRequired === "boolean" ? stored.premiumRequired : true,
    premiumScopes: stored.premiumScopes && typeof stored.premiumScopes === "object" ? stored.premiumScopes : {},
    planEnabled,
    paymentMethods: getPaymentMethods(stored)
  };
}
function fallbackPaymentSettings(env, unavailable = true) {
  return {
    configured: false,
    pricingConfigured: false,
    paymentSettingsUnavailable: unavailable,
    planId: "premium",
    planName: String(env.DRMCQ_PREMIUM_PLAN_NAME || "DrMCQ Premium").slice(0, 80),
    prices: { "1m": 0, "6m": 0, "12m": 0 },
    amountNPR: 0,
    durationDays: 30,
    premiumRequired: true,
    premiumScopes: {},
    planEnabled: { "1m": true, "6m": true, "12m": true },
    paymentMethods: getPaymentMethods({})
  };
}
async function getPaymentSettingsForRead(env) {
  try { return { ...(await getPaymentSettings(env)), paymentSettingsUnavailable: false }; }
  catch {
    // Keep Premium identity independent from a transient payment-settings read.
    return fallbackPaymentSettings(env, true);
  }
}
function hasScopeEntitlement(entitlements, program, year) {
  return entitlements.some(item =>
    String(item.program || "") === String(program || "") &&
    String(item.year || "") === String(year || "")
  );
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
  const now = Date.now();
  if (record.startsAt && (!Number.isFinite(Date.parse(record.startsAt)) || Date.parse(record.startsAt) > now)) return "This coupon is not active yet.";
  if (record.expiresAt && (!Number.isFinite(Date.parse(record.expiresAt)) || Date.parse(record.expiresAt) <= now)) return "This coupon has expired.";
  if (Number(record.maxRedemptions) > 0 && Number(record.redemptions || 0) >= Number(record.maxRedemptions)) return "This coupon has reached its redemption limit.";
  return "";
}
async function buildQuote(env, couponCode = "", planCode = "1m", existingSettings = null) {
  const settings = existingSettings || await getPaymentSettings(env);
  const months = { "1m": 1, "6m": 6, "12m": 12 };
  if (!Object.prototype.hasOwnProperty.call(months, planCode)) {
    return { error: "INVALID_PLAN", message: "Choose a 1-, 6- or 12-month subscription." };
  }
  if (settings.planEnabled?.[planCode] === false) {
    return { error: "PLAN_DISABLED", message: "This subscription term is not currently available." };
  }
  const baseAmountNPR = Number(settings.prices[planCode]);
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
    planCode,
    durationMonths: months[planCode],
    baseAmountNPR,
    discountNPR,
    payableAmountNPR: Math.max(0, baseAmountNPR - discountNPR),
    coupon: coupon ? { code: coupon.id, title: coupon.title || coupon.id, discountType: coupon.discountType, discountValue: coupon.discountValue } : null
  };
}
async function getMySubscription(env, uid) {
  const userDoc = await getDocument(env, "users/" + encodeURIComponent(uid));
  const fields = decodeFields(userDoc?.fields || {});
  const subscriptionHistory = subscriptionRecords(fields).sort((a, b) =>
    (Date.parse(b.expiresAt || "") || 0) - (Date.parse(a.expiresAt || "") || 0)
  );
  const subscriptions = activeEntitlements(fields);
  const subscription = subscriptions.length
    ? [...subscriptions].sort((a, b) => String(b.expiresAt).localeCompare(String(a.expiresAt)))[0]
    : subscriptionHistory[0] || null;
  return {
    subscription,
    subscriptions,
    subscriptionHistory,
    isActive: subscriptions.length > 0,
    serverTime: new Date().toISOString()
  };
}
async function makeSubscriptionWrite(env, uid, requestRecord, requestId, now) {
  const userPath = "users/" + encodeURIComponent(uid);
  const userDoc = await getDocument(env, userPath);
  const userFields = decodeFields(userDoc?.fields || {});
  const { entitlement, subscriptions } = createSubscriptionEntitlement(
    subscriptionRecords(userFields), requestRecord, requestId, now
  );
  return {
    update: {
      name: documentName(env, userPath),
      fields: encodeFields({ subscriptions, subscription: entitlement })
    },
    updateMask: { fieldPaths: ["subscriptions", "subscription"] },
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
    const settings = await getPaymentSettingsForRead(env);
    const paymentMethods = getPaymentMethods(settings);
    // These two QR images are version-controlled Pages static assets.
    const paymentQrConfigured = true;
    return json({
      ...settings,
      paymentMethods,
      paymentMethodsConfigured: Object.values(paymentMethods).every(method => method.configured),
      paymentQrConfigured,
      adminContactConfigured: Boolean(env.DRMCQ_ADMIN_EMAILS)
    });
  }
  if (action === "admin-status") return json({ isAdmin: user.isAdmin === true });
  if (action === "identity") {
    const emptyAdminSubscription = {
      subscription: null,
      subscriptions: [],
      subscriptionHistory: [],
      isActive: false,
      serverTime: new Date().toISOString()
    };
    const [settings, subscription] = await Promise.all([
      getPaymentSettingsForRead(env),
      user.isAdmin === true ? Promise.resolve(emptyAdminSubscription) : getMySubscription(env, user.uid)
    ]);
    const paymentMethods = getPaymentMethods(settings);
    return json({
      ...settings,
      ...subscription,
      paymentMethods,
      paymentMethodsConfigured: Object.values(paymentMethods).every(method => method.configured),
      paymentQrConfigured: true,
      adminContactConfigured: Boolean(env.DRMCQ_ADMIN_EMAILS),
      isAdmin: user.isAdmin === true
    });
  }
  if (action === "bootstrap") {
    const planCode = String(url.searchParams.get("plan") || "1m");
    const program = String(url.searchParams.get("program") || "");
    const year = Number(url.searchParams.get("year"));
    const couponCode = String(url.searchParams.get("coupon") || "").trim().toUpperCase();
    const [settings, rowsResult, subscription] = await Promise.all([
      getPaymentSettingsForRead(env),
      queryDocuments(env, {
        from: [{ collectionId: "paymentRequests" }],
        where: { fieldFilter: { field: { fieldPath: "userUid" }, op: "EQUAL", value: { stringValue: user.uid } } },
        orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
        limit: 10
      }).then(rows => ({ ok: true, rows })).catch(() => ({ ok: false, rows: [] })),
      user.isAdmin === true
        ? Promise.resolve({ subscription: null, subscriptions: [], subscriptionHistory: [], isActive: false, serverTime: new Date().toISOString() })
        : getMySubscription(env, user.uid)
    ]);
    const paymentMethods = getPaymentMethods(settings);
    const quote = settings.configured && program && Number.isInteger(year) && settings.planEnabled?.[planCode] !== false
      ? await buildQuote(env, couponCode, planCode, settings)
      : null;
    if (quote?.error) return json({ error: quote.error, message: quote.message }, 400);
    const requests = rowsResult.rows.map(decodeDocument);
    return json({
      ...settings,
      paymentMethods,
      paymentMethodsConfigured: Object.values(paymentMethods).every(method => method.configured),
      paymentQrConfigured: true,
      adminContactConfigured: Boolean(env.DRMCQ_ADMIN_EMAILS),
      isAdmin: user.isAdmin === true,
      requests,
      paymentHistoryUnavailable: !rowsResult.ok,
      ...subscription,
      quote: quote ? {
        planCode: quote.planCode,
        durationMonths: quote.durationMonths,
        baseAmountNPR: quote.baseAmountNPR,
        discountNPR: quote.discountNPR,
        payableAmountNPR: quote.payableAmountNPR,
        planName: quote.settings.planName,
        coupon: quote.coupon
      } : null
    });
  }
  if (action === "mine") {
    const [rows, subscription] = await Promise.all([
      queryDocuments(env, {
        from: [{ collectionId: "paymentRequests" }],
        where: { fieldFilter: { field: { fieldPath: "userUid" }, op: "EQUAL", value: { stringValue: user.uid } } },
        limit: 1000
      }),
      user.isAdmin === true
        ? Promise.resolve({ subscription: null, subscriptions: [], subscriptionHistory: [], isActive: false, serverTime: new Date().toISOString() })
        : getMySubscription(env, user.uid)
    ]);
    const requests = rows.map(decodeDocument)
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, 10);
    return json({ requests, ...subscription });
  }
  if (action === "quote") {
    const throttled = await rateLimitError(env, "payment-quote:" + user.uid, 20, 60);
    if (throttled) return throttled;
    const code = String(url.searchParams.get("coupon") || "").trim().toUpperCase();
    const planCode = String(url.searchParams.get("plan") || "1m");
    const quote = await buildQuote(env, code, planCode);
    if (quote.error) return json({ error: quote.error, message: quote.message }, 400);
    return json({
      planCode: quote.planCode,
      durationMonths: quote.durationMonths,
      baseAmountNPR: quote.baseAmountNPR,
      discountNPR: quote.discountNPR,
      payableAmountNPR: quote.payableAmountNPR,
      planName: quote.settings.planName,
      coupon: quote.coupon
    });
  }
  if (action === "admin-list") {
    const denied = await requireAdmin(env, user);
    if (denied) return denied;
    const byStatus = status => queryDocuments(env, {
      from: [{ collectionId: "paymentRequests" }],
      where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: status } } },
      limit: status === "pending" ? 1000 : 100
    });
    const [pending, approved, rejected] = await Promise.all([
      byStatus("pending"), byStatus("approved"), byStatus("rejected")
    ]);
    return json({ requests: [...pending, ...approved, ...rejected].map(decodeDocument) });
  }
  if (action === "admin-coupons") {
    const denied = await requireAdmin(env, user);
    if (denied) return denied;
    return json({ coupons: await listCollection(env, "paymentCoupons", 100), serverTime: new Date().toISOString() });
  }
  if (action === "admin-audit") {
    const denied = await requireAdmin(env, user);
    if (denied) return denied;
    if (!env.DB || typeof env.DB.prepare !== "function") return json({ error: "AUDIT_DATABASE_UNAVAILABLE" }, 503);
    try {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS admin_audit_events (
          event_id TEXT PRIMARY KEY, actor_uid TEXT NOT NULL, actor_email TEXT,
          action TEXT NOT NULL, resource_type TEXT, resource_id TEXT,
          details_json TEXT NOT NULL, created_at TEXT NOT NULL
        )
      `).run();
      const rows = await env.DB.prepare(`
        SELECT event_id, actor_uid, actor_email, action, resource_type, resource_id, details_json, created_at
        FROM admin_audit_events ORDER BY created_at DESC LIMIT 100
      `).all();
      const events = (rows?.results || []).map(row => {
        let details = {};
        try { details = JSON.parse(row.details_json || "{}"); } catch {}
        return {
          id: String(row.event_id || ""),
          actorUid: String(row.actor_uid || ""),
          actorEmail: String(row.actor_email || ""),
          action: String(row.action || ""),
          resourceType: String(row.resource_type || ""),
          resourceId: String(row.resource_id || ""),
          details,
          createdAt: String(row.created_at || "")
        };
      });
      return json({ events });
    } catch {
      return json({ error: "AUDIT_READ_FAILED" }, 503);
    }
  }
  return json({ error: "INVALID_ACTION" }, 400);
}
async function createPaymentRequest(env, user, body) {
  if (user.isAdmin) return json({ error: "ADMIN_PURCHASE_DISABLED", message: "Administrator accounts have permanent Premium access and do not submit payment requests." }, 403);
  const requestId = String(body.requestId || "").trim().toLowerCase();
  if (requestId && !/^[a-f0-9]{32}$/.test(requestId)) {
    return json({ error: "INVALID_REQUEST_ID", message: "Refresh the payment form and try again." }, 400);
  }
  if (requestId) {
    const existing = await getDocument(env, "paymentRequests/" + requestId);
    if (existing) {
      const prior = decodeDocument(existing);
      if (prior.userUid !== user.uid) return json({ error: "IDEMPOTENCY_CONFLICT", message: "This request key is already in use. Refresh the form and try again." }, 409);
      return json({ ...prior, autoApproved: prior.status === "approved" && prior.method === "coupon", idempotentReplay: true }, 200);
    }
  }
  const throttled = await rateLimitError(env, "payment-create:" + user.uid, 5, 3600);
  if (throttled) return throttled;
  const couponCode = String(body.couponCode || "").trim().toUpperCase();
  const program = String(body.program || "").trim();
  const year = Number(body.year);
  const planCode = String(body.planCode || "1m");
  const supportedPrograms = ["MBBS", "BDS", "BSC_NURSING", "BMLT", "BPT"];
  const maxYear = ({ MBBS: 5, BDS: 5, BSC_NURSING: 4, BMLT: 4, BPT: 4 })[program] || 0;
  if (!supportedPrograms.includes(program) || !Number.isInteger(year) || year < 1 || year > maxYear) {
    return json({ error: "INVALID_SUBSCRIPTION_SCOPE", message: "Choose a valid course and academic year before subscribing." }, 400);
  }
  const quote = await buildQuote(env, couponCode, planCode);
  if (quote.error) return json({ error: quote.error, message: quote.message }, 400);
  const settings = quote.settings;
  if (!settings.configured) {
    return json({ error: "PAYMENT_NOT_CONFIGURED", message: "The administrator must set and save the actual 1-, 6- and 12-month subscription prices before accepting payments." }, 503);
  }
  const payerName = String(body.payerName || user.email || "Student").trim().slice(0, MAX_NAME_LENGTH);
  const payerPhone = String(body.payerPhone || "").trim().slice(0, 24);
  const payable = quote.payableAmountNPR;
  const isCouponOnly = payable === 0 && Boolean(couponCode);
  const method = isCouponOnly ? "coupon" : String(body.method || "").toLowerCase();
  const reference = String(body.transactionReference || "").trim().slice(0, MAX_REFERENCE_LENGTH);
  if (payerName.length < 2 || (!isCouponOnly && !["esewa", "khalti"].includes(method)) || (!isCouponOnly && (reference.length < 4 || reference.length > MAX_REFERENCE_LENGTH))) {
    return json({ error: "INVALID_PAYMENT_DETAILS", message: isCouponOnly ? "Enter your name before redeeming this coupon." : "Choose a wallet, enter your payer name, and provide the transaction reference." }, 400);
  }
  if (!isCouponOnly) {
    const paymentMethod = getPaymentMethods(settings)[method];
    if (!paymentMethod?.configured) {
      return json({ error: "PAYMENT_METHOD_NOT_CONFIGURED", message: "This payment method is not configured. Contact the administrator." }, 503);
    }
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
  let couponUserLockId = "";
  if (couponCode) {
    const found = await getCoupon(env, couponCode);
    if (!found) return json({ error: "COUPON_NOT_FOUND", message: "That coupon code was not found." }, 400);
    const problem = validateCoupon(found.record);
    if (problem) return json({ error: "COUPON_NOT_AVAILABLE", message: problem }, 400);
    couponDoc = found.doc;
    couponRecord = found.record;
    couponUserLockId = await sha256Hex("coupon-user:" + couponCode + ":" + user.uid);
    if (await getDocument(env, "couponRedemptionLocks/" + couponUserLockId)) {
      return json({ error: "COUPON_ALREADY_REDEEMED", message: "This account has already used this coupon." }, 409);
    }
  }

  const id = requestId || crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();
  const autoApproved = isCouponOnly;
  const fields = {
    userUid: user.uid,
    userEmail: String(user.email || "").slice(0, 254),
    payerName,
    payerPhone,
    method,
    planId: settings.planId,
    program,
    year,
    planName: settings.planName + " · " + quote.durationMonths + (quote.durationMonths === 1 ? " month" : " months"),
    planCode,
    durationMonths: quote.durationMonths,
    amountNPR: quote.baseAmountNPR,
    discountNPR: quote.discountNPR,
    payableAmountNPR: payable,
    durationDays: quote.durationMonths * 30,
    couponCode,
    couponUserLockId,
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
        name: documentName(env, "couponRedemptionLocks/" + couponUserLockId),
        fields: encodeFields({ couponCode, userUid: user.uid, requestId: id, createdAt: now })
      },
      currentDocument: { exists: false }
    });
    writes.push({
      update: {
        name: couponDoc.name,
        fields: encodeFields({ redemptions: Number(couponRecord.redemptions || 0) + 1, updatedAt: now })
      },
      updateMask: { fieldPaths: ["redemptions", "updatedAt"] },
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
  if (!code) code = "DRMCQ-" + Array.from(crypto.getRandomValues(new Uint8Array(9)), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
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
  let startsAt = "";
  if (body.startsAt) {
    const rawStart = String(body.startsAt);
    const parsed = new Date(rawStart.length === 16 ? rawStart + ":00+05:45" : rawStart);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      return json({ error: "INVALID_COUPON_START", message: "Coupon start time must be in the future." }, 400);
    }
    startsAt = parsed.toISOString();
  }
  if (body.expiresAt) {
    const parsed = new Date(String(body.expiresAt).length === 10 ? String(body.expiresAt) + "T23:59:59.999+05:45" : body.expiresAt);
    if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now() || (startsAt && parsed.getTime() <= Date.parse(startsAt))) return json({ error: "INVALID_COUPON_EXPIRY", message: "Coupon expiry must be after its start time and in the future." }, 400);
    expiresAt = parsed.toISOString();
  }
  const now = new Date().toISOString();
  const fields = {
    code, title, discountType, discountValue, maxRedemptions, redemptions: 0,
    startsAt: startsAt || null, expiresAt: expiresAt || null, active: true, createdAt: now, updatedAt: now,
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
async function saveSettings(env, user, body) {
  const prices = {
    "1m": Number(body.price1MonthNPR),
    "6m": Number(body.price6MonthsNPR),
    "12m": Number(body.price12MonthsNPR)
  };
  const durationDays = 30;
  const configuredMinimum = Number(env.DRMCQ_MIN_PRICE_NPR);
  const branchMinimum = String(env.CF_PAGES_BRANCH || "") === "feature/personal-qr-payments" ? 1 : 100;
  const minimumPrice = Number.isSafeInteger(configuredMinimum) && configuredMinimum >= branchMinimum
    ? configuredMinimum
    : branchMinimum;
  const planName = String(body.planName || "DrMCQ Premium").trim().slice(0, 80);
  if (!Object.values(prices).every(value => Number.isSafeInteger(value) && value >= minimumPrice && value <= 1000000) || !planName) {
    return json({ error: "INVALID_PAYMENT_SETTINGS", message: "All three prices must be at least NPR " + minimumPrice + " and no more than NPR 1,000,000." }, 400);
  }
  if (typeof body.premiumRequired !== "boolean") return json({ error: "INVALID_PAYMENT_SETTINGS", message: "Choose whether Premium access is required." }, 400);
  const existing = await getDocument(env, SETTINGS_PATH);
  const prior = decodeFields(existing?.fields || {});
  const planEnabled = body.planEnabled ?? prior.planEnabled ?? { "1m": true, "6m": true, "12m": true };
  if (!planEnabled || typeof planEnabled !== "object" || ["1m", "6m", "12m"].some(code => typeof planEnabled[code] !== "boolean")) {
    return json({ error: "INVALID_PAYMENT_SETTINGS", message: "Choose whether each subscription term is available." }, 400);
  }
  const premiumScopes = body.premiumScopes ?? prior.premiumScopes ?? {};
  const maxYears = { MBBS: 5, BDS: 5, BSC_NURSING: 4, BMLT: 4, BPT: 4 };
  if (!premiumScopes || typeof premiumScopes !== "object" || Array.isArray(premiumScopes) ||
      Object.entries(premiumScopes).some(([key, value]) => {
        const [program, yearText, extra] = key.split(":");
        const year = Number(yearText);
        return Boolean(extra) || !Object.hasOwn(maxYears, program) || !Number.isInteger(year) || year < 1 || year > maxYears[program] || typeof value !== "boolean";
      })) {
    return json({ error: "INVALID_PAYMENT_SETTINGS", message: "One or more programme/year Premium settings are invalid." }, 400);
  }
  const submittedMethods = body.paymentMethods ?? prior.paymentMethods;
  const currentMethods = getPaymentMethods({ paymentMethods: submittedMethods });
  const paymentMethods = {};
  for (const key of ["esewa", "khalti"]) {
    const method = currentMethods[key];
    if (typeof method.walletId !== "string" || method.walletId.length > 80 ||
        typeof method.holder !== "string" || method.holder.length > 100 ||
        typeof method.qrPath !== "string" || method.qrPath.length > 160 ||
        (method.qrPath && !/^\/(?:payment-qr|assets\/payments)\/[A-Za-z0-9._-]+\.(?:png|webp|svg)$/i.test(method.qrPath))) {
      return json({ error: "INVALID_PAYMENT_SETTINGS", message: "Check the payment account names, IDs, and QR image paths." }, 400);
    }
    paymentMethods[key] = { walletId: method.walletId.trim(), holder: method.holder.trim(), qrPath: method.qrPath };
  }
  const now = new Date().toISOString();
  const fields = {
    prices,
    amountNPR: prices["1m"],
    price1MonthNPR: prices["1m"],
    price6MonthsNPR: prices["6m"],
    price12MonthsNPR: prices["12m"],
    durationDays,
    planName,
    premiumRequired: body.premiumRequired,
    premiumScopes,
    planEnabled,
    paymentMethods,
    pricingConfigured: true,
    updatedAt: now,
    updatedBy: user.uid
  };
  if (existing) {
    await firestoreFetch(env, SETTINGS_PATH + "?updateMask.fieldPaths=prices&updateMask.fieldPaths=amountNPR&updateMask.fieldPaths=price1MonthNPR&updateMask.fieldPaths=price6MonthsNPR&updateMask.fieldPaths=price12MonthsNPR&updateMask.fieldPaths=durationDays&updateMask.fieldPaths=planName&updateMask.fieldPaths=premiumRequired&updateMask.fieldPaths=premiumScopes&updateMask.fieldPaths=planEnabled&updateMask.fieldPaths=paymentMethods&updateMask.fieldPaths=pricingConfigured&updateMask.fieldPaths=updatedAt&updateMask.fieldPaths=updatedBy", {
      method: "PATCH", body: { fields: encodeFields(fields) }
    });
  } else {
    await firestoreFetch(env, "paymentSettings?documentId=default", { method: "POST", body: { fields: encodeFields(fields) } });
  }
  return json({ prices, planName, premiumRequired: body.premiumRequired, planEnabled, premiumScopes, paymentMethods });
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
      })
    },
    updateMask: { fieldPaths: ["status", "reviewedAt", "reviewedBy", "reviewedByEmail", "updatedAt"] },
    currentDocument: { updateTime: requestDoc.updateTime }
  };
  const writes = [requestWrite];
  if (decision === "approved") {
    writes.push(await makeSubscriptionWrite(env, requestRecord.userUid, requestRecord, id, now));
  } else {
    if (requestRecord.couponCode) {
      if (requestRecord.couponUserLockId) {
        const userLock = await getDocument(env, "couponRedemptionLocks/" + encodeURIComponent(requestRecord.couponUserLockId));
        if (userLock) writes.push({ delete: userLock.name, currentDocument: { updateTime: userLock.updateTime } });
      }
      const couponDoc = await getDocument(env, "paymentCoupons/" + encodeURIComponent(requestRecord.couponCode));
      if (couponDoc) {
        const coupon = decodeFields(couponDoc.fields);
        writes.push({
          update: {
            name: couponDoc.name,
            fields: encodeFields({ redemptions: Math.max(0, Number(coupon.redemptions || 0) - 1), updatedAt: now })
          },
          updateMask: { fieldPaths: ["redemptions", "updatedAt"] },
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
    if (error?.status === 409) {
      return json({ error: "PAYMENT_REVIEW_CONFLICT", message: "The payment request changed while you were reviewing it. Refresh the queue and try again." }, 409);
    }
    if (error?.status === 400) {
      const detail = error?.data?.error?.message || error?.data?.message || "Firestore rejected the approval write.";
      return json({ error: "PAYMENT_REVIEW_WRITE_REJECTED", message: detail }, 502);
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

  const adminActions = new Set(["review", "create-coupon", "set-coupon-active", "save-settings"]);
  if (!adminActions.has(action)) return json({ error: "INVALID_ACTION" }, 400);
  const adminThrottle = await rateLimitError(env, "payment-admin:" + user.uid, 60, 3600);
  if (adminThrottle) return adminThrottle;

  try {
    await appendAdminAuditEvent(env, user, action, {
      resourceType: action === "review" ? "payment-request" :
        action === "create-coupon" || action === "set-coupon-active" ? "coupon" : "payment-settings",
      resourceId: String(body.requestId || body.code || "default"),
      metadata: action === "review" ? { decision: String(body.decision || "") } : {}
    });
  } catch {
    return json({ error: "ADMIN_AUDIT_UNAVAILABLE", message: "The audit log is unavailable. No administrative change was made." }, 503);
  }

  if (action === "review") return reviewPayment(env, user, body);
  if (action === "create-coupon") return createCoupon(env, user, body);
  if (action === "set-coupon-active") return setCouponActive(env, body);
  return saveSettings(env, user, body);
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
