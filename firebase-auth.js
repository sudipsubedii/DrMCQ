import { fetchWithRetry } from "./runtime.js";
import { buildQuestionUploadBatches } from "./question-upload-batches.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app-check.js";
import {
  getAuth, browserLocalPersistence, setPersistence, onAuthStateChanged, signOut,
  GoogleAuthProvider, signInWithPopup,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

const $ = selector => document.querySelector(selector);
const dialog = $("#authDialog");
const message = $("#authMessage");
let auth = null, authMode = "signin";
const DEVICE_CREDENTIAL_STORAGE_PREFIX = "drmcq.device.credential.v1:";
const DEVICE_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;
// A short-lived, per-tab trust marker avoids repeating the full registry
// bootstrap when a student returns from About/Privacy/Terms to the app.
const DEVICE_ACCESS_TAB_CACHE_KEY = "drmcq.device.access.v1";
const DEVICE_ACCESS_TAB_CACHE_TTL_MS = 3 * 60 * 1000;
const DEVICE_SESSION_CHECK_TAB_KEY = "drmcq.device.last-check.v1";
let deviceAccessAuthorized = false;
let currentUserIsAdmin = false;
let deviceAccessRun = 0;
let currentDeviceCredential = null;
let registeredDeviceRecords = [];
let sessionTakeoverRequested = false;
let appCheck = null;
let freeSampleCache = null;
let freeSampleCacheExpiresAt = 0;
let freeSampleInFlight = null;

window.addEventListener("drmcq-auth-session-changed", () => {
  freeSampleCache = null;
  freeSampleCacheExpiresAt = 0;
  freeSampleInFlight = null;
});

async function getRequiredAppCheckToken() {
  if (!appCheck) return "";
  const result = await getToken(appCheck, false);
  if (!result?.token) throw new Error("Firebase App Check could not issue a verification token.");
  return result.token;
}

function requireTrustedDevice() {
  if (!deviceAccessAuthorized) throw new Error("Verify this browser as one of your two registered devices before using DrMCQ.");
}

function setDeviceGate(title, detail, { checking = false, retry = false, signOut = false } = {}) {
  const gate = $("#deviceAccessGate");
  if (!gate) return;
  const statusId = "deviceVerificationStatus";
  let status = document.getElementById(statusId);

  if (checking) {
    // Keep the device-registry check, but do not interrupt the homepage with
    // a repeated verification banner during routine session restoration.
    status?.remove();
    gate.classList.add("hidden");
  } else if (title === "Sign in to continue") {
    status?.remove();
    gate.classList.add("hidden");
  } else {
    status?.remove();
    gate.classList.remove("hidden");
  }

  $("#deviceGateTitle").textContent = title;
  $("#deviceGateMessage").textContent = detail;
  $("#deviceGateSpinner").classList.toggle("hidden", !checking);
  const retryButton = $("#deviceGateRetryBtn");
  retryButton.classList.toggle("hidden", !retry);
  if (retryButton.dataset.takeover !== "true") retryButton.textContent = "Try again";
  $("#deviceGateSignOutBtn").classList.toggle("hidden", !signOut);
  document.documentElement.dataset.drmcqDeviceAccess = checking ? "checking" : "blocked";
}

function releaseDeviceGate() {
  $("#deviceVerificationStatus")?.remove();
  $("#deviceAccessGate")?.classList.add("hidden");
  const retryButton = $("#deviceGateRetryBtn");
  if (retryButton) {
    retryButton.textContent = "Try again";
    retryButton.dataset.takeover = "false";
  }
  document.documentElement.dataset.drmcqDeviceAccess = "trusted";
}

function createDeviceCredential() {
  if (!globalThis.crypto?.getRandomValues) throw new Error("This browser cannot create a secure device credential. Update the browser and try again.");
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function getDeviceCredential(user, { create = true } = {}) {
  const storageKey = DEVICE_CREDENTIAL_STORAGE_PREFIX + encodeURIComponent(user.uid);
  let stored;
  try { stored = localStorage.getItem(storageKey); }
  catch { throw new Error("DrMCQ could not access this browser's local storage. Enable site storage and retry."); }
  if (stored) {
    if (!DEVICE_CREDENTIAL_PATTERN.test(stored)) throw new Error("The saved device credential is invalid. Clear DrMCQ site data for this browser, then sign in again.");
    return { credential: stored, created: false };
  }
  if (!create) return null;
  const credential = createDeviceCredential();
  try { localStorage.setItem(storageKey, credential); }
  catch { throw new Error("DrMCQ could not save this browser's device credential. Enable site storage and retry."); }
  return { credential, created: true };
}

function clearDeviceAccessTabCache() {
  try { sessionStorage.removeItem(DEVICE_ACCESS_TAB_CACHE_KEY); }
  catch {}
}

async function deviceCredentialFingerprint(credential) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function saveDeviceAccessTabCache(user, { isAdmin = false, devices = [] } = {}) {
  try {
    const credential = isAdmin ? "" : (getDeviceCredential(user, { create: false })?.credential || "");
    if (!isAdmin && !credential) return;
    const record = {
      version: 1,
      uid: user.uid,
      isAdmin: Boolean(isAdmin),
      credentialHash: credential ? await deviceCredentialFingerprint(credential) : "",
      devices: Array.isArray(devices) ? devices.slice(0, 2) : [],
      expiresAt: Date.now() + DEVICE_ACCESS_TAB_CACHE_TTL_MS
    };
    sessionStorage.setItem(DEVICE_ACCESS_TAB_CACHE_KEY, JSON.stringify(record));
    sessionStorage.setItem(DEVICE_SESSION_CHECK_TAB_KEY + ":" + user.uid, String(Date.now()));
  } catch {
    // Session storage is an optimization only. A normal server verification
    // remains the fallback when this browser blocks storage access.
  }
}

async function restoreDeviceAccessFromTabCache(user, run) {
  if (sessionTakeoverRequested) return false;
  let record = null;
  try { record = JSON.parse(sessionStorage.getItem(DEVICE_ACCESS_TAB_CACHE_KEY) || "null"); }
  catch { return false; }
  if (!record || record.version !== 1 || record.uid !== user.uid ||
      !Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now()) {
    clearDeviceAccessTabCache();
    return false;
  }

  // sessionStorage is mutable by page scripts; re-check the user's role from
  // the authenticated server endpoint before applying any cached role flag.
  let roleProbe;
  try { roleProbe = await deviceApiRequest(user, ""); }
  catch {
    clearDeviceAccessTabCache();
    return false;
  }
  if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;

  if (roleProbe?.admin === true) {
    currentUserIsAdmin = true;
    currentDeviceCredential = null;
    deviceAccessAuthorized = true;
    document.documentElement.dataset.drmcqDeviceAccess = "trusted";
    document.documentElement.dataset.drmcqAdmin = "true";
    releaseDeviceGate();
    $("#deviceManagementPanel")?.classList.add("hidden");
    registeredDeviceRecords = [];
    setDeviceManagementMessage("Administrator account: unlimited devices and simultaneous sessions are enabled.");
    await updateAdminVisibility(user, true);
    if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
    await saveDeviceAccessTabCache(user, { isAdmin: true });
    window.dispatchEvent(new Event("drmcq-device-access-ready"));
    window.dispatchEvent(new Event("drmcq-firestore-ready"));
    return true;
  }

  // A cached admin bit can never classify a regular account as administrator.
  if (roleProbe?.admin !== false || record.isAdmin === true || !record.credentialHash) {
    clearDeviceAccessTabCache();
    return false;
  }

  let stored = null;
  try { stored = getDeviceCredential(user, { create: false }); }
  catch {
    clearDeviceAccessTabCache();
    return false;
  }
  const credential = stored?.credential || "";
  if (!credential || await deviceCredentialFingerprint(credential) !== record.credentialHash) {
    clearDeviceAccessTabCache();
    return false;
  }

  if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
  currentUserIsAdmin = false;
  currentDeviceCredential = credential;
  deviceAccessAuthorized = true;
  document.documentElement.dataset.drmcqDeviceAccess = "trusted";
  document.documentElement.dataset.drmcqAdmin = "false";
  releaseDeviceGate();
  $("#deviceManagementPanel")?.classList.remove("hidden");
  renderRegisteredDevices(record.devices);
  setDeviceManagementMessage("");
  await updateAdminVisibility(user, false);
  if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
  // Protected endpoints continue to verify active device/session ownership.
  window.dispatchEvent(new Event("drmcq-device-access-ready"));
  window.dispatchEvent(new Event("drmcq-firestore-ready"));
  return true;
}

function deviceLabel() {
  const ua = navigator.userAgent || "";
  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Microsoft Edge";
  else if (/OPR\//i.test(ua)) browser = "Opera";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";
  const platformHint = navigator.userAgentData?.platform || navigator.platform || "";
  let platform = "device";
  if (/Windows/i.test(platformHint) || /Windows/i.test(ua)) platform = "Windows";
  else if (/Android/i.test(ua) || /Android/i.test(platformHint)) platform = "Android";
  else if (/iPhone|iPad|iPod/i.test(ua)) platform = "iPhone/iPad";
  else if (/Mac/i.test(platformHint) || /Macintosh/i.test(ua)) platform = "Mac";
  else if (/Linux/i.test(platformHint) || /Linux/i.test(ua)) platform = "Linux";
  return (browser + " on " + platform).slice(0, 80);
}

async function deviceApiRequest(user, credential, { method = "GET", body = null, action = null } = {}) {
  const token = await user.getIdToken();
  const headers = { "Authorization": "Bearer " + token };
  if (credential) headers["X-DrMCQ-Device-Credential"] = credential;
  if (body !== null) headers["Content-Type"] = "application/json";
  let response;
  try {
    const request = method === "GET" ? fetchWithRetry : fetch;
    const endpoint = method === "GET" && action
      ? "/api/devices?action=" + encodeURIComponent(action)
      : "/api/devices";
    response = await request(endpoint, {
      method, headers, body: body === null ? undefined : JSON.stringify(body),
      cache: "no-store", credentials: "same-origin"
    });
  } catch {
    const error = new Error("Could not reach DrMCQ's device security service. Check your connection and retry.");
    error.code = "DEVICE_SERVICE_UNAVAILABLE";
    throw error;
  }
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const error = new Error(data.message || "DrMCQ could not verify this device.");
    error.code = data.error || "DEVICE_REQUEST_FAILED";
    error.status = response.status;
    throw error;
  }
  return data;
}


async function protectedApiRequest(path, { method = "GET", body = null } = {}) {
  requireTrustedDevice();
  const user = auth?.currentUser;
  const credential = currentDeviceCredential;
  if (!user || (!credential && !currentUserIsAdmin)) throw new Error("Sign in and verify this registered device before continuing.");
  const headers = { "Authorization": "Bearer " + await user.getIdToken() };
  if (credential) headers["X-DrMCQ-Device-Credential"] = credential;
  if (body !== null) headers["Content-Type"] = "application/json";
  if (method === "POST" && body?.action === "upload-questions") {
    headers["Idempotency-Key"] = "question-batch:" + body.bankId + ":" + body.startOrder;
  } else if (method === "POST" && body?.action === "publish") {
    headers["Idempotency-Key"] = "question-publish:" + body.bankId;
  }
  const request = method === "GET" || headers["Idempotency-Key"] ? fetchWithRetry : fetch;
  const response = await request(path, {
    method, headers, body: body === null ? undefined : JSON.stringify(body),
    cache: "no-store", credentials: "same-origin"
  });
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const error = new Error(data.message || data.error || "The protected DrMCQ service could not complete this request.");
    error.code = data.error || "PROTECTED_API_FAILED";
    error.status = response.status;
    throw error;
  }
  return data;
}

async function establishDeviceAccess(user, { allowRegistration = true } = {}) {
  // This credential-less request is the server-verified role probe. A regular
  // user receives admin:false and continues through the device registry.
  let adminStatus = null;
  try {
    adminStatus = await deviceApiRequest(user, "");
  } catch (error) {
    if (error.code !== "DEVICE_CREDENTIAL_REQUIRED") throw error;
  }
  if (adminStatus?.admin === true) return adminStatus;
  const stored = getDeviceCredential(user, { create: allowRegistration });
  if (!stored) {
    const error = new Error("This browser does not have a registered device credential.");
    error.code = "DEVICE_NOT_REGISTERED";
    throw error;
  }
  currentDeviceCredential = stored.credential;
  const withVerifiedRole = data => ({ ...data, admin: adminStatus?.admin === true });
  if (stored.created) {
    await deviceApiRequest(user, stored.credential, { method: "POST", body: { action: "register", label: deviceLabel() } });
    return withVerifiedRole(await deviceApiRequest(user, stored.credential));
  }
  try {
    return withVerifiedRole(await deviceApiRequest(user, stored.credential));
  } catch (error) {
    if (error.code !== "DEVICE_NOT_REGISTERED" || !allowRegistration) throw error;
    await deviceApiRequest(user, stored.credential, { method: "POST", body: { action: "register", label: deviceLabel() } });
    return withVerifiedRole(await deviceApiRequest(user, stored.credential));
  }
}

function formatDeviceTime(value) {
  if (!value) return "Time unavailable";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Time unavailable" : parsed.toLocaleString();
}

function setDeviceManagementMessage(text, error = false) {
  const node = $("#deviceManagementMessage");
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("error", Boolean(error));
}

function renderRegisteredDevices(devices) {
  const list = $("#registeredDeviceList");
  if (!list) return;
  registeredDeviceRecords = Array.isArray(devices) ? devices : [];
  list.replaceChildren();
  if (!registeredDeviceRecords.length) {
    const empty = document.createElement("p");
    empty.className = "registered-device-empty";
    empty.textContent = "No registered devices were returned.";
    list.append(empty);
    return;
  }
  registeredDeviceRecords.forEach(device => {
    const row = document.createElement("div");
    row.className = "registered-device-row";
    const info = document.createElement("div");
    info.className = "registered-device-info";
    const title = document.createElement("div");
    title.className = "registered-device-title";
    const name = document.createElement("span");
    name.textContent = device.label || "Unknown device";
    title.append(name);
    if (device.isCurrent) {
      const badge = document.createElement("span");
      badge.className = "device-current-badge";
      badge.textContent = "THIS DEVICE";
      title.append(badge);
    }
    const meta = document.createElement("div");
    meta.className = "registered-device-meta";
    meta.textContent = "Registered " + formatDeviceTime(device.createdAt) + " · Last seen " + formatDeviceTime(device.lastSeenAt);
    info.append(title, meta);
    row.append(info);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-outline";
    remove.textContent = device.isCurrent ? "Current device" : "Remove device";
    remove.disabled = Boolean(device.isCurrent);
    if (!device.isCurrent) remove.addEventListener("click", async () => {
      const nameText = device.label || "this device";
      if (!confirm("Remove " + nameText + " from this account? It will lose access, and a new device can be registered after a slot is free.")) return;
      await removeRegisteredDevice(device.id, remove);
    });
    row.append(remove);
    list.append(row);
  });
}

async function refreshRegisteredDevices({ quiet = false } = {}) {
  const user = auth?.currentUser;
  if (!user || !deviceAccessAuthorized || !currentDeviceCredential) return;
  const button = $("#refreshDevicesBtn");
  if (button) busy(button, true, "Refreshing…");
  try {
    const data = await deviceApiRequest(user, currentDeviceCredential);
    renderRegisteredDevices(data.devices);
    if (!quiet) setDeviceManagementMessage("Device list updated.");
  } catch (error) {
    if (error.code === "DEVICE_REVOKED" || error.code === "DEVICE_NOT_REGISTERED") {
      showDeviceAccessFailure(error, ++deviceAccessRun);
      return;
    }
    if (!quiet) setDeviceManagementMessage(error.message || "Could not refresh devices.", true);
  } finally {
    if (button) busy(button, false);
  }
}

async function removeRegisteredDevice(deviceId, button) {
  const user = auth?.currentUser;
  if (!user || !deviceAccessAuthorized || !currentDeviceCredential) {
    setDeviceManagementMessage("Verify this device before managing account devices.", true);
    return;
  }
  busy(button, true, "Removing…");
  setDeviceManagementMessage("");
  try {
    const data = await deviceApiRequest(user, currentDeviceCredential, { method: "POST", body: { action: "remove", deviceId } });
    renderRegisteredDevices(data.devices);
    setDeviceManagementMessage("Device removed. You can now register a replacement on another browser.");
  } catch (error) {
    setDeviceManagementMessage(error.message || "Could not remove that device.", true);
    if (error.code === "DEVICE_REVOKED" || error.code === "DEVICE_NOT_REGISTERED") showDeviceAccessFailure(error, ++deviceAccessRun);
  } finally {
    busy(button, false);
  }
}

function showDeviceAccessFailure(error, run) {
  if (run !== deviceAccessRun) return;
  clearDeviceAccessTabCache();
  const retryButton = $("#deviceGateRetryBtn");
  retryButton.textContent = "Try again";
  retryButton.dataset.takeover = "false";
  deviceAccessAuthorized = false;
  currentUserIsAdmin = false;
  currentDeviceCredential = null;
  document.documentElement.dataset.drmcqDeviceAccess = "blocked";
  const adminButton = $("#adminBtn");
  adminButton?.classList.add("hidden");
  adminButton?.setAttribute("aria-hidden", "true");
  document.documentElement.dataset.drmcqAdmin = "false";
  setAdminStatus("Device access is not verified. Administrator access remains locked.", "inactive");
  $("#deviceManagementPanel")?.classList.add("hidden");
  const code = error?.code || "";
  if (code === "DEVICE_LIMIT_REACHED") {
    setDeviceGate("Two devices are already registered", "This account has reached its two-device limit. Open DrMCQ on one of your trusted devices, remove a device from the account settings, then retry here.", { retry: true, signOut: true });
  } else if (code === "DEVICE_REVOKED") {
    setDeviceGate("This device was removed", "A trusted device removed this browser from the account. It cannot re-register using the revoked credential. Continue on a remaining trusted device or contact DrMCQ support if this was unexpected.", { retry: true, signOut: true });
  } else if (code === "DEVICE_NOT_REGISTERED") {
    setDeviceGate("This device is not registered", "This browser has no saved registration for this account. Choose Try again to register it; if the two-device limit is full, remove an old device first.", { retry: true, signOut: true });
  } else if (code === "SESSION_SWITCH_CANCELLED") {
    setDeviceGate("Existing device remains connected", "You cancelled the device switch. Your other device remains active. Retry here whenever you want to move the session.", { retry: true, signOut: true });
  } else if (code === "SESSION_REPLACED" || code === "SESSION_NOT_ACTIVE") {
    const button = $("#deviceGateRetryBtn");
    button.textContent = "Take over session";
    button.dataset.takeover = "true";
    setDeviceGate("Session active elsewhere", "Only one device can use this account at a time. Take over the session to move access to this device.", { retry: true, signOut: true });
  } else if (code === "INVALID_DEVICE_CREDENTIAL") {
    setDeviceGate("Device credential rejected", "The DrMCQ API returned HTTP " + (error?.status || 400) + " (INVALID_DEVICE_CREDENTIAL). The credential sent by this browser was not accepted. Do not clear site data or register another device yet; that could consume another device slot.", { retry: true, signOut: true });
  } else if (code === "DEVICE_REGISTRY_NOT_CONFIGURED" || code === "SERVER_CONFIGURATION_ERROR") {
    setDeviceGate("Device security is not configured", "The device registry is not connected in this environment yet. Access remains blocked until the backend binding and Firebase verification configuration are set.", { retry: true, signOut: true });
  } else {
    const diagnostic = [code, error?.status ? "HTTP " + error.status : ""].filter(Boolean).join(" · ");
    const detail = (error?.message || "Access is blocked until DrMCQ can verify the device. Check your connection and retry.") + (diagnostic ? " [" + diagnostic + "]" : "");
    setDeviceGate("Device verification failed", detail, { retry: true, signOut: true });
  }
}

async function verifyCurrentDevice(user, run = ++deviceAccessRun, { allowRegistration = false, takeover = false, allowSessionBootstrap = false } = {}) {
  deviceAccessAuthorized = false;
  currentUserIsAdmin = false;
  currentDeviceCredential = null;
  setDeviceGate("Checking your registered device", "DrMCQ is securely verifying this browser against the account's device registry.", { checking: true, signOut: true });
  try {
    let data = await establishDeviceAccess(user, { allowRegistration });
    if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
    if (data.admin === true) {
      currentUserIsAdmin = true;
      deviceAccessAuthorized = true;
      document.documentElement.dataset.drmcqDeviceAccess = "trusted";
      releaseDeviceGate();
      $("#deviceManagementPanel")?.classList.add("hidden");
      setDeviceManagementMessage("Administrator account: unlimited devices and simultaneous sessions are enabled.");
      await updateAdminVisibility(user, true);
      if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
      await saveDeviceAccessTabCache(user, { isAdmin: true });
      window.dispatchEvent(new Event("drmcq-device-access-ready"));
      window.dispatchEvent(new Event("drmcq-firestore-ready"));
      return true;
    }
    currentDeviceCredential = getDeviceCredential(user, { create: false })?.credential || currentDeviceCredential;
    if (!data.sessionActive && data.activeDeviceLabel && !takeover && allowRegistration) {
      const accepted = confirm("Your account is currently connected on " + data.activeDeviceLabel + ". Continuing will sign out that device. Do you want to continue on this device?");
      if (!accepted) {
        const switchError = new Error("Login was cancelled. Your existing device session remains active.");
        switchError.code = "SESSION_SWITCH_CANCELLED";
        throw switchError;
      }
      await deviceApiRequest(user, currentDeviceCredential, { method: "POST", body: { action: "activate-session" } });
      data = await deviceApiRequest(user, currentDeviceCredential);
    }
    if (takeover) {
      await deviceApiRequest(user, currentDeviceCredential, { method: "POST", body: { action: "activate-session" } });
      data = await deviceApiRequest(user, currentDeviceCredential);
    } else if (data.sessionActive !== true) {
      if (data.sessionUnclaimed === true && allowSessionBootstrap) {
        await deviceApiRequest(user, currentDeviceCredential, { method: "POST", body: { action: "bootstrap-session" } });
        data = await deviceApiRequest(user, currentDeviceCredential);
      } else {
        const error = new Error(data.sessionInUse
          ? "This account is active on another registered device. Take over the session to use DrMCQ here."
          : "The previous session is not active. Choose Take over session to activate this browser.");
        error.code = data.sessionInUse ? "SESSION_REPLACED" : "SESSION_NOT_ACTIVE";
        error.status = 409;
        throw error;
      }
    }
    if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
    renderRegisteredDevices(data.devices);
    deviceAccessAuthorized = true;
    document.documentElement.dataset.drmcqDeviceAccess = "trusted";
    releaseDeviceGate();
    $("#deviceManagementPanel")?.classList.remove("hidden");
    setDeviceManagementMessage("");
    await updateAdminVisibility(user, data.admin === true);
    if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
    await saveDeviceAccessTabCache(user, { isAdmin: false, devices: data.devices });
    window.dispatchEvent(new Event("drmcq-device-access-ready"));
    window.dispatchEvent(new Event("drmcq-firestore-ready"));
    return true;
  } catch (error) {
    if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return false;
    showDeviceAccessFailure(error, run);
    return false;
  }
}

async function retryDeviceAccess() {
  clearDeviceAccessTabCache();
  if (!auth?.currentUser) {
    if (!dialog.open) dialog.showModal();
    msg("Sign in before verifying this device.", true);
    return;
  }
  const user = auth.currentUser;
  const run = ++deviceAccessRun;
  const takeover = $("#deviceGateRetryBtn").dataset.takeover === "true";
  try {
    await verifyCurrentDevice(user, run, { allowRegistration: true, takeover, allowSessionBootstrap: true });
  } catch (error) {
    showDeviceAccessFailure(error, run);
  }
}

async function periodicDeviceVerification() {
  if (document.hidden || !auth?.currentUser || !deviceAccessAuthorized || !currentDeviceCredential) return;
  const user = auth.currentUser;
  const run = deviceAccessRun;
  try {
    const last = Number(sessionStorage.getItem(DEVICE_SESSION_CHECK_TAB_KEY + ":" + user.uid) || 0);
    if (Number.isFinite(last) && Date.now() - last < 12000) return;
    sessionStorage.setItem(DEVICE_SESSION_CHECK_TAB_KEY + ":" + user.uid, String(Date.now()));
  } catch {}
  try {
    await deviceApiRequest(user, currentDeviceCredential, { action: "check-session" });
    if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return;
  } catch (error) {
    if (run !== deviceAccessRun || auth?.currentUser?.uid !== user.uid) return;
    if (error.code === "DEVICE_REVOKED" || error.code === "DEVICE_NOT_REGISTERED" || error.code === "SESSION_REPLACED" || error.code === "SESSION_NOT_ACTIVE") showDeviceAccessFailure(error, run);
    else setDeviceManagementMessage("Device verification is temporarily unavailable. DrMCQ will retry automatically.", true);
  }
}

$("#deviceGateRetryBtn")?.addEventListener("click", retryDeviceAccess);
$("#deviceGateSignOutBtn")?.addEventListener("click", async () => {
  try {
    const user = auth?.currentUser;
    if (user && currentDeviceCredential) {
      await deviceApiRequest(user, currentDeviceCredential, { method: "POST", body: { action: "release-session" } }).catch(() => {});
    }
    if (auth) await signOut(auth);
  } catch (error) {
    setDeviceGate("Sign-out failed", explain(error), { retry: true, signOut: true });
  }
});
$("#refreshDevicesBtn")?.addEventListener("click", () => refreshRegisteredDevices());
document.addEventListener("visibilitychange", () => { if (!document.hidden) periodicDeviceVerification(); });
window.addEventListener("focus", periodicDeviceVerification);
setInterval(periodicDeviceVerification, 60000);

function msg(text, error = false) {
  message.textContent = text || "";
  message.classList.toggle("error", Boolean(error));
}
function explain(error) {
  const code = error?.code || "";
  if (code === "auth/unauthorized-domain") {
    const host = location.hostname;
    return "Firebase has not authorized this website (" + host + "). In Firebase Console → Authentication → Settings → Authorized domains, add that exact hostname, save, and retry.";
  }
  const map = {
    "auth/web-storage-unsupported": "This browser is blocking the storage Firebase Auth needs. Allow site data for this DrMCQ preview and retry.",
    "auth/operation-not-allowed": "Email/password sign-in is disabled in Firebase. Enable Email/Password under Firebase Console → Authentication → Sign-in method.",
    "auth/invalid-api-key": "The Preview Firebase API key is invalid. Check FIREBASE_WEB_CONFIG_JSON and FIREBASE_API_KEY in the Cloudflare Preview environment.",
    "auth/api-key-not-valid": "The Preview Firebase API key is invalid or restricted. Check the Firebase Web config and API-key website restrictions.",
    "auth/network-request-failed": "Firebase could not reach its authentication service. Check the connection and Brave Shields/network filters, then retry.",
    "auth/internal-error": "Firebase returned an internal authentication error. Check the Preview Firebase project configuration and retry.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/weak-password": "Choose a stronger password with at least 8 characters.",
    "auth/email-already-in-use": "An account already exists with this email. Sign in instead, or reset the password.",
    "auth/user-not-found": "No account was found for that email. Check the address or create an account.",
    "auth/wrong-password": "That email/password combination was not accepted. Check your password or reset it.",
    "auth/invalid-credential": "That email/password combination was not accepted. Check your details or reset your password.",
    "auth/too-many-requests": "Firebase temporarily limited sign-in attempts. Wait before trying again.",
    "permission-denied": "Your account is signed in, but Firestore denied this request. Check the published Firestore rules and the signed-in UID."
  };
  return map[code] || error?.message || "Authentication failed. Please try again.";
}
function busy(button, isBusy, label) {
  if (!button) return;
  if (isBusy) {
    button.dataset.savedMarkup ||= button.innerHTML;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = label;
  } else {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    if (button.dataset.savedMarkup) {
      button.innerHTML = button.dataset.savedMarkup;
      delete button.dataset.savedMarkup;
    }
  }
}
function setAuthButtonLabel(text) {
  const label = $("#authOpenLabel");
  if (label) label.textContent = text;
  else $("#authOpenBtn").textContent = text;
}
function setAdminStatus(text, state = "checking") {
  const status = $("#accountAdminStatus");
  if (!status) return;
  status.textContent = text;
  status.dataset.state = state;
  // Show this status only to active administrators; regular learners do not
  // need an account-panel warning that they do not have admin privileges.
  status.hidden = state !== "active";
  status.classList.toggle("hidden", state !== "active");
}
function showAccountDetails(user) {
  const panel = $("#signedInActions");
  const signInPanel = $("#authSignInPanel");
  panel.classList.remove("hidden");
  signInPanel.classList.add("hidden");
  $("#accountDisplayName").textContent = user.displayName || "DrMCQ student";
  $("#accountContact").textContent = user.email || "Signed in with a linked account";
  const providers = (user.providerData || []).map(item => item.providerId)
    .filter((value, index, values) => values.indexOf(value) === index)
    .map(value => ({"google.com": "Google", password: "Email and password"}[value] || value));
  $("#accountProvider").textContent = providers.length ? providers.join(" · ") : "Firebase account";

}
function showUser(user) {
  window.dispatchEvent(new CustomEvent("drmcq-auth-session-changed", { detail: { signedIn: Boolean(user) } }));
  // Never carry a previous account's Premium marker into a new auth session.
  const premiumBadge = $("#studyPremiumBadge");
  premiumBadge?.classList.add("hidden");
  premiumBadge?.setAttribute("aria-hidden", "true");
  $("#accountPremiumCrown")?.classList.add("hidden");
  $(".account-avatar")?.classList.remove("is-premium-account");
  const greeting = $("#studyGreeting");
  const title = $("#studyGreetingTitle");
  const chip = $("#authUserChip");
  const open = $("#authOpenBtn");
  const closeButton = $("#authCloseBtn");

  if (!user) {
    greeting.classList.add("hidden");
    chip.classList.add("hidden");
    setAuthButtonLabel("Sign in");
    $("#signedInActions").classList.add("hidden");
    $("#authSignInPanel").classList.remove("hidden");
    $("#authDialogTitle").textContent = "Welcome to DrMCQ";
    $("#authDialogSubtitle").textContent = "Sign in to continue your study journey.";
    closeButton.hidden = false;
    // Keep the public study shell usable while signed out. Protected actions
    // can still open this dialog when authentication is required.
    setAuthMode("signin");
    msg("Sign in with your email address and password to begin.");
    setAdminStatus("Sign in to check whether this account has administrator access.", "checking");
    return;
  }

  const name = (user.displayName || user.email?.split("@")[0] || "Student").trim();
  title.textContent = `HEY ${name.toLocaleUpperCase()}`;
  greeting.classList.remove("hidden");
  chip.textContent = name;
  chip.title = name;
  chip.classList.remove("hidden");
  setAuthButtonLabel("Account");
  showAccountDetails(user);
  const verificationNotice = $("#emailVerificationNotice");
  verificationNotice?.classList.toggle("hidden", user.emailVerified === true || !user.email);
  $("#authDialogTitle").textContent = "Your account";
  $("#authDialogSubtitle").textContent = "Review your sign-in details and account access.";
  closeButton.hidden = false;
  if (dialog.open) dialog.close();
}

async function verifyAdminForWrite() {
  const user = auth?.currentUser;
  if (!user) throw new Error("Sign in with the administrator account before managing questions.");
  requireTrustedDevice();
  const status = await protectedApiRequest("/api/question-banks?action=admin-status");
  if (status.isAdmin !== true) {
    throw new Error("This signed-in account is not an active DrMCQ administrator. Check the admins/" + user.uid + " record in Firestore.");
  }
  return user;
}
async function assertActiveAdmin() {
  return verifyAdminForWrite();
}
async function listQuestionBanksForAdmin() {
  await assertActiveAdmin();
  const data = await protectedApiRequest("/api/question-banks?action=admin-list");
  return Array.isArray(data.banks) ? data.banks : [];
}
async function setQuestionBankPublished(bankId, published) {
  await assertActiveAdmin();
  if (!bankId) throw new Error("Question bank ID is required.");
  return protectedApiRequest("/api/question-banks", {
    method: "POST", body: { action: "set-published", bankId, published: Boolean(published) }
  });
}
async function deleteQuestionBank(bankId) {
  await assertActiveAdmin();
  if (!bankId) throw new Error("Question bank ID is required.");
  return protectedApiRequest("/api/question-banks", { method: "POST", body: { action: "delete", bankId } });
}
async function listPublishedBanks() {
  requireTrustedDevice();
  const data = await protectedApiRequest("/api/question-banks?action=published");
  return Array.isArray(data.banks) ? data.banks : [];
}
async function loadBankQuestions(bankId) {
  requireTrustedDevice();
  if (!bankId) throw new Error("Question bank connection is not ready.");
  const data = await protectedApiRequest("/api/question-banks?action=questions&bankId=" + encodeURIComponent(bankId));
  return Array.isArray(data.questions) ? data.questions : [];
}
async function loadFreeSampleQuestions({ force = false } = {}) {
  requireTrustedDevice();
  if (!force && freeSampleCache && freeSampleCacheExpiresAt > Date.now()) return freeSampleCache;
  if (freeSampleInFlight) return freeSampleInFlight;
  const request = protectedApiRequest("/api/question-banks?action=free-sample").then(data => {
    const result = {
      ...data,
      questions: Array.isArray(data.questions) ? data.questions.slice(0, 10) : []
    };
    freeSampleCache = result;
    freeSampleCacheExpiresAt = Date.now() + 60000;
    return result;
  }).finally(() => {
    if (freeSampleInFlight === request) freeSampleInFlight = null;
  });
  freeSampleInFlight = request;
  return request;
}
async function checkAiLibrary() {
  requireTrustedDevice();
  return protectedApiRequest("/api/ai-library?action=health");
}
async function listAiExplanations({
  status="reported",query="",limit=30,offset=0,program="",year="",subject="",topic=""
}={}) {
  requireTrustedDevice();
  const isTopic = Boolean(program && year && subject && topic);
  const params = new URLSearchParams({
    action: isTopic ? "list" : "folders",
    status: String(status),
    q: String(query).slice(0,120)
  });
  if (isTopic) {
    params.set("program",String(program));
    params.set("year",String(year));
    params.set("subject",String(subject));
    params.set("topic",String(topic));
    params.set("limit",String(Math.max(1,Math.min(30,Number(limit)||30))));
    params.set("offset",String(Math.max(0,Number(offset)||0)));
  }
  return protectedApiRequest("/api/ai-library?" + params.toString());
}
async function reviewAiExplanation(explanationId, status) {
  requireTrustedDevice();
  return protectedApiRequest("/api/ai-library", {
    method: "POST",
    body: { explanationId: String(explanationId), status: String(status) }
  });
}
async function editAiExplanation(explanationId, text) {
  requireTrustedDevice();
  return protectedApiRequest("/api/ai-library", {
    method: "POST",
    body: { action: "edit", explanationId: String(explanationId), text: String(text) }
  });
}
async function loadBankQuestionById(bankId, questionId) {
  requireTrustedDevice();
  if (!bankId || !questionId) throw new Error("Saved question reference is incomplete.");
  const data = await protectedApiRequest("/api/question-banks?action=question&bankId=" + encodeURIComponent(bankId) + "&questionId=" + encodeURIComponent(questionId));
  if (!data.question) throw new Error("A question from this old exam is no longer available in its original bank.");
  return data.question;
}
async function saveExamResult(result) {
  requireTrustedDevice();
  if (!auth?.currentUser) throw new Error("Sign in to save exam progress.");
  if (!result || !Number.isInteger(result.totalQuestions) || result.totalQuestions < 1) throw new Error("Exam result data is invalid.");
  const answers = Array.isArray(result.answers) ? result.answers.slice(0, 100).map(item => ({
    bankId: typeof item.bankId === "string" ? item.bankId.slice(0, 160) : "",
    questionId: typeof item.questionId === "string" ? item.questionId.slice(0, 160) : "",
    selectedOption: Number.isInteger(item.selectedOption) ? item.selectedOption : null,
    correct: typeof item.correct === "boolean" ? item.correct : null
  })) : [];
  const record = {
    program: String(result.program || "").slice(0, 20),
    year: Number(result.year) || 0,
    subject: String(result.subject || "").slice(0, 120),
    totalQuestions: result.totalQuestions,
    answeredCount: Number(result.answeredCount) || 0,
    correctCount: Number(result.correctCount) || 0,
    incorrectCount: Number(result.incorrectCount) || 0,
    unansweredCount: Number(result.unansweredCount) || 0,
    percent: Number(result.percent) || 0,
    endReason: String(result.endReason || "submitted").slice(0, 30),
    durationSeconds: Math.max(0, Number(result.durationSeconds) || 0),
    reviewAvailable: result.reviewAvailable === true && answers.length === result.totalQuestions,
    answers
  };
  return protectedApiRequest("/api/progress", { method: "POST", body: { action: "save", result: record } });
}
async function listMyExamResults() {
  requireTrustedDevice();
  if (!auth?.currentUser) throw new Error("Sign in to see study progress.");
  const data = await protectedApiRequest("/api/progress");
  return Array.isArray(data.results) ? data.results : [];
}
async function deleteMyExamResult(resultId) {
  requireTrustedDevice();
  if (!auth?.currentUser) throw new Error("Sign in to manage study progress.");
  await protectedApiRequest("/api/progress?resultId=" + encodeURIComponent(resultId), { method: "DELETE" });
  return true;
}
async function publishQuestionBank({ program, year, subject, topic, filename, questions }) {
  await verifyAdminForWrite();
  if (!Array.isArray(questions) || questions.length < 1) throw new Error("The JSON file contains no questions to publish.");
  // Plan and validate payloads before creating a draft, so a single oversized
  // question cannot leave an empty unpublished bank behind.
  const plannedBatches = buildQuestionUploadBatches({
    bankId: "x".repeat(32),
    questions,
    topic
  });
  const created = await protectedApiRequest("/api/question-banks", {
    method: "POST",
    body: {
      action: "create-bank", program: String(program), year: Number(year),
      subject: String(subject), topic: String(topic), filename: String(filename || "question-bank.json"),
      questionCount: questions.length
    }
  });
  try {
    const batches = plannedBatches.map(batch => ({ ...batch, bankId: created.id }));
    for (const batch of batches) {
      await protectedApiRequest("/api/question-banks", {
        method: "POST",
        body: batch
      });
    }
    await protectedApiRequest("/api/question-banks", { method: "POST", body: { action: "publish", bankId: created.id } });
  } catch (error) {
    // Leave the draft unpublished. The admin can retry or delete the draft safely.
    throw new Error((error?.message || "Question import failed.") + " The draft remains unpublished; delete it or retry after fixing the issue.");
  }
  return {
    id: created.id, program: String(program), year: Number(year), subject: String(subject),
    topic: String(topic), filename: String(filename || "question-bank.json"),
    questionCount: questions.length, published: true, createdAt: null, updatedAt: null
  };
}

async function updateAdminVisibility(user, verifiedAdmin = undefined) {
  const button = $("#adminBtn");
  const applyAdminRole = (allowed, resolved = true) => {
    document.documentElement.dataset.drmcqAdmin = allowed ? "true" : "false";
    button.classList.toggle("hidden", !allowed);
    button.setAttribute("aria-hidden", allowed ? "false" : "true");
    button.title = allowed ? "Upload question bank (admin)" : "Admin access is not enabled for this account";
    if (allowed) setAdminStatus("Administrator access is active for this account.", "active");
    else setAdminStatus("No active admin record matches this signed-in UID. Check role=admin and active=true for admins/" + user.uid + ".", "inactive");
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", {
      detail: { isAdmin: allowed, resolved }
    }));
  };

  button.classList.add("hidden");
  button.setAttribute("aria-hidden", "true");
  document.documentElement.dataset.drmcqAdmin = "false";
  if (!user || !deviceAccessAuthorized) {
    setAdminStatus("Verify a registered device to check administrator access.", "checking");
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false, resolved: false } }));
    return;
  }

  // The value comes from /api/devices, which already verifies the Firebase
  // identity and admin role. Avoid a second protected API round-trip.
  if (typeof verifiedAdmin === "boolean") {
    applyAdminRole(verifiedAdmin, true);
    return;
  }

  setAdminStatus("Checking administrator access for this account…", "checking");
  try {
    const status = await protectedApiRequest("/api/question-banks?action=admin-status");
    applyAdminRole(status.isAdmin === true, true);
  } catch (error) {
    document.documentElement.dataset.drmcqAdmin = "false";
    button.classList.add("hidden");
    button.setAttribute("aria-hidden", "true");
    setAdminStatus(error?.message || "Could not verify administrator access. Check the server configuration.", "inactive");
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false, resolved: false } }));
  }
}

