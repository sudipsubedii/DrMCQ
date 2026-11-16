// Middleware applies security headers to Pages Function responses.
function getSecurityHeaders(env = {}) {
  const projectId = String(env.FIREBASE_PROJECT_ID || "").trim();
  const firebaseFrameOrigin = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)
    ? "https://" + projectId + ".firebaseapp.com"
    : "https://*.firebaseapp.com";
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Frame-Options": "DENY",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    // Report-only while the Firebase/Google auth integrations are validated.
    // Allow the exact Firebase Auth helper inline script hash reported by Google,
    // plus the Identity Toolkit and App Check endpoints used by the web SDK.
    "Content-Security-Policy-Report-Only": "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self' https://accounts.google.com; script-src 'self' 'sha256-+lo0pHKNVfEaudMdU78tlaamaJMHXu7mEV9w9cMH81c=' https://www.gstatic.com https://apis.google.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://www.gstatic.com https://identitytoolkit.googleapis.com https://www.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://firebaseappcheck.googleapis.com https://content-firebaseappcheck.googleapis.com https://apis.google.com https://accounts.google.com https://www.google.com https://www.recaptcha.net; frame-src 'self' https://accounts.google.com " + firebaseFrameOrigin + " https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/ https://www.recaptcha.net"
  };
}
export async function onRequest(context) {
  const response = await context.next();
  const headers = new Headers(response.headers);
  const pathname = new URL(context.request.url).pathname;
  const isFirebaseAuthHelper = pathname.startsWith("/__/auth/");
  for (const [name, value] of Object.entries(getSecurityHeaders(context.env))) {
    // Firebase Auth's same-origin helper iframe must be allowed to render.
    // X-Frame-Options: DENY on the proxied helper blocks Firebase popup/redirect
    // state management even though the main DrMCQ site should remain unframeable.
    if (isFirebaseAuthHelper && name === "X-Frame-Options") continue;
    if (isFirebaseAuthHelper && name === "Content-Security-Policy-Report-Only") {
      headers.set(name, value.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
      continue;
    }
    headers.set(name, value);
  }
  if (isFirebaseAuthHelper) {
    headers.delete("X-Frame-Options");
  }
  // Search engines should not index branch-specific Preview deployments.
  if (String(context.env?.CF_PAGES_BRANCH || "") !== "main") {
    headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
