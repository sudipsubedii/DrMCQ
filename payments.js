import { fetchWithRetry, validateFormFields } from "./runtime.js";
const $ = selector => document.querySelector(selector);
const DEFAULT_PAYMENT_METHODS = {
  // Wallet IDs and account names come from the server. Public QR images remain
  // available even before subscription prices are configured.
  esewa: { label: "eSewa", qrPath: "/payment-qr/esewa.png", configured: true },
  khalti: { label: "Khalti", qrPath: "/payment-qr/khalti.png", configured: true }
};
const PAYMENT_METHOD_KEYS = ["esewa", "khalti"];
const QR_ASSET_VERSION = "20261216-wallet-qr-v2";
const PAYMENT_IDENTITY_CACHE_KEY = "drmcq.payment-identity.v1";
const PAYMENT_IDENTITY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
let paymentMethods = { ...DEFAULT_PAYMENT_METHODS };
function normalizePaymentMethods(methods) {
  return Object.fromEntries(PAYMENT_METHOD_KEYS.map(key => {
    const fallback = DEFAULT_PAYMENT_METHODS[key];
    const received = methods?.[key] || {};
    const safePath = typeof received.qrPath === "string" &&
      /^\/(?:payment-qr|assets\/payments)\/[A-Za-z0-9._-]+\.(?:png|webp|svg)$/i.test(received.qrPath)
      ? received.qrPath : fallback.qrPath;
    return [key, { ...fallback, ...received, qrPath: safePath }];
  }));
}
const ADMIN_WHATSAPP = ["9779740261041", "9779745997040"];
let selectedMethod = "esewa";
let planConfig = null;
let currentQuote = null;
let lastRequest = null;
let pendingPaymentRequestId = null;
let mySubscriptions = [];
let mySubscriptionHistory = [];
let selectedProgram = "";
let selectedYear = "";
let selectedPlanCode = "1m";
let isAdminUser = false;
let paymentIdentityResolved = false;
let paymentIdentityError = "";
let paymentSettingsResolved = false;
let paymentsInitialized = false;
let subscriptionExpiryTimer = null;
let pendingPaymentSyncTimer = null;
let pendingPaymentSyncDelay = 30000;
let lastPaymentDataRefreshAt = 0;
let lastPaymentRefreshKey = "";
let paymentRefreshPromise = null;
let paymentRefreshInFlightKey = "";
let paymentHistoryRefreshPromise = null;
let lastPaymentHistoryRefreshAt = 0;
let paymentIdentityRefreshPromise = null;
let paymentIdentityRefreshUid = "";
let lastPaymentIdentityUid = "";
let lastPaymentIdentityRefreshAt = 0;
let adminPaymentRequests = [];
let reviewedHistoryRange = "month";
let myPaymentRequests = [];
let adminSettingsLoaded = false;
let adminCouponsLoaded = false;
let adminSettingsLoadPromise = null;
let adminCouponsLoadPromise = null;
let adminQueueRefreshTimer = null;
let adminQueueRefreshPromise = null;
const PREMIUM_CROWN_ICON = '<img class="premium-crown-icon" src="./assets/icons/premium-crown.png" alt="" width="20" height="13" decoding="async">';