$("#authOpenBtn").addEventListener("click", () => {
  if (!dialog.open) dialog.showModal();
  if (auth?.currentUser) {
    showAccountDetails(auth.currentUser);
    msg("");
    updateAdminVisibility(auth.currentUser);
    if (deviceAccessAuthorized) refreshRegisteredDevices({ quiet: true });
  } else {
    $("#authSignInPanel").classList.remove("hidden");
    $("#signedInActions").classList.add("hidden");
    msg("");
  }
});
// The account dialog is dismissible even when signed out. Protected actions
// remain gated by Firebase authentication and device verification.
$("#authCloseBtn").addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", () => {
  // Allow Escape to dismiss the dialog without signing the user out.
});
dialog.addEventListener("click", event => {
  if (event.target === dialog) dialog.close();
});

function setAuthMode(mode) {
  authMode = mode === "signup" ? "signup" : "signin";
  $("#emailAuthBtn").textContent = authMode === "signup" ? "Create account" : "Sign in with email";
  $("#authModeToggleBtn").textContent = authMode === "signup" ? "Already have an account? Sign in" : "Create an account";
  $("#forgotPasswordBtn").classList.toggle("hidden", authMode === "signup");
  $("#authPassword").autocomplete = authMode === "signup" ? "new-password" : "current-password";
  $("#authPassword").minLength = authMode === "signup" ? 12 : 8;
  $("#authPassword").placeholder = authMode === "signup" ? "At least 12 characters" : "At least 8 characters";
  $("#authDialogTitle").textContent = authMode === "signup" ? "Create your DrMCQ account" : (auth?.currentUser ? "Your account" : "Welcome to DrMCQ");
  $("#authDialogSubtitle").textContent = authMode === "signup" ? "Create an account to save your study progress." : "Sign in to continue your study journey.";
}
$("#authModeToggleBtn").addEventListener("click", () => { setAuthMode(authMode === "signup" ? "signin" : "signup"); msg(""); });
$("#googleAuthBtn").addEventListener("click", async event => {
  const button = event.currentTarget;
  busy(button, true, "Connecting to Google…");
  msg("");
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Try again after the page loads.");
    sessionTakeoverRequested = true;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    await signInWithPopup(auth, provider);
    dialog.close();
  } catch (error) {
    if (error?.code === "auth/popup-closed-by-user" || error?.code === "auth/cancelled-popup-request") {
      msg("Google sign-in was cancelled. You can try again.");
    } else if (error?.code === "auth/unauthorized-domain") {
      msg("This website domain is not authorized for Google sign-in. Contact the administrator.", true);
    } else if (error?.code === "auth/operation-not-allowed") {
      msg("Google sign-in is not enabled for this Firebase project yet.", true);
    } else {
      msg(explain(error), true);
    }
  } finally {
    if (!auth?.currentUser) sessionTakeoverRequested = false;
    busy(button, false);
  }
});
$("#emailAuthBtn").addEventListener("click", async event => {
  const button = event.currentTarget, email = $("#authEmail").value.trim(), password = $("#authPassword").value;
  if (!email) { $("#authEmail").focus(); return msg("Enter your email address first.", true); }
  const minimumPasswordLength = authMode === "signup" ? 12 : 8;
  if (!password || password.length < minimumPasswordLength) {
    $("#authPassword").focus();
    return msg("Enter a password with at least " + minimumPasswordLength + " characters.", true);
  }
  busy(button, true, authMode === "signup" ? "Creating account…" : "Signing in…");
  msg("");
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Check firebase-config.js.");
    if (authMode === "signup") {
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      await sendEmailVerification(credential.user);
      $("#authPassword").value = "";
      msg("Your account was created. Verify your email using the link we sent, then refresh DrMCQ to finish account verification.");
    } else {
      sessionTakeoverRequested = true;
      await signInWithEmailAndPassword(auth, email, password);
      $("#authPassword").value = "";
      dialog.close();
    }
  } catch (error) {
    msg(explain(error), true);
  } finally {
    if (!auth?.currentUser) sessionTakeoverRequested = false;
    busy(button, false);
  }
});
$("#resendVerificationBtn")?.addEventListener("click", async event => {
  const button = event.currentTarget;
  const user = auth?.currentUser;
  if (!user || user.emailVerified || !user.email) return msg("This account does not need email verification.");
  busy(button, true, "Sending…");
  try {
    await sendEmailVerification(user);
    msg("Verification email sent. Check your inbox and spam folder.");
  } catch (error) {
    msg(explain(error), true);
  } finally {
    busy(button, false);
  }
});
$("#refreshVerificationBtn")?.addEventListener("click", async event => {
  const button = event.currentTarget;
  const user = auth?.currentUser;
  if (!user) return msg("Sign in again to refresh verification status.", true);
  busy(button, true, "Checking…");
  try {
    await user.reload();
    if (!auth.currentUser?.emailVerified) {
      msg("The email is not verified yet. Open the verification link, then try again.", true);
      return;
    }
    window.location.reload();
  } catch (error) {
    msg(explain(error), true);
  } finally {
    busy(button, false);
  }
});
$("#forgotPasswordBtn").addEventListener("click", async () => {
  const email = $("#authEmail").value.trim();
  if (!email) { $("#authEmail").focus(); return msg("Enter your email address, then choose Forgot password.", true); }
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Check firebase-config.js.");
    await sendPasswordResetEmail(auth, email);
    msg("If an account uses that address, a password-reset email has been sent. Check your inbox and spam folder.");
  } catch (error) { msg(explain(error), true); }
});
$("#signOutBtn").addEventListener("click", async () => {
  try {
    setDeviceGate("Signing out", "DrMCQ is ending this sign-in. Your registered-device slot will remain reserved.", { checking: true });
    const user = auth?.currentUser;
    if (user && currentDeviceCredential) {
      await deviceApiRequest(user, currentDeviceCredential, { method: "POST", body: { action: "release-session" } }).catch(error => {
        console.warn("DrMCQ could not release the active session during sign-out:", error);
      });
    }
    await signOut(auth);
    $("#authPassword").value = "";
    setAuthMode("signin");
    msg("You have signed out.");
  } catch (error) {
    msg(explain(error), true);
  }
});



