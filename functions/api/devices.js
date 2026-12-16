import { enforceUserRateLimit, isEmailVerificationRequired, isDrMCQAdmin } from "../_shared/security.js";

const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;
const MAX_BODY_BYTES = 2048;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function getBearerToken(request) {
  const header = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

async function getFirebaseUser(idToken, apiKey) {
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

function getDeviceCredential(request) {
  const credential = request.headers.get("X-DrMCQ-Device-Credential") || "";
  return CREDENTIAL_PATTERN.test(credential) ? credential : null;
}

async function validateUser(request, env, { skipAdminLookup = false } = {}) {
  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(request.url).origin) {
        return { response: json({ error: "REQUEST_ORIGIN_NOT_ALLOWED" }, 403) };
      }
    } catch {
      return { response: json({ error: "REQUEST_ORIGIN_NOT_ALLOWED" }, 403) };
    }
  }
  const clientIp = String(request.headers.get("CF-Connecting-IP") || "").trim();
  if (clientIp) {
    const ipRate = await enforceUserRateLimit(env, "device-api-ip:" + clientIp, 120, 60);
    if (!ipRate.allowed) {
      const status = ipRate.status === 503 ? 503 : 429;
      return { response: json({ error: ipRate.error || "RATE_LIMITED", message: "Too many device requests from this network. Please wait and retry." }, status) };
    }
  }
  const token = getBearerToken(request);
  if (!token) {
    return { response: json({ error: "AUTH_REQUIRED", message: "Sign in with Google to continue." }, 401) };
  }
  const firebaseServerApiKey = env.FIREBASE_SERVER_API_KEY || env.FIREBASE_API_KEY;
  if (!firebaseServerApiKey) {
    return { response: json({ error: "SERVER_CONFIGURATION_ERROR" }, 503) };
  }

  let user;
  try {
    user = await getFirebaseUser(token, firebaseServerApiKey);
  } catch {
    return { response: json({ error: "AUTH_VERIFICATION_UNAVAILABLE", message: "We could not verify your sign-in. Please retry." }, 503) };
  }
  if (!user) {
    return { response: json({ error: "INVALID_AUTH_TOKEN", message: "Your sign-in has expired. Please sign in again." }, 401) };
  }
  if (isEmailVerificationRequired(env) && (!user.email || user.emailVerified !== true)) {
    return { response: json({ error: "EMAIL_VERIFICATION_REQUIRED", message: "Verify your email address before registering or managing a device." }, 403) };
  }
  let isAdmin = false;
  if (!skipAdminLookup) {
    try { isAdmin = await isDrMCQAdmin(env, user); }
    catch { return { response: json({ error: "ADMIN_STATUS_UNAVAILABLE", message: "Administrator access could not be verified. Please retry." }, 503) }; }
  }
  return { user: { ...user, isAdmin } };
}

async function runRegistryOperation(env, uid, payload) {
  if (!env.DRMCQ_DEVICE_REGISTRY) {
    return json({ error: "DEVICE_REGISTRY_NOT_CONFIGURED", message: "The device registry is not configured on this environment yet." }, 503);
  }

  const id = env.DRMCQ_DEVICE_REGISTRY.idFromName(`user:${uid}`);
  const stub = env.DRMCQ_DEVICE_REGISTRY.get(id);
  let response;
  try {
    response = await stub.fetch("https://device-registry.internal/operate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid, ...payload })
    });
  } catch {
    return json({ error: "DEVICE_REGISTRY_UNAVAILABLE", message: "Device services are temporarily unavailable. Please retry." }, 503);
  }

  return new Response(response.body, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("Content-Type") || "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

export async function onRequestGet({ request, env }) {
  const requestedAction = new URL(request.url).searchParams.get("action") || "list";
  const suppliedCredential = request.headers.get("X-DrMCQ-Device-Credential") || "";
  const skipAdminLookup = requestedAction === "check-session" && CREDENTIAL_PATTERN.test(suppliedCredential);
  const auth = await validateUser(request, env, { skipAdminLookup });
  if (auth.response) return auth.response;

  if (auth.user.isAdmin) return json({ ok: true, admin: true, maximumDevices: null, devices: [], sessionActive: true });
  const rate = await enforceUserRateLimit(env, "device-read:" + auth.user.uid, 60, 60);
  if (!rate.allowed) return json({ error: rate.error || "RATE_LIMITED" }, rate.status || 429);
  if (!["list", "check-session"].includes(requestedAction)) {
    return json({ error: "INVALID_ACTION" }, 400);
  }

  if (!suppliedCredential && requestedAction === "list") {
    // This credential-less request is only the frontend's administrator probe.
    // A regular user can now continue to create or load their own credential.
    return json({
      ok: true,
      admin: false,
      credentialRequired: true,
      maximumDevices: 2,
      devices: []
    });
  }

  const credential = getDeviceCredential(request);
  if (!credential) {
    return json({
      error: "DEVICE_CREDENTIAL_REQUIRED",
      message: "A registered browser credential is required for this device action."
    }, suppliedCredential ? 400 : 428);
  }
  return runRegistryOperation(env, auth.user.uid, {
    action: requestedAction,
    credential
  });
}

export async function onRequestPost({ request, env }) {
  const auth = await validateUser(request, env);
  if (auth.response) return auth.response;

  if (auth.user.isAdmin) return json({ ok: true, admin: true, maximumDevices: null, devices: [], sessionActive: true });
  const rate = await enforceUserRateLimit(env, "device-write:" + auth.user.uid, 10, 3600);
  if (!rate.allowed) return json({ error: rate.error || "RATE_LIMITED" }, rate.status || 429);
  const suppliedCredential = request.headers.get("X-DrMCQ-Device-Credential");
  if (!suppliedCredential) {
    return json({
      error: "DEVICE_CREDENTIAL_REQUIRED",
      message: "This account needs a registered browser credential."
    }, 428);
  }
  const credential = getDeviceCredential(request);
  if (!credential) return json({ error: "INVALID_DEVICE_CREDENTIAL" }, 400);

  const contentType = request.headers.get("Content-Type") || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return json({ error: "UNSUPPORTED_MEDIA_TYPE" }, 415);
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return json({ error: "INVALID_BODY" }, 400);
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return json({ error: "REQUEST_TOO_LARGE" }, 413);
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json({ error: "INVALID_JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "INVALID_REQUEST" }, 400);
  }

  if (body.action === "register") {
    if (body.label !== undefined && (typeof body.label !== "string" || body.label.length > 160)) {
      return json({ error: "INVALID_DEVICE_LABEL" }, 400);
    }
    return runRegistryOperation(env, auth.user.uid, {
      action: "register",
      credential,
      label: typeof body.label === "string" ? body.label : "Unknown device"
    });
  }

  if (body.action === "remove") {
    if (typeof body.deviceId !== "string") return json({ error: "INVALID_DEVICE_ID" }, 400);
    return runRegistryOperation(env, auth.user.uid, {
      action: "remove",
      credential,
      deviceId: body.deviceId
    });
  }

  if (["activate-session", "bootstrap-session", "release-session"].includes(body.action)) {
    return runRegistryOperation(env, auth.user.uid, {
      action: body.action,
      credential
    });
  }

  return json({ error: "INVALID_ACTION" }, 400);
}
