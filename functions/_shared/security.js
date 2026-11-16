const DEVICE_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;
let cachedServiceToken = null;
let cachedServiceTokenExpiresAt = 0;
let serviceTokenPromise = null;

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function base64UrlBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlText(value) {
  return base64UrlBytes(new TextEncoder().encode(value));
}

export async function verifyFirebaseUser(idToken, apiKey) {
  if (!idToken || !apiKey) return null;
  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    }
  );
  if (!response.ok) return null;
  const result = await response.json();
  const user = result?.users?.[0];
  return user?.localId ? { uid: user.localId, email: user.email || null, emailVerified: user.emailVerified === true } : null;
}

export async function verifyRegisteredDevice(env, uid, credential, isAdmin = false) {
  if (isAdmin) return { ok: true, adminBypass: true };
  if (!env.DRMCQ_DEVICE_REGISTRY) {
    return { ok: false, status: 503, error: "Device security is not configured for this environment." };
  }
  if (typeof credential !== "string" || !DEVICE_CREDENTIAL_PATTERN.test(credential)) {
    return { ok: false, status: 401, error: "A registered device credential is required." };
  }
  const id = env.DRMCQ_DEVICE_REGISTRY.idFromName("user:" + uid);
  const stub = env.DRMCQ_DEVICE_REGISTRY.get(id);
  try {
    const response = await stub.fetch("https://device-registry.internal/operate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid, action: "check-session", credential })
    });
    if (response.ok) return { ok: true };
    const result = await response.json().catch(() => ({}));
    return {
      ok: false,
      status: response.status === 403 || response.status === 409 ? response.status : 503,
      error: result.message || "This browser is not a registered device."
    };
  } catch {
    return { ok: false, status: 503, error: "Device verification is temporarily unavailable." };
  }
}

let appCheckKeys = null;
let appCheckKeysExpiresAt = 0;
let appCheckKeysPromise = null;