async function initializeDrMCQAuth() {
  try {
    const response = await fetchWithRetry("/api/firebase-config", { cache: "no-store", credentials: "same-origin" });
    const firebaseConfig = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(firebaseConfig.message || "Firebase is not configured for this environment. Ask the administrator to configure the Pages environment variables.");
    }
    if (!firebaseConfig.apiKey || !firebaseConfig.authDomain || !firebaseConfig.projectId ||
        !firebaseConfig.messagingSenderId || !firebaseConfig.appId) {
      throw new Error("Firebase Web configuration is incomplete for this environment.");
    }
    const app = initializeApp(firebaseConfig);
    if (firebaseConfig.appCheckSiteKey) {
      appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(firebaseConfig.appCheckSiteKey),
        isTokenAutoRefreshEnabled: true
      });
    }
    auth = getAuth(app);
    // Persist the Firebase session across page loads before resolving any OAuth redirect.
    await setPersistence(auth, browserLocalPersistence);
    window.drmcqFirestore = { listPublishedBanks, listQuestionBanksForAdmin, loadBankQuestions, loadFreeSampleQuestions, checkAiLibrary, listAiExplanations, reviewAiExplanation, editAiExplanation, loadBankQuestionById, publishQuestionBank, setQuestionBankPublished, deleteQuestionBank };
    async function saveBookmark(bookmark) { return protectedApiRequest("/api/bookmarks", { method: "POST", body: { action: "save", bookmark } }); }
