import { authorizeRegisteredRequest, json } from "../_shared/security.js";

const METHODS = new Set(["esewa", "khalti"]);
const MAX_QR_BYTES = 2 * 1024 * 1024;

export async function onRequestGet({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;

  const method = new URL(request.url).searchParams.get("method") || "";
  if (!METHODS.has(method)) return json({ error: "INVALID_PAYMENT_METHOD" }, 400);
  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") {
    return json({ error: "PAYMENT_QR_ASSETS_UNAVAILABLE" }, 503);
  }

  try {
    const assetUrl = new URL("/payment-qr/" + method + ".png", request.url);
    const asset = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
    if (!asset.ok) return json({ error: "PAYMENT_QR_NOT_FOUND" }, 404);

    const contentType = String(asset.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (!["image/png", "image/jpeg", "image/webp"].includes(contentType)) {
      return json({ error: "INVALID_PAYMENT_QR_CONTENT_TYPE" }, 415);
    }

    const body = await asset.arrayBuffer();
    if (body.byteLength < 1 || body.byteLength > MAX_QR_BYTES) {
      return json({ error: "PAYMENT_QR_SIZE_INVALID" }, 413);
    }

    const headers = new Headers();
    headers.set("Content-Type", contentType);
    headers.set("Content-Disposition", "inline");
    headers.set("Cache-Control", "no-store, private");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    return new Response(body, { status: 200, headers });
  } catch {
    return json({ error: "PAYMENT_QR_UNAVAILABLE" }, 503);
  }
}