function decodeBase64Url(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
function decodeBase64UrlJson(value) {
  const bytes = decodeBase64Url(value);
  return JSON.parse(new TextDecoder().decode(bytes));
}
async function getAppCheckKeys() {
  if (appCheckKeys && Date.now() < appCheckKeysExpiresAt) return appCheckKeys;
  if (!appCheckKeysPromise) {
    appCheckKeysPromise = (async () => {
      const response = await fetch("https://firebaseappcheck.googleapis.com/v1/jwks");
      if (!response.ok) throw new Error("App Check signing keys could not be loaded.");
      const data = await response.json();
      if (!Array.isArray(data.keys) || data.keys.length === 0) throw new Error("App Check signing keys are unavailable.");
      appCheckKeys = data.keys;
      const cacheControl = response.headers.get("Cache-Control") || "";
      const maxAge = Number(cacheControl.match(/max-age=(\d+)/i)?.[1]) || 21600;
      appCheckKeysExpiresAt = Date.now() + Math.max(300, Math.min(maxAge, 21600)) * 1000;
      return appCheckKeys;
    })().finally(() => { appCheckKeysPromise = null; });
  }
  return appCheckKeysPromise;
}

export function isAppCheckRequired(env) {
  const mode = String(env?.FIREBASE_APPCHECK_REQUIRED || "").trim().toLowerCase();
  const siteKeyConfigured = Boolean(String(env?.FIREBASE_APPCHECK_SITE_KEY || "").trim());
  const deployed = Boolean(String(env?.CF_PAGES_BRANCH || "").trim());
  return deployed || mode === "true" || (siteKeyConfigured && mode !== "false");
}

export function isEmailVerificationRequired(env) {
  const deployed = Boolean(String(env?.CF_PAGES_BRANCH || "").trim());
  const allowUnverifiedLocal = !deployed &&
    String(env?.DRMCQ_REQUIRE_VERIFIED_EMAIL || "").trim().toLowerCase() === "false";
  return !allowUnverifiedLocal;
}

export async function verifyAppCheckToken(env, token) {
  const required = isAppCheckRequired(env);
  if (!required) return { ok: true, required: false };
  if (typeof token !== "string" || token.length < 100 || token.length > 8192) return { ok: false, error: "APP_CHECK_REQUIRED" };
  const projectNumber = String(env.FIREBASE_PROJECT_NUMBER || "").trim();
  if (!/^\d{6,20}$/.test(projectNumber)) return { ok: false, error: "APP_CHECK_NOT_CONFIGURED" };
  let header, claims, signingInput, signature;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return { ok: false, error: "INVALID_APP_CHECK_TOKEN" };
    header = decodeBase64UrlJson(parts[0]);
    claims = decodeBase64UrlJson(parts[1]);
    signingInput = new TextEncoder().encode(parts[0] + "." + parts[1]);
    signature = decodeBase64Url(parts[2]);
  } catch {
    return { ok: false, error: "INVALID_APP_CHECK_TOKEN" };
  }
  if (header?.alg !== "RS256" || header?.typ !== "JWT" || typeof header?.kid !== "string") return { ok: false, error: "INVALID_APP_CHECK_TOKEN" };
  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
  if (claims?.iss !== "https://firebaseappcheck.googleapis.com/" + projectNumber ||
      !audiences.includes("projects/" + projectNumber) ||
      !Number.isFinite(Number(claims?.exp)) || Number(claims.exp) <= now ||
      !Number.isFinite(Number(claims?.iat)) || Number(claims.iat) > now + 60 ||
      typeof claims?.sub !== "string" || !claims.sub) return { ok: false, error: "INVALID_APP_CHECK_CLAIMS" };
  let expectedAppId = String(env.FIREBASE_APP_ID || "").trim();
  if (!expectedAppId && env.FIREBASE_WEB_CONFIG_JSON) {
    try { expectedAppId = String(JSON.parse(env.FIREBASE_WEB_CONFIG_JSON)?.appId || "").trim(); } catch {}
  }
  if (!expectedAppId) return { ok: false, error: "APP_CHECK_NOT_CONFIGURED" };
  if (claims.sub !== expectedAppId) return { ok: false, error: "APP_CHECK_APP_MISMATCH" };
  try {
    let jwk = (await getAppCheckKeys()).find(key => key?.kid === header.kid && key?.kty === "RSA");
    if (!jwk) {
      appCheckKeysExpiresAt = 0;
      jwk = (await getAppCheckKeys()).find(key => key?.kid === header.kid && key?.kty === "RSA");
    }
    if (!jwk) return { ok: false, error: "UNKNOWN_APP_CHECK_KEY" };
    const publicKey = await crypto.subtle.importKey("jwk", jwk, {
      name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
    }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature, signingInput);
    return valid ? { ok: true, appId: claims.sub } : { ok: false, error: "INVALID_APP_CHECK_SIGNATURE" };
  } catch {
    return { ok: false, error: "APP_CHECK_VERIFICATION_UNAVAILABLE" };
  }
}