async function listMyBookmarks() { const data = await protectedApiRequest("/api/bookmarks"); return Array.isArray(data.bookmarks) ? data.bookmarks : []; }
async function deleteMyBookmark(bookmarkId) { await protectedApiRequest("/api/bookmarks?bookmarkId=" + encodeURIComponent(bookmarkId), { method: "DELETE" }); return true; }
async function clearMyBookmarkPlaylist(program, year, subject) {
  const params = new URLSearchParams({
    clearPlaylist: "true",
    program: String(program || ""),
    year: String(year || ""),
    subject: String(subject || "")
  });
  return protectedApiRequest("/api/bookmarks?" + params.toString(), { method: "DELETE" });
}
window.drmcqProgress = { saveExamResult, listMyExamResults, deleteMyExamResult, saveBookmark, listMyBookmarks, deleteMyBookmark, clearMyBookmarkPlaylist };
    window.drmcqAuth = {
      getCurrentUser: () => auth?.currentUser || null,
      isDeviceAuthorized: () => deviceAccessAuthorized,
      getIdToken: async () => {
        if (!auth?.currentUser) throw new Error("Sign in first.");
        requireTrustedDevice();
        return auth.currentUser.getIdToken();
      },
      getDeviceCredential: () => {
        requireTrustedDevice();
        if (currentDeviceCredential) return currentDeviceCredential;
        // Administrators are not tied to a registered device. Return an empty
        // credential so callers omit the header instead of failing hard.
        if (currentUserIsAdmin) return "";
        throw new Error("This browser has not been registered.");
      },
      getAppCheckToken: getRequiredAppCheckToken
    };
    onAuthStateChanged(auth, async user => {
      const run = ++deviceAccessRun;
      showUser(user);
      if (!user) {
        sessionTakeoverRequested = false;
        clearDeviceAccessTabCache();
        deviceAccessAuthorized = false;
        currentDeviceCredential = null;
        registeredDeviceRecords = [];
        document.documentElement.dataset.drmcqDeviceAccess = "blocked";
        $("#deviceManagementPanel")?.classList.add("hidden");
        $("#adminBtn")?.classList.add("hidden");
        $("#adminBtn")?.setAttribute("aria-hidden", "true");
        document.documentElement.dataset.drmcqAdmin = "false";
        setAdminStatus("Sign in to check administrator access.", "checking");
        setDeviceGate("Sign in to continue", "Sign in with your account to verify whether this browser is one of its two registered devices.");
        return;
      }
      const takeover = sessionTakeoverRequested;
      sessionTakeoverRequested = false;
      if (!takeover && await restoreDeviceAccessFromTabCache(user, run)) return;
      await verifyCurrentDevice(user, run, {
        allowRegistration: takeover,
        takeover,
        allowSessionBootstrap: takeover
      });
    }, error => {
      deviceAccessAuthorized = false;
      currentDeviceCredential = null;
      document.documentElement.dataset.drmcqDeviceAccess = "blocked";
      $("#adminBtn")?.classList.add("hidden");
      setAdminStatus("Could not load the account session. Refresh and try again.", "inactive");
      setDeviceGate("We couldn't load your account", explain(error), { retry: true, signOut: true });
    });
  } catch (error) {
    $("#authOpenBtn").title = "Firebase setup required";
    $("#authOpenBtn").addEventListener("click", () => msg(explain(error), true));
    // Firebase unavailability must not block the public curriculum browser.
    // Account features remain locked because authentication/device access never initialize.
    setDeviceGate("Sign in to continue", "Account sign-in is unavailable in this environment. Public study browsing remains available.");
  }
}

initializeDrMCQAuth();