function setMessage(node, message, error = false) {
  if (!node) return;
  node.textContent = message || "";
  node.classList.toggle("is-error", Boolean(error));
}
function replaceChildrenIfPresent(node, ...children) {
  if (!node) return false;
  node.replaceChildren(...children);
  return true;
}
async function paymentApi(action, { method = "GET", body = null, params = {} } = {}) {
  const auth = window.drmcqAuth;
  if (!auth?.getIdToken || !auth?.getDeviceCredential || !auth.isDeviceAuthorized?.()) {
    throw new Error("Sign in and verify one of your registered devices before using payments.");
  }
  const credential = auth.getDeviceCredential();
  const headers = {
    Authorization: "Bearer " + await auth.getIdToken()
  };
  if (credential) headers["X-DrMCQ-Device-Credential"] = credential;
  const appCheckToken = await auth.getAppCheckToken?.();
  if (appCheckToken) headers["X-Firebase-AppCheck"] = appCheckToken;
  if (body !== null) headers["Content-Type"] = "application/json";
  if (body?.requestId) headers["Idempotency-Key"] = body.requestId;
  const query = new URLSearchParams({ action, ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])) });
  const url = "/api/payments" + (method === "GET" ? "?" + query.toString() : "");
  const response = await fetchWithRetry(url, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin"
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || "The payment service could not complete the request.");
  return data;
}
function formatNPR(value) {
  return "NPR " + Number(value || 0).toLocaleString("en-IN");
}
function renderMethod() {
  paymentMethods = normalizePaymentMethods(paymentMethods);
  const details = paymentMethods[selectedMethod] || DEFAULT_PAYMENT_METHODS.esewa;
  const fallbackPath = DEFAULT_PAYMENT_METHODS[selectedMethod]?.qrPath || DEFAULT_PAYMENT_METHODS.esewa.qrPath;
  const image = $("#paymentQr");
  $("#paymentMethodName").textContent = details.label || "Payment method";
  $("#paymentWalletId").textContent = details.walletId || (paymentSettingsResolved ? "Wallet details unavailable" : "Loading wallet details…");
  $("#paymentAccountHolder").textContent = details.holder || (paymentSettingsResolved ? "Account details unavailable" : "Loading account details…");
  const imagePath = details.qrPath || fallbackPath;
  image.onerror = () => {
    const fallbackUrl = fallbackPath + "?v=" + QR_ASSET_VERSION;
    if (image.getAttribute("src") !== fallbackUrl) {
      image.setAttribute("src", fallbackUrl);
      image.classList.remove("hidden");
    } else {
      image.classList.add("hidden");
    }
  };
  image.loading = "eager";
  image.decoding = "async";
  image.fetchPriority = "high";
  const imageUrl = imagePath + (imagePath.includes("?") ? "&" : "?") + "v=" + QR_ASSET_VERSION;
  if (image.getAttribute("src") !== imageUrl) image.setAttribute("src", imageUrl);
  image.classList.remove("hidden");
  image.alt = (details.label || "Payment") + " payment QR code";
  document.querySelectorAll("[data-payment-method]").forEach(button => {
    const active = button.dataset.paymentMethod === selectedMethod;
    button.classList.toggle("is-selected", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
    // Subscription pricing gates payment submission, not access to wallet QR images.
    button.disabled = !DEFAULT_PAYMENT_METHODS[button.dataset.paymentMethod];
  });
}
function premiumRequiredForScope(settings, program, year) {
  if (settings?.premiumRequired === false) return false;
  const override = settings?.premiumScopes?.[String(program || "") + ":" + String(year || "")];
  return typeof override === "boolean" ? override : true;
}
function hasScopeAccess(program, year) {
  if (isAdminUser || document.documentElement.dataset.drmcqAdmin === "true" ||
      !premiumRequiredForScope(planConfig, program, year)) return true;
  const now = Date.now();
  return mySubscriptions.some(item =>
    String(item.program || "") === String(program || "") &&
    String(item.year || "") === String(year || "") &&
    item.status === "active" &&
    Date.parse(item.expiresAt || "") > now
  );
}
function entitlementStateKey() {
  return JSON.stringify([isAdminUser, mySubscriptions.map(item => [item.program, item.year, item.status, item.expiresAt, item.paymentRequestId]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
}
function savePaymentIdentityCache(uid = window.drmcqAuth?.getCurrentUser?.()?.uid || "") {
  if (!uid || !paymentIdentityResolved || lastPaymentIdentityUid !== uid) return;
  try {
    sessionStorage.setItem(PAYMENT_IDENTITY_CACHE_KEY, JSON.stringify({
      version: 1, uid, savedAt: Date.now(), expiresAt: Date.now() + PAYMENT_IDENTITY_CACHE_TTL_MS,
      isAdmin: isAdminUser === true, planConfig, paymentMethods,
      subscriptions: mySubscriptions.filter(item =>
        item?.status === "active" && Date.parse(item.expiresAt || "") > Date.now()
      )
    }));
  } catch {}
}
function restorePaymentIdentityCache(uid = window.drmcqAuth?.getCurrentUser?.()?.uid || "") {
  if (!uid) return false;
  try {
    const cache = JSON.parse(sessionStorage.getItem(PAYMENT_IDENTITY_CACHE_KEY) || "null");
    if (!cache || cache.version !== 1 || cache.uid !== uid ||
        !Number.isFinite(cache.expiresAt) || cache.expiresAt <= Date.now() ||
        !cache.planConfig || typeof cache.planConfig !== "object") return false;
    const subscriptions = Array.isArray(cache.subscriptions) ? cache.subscriptions.filter(item =>
      item?.status === "active" && Date.parse(item.expiresAt || "") > Date.now()
    ) : [];
    isAdminUser = cache.isAdmin === true;
    planConfig = cache.planConfig;
    paymentMethods = normalizePaymentMethods(cache.paymentMethods || planConfig.paymentMethods);
    paymentSettingsResolved = true;
    mySubscriptions = subscriptions;
    mySubscriptionHistory = subscriptions;
    paymentIdentityResolved = true;
    paymentIdentityError = "";
    lastPaymentIdentityUid = uid;
    lastPaymentIdentityRefreshAt = Number(cache.savedAt) || Date.now();
    document.documentElement.dataset.drmcqPaymentsAdmin = isAdminUser ? "true" : "false";
    renderMethod();
    renderPlan();
    renderPremiumBadge();
    return true;
  } catch {
    return false;
  }
}
function clearPaymentIdentityCache() {
  try { sessionStorage.removeItem(PAYMENT_IDENTITY_CACHE_KEY); } catch {}
}
function renderAccountSubscriptionSummary() {
  const host = $("#accountSubscriptionSummary");
  if (!host) return;
  host.replaceChildren();
  if (isAdminUser) {
    host.textContent = "Administrator account · full course access";
    return;
  }
  const signedInUser = window.drmcqAuth?.getCurrentUser?.();
  if (!signedInUser) {
    host.textContent = "Sign in to check your DrMCQ access.";
    return;
  }
  if (!paymentIdentityResolved) {
    host.textContent = paymentIdentityError
      ? "Could not verify this account’s Premium status. Protected course access stays locked until verification succeeds."
      : "Checking whether this account is Free or Premium…";
    return;
  }
  const now = Date.now();
  const records = mySubscriptions.filter(item =>
    item?.status === "active" && Number.isFinite(Date.parse(item.expiresAt || "")) &&
    Date.parse(item.expiresAt || "") > now
  ).sort((a, b) => Date.parse(b.expiresAt || "") - Date.parse(a.expiresAt || ""));
  if (!records.length) {
    const pending = myPaymentRequests.some(request => request.status === "pending");
    host.textContent = pending
      ? "Payment awaiting admin approval. Premium access activates automatically after approval."
      : "Free account · no active Premium subscription.";
    return;
  }
  records.slice(0, 5).forEach(item => {
    const row = document.createElement("div");
    row.className = "account-subscription-item";
    const scope = document.createElement("strong");
    scope.textContent = String(item.program || "Course") + (item.year ? " · Year " + item.year : "");
    const detail = document.createElement("small");
    const expiry = Date.parse(item.expiresAt || "");
    const state = document.createElement("span");
    state.className = "account-subscription-state is-active";
    state.textContent = "Active";
    detail.textContent = "Expires " + new Date(expiry).toLocaleDateString();
    row.append(scope, state, detail);
    host.append(row);
  });
  if (myPaymentRequests.some(request => request.status === "pending")) {
    const pending = document.createElement("small");
    pending.className = "account-subscription-pending";
    pending.textContent = "A new payment request is awaiting admin approval.";
    host.append(pending);
  }
}
function renderPremiumBadge() {
  const active = isAdminUser || mySubscriptions.some(item =>
    item.status === "active" && Date.parse(item.expiresAt || "") > Date.now()
  );
  const badge = $("#studyPremiumBadge");
  if (badge && !badge.firstElementChild) badge.innerHTML = PREMIUM_CROWN_ICON;
  badge?.classList.toggle("hidden", !active);
  badge?.setAttribute("aria-hidden", active ? "false" : "true");
  const accountCrown = $("#accountPremiumCrown");
  if (accountCrown && !accountCrown.firstElementChild) accountCrown.innerHTML = PREMIUM_CROWN_ICON;
  accountCrown?.classList.toggle("hidden", !active);
  $(".account-avatar")?.classList.toggle("is-premium-account", active);
  // Gold treatment applies only to the Account button user glyph.
  $("#authOpenBtn")?.classList.toggle("is-premium-account", active);
  const premiumButton = $("#paymentOpenBtn");
  const hidePurchase = isAdminUser || !paymentIdentityResolved;
  premiumButton?.classList.toggle("hidden", hidePurchase);
  premiumButton?.setAttribute("aria-hidden", hidePurchase ? "true" : "false");
  premiumButton?.classList.toggle("is-premium-active", active);
  if (premiumButton) {
    premiumButton.innerHTML = PREMIUM_CROWN_ICON + (active ? "<span>Premium active</span>" : "<span>Go Premium</span>");
  }
  const adminButton = $("#paymentAdminBtn");
  adminButton?.classList.toggle("hidden", !isAdminUser);
  adminButton?.setAttribute("aria-hidden", isAdminUser ? "false" : "true");
  renderAccountSubscriptionSummary();
}
function renderSubscription(result) {
  const node = $("#paymentSubscriptionStatus");
  if (!node) return;
  const sub = result?.subscription;
  mySubscriptions = Array.isArray(result?.subscriptions)
    ? result.subscriptions
    : (result?.isActive && sub ? [sub] : []);
  mySubscriptionHistory = Array.isArray(result?.subscriptionHistory)
    ? result.subscriptionHistory
    : [...mySubscriptions, ...(sub ? [sub] : [])];
  renderPremiumBadge();
  if (result?.isActive && sub) {
    node.className = "payment-subscription-status is-active";
    node.textContent = "Premium active for " + (sub.program || "your course") +
      (sub.year ? " · Year " + sub.year : "") +
      " until " + new Date(sub.expiresAt).toLocaleDateString() + ".";
  } else if (sub?.status === "active") {
    node.className = "payment-subscription-status is-inactive";
    node.textContent = "Your previous subscription has expired. Choose a course and year to renew.";
  } else {
    node.className = "payment-subscription-status is-inactive";
    node.textContent = "No active course/year subscription is linked to this account.";
  }
}
function renderHistory(requests = []) {
  const list = $("#paymentHistoryList");
  if (!list) return;
  replaceChildrenIfPresent(list);
  if (!requests.length) {
    const empty = document.createElement("p");
    empty.className = "payment-empty";
    empty.textContent = "No payment requests yet.";
    list.append(empty);
    return;
  }
  requests.forEach(request => {
    const row = document.createElement("div");
    row.className = "payment-history-row";
    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = request.planName + " · " + formatNPR(request.amountNPR);
    const meta = document.createElement("small");
    meta.textContent = (request.program ? request.program + " · Year " + request.year + " · " : "") +
      (request.couponCode ? "Coupon " + request.couponCode + " · " : "") +
      (request.method === "coupon" ? "Coupon redemption" : request.method.toUpperCase() + (request.transactionReference ? " · Reference " + request.transactionReference : "")) +
      " · " + new Date(request.createdAt).toLocaleString();
    info.append(title, meta);
    const badge = document.createElement("span");
    badge.className = "payment-status-badge status-" + request.status;
    badge.textContent = request.status;
    row.append(info, badge);
    list.append(row);
  });
}
async function refreshPaymentHistory({ force = false } = {}) {
  const auth = window.drmcqAuth;
  if (!auth?.isDeviceAuthorized?.()) return null;
  const uid = auth.getCurrentUser?.()?.uid || "";
  if (!uid) return null;
  if (paymentHistoryRefreshPromise) return paymentHistoryRefreshPromise;
  if (!force && lastPaymentHistoryRefreshAt && Date.now() - lastPaymentHistoryRefreshAt < 30000) return null;
  const job = (async () => {
    const data = await paymentApi("mine");
    if (auth.getCurrentUser?.()?.uid !== uid) return null;
    const previousEntitlementState = entitlementStateKey();
    myPaymentRequests = Array.isArray(data.requests) ? data.requests : [];
    if (Array.isArray(data.subscriptions)) mySubscriptions = data.subscriptions;
    if (Array.isArray(data.subscriptionHistory)) mySubscriptionHistory = data.subscriptionHistory;
    renderHistory(myPaymentRequests);
    renderPremiumBadge();
    lastPaymentHistoryRefreshAt = Date.now();
    savePaymentIdentityCache(uid);
    if (previousEntitlementState !== entitlementStateKey()) {
      window.dispatchEvent(new CustomEvent("drmcq-subscription-status-updated", { detail: { entitlementsChanged: true } }));
    }
    schedulePendingPaymentSync(myPaymentRequests);
    return data;
  })();
  paymentHistoryRefreshPromise = job;
  try { return await job; }
  finally { if (paymentHistoryRefreshPromise === job) paymentHistoryRefreshPromise = null; }
}
function currentPlanPrice() {
  return Number(planConfig?.prices?.[selectedPlanCode] ?? planConfig?.amountNPR ?? 0);
}
function durationLabel(code) {
  return ({ "1m": "1 month", "6m": "6 months", "12m": "12 months" })[code] || "1 month";
}
function renderPlanCards() {
  const prices = planConfig?.prices || { "1m": 0, "6m": 0, "12m": 0 };
  const enabledPlans = planConfig?.planEnabled || { "1m": true, "6m": true, "12m": true };
  if (enabledPlans[selectedPlanCode] === false) selectedPlanCode = ["1m", "6m", "12m"].find(code => enabledPlans[code] !== false) || "1m";
  document.querySelectorAll("[data-plan-code]").forEach(button => {
    const code = button.dataset.planCode;
    const price = Number(prices[code] || 0);
    button.classList.toggle("is-selected", code === selectedPlanCode);
    button.setAttribute("aria-pressed", code === selectedPlanCode ? "true" : "false");
    button.disabled = enabledPlans[code] === false;
    const priceNode = button.querySelector("[data-plan-price]");
    if (priceNode) priceNode.textContent = price > 0 ? formatNPR(price) : "Not set";
  });
  const preview = $("#adminPlanPreview");
  if (preview) {
    replaceChildrenIfPresent(preview);
    ["1m", "6m", "12m"].forEach((code, index) => {
      const card = document.createElement("div");
      const price = document.createElement("strong");
      const detail = document.createElement("small");
      const names = ["1 month", "6 months", "12 months"];
      const source = $("#adminPrice" + ["1Month", "6Months", "12Months"][index]);
      price.textContent = "NPR " + Number(source?.value || prices[code] || 0).toLocaleString("en-IN");
      detail.textContent = names[index] + (enabledPlans[code] === false ? " · unavailable" : " · student price");
      card.append(price, detail);
      preview.append(card);
    });
  }
}
function renderPlan() {
  const configured = Boolean(planConfig?.configured && planConfig?.paymentMethodsConfigured && planConfig?.paymentQrConfigured);
  const scopeReady = Boolean(selectedProgram && selectedYear);
  const quote = currentQuote || {
    planCode: selectedPlanCode,
    baseAmountNPR: currentPlanPrice(),
    discountNPR: 0,
    payableAmountNPR: currentPlanPrice(),
    durationMonths: Number(selectedPlanCode.replace("m", "")),
    planName: planConfig?.planName || "DrMCQ Premium"
  };
  renderPlanCards();
  $("#paymentPlanName").textContent = quote.planName || planConfig?.planName || "DrMCQ Premium";
  $("#paymentPlanPrice").textContent = formatNPR(quote.payableAmountNPR);
  $("#paymentPlanDuration").textContent = scopeReady ? durationLabel(selectedPlanCode) + " · " + selectedProgram + " Year " + selectedYear : "Choose your course and year first";
  $("#paymentBasePrice").textContent = formatNPR(quote.baseAmountNPR);
  $("#paymentDiscount").textContent = quote.discountNPR ? "−" + formatNPR(quote.discountNPR) : formatNPR(0);
  $("#paymentDiscountRow").classList.toggle("hidden", !quote.discountNPR);
  const enteredCoupon = $("#paymentCouponCode").value.trim().toUpperCase();
  const appliedCoupon = quote.coupon?.code || "";
  const quoteIsCurrent = enteredCoupon === appliedCoupon;
  const fullyCovered = scopeReady && quoteIsCurrent && quote.payableAmountNPR === 0 && Boolean(quote.coupon);
  $("#paymentMethodButtons").classList.toggle("hidden", fullyCovered);
  $("#paymentQrCard").classList.toggle("hidden", fullyCovered);
  $("#paymentReferenceField").classList.toggle("hidden", fullyCovered);
  $("#paymentPayerPhoneField").classList.toggle("hidden", fullyCovered);
  $("#paymentSubmitBtn").textContent = fullyCovered ? "Redeem coupon & activate this year" : "Submit payment for approval";
  const warning = $("#paymentPlanNotice");
  warning.textContent = !scopeReady
    ? "Choose a programme and academic year. Only that course/year will be unlocked."
    : !quoteIsCurrent
      ? "You changed the coupon code. Apply it before submitting so the displayed amount matches the request."
      : fullyCovered
        ? "This coupon covers the full price. Redeeming it activates Premium for " + selectedProgram + " Year " + selectedYear + "."
        : quote.discountNPR
          ? "Coupon applied. Pay the reduced amount shown; access starts after the administrator verifies the wallet payment."
          : "Pay the exact amount shown. Approval unlocks only " + selectedProgram + " Year " + selectedYear + " for " + durationLabel(selectedPlanCode) + ".";
  if (!configured) {
    warning.textContent = "Subscription checkout is not active yet. The administrator must enter and save the actual prices for all three plans.";
  }
  $("#paymentSubmitBtn").disabled = isAdminUser || !configured || !scopeReady || !quoteIsCurrent || planConfig?.planEnabled?.[selectedPlanCode] === false;
}
function createWhatsAppLinks(request) {
  const authUser = window.drmcqAuth?.getCurrentUser?.();
  const message = [
    "DrMCQ payment request",
    "Student: " + (request.payerName || authUser?.displayName || "Student"),
    "Email: " + (authUser?.email || ""),
    "Course/year: " + request.program + " Year " + request.year,
    "Plan: " + request.planName,
    "Amount: " + formatNPR(request.payableAmountNPR ?? request.amountNPR),
    "Discount: " + formatNPR(request.discountNPR || 0),
    "Method: " + request.method.toUpperCase(),
    "Transaction reference: " + request.transactionReference,
    "Request ID: " + request.id,
    "Status: Pending admin verification"
  ].join("\n");
  const container = $("#paymentWhatsAppLinks");
  if (!container) return;
  replaceChildrenIfPresent(container);
  ADMIN_WHATSAPP.forEach((number, index) => {
    const link = document.createElement("a");
    link.href = "https://wa.me/" + number + "?text=" + encodeURIComponent(message);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "button button-outline payment-whatsapp-link";
    link.textContent = "Notify admin WhatsApp " + (index + 1);
    container.append(link);
  });
  $("#paymentWhatsAppNote").textContent = "WhatsApp opens with a prepared message. You must tap Send in WhatsApp; the request is already saved in DrMCQ.";
}
async function refreshPaymentIdentity({ force = false } = {}) {
  const auth = window.drmcqAuth;
  if (!auth?.isDeviceAuthorized?.()) return false;
  const currentUser = auth.getCurrentUser?.();
  const uid = currentUser?.uid || "";
  if (!uid) return false;

  // Admin access is established by the server-authenticated device bootstrap.
  // Administrators do not need subscriptions, free trials or purchase checks.
  if (isAdminUser || document.documentElement.dataset.drmcqAdmin === "true") {
    isAdminUser = true;
    paymentIdentityResolved = true;
    document.documentElement.dataset.drmcqPaymentsAdmin = "true";
    renderPremiumBadge();
    return true;
  }

  if (!force && paymentIdentityResolved && lastPaymentIdentityUid === uid) return true;
  if (paymentIdentityRefreshPromise && paymentIdentityRefreshUid === uid) {
    return paymentIdentityRefreshPromise;
  }

  const job = (async () => {
    const data = await paymentApi("identity");
    if (window.drmcqAuth?.getCurrentUser?.()?.uid !== uid) return false;
    const previousEntitlementState = entitlementStateKey();

    isAdminUser = data.isAdmin === true;
    planConfig = { ...(planConfig || {}), ...data };
    paymentMethods = normalizePaymentMethods(data.paymentMethods);
    paymentSettingsResolved = true;
    mySubscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : [];
    mySubscriptionHistory = Array.isArray(data.subscriptionHistory) ? data.subscriptionHistory : [];
    paymentIdentityResolved = true;
    paymentIdentityError = "";
    document.documentElement.dataset.drmcqPaymentsAdmin = isAdminUser ? "true" : "false";

    renderMethod();
    renderPlan();
    renderSubscription(data);
    if (isAdminUser) {
      $("#paymentAdminBtn")?.classList.remove("hidden");
      $("#paymentAdminBtn")?.setAttribute("aria-hidden", "false");
    }
    lastPaymentIdentityUid = uid;
    lastPaymentIdentityRefreshAt = Date.now();
    savePaymentIdentityCache(uid);
    window.dispatchEvent(new CustomEvent("drmcq-subscription-status-updated", {
      detail: { entitlementsChanged: previousEntitlementState !== entitlementStateKey() }
    }));
    return true;
  })();

  paymentIdentityRefreshPromise = job;
  paymentIdentityRefreshUid = uid;
  try {
    return await job;
  } catch (error) {
    if (window.drmcqAuth?.getCurrentUser?.()?.uid === uid) {
      paymentIdentityResolved = false;
      paymentIdentityError = error?.message || "Account status could not be verified.";
      renderPremiumBadge();
    }
    throw error;
  } finally {
    if (paymentIdentityRefreshPromise === job) {
      paymentIdentityRefreshPromise = null;
      paymentIdentityRefreshUid = "";
    }
  }
}

async function refreshPaymentData({ force = false } = {}) {
  const auth = window.drmcqAuth;
  if (!auth?.isDeviceAuthorized?.()) return;
  const currentUser = auth.getCurrentUser?.();
  const coupon = $("#paymentCouponCode")?.value.trim().toUpperCase() || "";
  const params = {
    plan: selectedPlanCode,
    ...(selectedProgram && selectedYear ? { program: selectedProgram, year: selectedYear } : {}),
    ...(coupon ? { coupon } : {})
  };
  const refreshKey = [currentUser?.uid || "", selectedProgram, selectedYear, selectedPlanCode, coupon].join("|");
  if (paymentRefreshPromise) {
    const inFlightKey = paymentRefreshInFlightKey;
    await paymentRefreshPromise;
    if (inFlightKey === refreshKey && lastPaymentRefreshKey === refreshKey && !force) return;
  }
  if (!force && refreshKey === lastPaymentRefreshKey && Date.now() - lastPaymentDataRefreshAt < 3000) return;
  const job = (async () => {
    const data = await paymentApi("bootstrap", { params });
    if (window.drmcqAuth?.getCurrentUser?.()?.uid !== currentUser?.uid) return null;
    const previousEntitlementState = entitlementStateKey();
    planConfig = data;
    paymentMethods = normalizePaymentMethods(data.paymentMethods);
    paymentSettingsResolved = true;
    currentQuote = data.quote || null;
    isAdminUser = data.isAdmin === true;
    paymentIdentityResolved = true;
    paymentIdentityError = "";
    lastPaymentIdentityUid = currentUser?.uid || "";
    lastPaymentIdentityRefreshAt = Date.now();
    mySubscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : (data.isActive && data.subscription ? [data.subscription] : []);
    mySubscriptionHistory = Array.isArray(data.subscriptionHistory) ? data.subscriptionHistory : mySubscriptionHistory;
    myPaymentRequests = Array.isArray(data.requests) ? data.requests : [];
    if (pendingPaymentRequestId) {
      const reviewedRequest = myPaymentRequests.find(request => request.id === pendingPaymentRequestId && request.status !== "pending");
      if (reviewedRequest) pendingPaymentRequestId = null;
    }
    renderMethod();
    renderPlan();
    renderSubscription(data);
    renderHistory(data.requests || []);
    renderPremiumBadge();
    lastPaymentDataRefreshAt = Date.now();
    lastPaymentRefreshKey = refreshKey;
    scheduleSubscriptionExpiryRefresh();
    schedulePendingPaymentSync(data.requests || []);
    window.dispatchEvent(new CustomEvent("drmcq-subscription-status-updated", {
      detail: { entitlementsChanged: previousEntitlementState !== entitlementStateKey() }
    }));
    return data;
  })();
  paymentRefreshPromise = job;
  paymentRefreshInFlightKey = refreshKey;
  try {
    return await job;
  } finally {
    if (paymentRefreshPromise === job) {
      paymentRefreshPromise = null;
      paymentRefreshInFlightKey = "";
    }
  }
}
function scheduleSubscriptionExpiryRefresh() {
  if (subscriptionExpiryTimer !== null) window.clearTimeout(subscriptionExpiryTimer);
  subscriptionExpiryTimer = null;
  const now = Date.now();
  const nextExpiry = mySubscriptions
    .filter(item => item?.status === "active")
    .map(item => Date.parse(item.expiresAt || ""))
    .filter(value => Number.isFinite(value) && value > now)
    .sort((a, b) => a - b)[0];
  if (!nextExpiry) return;
  const delay = Math.max(250, Math.min(2147483000, nextExpiry - now + 250));
  subscriptionExpiryTimer = window.setTimeout(async () => {
    subscriptionExpiryTimer = null;
    const previousEntitlementState = entitlementStateKey();
    renderPremiumBadge();
    const expired = mySubscriptions.some(item => item.status === "active" && Date.parse(item.expiresAt || "") <= Date.now());
    if (expired) {
      const active = mySubscriptions.filter(item => item.status === "active" && Date.parse(item.expiresAt || "") > Date.now());
      const previous = mySubscriptions.filter(item => item.status === "active").sort((a, b) => Date.parse(b.expiresAt || "") - Date.parse(a.expiresAt || ""))[0];
      renderSubscription({ subscription: previous, subscriptions: active, isActive: active.length > 0 });
      window.dispatchEvent(new CustomEvent("drmcq-subscription-status-updated", { detail: { entitlementsChanged: previousEntitlementState !== entitlementStateKey() || expired } }));
    }
    if (!window.drmcqAuth?.isDeviceAuthorized?.()) return;
    try {
      await refreshPaymentData({ force: true });
    } catch (error) {
      console.warn("DrMCQ subscription expiry refresh failed:", error.message);
      scheduleSubscriptionExpiryRefresh();
    }
  }, delay);
}
function schedulePendingPaymentSync(requests = []) {
  if (pendingPaymentSyncTimer !== null) window.clearTimeout(pendingPaymentSyncTimer);
  pendingPaymentSyncTimer = null;
  const pending = requests.some(request => request.status === "pending");
  if (!pending || !window.drmcqAuth?.isDeviceAuthorized?.()) {
    pendingPaymentSyncDelay = 30000;
    return;
  }
  pendingPaymentSyncTimer = window.setTimeout(async () => {
    pendingPaymentSyncTimer = null;
    if (!window.drmcqAuth?.isDeviceAuthorized?.()) return;
    if (document.hidden) {
      pendingPaymentSyncDelay = Math.min(60000, pendingPaymentSyncDelay * 2);
      schedulePendingPaymentSync(requests);
      return;
    }
    pendingPaymentSyncDelay = Math.min(60000, pendingPaymentSyncDelay * 2);
    try { await refreshPaymentHistory({ force: true }); }
    catch (error) {
      console.warn("DrMCQ pending payment status refresh failed:", error.message);
      schedulePendingPaymentSync(requests);
    }
  }, pendingPaymentSyncDelay);
}
async function refreshPaymentStatusOnReturn() {
  if (document.hidden || !window.drmcqAuth?.isDeviceAuthorized?.()) return;
  const hasUserPendingPayment = myPaymentRequests.some(request => request.status === "pending");
  if (!hasUserPendingPayment && Date.now() - lastPaymentDataRefreshAt < 60000) return;
  try {
    await refreshPaymentHistory({ force: Boolean(hasUserPendingPayment) });
  } catch (error) {
    console.warn("DrMCQ subscription status refresh failed:", error.message);
  }
}
document.addEventListener("visibilitychange", refreshPaymentStatusOnReturn);
window.addEventListener("focus", refreshPaymentStatusOnReturn);
async function refreshQuote() {
  if (!planConfig?.configured) {
    currentQuote = null;
    renderPlan();
    return;
  }
  if (!selectedProgram || !selectedYear) {
    currentQuote = null;
    renderPlan();
    return;
  }
  const code = $("#paymentCouponCode").value.trim().toUpperCase();
  if (!code) {
    const baseAmountNPR = Number(planConfig?.prices?.[selectedPlanCode] ?? currentPlanPrice());
    currentQuote = {
      planCode: selectedPlanCode,
      durationMonths: Number(selectedPlanCode.replace("m", "")) || 1,
      baseAmountNPR,
      discountNPR: 0,
      payableAmountNPR: baseAmountNPR,
      planName: planConfig?.planName || "DrMCQ Premium",
      coupon: null
    };
    renderPlan();
    return;
  }
  currentQuote = await paymentApi("quote", {
    params: { plan: selectedPlanCode, coupon: code }
  });
  renderPlan();
}
function populateYearOptions() {
  const program = $("#paymentProgram").value;
  const count = ({ MBBS: 5, BDS: 5, BSC_NURSING: 4, BMLT: 4, BPT: 4 })[program] || 0;
  const select = $("#paymentYear");
  const previous = selectedYear;
  select.replaceChildren(new Option("Select academic year", ""));
  for (let year = 1; year <= count; year++) select.add(new Option("Year " + year, String(year)));
  if (previous && Number(previous) <= count) select.value = previous;
  else select.value = "";
  selectedProgram = program;
  selectedYear = select.value;
  renderPlan();
}
async function applyCoupon() {
  const button = $("#applyCouponBtn");
  if (!selectedProgram || !selectedYear) {
    setMessage($("#paymentCouponMessage"), "Choose your course and year before applying a coupon.", true);
    return;
  }
  const code = $("#paymentCouponCode").value.trim().toUpperCase();
  if (button.dataset.busy === "true") return;
  button.dataset.busy = "true";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  setMessage($("#paymentCouponMessage"), code ? "Checking coupon…" : "Removing coupon…");
  try {
    await refreshQuote();
    setMessage($("#paymentCouponMessage"), currentQuote.coupon
      ? "Coupon " + currentQuote.coupon.code + " applied successfully."
      : "No coupon applied.");
  } catch (error) {
    currentQuote = null;
    renderPlan();
    setMessage($("#paymentCouponMessage"), error.message, true);
  } finally {
    button.disabled = false;
    delete button.dataset.busy;
    button.removeAttribute("aria-busy");
  }
}
function renderAdminSettings() {
  if (!planConfig) return;
  $("#adminPlanName").value = planConfig.planName || "DrMCQ Premium";
  const pricesSaved = planConfig.pricingConfigured === true && planConfig.configured === true;
  $("#adminPrice1Month").value = pricesSaved ? String(planConfig.prices?.["1m"] ?? "") : "";
  $("#adminPrice6Months").value = pricesSaved ? String(planConfig.prices?.["6m"] ?? "") : "";
  $("#adminPrice12Months").value = pricesSaved ? String(planConfig.prices?.["12m"] ?? "") : "";
  const enabled = planConfig.planEnabled || { "1m": true, "6m": true, "12m": true };
  $("#adminPlanEnabled1m").checked = enabled["1m"] !== false;
  $("#adminPlanEnabled6m").checked = enabled["6m"] !== false;
  $("#adminPlanEnabled12m").checked = enabled["12m"] !== false;
  $("#adminPremiumRequired").checked = planConfig.premiumRequired !== false;
  const methods = planConfig.paymentMethods || {};
  $("#adminEsewaWalletId").value = methods.esewa?.walletId || "";
  $("#adminEsewaHolder").value = methods.esewa?.holder || "";
  $("#adminEsewaQrPath").value = methods.esewa?.qrPath || "";
  $("#adminKhaltiWalletId").value = methods.khalti?.walletId || "";
  $("#adminKhaltiHolder").value = methods.khalti?.holder || "";
  $("#adminKhaltiQrPath").value = methods.khalti?.qrPath || "";
  renderPremiumScopeMatrix();
  renderPlanCards();
}
function renderPremiumScopeMatrix() {
  const host = $("#adminPremiumScopeMatrix");
  if (!host) return;
  replaceChildrenIfPresent(host);
  const years = { MBBS: 5, BDS: 5, BSC_NURSING: 4, BMLT: 4, BPT: 4 };
  const labels = { MBBS: "MBBS", BDS: "BDS", BSC_NURSING: "Nursing", BMLT: "BMLT", BPT: "BPT" };
  for (const [program, count] of Object.entries(years)) {
    for (let year = 1; year <= count; year++) {
      const key = program + ":" + year;
      const label = document.createElement("label");
      label.className = "premium-scope-item";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.premiumScope = key;
      const configured = planConfig.premiumScopes?.[key];
      checkbox.checked = typeof configured === "boolean" ? configured : planConfig.premiumRequired !== false;
      const text = document.createElement("span");
      text.textContent = labels[program] + " · Year " + year;
      label.append(checkbox, text);
      host.append(label);
    }
  }
}
async function refreshAdminSettings() {
  planConfig = await paymentApi("config");
  paymentMethods = planConfig.paymentMethods || {};
  renderAdminSettings();
}
async function saveAdminSettings() {
  const button = $("#savePaymentSettingsBtn");
  if (!validateFormFields([
    { element: $("#adminPlanName"), validate: value => value.length < 2 ? "Enter a plan name." : "" },
    { element: $("#adminPrice1Month"), validate: value => !(Number(value) > 0) ? "Enter a positive one-month price." : "" },
    { element: $("#adminPrice6Months"), validate: value => !(Number(value) > 0) ? "Enter a positive six-month price." : "" },
    { element: $("#adminPrice12Months"), validate: value => !(Number(value) > 0) ? "Enter a positive twelve-month price." : "" }
  ])) return;
  if (button.dataset.busy === "true") return;
  button.dataset.busy = "true";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  setMessage($("#paymentSettingsMessage"), "Saving subscription settings…");
  try {
    await paymentApi("", {
      method: "POST",
      body: {
        action: "save-settings",
        planName: $("#adminPlanName").value.trim(),
        price1MonthNPR: Number($("#adminPrice1Month").value),
        price6MonthsNPR: Number($("#adminPrice6Months").value),
        price12MonthsNPR: Number($("#adminPrice12Months").value),
        premiumRequired: $("#adminPremiumRequired").checked,
        planEnabled: {
          "1m": $("#adminPlanEnabled1m").checked,
          "6m": $("#adminPlanEnabled6m").checked,
          "12m": $("#adminPlanEnabled12m").checked
        },
        premiumScopes: Object.fromEntries([...document.querySelectorAll("[data-premium-scope]")].map(input => [input.dataset.premiumScope, input.checked])),
        paymentMethods: {
          esewa: { walletId: $("#adminEsewaWalletId").value.trim(), holder: $("#adminEsewaHolder").value.trim(), qrPath: $("#adminEsewaQrPath").value.trim() },
          khalti: { walletId: $("#adminKhaltiWalletId").value.trim(), holder: $("#adminKhaltiHolder").value.trim(), qrPath: $("#adminKhaltiQrPath").value.trim() }
        }
      }
    });
    await refreshPaymentData({ force: true });
    renderAdminSettings();
    setMessage($("#paymentSettingsMessage"), "Subscription settings saved.");
  } catch (error) {
    setMessage($("#paymentSettingsMessage"), error.message, true);
  } finally {
    button.disabled = false;
    delete button.dataset.busy;
    button.removeAttribute("aria-busy");
  }
}
function couponDescription(coupon) {
  if (coupon.discountType === "free") return "100% off · Free access";
  if (coupon.discountType === "percent") return String(coupon.discountValue) + "% discount";
  return formatNPR(coupon.discountValue) + " off";
}
async function refreshCouponCards() {
  const data = await paymentApi("admin-coupons");
  const list = $("#paymentCouponCards");
  if (!list) throw new Error("The payment settings panel is unavailable. Reload DrMCQ and try again.");
  const serverNow = Date.parse(data.serverTime || "") || Date.now();
  replaceChildrenIfPresent(list);
  if (!data.coupons.length) {
    const empty = document.createElement("p");
    empty.className = "payment-empty";
    empty.textContent = "No coupon cards created yet.";
    list.append(empty);
    return;
  }
  data.coupons.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  data.coupons.forEach(coupon => {
    const card = document.createElement("article");
    card.className = "coupon-admin-card";
    const top = document.createElement("div");
    top.className = "coupon-admin-card-top";
    const code = document.createElement("strong");
    code.textContent = coupon.code;
    const status = document.createElement("span");
    const startsAt = Date.parse(coupon.startsAt || "");
    const expiresAt = Date.parse(coupon.expiresAt || "");
    const exhausted = Number(coupon.maxRedemptions) > 0 && Number(coupon.redemptions || 0) >= Number(coupon.maxRedemptions);
    const state = coupon.active !== true ? "Disabled"
      : Number.isFinite(expiresAt) && expiresAt <= serverNow ? "Expired"
        : exhausted ? "Exhausted"
          : Number.isFinite(startsAt) && startsAt > serverNow ? "Scheduled" : "Active";
    status.className = "payment-status-badge " + (state === "Active" ? "status-approved" : state === "Scheduled" ? "status-pending" : "status-rejected");
    status.textContent = state;
    top.append(code, status);
    const title = document.createElement("div");
    title.className = "coupon-admin-card-title";
    title.textContent = coupon.title + " · " + couponDescription(coupon);
    const meta = document.createElement("small");
    meta.textContent = (coupon.startsAt ? "Starts " + new Date(coupon.startsAt).toLocaleString() + " · " : "") +
      "Redeemed " + Number(coupon.redemptions || 0) + (Number(coupon.maxRedemptions) > 0 ? " / " + coupon.maxRedemptions : " / Unlimited") +
      (coupon.expiresAt ? " · Expires " + new Date(coupon.expiresAt).toLocaleString() : " · No expiry");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "button button-outline";
    toggle.textContent = coupon.active ? "Disable coupon" : "Enable coupon";
    toggle.addEventListener("click", async () => {
      toggle.disabled = true;
      try {
        await paymentApi("", { method: "POST", body: { action: "set-coupon-active", code: coupon.code, active: !coupon.active } });
        await refreshCouponCards();
      } catch (error) {
        alert(error.message);
        toggle.disabled = false;
      }
    });
    card.append(top, title, meta, toggle);
    list.append(card);
  });
}
async function createCouponCard() {
  const button = $("#createCouponBtn");
  const discountType = $("#couponDiscountType").value;
  if (!validateFormFields([
    { element: $("#couponTitle"), validate: value => value.length < 2 ? "Enter a coupon title." : "" },
    { element: $("#couponCode"), validate: value => value && !/^[A-Z0-9-]{4,24}$/i.test(value) ? "Use 4–24 letters, numbers or hyphens for the coupon code." : "" },
    { element: $("#couponDiscountValue"), validate: value => !(Number(value || 100) > 0) || (discountType === "percent" && Number(value) > 100) ? "Enter a valid positive discount (up to 100%)." : "" },
    { element: $("#couponMaxUses"), validate: value => value && (!Number.isInteger(Number(value)) || Number(value) < 0) ? "Maximum uses must be a non-negative whole number." : "" }
  ])) return;
  if (button.dataset.busy === "true") return;
  button.dataset.busy = "true";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  setMessage($("#couponCreateMessage"), "Creating coupon card…");
  try {
    const payload = {
      action: "create-coupon",
      title: $("#couponTitle").value.trim(),
      code: $("#couponCode").value.trim(),
      discountType: $("#couponDiscountType").value,
      discountValue: Number($("#couponDiscountValue").value || 100),
      maxRedemptions: Number($("#couponMaxUses").value || 0),
      startsAt: $("#couponStartsAt").value || "",
      expiresAt: $("#couponExpiry").value || ""
    };
    const result = await paymentApi("", { method: "POST", body: payload });
    $("#couponTitle").value = "";
    $("#couponCode").value = "";
    $("#couponMaxUses").value = "";
    $("#couponStartsAt").value = "";
    $("#couponExpiry").value = "";
    setMessage($("#couponCreateMessage"), "Coupon " + result.code + " created.");
    await refreshCouponCards();
  } catch (error) {
    setMessage($("#couponCreateMessage"), error.message, true);
  } finally {
    button.disabled = false;
    delete button.dataset.busy;
    button.removeAttribute("aria-busy");
  }
}
async function openPaymentDialog({ program = "", year = "" } = {}) {
  if (isAdminUser || document.documentElement.dataset.drmcqAdmin === "true") return;
  if (!window.drmcqAuth?.getCurrentUser?.()) {
    $("#authDialog")?.showModal();
    return;
  }
  if (!paymentIdentityResolved) {
    try {
      const uid = window.drmcqAuth?.getCurrentUser?.()?.uid || "";
      const resolved = restorePaymentIdentityCache(uid) || await refreshPaymentIdentity();
      if (!resolved) throw new Error("Your Premium status could not be verified. Please retry.");
      if (isAdminUser) return;
    } catch (error) {
      showToast(error.message || "Your Premium status could not be verified.");
      return;
    }
  }
  selectedProgram = program || "";
  selectedYear = year ? String(year) : "";
  $("#paymentProgram").value = selectedProgram;
  populateYearOptions();
  $("#paymentYear").value = selectedYear;
  selectedYear = $("#paymentYear").value;
  $("#paymentCouponCode").value = "";
  $("#paymentCouponMessage").textContent = "";
  selectedPlanCode = "1m";
  currentQuote = null;
  renderMethod();
  renderPlan();
  $("#paymentResult").classList.add("hidden");
  $("#paymentDialog").showModal();
  if (selectedProgram && selectedYear) await refreshQuote();
  setMessage($("#paymentFormMessage"), "");
  // Payment history is useful, but must never block checkout plan selection.
  refreshPaymentHistory().catch(error =>
    console.warn("DrMCQ payment history could not be loaded:", error.message)
  );
}
function openSubscriptionFor(program, year) {
  return openPaymentDialog({ program, year });
}
function setPaymentAdminTab(tab) {
  const selected = ["pending", "reviewed", "settings"].includes(tab) ? tab : "pending";
  for (const [name, id] of [["pending", "paymentAdminPendingPanel"], ["reviewed", "paymentAdminReviewedPanel"], ["settings", "paymentAdminSettingsPanel"]]) {
    const panel = $("#" + id);
    panel?.classList.toggle("hidden", name !== selected);
    if (panel) panel.hidden = name !== selected;
  }
  document.querySelectorAll("[data-payment-admin-tab]").forEach(button => {
    const active = button.dataset.paymentAdminTab === selected;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  $("#paymentAdminSearchWrap")?.classList.toggle("hidden", selected === "settings");
  if (selected === "settings") loadPaymentAdminSettings().catch(error => setMessage($("#paymentAdminMessage"), error.message, true));
}
async function loadPaymentAdminSettings({ force = false } = {}) {
  const jobs = [];
  if (force || !adminSettingsLoaded) {
    adminSettingsLoadPromise ||= refreshAdminSettings().then(() => { adminSettingsLoaded = true; }).finally(() => { adminSettingsLoadPromise = null; });
    jobs.push(adminSettingsLoadPromise);
  }
  if (force || !adminCouponsLoaded) {
    adminCouponsLoadPromise ||= refreshCouponCards().then(() => { adminCouponsLoaded = true; }).finally(() => { adminCouponsLoadPromise = null; });
    jobs.push(adminCouponsLoadPromise);
  }
  await Promise.all(jobs);
}
function reviewedHistoryCutoff(range = reviewedHistoryRange, now = new Date()) {
  const cutoff = new Date(now);
  if (range === "week") {
    cutoff.setDate(cutoff.getDate() - 7);
    return cutoff.getTime();
  }
  const months = range === "six-months" ? 6 : 1;
  const originalDay = cutoff.getDate();
  cutoff.setDate(1);
  cutoff.setMonth(cutoff.getMonth() - months);
  const lastDayOfMonth = new Date(cutoff.getFullYear(), cutoff.getMonth() + 1, 0).getDate();
  cutoff.setDate(Math.min(originalDay, lastDayOfMonth));
  return cutoff.getTime();
}
function renderAdminQueue() {
  const query = $("#paymentAdminSearch")?.value.trim().toLocaleLowerCase() || "";
  const matches = request => !query || [request.id, request.status, request.payerName, request.userEmail, request.program,
    request.year, request.planName, request.method, request.transactionReference, request.payerPhone,
    request.userUid, request.couponCode, request.amountNPR, request.payableAmountNPR]
    .join(" ").toLocaleLowerCase().includes(query);
  const pending = adminPaymentRequests.filter(request => request.status === "pending");
  const rangeLabels = { week: "last 7 days", month: "last month", "six-months": "last 6 months" };
  const cutoff = reviewedHistoryCutoff();
  const reviewed = adminPaymentRequests
    .filter(request => ["approved", "rejected"].includes(request.status))
    .filter(request => {
      const date = Date.parse(request.reviewedAt || request.createdAt || "");
      return Number.isFinite(date) && date >= cutoff;
    })
    .sort((a, b) =>
      (Date.parse(b.reviewedAt || b.createdAt || "") || 0) -
      (Date.parse(a.reviewedAt || a.createdAt || "") || 0)
    );
  document.querySelectorAll("[data-payment-history-range]").forEach(button => {
    const active = button.dataset.paymentHistoryRange === reviewedHistoryRange;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const historyNote = $("#paymentAdminHistoryRangeNote");
  if (historyNote) {
    historyNote.textContent = "Showing reviewed payments from the " + rangeLabels[reviewedHistoryRange] +
      ". Older statements remain securely stored, but are hidden from this view.";
  }
  const pendingButton = $("#paymentAdminPendingTab");
  const reviewedButton = $("#paymentAdminReviewedTab");
  if (pendingButton) pendingButton.textContent = "Pending Payments (" + pending.length + ")";
  if (reviewedButton) reviewedButton.textContent = "Reviewed Payments (" + reviewed.length + ")";
  const renderGroup = (host, title, requests, emptyMessage) => {
    const section = document.createElement("section");
    section.className = "payment-admin-request-group";
    const heading = document.createElement("h4");
    heading.textContent = title + " (" + requests.length + ")";
    section.append(heading);
    const rows = requests.filter(matches);
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "payment-empty";
      empty.textContent = query ? "No requests match this search." : emptyMessage;
      section.append(empty);
    } else rows.forEach(request => section.append(renderPaymentRequest(request)));
    host.append(section);
  };
  const pendingHost = $("#paymentAdminPendingList");
  const reviewedHost = $("#paymentAdminReviewedList");
  replaceChildrenIfPresent(pendingHost);
  replaceChildrenIfPresent(reviewedHost);
  if (pendingHost) renderGroup(pendingHost, "Waiting for approval", pending, "No payment requests are waiting for review.");
  if (reviewedHost) {
    renderGroup(reviewedHost, "Approved", reviewed.filter(request => request.status === "approved").slice(0, 50), "No approved requests yet.");
    renderGroup(reviewedHost, "Rejected", reviewed.filter(request => request.status === "rejected").slice(0, 50), "No rejected requests yet.");
  }
}
function renderPaymentRequest(request) {
  const card = document.createElement("article");
  card.className = "payment-admin-card";
  const header = document.createElement("div");
  header.className = "payment-admin-card-header";
  const title = document.createElement("strong");
  title.textContent = (request.payerName || request.userEmail || "Student") + " · " + formatNPR(request.payableAmountNPR ?? request.amountNPR);
  const badge = document.createElement("span");
  badge.className = "payment-status-badge status-" + request.status;
  badge.textContent = request.status;
  header.append(title, badge);
  const detail = document.createElement("p");
  detail.textContent = [
    request.userEmail,
    request.program + " · Year " + request.year + " · " + request.planName,
    "List price: " + formatNPR(request.amountNPR) + " · Discount: " + formatNPR(request.discountNPR || 0) + " · Payable: " + formatNPR(request.payableAmountNPR ?? request.amountNPR),
    request.couponCode ? "Coupon: " + request.couponCode : "",
    request.transactionReference ? "Reference: " + request.transactionReference : "Coupon redemption",
    request.payerPhone ? "Payer phone: " + request.payerPhone : "",
    "Submitted: " + (Number.isFinite(Date.parse(request.createdAt || "")) ? new Date(request.createdAt).toLocaleString() : "Date unavailable"),
    "UID: " + request.userUid
  ].filter(Boolean).join("\n");
  card.append(header, detail);
  if (request.status === "pending") {
    const actions = document.createElement("div");
    actions.className = "payment-admin-actions";
    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "button button-primary";
    approve.textContent = "Approve and unlock";
    approve.addEventListener("click", () => reviewRequest(request.id, "approved", approve));
    const reject = document.createElement("button");
    reject.type = "button";
    reject.className = "button button-outline";
    reject.textContent = "Reject";
    reject.addEventListener("click", () => reviewRequest(request.id, "rejected", reject));
    actions.append(approve, reject);
    card.append(actions);
  }
  return card;
}
async function refreshAdminQueue() {
  if (adminQueueRefreshPromise) return adminQueueRefreshPromise;
  const job = (async () => {
    const data = await paymentApi("admin-list");
    if (!Array.isArray(data.requests)) throw new Error("The payment service returned an invalid payment list.");
    adminPaymentRequests = data.requests;
    renderAdminQueue();
    return data;
  })();
  adminQueueRefreshPromise = job;
  try { return await job; }
  finally { if (adminQueueRefreshPromise === job) adminQueueRefreshPromise = null; }
}
function scheduleAdminQueueRefresh() {
  if (adminQueueRefreshTimer !== null) window.clearTimeout(adminQueueRefreshTimer);
  adminQueueRefreshTimer = null;
  if (!isAdminUser || !$("#paymentAdminDialog")?.open) return;
  adminQueueRefreshTimer = window.setTimeout(async () => {
    adminQueueRefreshTimer = null;
    if (!isAdminUser || !$("#paymentAdminDialog")?.open) return;
    try {
      await refreshAdminQueue();
      setMessage($("#paymentAdminMessage"), "Payment requests updated.");
    } catch (error) {
      setMessage($("#paymentAdminMessage"), error.message + " Existing requests are still shown.", true);
    } finally {
      scheduleAdminQueueRefresh();
    }
  }, 20000);
}
async function reviewRequest(id, decision, button) {
  if (!confirm((decision === "approved" ? "Approve payment and activate Premium for this student?" : "Reject this payment request?"))) return;
  button.disabled = true;
  let reviewCommitted = false;
  try {
    const result = await paymentApi("", { method: "POST", body: { action: "review", requestId: id, decision } });
    if (result.status !== decision) throw new Error("The payment review was not confirmed by the server.");
    reviewCommitted = true;
    await refreshAdminQueue();
    await refreshPaymentData({ force: true });
  } catch (error) {
    alert(reviewCommitted
      ? (decision === "approved" ? "Payment approved and Premium activated. " : "Payment decision saved. ") + "The dashboard could not refresh: " + error.message
      : error.message);
    button.disabled = false;
  }
}
async function initializePayments() {
  if (paymentsInitialized) return;
  const payButton = $("#paymentOpenBtn");
  if (!payButton) return;
  paymentsInitialized = true;
  // The device endpoint has already verified the role. A regular user's
  // entitlement summary is loaded separately from the heavier payment queue.
  isAdminUser = document.documentElement.dataset.drmcqAdmin === "true";
  paymentIdentityResolved = isAdminUser;
  renderMethod();
  renderPlan();
  renderPremiumBadge();
  payButton.addEventListener("click", openPaymentDialog);
  document.querySelectorAll("[data-payment-admin-tab]").forEach(button => {
    button.addEventListener("click", () => setPaymentAdminTab(button.dataset.paymentAdminTab));
  });
  $("#paymentAdminSearch")?.addEventListener("input", renderAdminQueue);
  $("#paymentAdminHistoryRange")?.addEventListener("click", event => {
    const button = event.target.closest("[data-payment-history-range]");
    if (!button) return;
    if (!["week", "month", "six-months"].includes(button.dataset.paymentHistoryRange)) return;
    reviewedHistoryRange = button.dataset.paymentHistoryRange;
    renderAdminQueue();
  });
  $("#paymentAdminBtn")?.addEventListener("click", async () => {
    $("#paymentAdminDialog").showModal();
    setPaymentAdminTab("pending");
    setMessage($("#paymentAdminMessage"), "Loading payment requests…");
    try {
      await refreshAdminQueue();
      setMessage($("#paymentAdminMessage"), "");
      scheduleAdminQueueRefresh();
    } catch (error) {
      setMessage($("#paymentAdminMessage"), error.message, true);
      scheduleAdminQueueRefresh();
    }
  });
  $("#paymentAdminDialog")?.addEventListener("close", () => {
    if (adminQueueRefreshTimer !== null) window.clearTimeout(adminQueueRefreshTimer);
    adminQueueRefreshTimer = null;
  });
  $("#paymentProgram").addEventListener("change", () => {
    selectedProgram = $("#paymentProgram").value;
    selectedYear = "";
    populateYearOptions();
    refreshQuote().catch(error => setMessage($("#paymentFormMessage"), error.message, true));
  });
  $("#paymentYear").addEventListener("change", () => {
    selectedYear = $("#paymentYear").value;
    refreshQuote().catch(error => setMessage($("#paymentFormMessage"), error.message, true));
  });
  $("#paymentPlanCards").addEventListener("click", event => {
    const button = event.target.closest("[data-plan-code]");
    if (!button) return;
    selectedPlanCode = button.dataset.planCode;
    refreshQuote().catch(error => setMessage($("#paymentFormMessage"), error.message, true));
  });
  $("#applyCouponBtn").addEventListener("click", applyCoupon);
  $("#paymentCouponCode").addEventListener("input", () => renderPlan());
  $("#paymentCouponCode").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); applyCoupon(); } });
  $("#savePaymentSettingsBtn").addEventListener("click", saveAdminSettings);
  $("#createCouponBtn").addEventListener("click", createCouponCard);
  $("#refreshPaymentQueueBtn")?.addEventListener("click", async () => {
    try {
      await refreshAdminQueue();
      setMessage($("#paymentAdminMessage"), "Payment data refreshed.");
      if (!$("#paymentAdminSettingsPanel")?.classList.contains("hidden")) await loadPaymentAdminSettings({ force: true });
    }
    catch (error) { setMessage($("#paymentAdminMessage"), error.message, true); }
  });
  $("#couponDiscountType").addEventListener("change", () => {
    const free = $("#couponDiscountType").value === "free";
    $("#couponDiscountValue").disabled = free;
    $("#couponDiscountValue").value = free ? "100" : ($("#couponDiscountValue").value || "10");
  });
  ["#adminPlanName", "#adminPrice1Month", "#adminPrice6Months", "#adminPrice12Months",
    "#adminPlanEnabled1m", "#adminPlanEnabled6m", "#adminPlanEnabled12m"].forEach(selector => {
    $(selector)?.addEventListener("input", renderPlanCards);
    $(selector)?.addEventListener("change", renderPlanCards);
  });
  $("#adminPremiumRequired")?.addEventListener("change", () => {
    if (planConfig) planConfig.premiumRequired = $("#adminPremiumRequired").checked;
    renderPremiumScopeMatrix();
  });
  $("#paymentMethodButtons").addEventListener("click", event => {
    const button = event.target.closest("[data-payment-method]");
    if (!button) return;
    selectedMethod = button.dataset.paymentMethod;
    renderMethod();
  });
  ["#paymentPayerName", "#paymentPayerPhone", "#paymentReference", "#paymentCouponCode"].forEach(selector => {
    $(selector)?.addEventListener("input", () => { pendingPaymentRequestId = null; });
  });
  document.querySelectorAll("[data-payment-method], [data-payment-plan]").forEach(element => {
    element.addEventListener("click", () => { pendingPaymentRequestId = null; });
    element.addEventListener("change", () => { pendingPaymentRequestId = null; });
  });
  $("#paymentSubmitBtn").addEventListener("click", async () => {
    const payerName = $("#paymentPayerName").value.trim();
    const payerPhone = $("#paymentPayerPhone").value.trim();
    const transactionReference = $("#paymentReference").value.trim();
    const button = $("#paymentSubmitBtn");
    if (!planConfig?.configured) {
      setMessage($("#paymentFormMessage"), "Payment submission is paused because the administrator has not saved all three Premium prices yet. You can still scan the wallet QR; no amount will be accepted until pricing is configured.", true);
      return;
    }
    const couponRedemption = currentQuote?.payableAmountNPR === 0 && Boolean(currentQuote?.coupon);
    if (!validateFormFields([
      { element: $("#paymentPayerName"), validate: value => value.length < 2 ? "Enter your name (at least 2 characters)." : "" },
      { element: $("#paymentReference"), validate: value => couponRedemption ? "" : value.length < 4 ? "Enter the wallet transaction reference (at least 4 characters)." : "" }
    ])) return;
    if (button.dataset.busy === "true") return;
    button.dataset.busy = "true";
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    setMessage($("#paymentFormMessage"), "Submitting your payment request…");
    try {
      pendingPaymentRequestId ||= crypto.randomUUID().replace(/-/g, "");
      const request = await paymentApi("", {
        method: "POST",
        body: {
          action: "create-request",
          requestId: pendingPaymentRequestId,
          method: selectedMethod,
          program: selectedProgram,
          year: Number(selectedYear),
          planCode: selectedPlanCode,
          payerName,
          payerPhone,
          transactionReference,
          couponCode: $("#paymentCouponCode").value.trim().toUpperCase()
        }
      });
      lastRequest = request;
      pendingPaymentRequestId = null;
      $("#paymentReference").value = "";
      $("#paymentCouponCode").value = "";
      $("#paymentCouponMessage").textContent = "";
      $("#paymentResult").classList.remove("hidden");
      $("#paymentResultId").textContent = "Request ID: " + request.id;
      if (request.autoApproved) {
        replaceChildrenIfPresent($("#paymentWhatsAppLinks"));
        $("#paymentWhatsAppNote").textContent = "";
        setMessage($("#paymentFormMessage"), "Coupon redeemed. Premium access is active now.");
      } else {
        createWhatsAppLinks(request);
        setMessage($("#paymentFormMessage"), "Request submitted. Your Premium access remains locked until admin approval.");
      }
      await refreshPaymentData({ force: true });
    } catch (error) {
      setMessage($("#paymentFormMessage"), error.message, true);
    } finally {
      button.disabled = !planConfig?.configured;
      delete button.dataset.busy;
      button.removeAttribute("aria-busy");
    }
  });
  window.addEventListener("drmcq-device-access-ready", async () => {
    const uid = window.drmcqAuth?.getCurrentUser?.()?.uid || "";
    if (paymentIdentityResolved && lastPaymentIdentityUid === uid) {
      renderPremiumBadge();
      return;
    }
    if (document.documentElement.dataset.drmcqAdmin === "true") {
      isAdminUser = true;
      paymentIdentityResolved = true;
      lastPaymentIdentityUid = uid;
      document.documentElement.dataset.drmcqPaymentsAdmin = "true";
      savePaymentIdentityCache(uid);
      renderPremiumBadge();
      return;
    }
    if (restorePaymentIdentityCache(uid)) return;
    renderPremiumBadge();
    try {
      await refreshPaymentIdentity();
    } catch (error) {
      console.warn("DrMCQ Premium status could not be refreshed:", error.message);
    }
  });
  window.addEventListener("drmcq-auth-session-changed", event => {
    if (event.detail?.signedIn !== true) clearPaymentIdentityCache();
    mySubscriptions = [];
    mySubscriptionHistory = [];
    myPaymentRequests = [];
    pendingPaymentRequestId = null;
    adminPaymentRequests = [];
    if (adminQueueRefreshTimer !== null) window.clearTimeout(adminQueueRefreshTimer);
    adminQueueRefreshTimer = null;
    adminSettingsLoaded = false;
    adminCouponsLoaded = false;
    adminSettingsLoadPromise = null;
    adminCouponsLoadPromise = null;
    isAdminUser = false;
    paymentIdentityResolved = event.detail?.signedIn !== true;
    paymentIdentityError = "";
    paymentSettingsResolved = false;
    planConfig = null;
    paymentMethods = normalizePaymentMethods(null);
    currentQuote = null;
    paymentIdentityRefreshPromise = null;
    paymentIdentityRefreshUid = "";
    lastPaymentIdentityUid = "";
    lastPaymentIdentityRefreshAt = 0;
    lastPaymentRefreshKey = "";
    lastPaymentDataRefreshAt = 0;
    if (subscriptionExpiryTimer !== null) window.clearTimeout(subscriptionExpiryTimer);
    if (pendingPaymentSyncTimer !== null) window.clearTimeout(pendingPaymentSyncTimer);
    subscriptionExpiryTimer = null;
    pendingPaymentSyncTimer = null;
    pendingPaymentSyncDelay = 30000;
    document.documentElement.dataset.drmcqPaymentsAdmin = "false";
    renderPremiumBadge();
  });
  window.addEventListener("drmcq-admin-status-changed", event => {
    isAdminUser = event.detail?.isAdmin === true;
    if (event.detail?.resolved === false) {
      paymentIdentityResolved = false;
      paymentIdentityError = "";
    } else if (isAdminUser) {
      paymentIdentityResolved = true;
      paymentIdentityError = "";
    }
    if (isAdminUser) {
      paymentIdentityResolved = true;
      mySubscriptions = [];
      mySubscriptionHistory = [];
      document.documentElement.dataset.drmcqPaymentsAdmin = "true";
      $("#paymentAdminBtn")?.classList.remove("hidden");
      $("#paymentAdminBtn")?.setAttribute("aria-hidden", "false");
    } else {
      const uid = window.drmcqAuth?.getCurrentUser?.()?.uid || "";
      // An admin=false event must not discard already-loaded Premium status.
      if (lastPaymentIdentityUid !== uid || !paymentIdentityResolved) {
        paymentIdentityResolved = !window.drmcqAuth?.getCurrentUser?.();
      }
      document.documentElement.dataset.drmcqPaymentsAdmin = "false";
    }
    renderPremiumBadge();
    renderAccountSubscriptionSummary();
  });
  if (document.documentElement.dataset.drmcqDeviceAccess === "trusted") {
    if (document.documentElement.dataset.drmcqAdmin === "true") {
      isAdminUser = true;
      paymentIdentityResolved = true;
    } else {
      const uid = window.drmcqAuth?.getCurrentUser?.()?.uid || "";
      if (!restorePaymentIdentityCache(uid)) {
        refreshPaymentIdentity().catch(error => console.warn("DrMCQ Premium status refresh failed:", error.message));
      }
    }
  }
}
// Account panel opening is a display action; auth and Premium status are
// restored once per login and reused for this tab session.
window.drmcqPayments = {
  hasAccess: (program, year) => hasScopeAccess(program, year),
  isAdmin: () => isAdminUser || document.documentElement.dataset.drmcqAdmin === "true",
  isIdentityResolved: () => paymentIdentityResolved,
  ensureIdentity: () => refreshPaymentIdentity(),
  openSubscription: openSubscriptionFor,
  getSubscriptions: () => [...mySubscriptions],
  refresh: refreshPaymentData,
  refreshHistory: refreshPaymentHistory,
  refreshIdentity: refreshPaymentIdentity
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initializePayments);
else initializePayments();