let lastRateLimitPruneAt = 0;
export async function enforceUserRateLimit(env, key, limit, windowSeconds) {
  if (!env.DB || typeof env.DB.prepare !== "function") {
    return { allowed: false, status: 503, error: "RATE_LIMIT_DATABASE_UNAVAILABLE" };
  }
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS api_rate_limits (
        bucket_key TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bucket_key, window_start)
      )
    `).run();
    const seconds = Math.max(1, Math.floor(Number(windowSeconds) || 60));
    const now = Math.floor(Date.now() / 1000);
    const windowStart = Math.floor(now / seconds) * seconds;
    const keyDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(key)));
    const bucketKey = Array.from(new Uint8Array(keyDigest), byte => byte.toString(16).padStart(2, "0")).join("");
    const row = await env.DB.prepare(`
      INSERT INTO api_rate_limits (bucket_key, window_start, request_count)
      VALUES (?, ?, 1)
      ON CONFLICT (bucket_key, window_start) DO UPDATE SET
        request_count = api_rate_limits.request_count + 1
      WHERE api_rate_limits.request_count < ?
      RETURNING request_count
    `).bind(bucketKey, windowStart, Math.max(1, Math.floor(Number(limit) || 1))).first();
    if (now - lastRateLimitPruneAt > 3600) {
      lastRateLimitPruneAt = now;
      await env.DB.prepare("DELETE FROM api_rate_limits WHERE window_start < ?").bind(now - 86400).run();
    }
    return row
      ? { allowed: true, remaining: Math.max(0, Number(limit) - Number(row.request_count)) }
      : { allowed: false, status: 429, error: "RATE_LIMITED", retryAfter: Math.max(1, seconds - (now - windowStart)) };
  } catch (error) {
    console.error("DrMCQ rate-limit service failed:", error);
    return { allowed: false, status: 503, error: "RATE_LIMIT_SERVICE_UNAVAILABLE" };
  }
}

export async function isDrMCQAdmin(env, user) {
  if (!user?.uid || user.emailVerified !== true || !user.email) return false;
  const allowedEmails = String(env?.DRMCQ_ADMIN_EMAILS || "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
  if (allowedEmails.includes(user.email.toLowerCase())) return true;
  try {
    const doc = await firestoreFetch(env, "admins/" + encodeURIComponent(user.uid));
    const fields = doc?.fields || {};
    return fields.role?.stringValue === "admin" && fields.active?.booleanValue === true;
  } catch (error) {
    if (error?.status === 404) return false;
    throw error;
  }
}

export async function authorizeRegisteredRequest(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== url.origin) {
        return { response: json({ error: "REQUEST_ORIGIN_NOT_ALLOWED" }, 403) };
      }
    } catch {
      return { response: json({ error: "REQUEST_ORIGIN_NOT_ALLOWED" }, 403) };
    }
  }

  const appCheck = await verifyAppCheckToken(env, request.headers.get("X-Firebase-AppCheck") || "");
  if (!appCheck.ok) {
    const status = appCheck.error === "APP_CHECK_VERIFICATION_UNAVAILABLE" ? 503 : 401;
    return { response: json({ error: appCheck.error || "APP_CHECK_REQUIRED" }, status) };
  }
  const clientIp = String(request.headers.get("CF-Connecting-IP") || "").trim();
  if (clientIp) {
    const ipRate = await enforceUserRateLimit(env, "protected-api-ip:" + clientIp, 900, 60);
    if (!ipRate.allowed) {
      const status = ipRate.status === 503 ? 503 : 429;
      return { response: json({ error: ipRate.error || "RATE_LIMITED", message: "Too many requests from this network. Please wait and retry." }, status) };
    }
  }
  const auth = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+([A-Za-z0-9._~-]+)$/i.exec(auth);
  if (!match) return { response: json({ error: "AUTH_REQUIRED", message: "Sign in to continue." }, 401) };
  const firebaseServerApiKey = env.FIREBASE_SERVER_API_KEY || env.FIREBASE_API_KEY;
  if (!firebaseServerApiKey) {
    return { response: json({ error: "SERVER_CONFIGURATION_ERROR", message: "Firebase sign-in verification is not configured." }, 503) };
  }

  let user;
  try {
    user = await verifyFirebaseUser(match[1], firebaseServerApiKey);
  } catch {
    return { response: json({ error: "AUTH_VERIFICATION_UNAVAILABLE", message: "Could not verify your sign-in. Please retry." }, 503) };
  }
  if (!user) return { response: json({ error: "INVALID_AUTH_TOKEN", message: "Your sign-in has expired. Sign in again." }, 401) };
  if (isEmailVerificationRequired(env) && (!user.email || user.emailVerified !== true)) {
    return { response: json({ error: "EMAIL_VERIFICATION_REQUIRED", message: "Verify your email address before using protected DrMCQ features." }, 403) };
  }

  let isAdmin = false;
  try { isAdmin = await isDrMCQAdmin(env, user); }
  catch { return { response: json({ error: "ADMIN_STATUS_UNAVAILABLE", message: "Administrator access could not be verified. Please retry." }, 503) }; }
  const credential = request.headers.get("X-DrMCQ-Device-Credential") || "";
  const device = await verifyRegisteredDevice(env, user.uid, credential, isAdmin);
  if (!device.ok) return { response: json({ error: "DEVICE_ACCESS_DENIED", message: device.error }, device.status) };
  const globalLimit = Math.max(60, Math.min(2000, Number(env.DRMCQ_GLOBAL_API_LIMIT_PER_MINUTE) || 300));
  const rate = await enforceUserRateLimit(env, "global-api:" + user.uid, globalLimit, 60);
  if (!rate.allowed) return { response: json({ error: rate.error || "RATE_LIMITED", message: "Too many requests. Please wait and retry." }, rate.status || 429) };
  return { user: { ...user, isAdmin }, idToken: match[1], credential };
}

function firestoreBase64(value) {
  return btoa(value).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

const PRODUCTION_FIREBASE_PROJECT_ID = "drmcq-fe509";

export function requireFirebaseProjectId(env) {
  const projectId = String(env?.FIREBASE_PROJECT_ID || "").trim();
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
    throw new Error("FIREBASE_PROJECT_ID must identify the Firebase project configured for this environment.");
  }
  const branch = String(env?.CF_PAGES_BRANCH || "").trim();
  if (branch && branch !== "main" && projectId === PRODUCTION_FIREBASE_PROJECT_ID) {
    throw new Error("Preview deployments must use an isolated Firebase project, not the production project.");
  }
  return projectId;
}

export function firestoreDocumentsUrl(env, path = "") {
  const projectId = requireFirebaseProjectId(env);
  const suffix = path ? (path.startsWith(":") ? path : "/" + path.replace(/^\//, "")) : "";
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents${suffix}`;
}

