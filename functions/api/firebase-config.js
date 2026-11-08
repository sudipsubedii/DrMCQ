import { requireFirebaseProjectId } from "../_shared/security.js";

const PUBLIC_FIELDS = [
  "apiKey", "authDomain", "projectId", "storageBucket",
  "messagingSenderId", "appId", "measurementId"
];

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

export async function onRequestGet({ request, env }) {
  if (!env.FIREBASE_WEB_CONFIG_JSON) {
    return json({
      error: "FIREBASE_WEB_CONFIG_NOT_CONFIGURED",
      message: "Firebase Web configuration is not configured for this Pages environment."
    }, 503);
  }

  let supplied;
  try {
    supplied = JSON.parse(env.FIREBASE_WEB_CONFIG_JSON);
  } catch {
    return json({ error: "INVALID_FIREBASE_WEB_CONFIG", message: "FIREBASE_WEB_CONFIG_JSON must be valid JSON." }, 503);
  }

  const config = {};
  for (const field of PUBLIC_FIELDS) {
    if (typeof supplied?.[field] === "string" && supplied[field].trim()) {
      config[field] = supplied[field].trim();
    }
  }
  if (!config.apiKey || !config.authDomain || !config.projectId || !config.messagingSenderId || !config.appId) {
    return json({
      error: "INCOMPLETE_FIREBASE_WEB_CONFIG",
      message: "Firebase Web config must include apiKey, authDomain, projectId, messagingSenderId, and appId."
    }, 503);
  }
  if (env.FIREBASE_API_KEY && config.apiKey !== env.FIREBASE_API_KEY) {
    return json({ error: "FIREBASE_CONFIG_MISMATCH", message: "The browser Firebase API key and server verification API key do not match." }, 503);
  }
  let serverProjectId;
  try {
    serverProjectId = requireFirebaseProjectId(env);
  } catch {
    return json({ error: "FIREBASE_PROJECT_ID_REQUIRED", message: "Set FIREBASE_PROJECT_ID to the isolated Firebase project dedicated to this Pages environment." }, 503);
  }
  if (config.projectId !== serverProjectId) {
    return json({ error: "FIREBASE_CONFIG_MISMATCH", message: "The browser Firebase project ID and server-side Firestore project ID do not match." }, 503);
  }
  // For Cloudflare Pages, use the current DrMCQ hostname as Firebase authDomain.
  // The /__/auth/* Pages Function proxies Firebase's helper files to the original
  // *.firebaseapp.com host, keeping the helper and app on the same browser origin.
  const host = new URL(request.url).hostname.toLowerCase();
  if (host === "drmcq.pages.dev" || host.endsWith(".drmcq.pages.dev")) {
    config.authDomain = host;
  }
  const appCheckSiteKey = String(env.FIREBASE_APPCHECK_SITE_KEY || "").trim();
  const appCheckMode = String(env.FIREBASE_APPCHECK_REQUIRED || "").trim().toLowerCase();
  const appCheckRequired = appCheckMode === "true" || (appCheckMode !== "false" && Boolean(appCheckSiteKey));
  if (appCheckRequired && (!appCheckSiteKey || !/^\d{6,20}$/.test(String(env.FIREBASE_PROJECT_NUMBER || "").trim()))) {
    return json({ error: "APP_CHECK_NOT_CONFIGURED", message: "App Check is required but its site key or Firebase project number is missing." }, 503);
  }
  if (appCheckSiteKey) config.appCheckSiteKey = appCheckSiteKey;
  config.appCheckRequired = appCheckRequired;
  return json(config);
}
