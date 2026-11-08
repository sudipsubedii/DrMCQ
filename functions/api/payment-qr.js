import { authorizeRegisteredRequest, json } from "../_shared/security.js";

const METHODS = new Set(["esewa", "khalti"]);

export async function onRequestGet({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  if (!env.DRMCQ_PAYMENT_QR || typeof env.DRMCQ_PAYMENT_QR.get !== "function") {
    return json({ error: "PAYMENT_QR_NOT_CONFIGURED" }, 503);
  }
  const method = new URL(request.url).searchParams.get("method") || "";
  if (!METHODS.has(method)) return json({ error: "INVALID_PAYMENT_METHOD" }, 400);
  try {
    const object = await env.DRMCQ_PAYMENT_QR.get(method + ".png");
    if (!object) return json({ error: "PAYMENT_QR_NOT_FOUND" }, 404);
    if (!Number.isFinite(Number(object.size)) || Number(object.size) < 1 || Number(object.size) > 2 * 1024 * 1024) {
      return json({ error: "PAYMENT_QR_SIZE_INVALID" }, 413);
    }
    const contentType = String(object.httpMetadata?.contentType || "image/png").toLowerCase();
    if (!["image/png", "image/jpeg", "image/webp"].includes(contentType)) {
      return json({ error: "INVALID_PAYMENT_QR_CONTENT_TYPE" }, 415);
    }
    const headers = new Headers();
    headers.set("Content-Type", contentType);
    headers.set("Content-Disposition", "inline");
    headers.set("Cache-Control", "no-store, private");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    return new Response(object.body, { status: 200, headers });
  } catch {
    return json({ error: "PAYMENT_QR_UNAVAILABLE" }, 503);
  }
}
