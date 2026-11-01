import { authorizeRegisteredRequest, firestoreFetch, json } from "../_shared/security.js";

const PLANS = Object.freeze({
  three_months: { id: "three_months", label: "3 Months", amount: 499, days: 90 },
  six_months: { id: "six_months", label: "6 Months", amount: 699, days: 180 },
  one_year: { id: "one_year", label: "1 Year", amount: 999, days: 365 }
});
const GATEWAYS = new Set(["esewa", "khalti"]);
const isoNow = () => new Date().toISOString();
const project = env => env.FIREBASE_PROJECT_ID || "drmcq-fe509";
const docName = (env, path) => `projects/${project(env)}/databases/(default)/documents/${path}`;

function decode(v) {
  if (!v || typeof v !== "object") return undefined;
  if (Object.hasOwn(v, "nullValue")) return null;
  if (typeof v.stringValue === "string") return v.stringValue;
  if (typeof v.booleanValue === "boolean") return v.booleanValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.doubleValue !== undefined) return Number(v.doubleValue);
  if (typeof v.timestampValue === "string") return v.timestampValue;
  if (v.mapValue?.fields) return decodeFields(v.mapValue.fields);
  if (Array.isArray(v.arrayValue?.values)) return v.arrayValue.values.map(decode);
  return undefined;
}
function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([k,v]) => [k,decode(v)]));
}
function encode(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  if (typeof v === "object") return { mapValue: { fields: encodeFields(v) } };
  return { stringValue: String(v) };
}
function encodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([k,v]) => [k,
    (k.endsWith("At") || k.endsWith("Until") || k === "expiresAt") && typeof v === "string"
      ? { timestampValue: v } : encode(v)
  ]));
}
async function getDoc(env, path) {
  try { return await firestoreFetch(env, path); }
  catch (e) { if (e?.status === 404) return null; throw e; }
}
async function createDoc(env, path, fields) {
  return patchDoc(env, path, fields);
}
async function patchDoc(env, path, fields) {
  const masks = Object.keys(fields).map(k => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&");
  return firestoreFetch(env, path + "?" + masks, { method: "PATCH", body: { fields: encodeFields(fields) } });
}
function base64(bytes) {
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function fromBase64(value) {
  const raw = atob(value); return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function hmacBase64(secret, message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message))));
}
function constantTimeEqual(a,b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0; for (let i=0;i<a.length;i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function decodeBase64Json(value) {
  try {
    const bytes = fromBase64(value.replace(/-/g,"+").replace(/_/g,"/"));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { return null; }
}
function safeOrigin(request) {
  const url = new URL(request.url);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error("HTTPS_REQUIRED");
  return url.origin;
}
function addMonths(date, months) {
  const d = new Date(date); const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day,last)); return d;
}
function addPlanDuration(start, plan) {
  const months = plan.id === "three_months" ? 3 : plan.id === "six_months" ? 6 : 12;
  return addMonths(start, months).toISOString();
}
async function readBody(request) {
  const raw = await request.text();
  if (raw.length > 12000) throw new Error("REQUEST_TOO_LARGE");
  try { const body = JSON.parse(raw); if (!body || typeof body !== "object" || Array.isArray(body)) throw 0; return body; }
  catch { throw new Error("INVALID_JSON"); }
}
function cleanOrder(order) {
  return {
    orderId: order.orderId, gateway: order.gateway, planId: order.planId,
    planName: order.planName, amount: order.amount, currency: "NPR",
    status: order.status, createdAt: order.createdAt, expiresAt: order.expiresAt || null
  };
}
async function createOrder(env, uid, gateway, plan, orderId, program, year) {
  const order = {
    orderId, uid, gateway, planId: plan.id, planName: plan.label, program, year,
    amount: plan.amount, currency: "NPR", status: "pending",
    createdAt: isoNow(), expiresAt: new Date(Date.now()+30*60*1000).toISOString()
  };
  await firestoreFetch(env, "paymentOrders?documentId=" + encodeURIComponent(orderId), { method: "POST", body: { fields: encodeFields(order) } });
  return order;
}
async function initiateEsewa(request, env, order) {
  const productCode = env.ESEWA_PRODUCT_CODE;
  const secret = env.ESEWA_SECRET_KEY;
  if (!productCode || !secret) return json({ error:"PAYMENT_NOT_CONFIGURED", message:"eSewa merchant credentials are not configured on Cloudflare Pages." },503);
  const origin = safeOrigin(request);
  const fields = {
    amount: String(order.amount), tax_amount: "0", total_amount: String(order.amount),
    transaction_uuid: order.orderId, product_code: productCode,
    product_service_charge: "0", product_delivery_charge: "0",
    success_url: origin + "/?subscription=return&gateway=esewa&orderId=" + encodeURIComponent(order.orderId),
    failure_url: origin + "/?subscription=failed&gateway=esewa&orderId=" + encodeURIComponent(order.orderId),
    signed_field_names: "total_amount,transaction_uuid,product_code"
  };
  fields.signature = await hmacBase64(secret, "total_amount=" + fields.total_amount + ",transaction_uuid=" + fields.transaction_uuid + ",product_code=" + fields.product_code);
  return json({ gateway:"esewa", order:cleanOrder(order), paymentUrl:env.ESEWA_PAYMENT_URL || "https://epay.esewa.com.np/api/epay/main/v2/form", fields });
}
async function initiateKhalti(request, env, order, user) {
  const secret = env.KHALTI_SECRET_KEY;
  if (!secret) return json({ error:"PAYMENT_NOT_CONFIGURED", message:"Khalti merchant secret key is not configured on Cloudflare Pages." },503);
  const origin = safeOrigin(request);
  const sandbox = env.KHALTI_ENV === "sandbox";
  const base = sandbox ? "https://dev.khalti.com/api/v2" : "https://khalti.com/api/v2";
  const payload = {
    return_url: origin + "/?subscription=return&gateway=khalti&orderId=" + encodeURIComponent(order.orderId),
    website_url: origin,
    amount: order.amount * 100,
    purchase_order_id: order.orderId,
    purchase_order_name: "DrMCQ " + order.planName + " Premium",
    customer_info: { name: user.name || "DrMCQ Student", email: user.email || "" }
  };
  const response = await fetch(base + "/epayment/initiate/", {
    method:"POST", headers:{ Authorization:"Key " + secret, "Content-Type":"application/json" }, body:JSON.stringify(payload)
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok || !data.pidx || !data.payment_url) {
    await patchDoc(env, "paymentOrders/" + order.orderId, { status:"initiation_failed", gatewayMessage:String(data.detail || data.error_key || "Khalti initiation failed").slice(0,300), updatedAt:isoNow() }).catch(()=>{});
    return json({ error:"PAYMENT_INITIATION_FAILED", message:"Khalti could not start this payment. Please retry or choose eSewa." },502);
  }
  await patchDoc(env, "paymentOrders/" + order.orderId, { pidx:data.pidx, updatedAt:isoNow() });
  return json({ gateway:"khalti", order:cleanOrder(order), paymentUrl:data.payment_url });
}
async function handleInitiate(request, env, user) {
  let body; try { body = await readBody(request); } catch(e) { return json({error:e.message},400); }
  const gateway = String(body.gateway || "").toLowerCase();
  const plan = PLANS[String(body.planId || "")];
  if (!GATEWAYS.has(gateway) || !plan) return json({ error:"INVALID_PAYMENT_REQUEST", message:"Choose a valid subscription plan and payment gateway." },400);
  const program = String(body.program || "").toUpperCase();
  const year = String(body.year || "");
  if (!["MBBS","BDS","BSC_NURSING","BMLT","BPT"].includes(program) || !/^[1-6]$/.test(year)) return json({error:"INVALID_COURSE_SELECTION",message:"Choose a valid programme and academic year."},400);
  if ((gateway === "esewa" && (!env.ESEWA_PRODUCT_CODE || !env.ESEWA_SECRET_KEY)) || (gateway === "khalti" && !env.KHALTI_SECRET_KEY)) return json({error:"PAYMENT_NOT_CONFIGURED",message:"The selected payment gateway is not configured by the DrMCQ administrator yet."},503);
  const orderId = "DRMCQ-" + crypto.randomUUID().replace(/-/g,"").slice(0,24).toUpperCase();
  const order = await createOrder(env,user.uid,gateway,plan,orderId,program,year);
  return gateway === "esewa" ? initiateEsewa(request,env,order) : initiateKhalti(request,env,order,user);
}
async function verifyEsewa(order, requestData, env) {
  const secret = env.ESEWA_SECRET_KEY, productCode = env.ESEWA_PRODUCT_CODE;
  if (!secret || !productCode) throw new Error("ESEWA_NOT_CONFIGURED");
  let callback = requestData.data ? decodeBase64Json(String(requestData.data)) : requestData;
  if (!callback || callback.status !== "COMPLETE" || callback.transaction_uuid !== order.orderId ||
      callback.product_code !== productCode || Number(String(callback.total_amount).replace(/,/g,"")) !== order.amount) return false;
  const names = String(callback.signed_field_names || "").split(",").filter(Boolean);
  if (!names.length || !names.includes("transaction_uuid") || !names.includes("status") || !names.includes("total_amount")) return false;
  const message = names.map(name => name + "=" + callback[name]).join(",");
  const expected = await hmacBase64(secret,message);
  if (!constantTimeEqual(expected,callback.signature)) return false;
  const sandbox = env.ESEWA_ENV === "sandbox";
  const statusUrl = sandbox ? "https://rc-epay.esewa.com.np/api/epay/transaction/status/" : "https://epay.esewa.com.np/api/epay/transaction/status/";
  const query = new URLSearchParams({ product_code:productCode, total_amount:String(order.amount), transaction_uuid:order.orderId });
  const response = await fetch(statusUrl + "?" + query.toString(), { method:"GET", headers:{Accept:"application/json"} });
  const status = await response.json().catch(()=>({}));
  return response.ok && status.status === "COMPLETE" && status.transaction_uuid === order.orderId &&
    status.product_code === productCode && Number(String(status.total_amount).replace(/,/g,"")) === order.amount;
}
async function verifyKhalti(order, env) {
  if (!env.KHALTI_SECRET_KEY) throw new Error("KHALTI_NOT_CONFIGURED");
  if (!order.pidx) return false;
  const base = env.KHALTI_ENV === "sandbox" ? "https://dev.khalti.com/api/v2" : "https://khalti.com/api/v2";
  const response = await fetch(base + "/epayment/lookup/", {
    method:"POST", headers:{ Authorization:"Key " + env.KHALTI_SECRET_KEY, "Content-Type":"application/json" },
    body:JSON.stringify({pidx:order.pidx})
  });
  const data = await response.json().catch(()=>({}));
  return response.ok && data.status === "Completed" && data.pidx === order.pidx &&
    Number(data.total_amount) === order.amount * 100 && data.refunded === false && Boolean(data.transaction_id);
}
async function activateSubscription(env, order) {
  const subscriptionPath = "subscriptions/" + encodeURIComponent(order.uid + "_" + order.program + "_" + order.year);
  const currentDoc = await getDoc(env,subscriptionPath);
  const current = decodeFields(currentDoc?.fields);
  const now = new Date();
  const currentEnd = current?.status === "active" && current.expiresAt && new Date(current.expiresAt) > now ? new Date(current.expiresAt) : now;
  const expiresAt = addPlanDuration(currentEnd, PLANS[order.planId]);
  const fields = {
    uid:order.uid, program:order.program, year:order.year, status:"active", planId:order.planId, planName:order.planName,
    amount:order.amount, currency:"NPR", gateway:order.gateway,
    paymentOrderId:order.orderId, activatedAt:isoNow(), expiresAt, updatedAt:isoNow()
  };
  await patchDoc(env,"subscriptions/" + encodeURIComponent(order.uid),fields);
  await patchDoc(env,"paymentOrders/" + order.orderId,{status:"completed",verifiedAt:isoNow(),updatedAt:isoNow()});
  return fields;
}
async function handleVerify(request, env, user) {
  const url = new URL(request.url);
  const orderId = url.searchParams.get("orderId") || "";
  if (!/^DRMCQ-[A-F0-9]{24}$/.test(orderId)) return json({error:"INVALID_ORDER_ID"},400);
  const doc = await getDoc(env,"paymentOrders/" + encodeURIComponent(orderId));
  if (!doc) return json({error:"ORDER_NOT_FOUND"},404);
  const order = decodeFields(doc.fields);
  if (order.uid !== user.uid) return json({error:"ORDER_ACCESS_DENIED"},403);
  if (order.status === "completed") {
    const subDoc = await getDoc(env,"subscriptions/" + encodeURIComponent(user.uid + "_" + order.program + "_" + order.year));
    return json({status:"completed",subscription:decodeFields(subDoc?.fields)});
  }
  if (order.status !== "pending") return json({status:order.status,message:"This payment order is not awaiting verification."},409);
  let valid = false;
  try {
    if (order.gateway === "khalti") valid = await verifyKhalti(order,env);
    else if (order.gateway === "esewa") {
      const callback = Object.fromEntries(url.searchParams.entries());
      valid = await verifyEsewa(order,callback,env);
    }
  } catch (e) {
    return json({error:"VERIFICATION_UNAVAILABLE",message:"Payment verification is temporarily unavailable. Please retry shortly."},503);
  }
  if (!valid) {
    const callbackStatus = url.searchParams.get("status") || "";
    if (callbackStatus.toLowerCase().includes("cancel")) await patchDoc(env,"paymentOrders/" + orderId,{status:"cancelled",updatedAt:isoNow()});
    return json({status:"pending",message:"Payment is not yet confirmed by the gateway. Access remains locked; retry verification shortly."},202);
  }
  const subscription = await activateSubscription(env,order);
  return json({status:"completed",subscription});
}
async function getStatus(user,env,request) {
  const url = new URL(request.url);
  const program = String(url.searchParams.get("program") || "").toUpperCase();
  const year = String(url.searchParams.get("year") || "");
  if (!["MBBS","BDS","BSC_NURSING","BMLT","BPT"].includes(program) || !/^[1-6]$/.test(year)) return json({error:"INVALID_COURSE_SELECTION"},400);
  const doc = await getDoc(env,"subscriptions/" + encodeURIComponent(user.uid + "_" + program + "_" + year));
  const subscription = decodeFields(doc?.fields);
  if (!subscription || subscription.status !== "active" || !subscription.expiresAt || new Date(subscription.expiresAt) <= new Date()) {
    return json({active:false,subscription:subscription || null});
  }
  return json({active:true,subscription});
}
export async function onRequest({ request, env }) {
  const auth = await authorizeRegisteredRequest(request,env);
  if (auth.response) return auth.response;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({error:"SERVER_CONFIGURATION_ERROR"},503);
  try {
    const action = new URL(request.url).searchParams.get("action") || "status";
    if (request.method === "GET" && action === "status") return getStatus(auth.user,env,request);
    if (request.method === "GET" && action === "verify") return handleVerify(request,env,auth.user);
    if (request.method === "POST" && action === "initiate") return handleInitiate(request,env,auth.user);
    return json({error:"METHOD_NOT_ALLOWED"},405);
  } catch (error) {
    return json({error:"SUBSCRIPTION_SERVICE_ERROR",message:"The subscription service could not complete this request. Please retry."},502);
  }
}
