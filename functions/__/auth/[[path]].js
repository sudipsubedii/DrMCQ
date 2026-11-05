/**
 * Same-origin reverse proxy for Firebase Authentication's sign-in helpers.
 *
 * Browser requests stay on the DrMCQ Pages hostname (/__/auth/*), while the
 * upstream helper files are served by the original Firebase Hosting authDomain.
 * This is Firebase's documented reverse-proxy approach for redirect sign-in on
 * non-Firebase hosting when browsers restrict cross-site storage.
 */
function jsonError(message, status = 503) {
  return new Response(JSON.stringify({ error: "FIREBASE_AUTH_PROXY_UNAVAILABLE", message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function getFirebaseAuthDomain(env) {
  if (!env.FIREBASE_WEB_CONFIG_JSON) {
    throw new Error("FIREBASE_WEB_CONFIG_JSON is not configured for this Pages environment.");
  }
  let config;
  try {
    config = JSON.parse(env.FIREBASE_WEB_CONFIG_JSON);
  } catch {
    throw new Error("FIREBASE_WEB_CONFIG_JSON is not valid JSON.");
  }
  const host = String(config?.authDomain || "").trim().toLowerCase();
  // Do not turn this endpoint into an open proxy. Only allow the project's
  // Firebase Hosting auth domain supplied in the Pages environment.
  if (!/^[a-z0-9-]+\.firebaseapp\.com$/.test(host)) {
    throw new Error("The Firebase authDomain must be the project's *.firebaseapp.com host.");
  }
  return host;
}

export async function onRequest({ request, env }) {
  const incoming = new URL(request.url);
  if (!incoming.pathname.startsWith("/__/auth/")) {
    return new Response("Not found", { status: 404 });
  }

  let authDomain;
  try {
    authDomain = getFirebaseAuthDomain(env);
  } catch (error) {
    return jsonError(error?.message || "Firebase Auth proxy is not configured.");
  }

  const upstreamUrl = new URL(incoming.pathname + incoming.search, "https://" + authDomain);
  const headers = new Headers(request.headers);
  headers.delete("host");
  const init = {
    method: request.method,
    headers,
    redirect: "manual"
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
  }

  try {
    const upstream = await fetch(new Request(upstreamUrl.toString(), init));
    const responseHeaders = new Headers(upstream.headers);
    const location = responseHeaders.get("Location");
    if (location) {
      try {
        const redirected = new URL(location, "https://" + authDomain);
        if (redirected.hostname.toLowerCase() === authDomain &&
            redirected.pathname.startsWith("/__/auth/")) {
          responseHeaders.set(
            "Location",
            incoming.origin + redirected.pathname + redirected.search + redirected.hash
          );
        }
      } catch {
        // Preserve non-URL Location values unchanged.
      }
    }
    responseHeaders.set("Cache-Control", "no-store");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders
    });
  } catch {
    return jsonError("Could not reach the Firebase Authentication helper service.", 502);
  }
}