async function createServiceToken(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    throw new Error("Firestore server access is not configured. Add FIREBASE_SERVICE_ACCOUNT_JSON to this Cloudflare environment.");
  }
  let serviceAccount;
  try {
    serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON must contain valid service-account JSON.");
  }
  if (!serviceAccount.client_email || !serviceAccount.private_key || !serviceAccount.project_id) {
    throw new Error("The Firestore service-account JSON must include project_id, client_email and private_key.");
  }
  const configuredProjectId = requireFirebaseProjectId(env);
  if (serviceAccount.project_id !== configuredProjectId) {
    throw new Error("The Firestore service account must belong to the Firebase project configured for this environment.");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlText(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + "." + claims;

  const pem = String(serviceAccount.private_key).replace(/\\n/g, "\n");
  const encodedKey = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  let keyBytes;
  try {
    const binary = atob(encodedKey);
    keyBytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    throw new Error("The private_key in FIREBASE_SERVICE_ACCOUNT_JSON is malformed.");
  }
  const key = await crypto.subtle.importKey(
    "pkcs8", keyBytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)
  ));
  const assertion = unsigned + "." + base64UrlBytes(signature);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.access_token !== "string") {
    throw new Error("Google did not issue a Firestore access token. Check the service account and its Firestore permissions.");
  }
  cachedServiceToken = result.access_token;
  cachedServiceTokenExpiresAt = Date.now() + Math.max(60, Number(result.expires_in) || 3600) * 1000 - 120000;
  return cachedServiceToken;
}

export async function getFirestoreAccessToken(env) {
  if (cachedServiceToken && Date.now() < cachedServiceTokenExpiresAt) return cachedServiceToken;
  if (!serviceTokenPromise) {
    serviceTokenPromise = createServiceToken(env).finally(() => { serviceTokenPromise = null; });
  }
  return serviceTokenPromise;
}

export async function firestoreFetch(env, path, { method = "GET", body, headers = {} } = {}) {
  const token = await getFirestoreAccessToken(env);
  const requestHeaders = { "Authorization": "Bearer " + token, ...headers };
  const init = { method, headers: requestHeaders, cache: "no-store" };
  if (body !== undefined) {
    requestHeaders["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await fetch(firestoreDocumentsUrl(env, path), init);
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch {}
  if (!response.ok) {
    const error = new Error("Firestore request failed.");
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}
