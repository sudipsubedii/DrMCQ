import { authorizeRegisteredRequest, firestoreFetch, json } from "../_shared/security.js";


function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => {
    if (typeof value?.stringValue === "string") return [key, value.stringValue];
    if (typeof value?.booleanValue === "boolean") return [key, value.booleanValue];
    if (value?.integerValue !== undefined) return [key, Number(value.integerValue)];
    return [key, undefined];
  }));
}
async function isAdmin(env, user) {
  const allowedEmails = String(env.DRMCQ_ADMIN_EMAILS || "")
    .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
  if (user.emailVerified === true && user.email && allowedEmails.includes(user.email.toLowerCase())) return true;
  try {
    const document = await firestoreFetch(env, "admins/" + encodeURIComponent(user.uid));
    const record = decodeFields(document?.fields);
    return record.role === "admin" && record.active === true;
  } catch (error) {
    if (error?.status === 404) return false;
    throw error;
  }
}

const REQUIRED_TABLES = [
  "questions",
  "ai_explanations",
  "generation_queue",
  "ai_daily_usage",
  "source_references",
  "ai_service_config"
];

export async function onRequestGet({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  let admin = false;
  try { admin = await isAdmin(env, auth.user); }
  catch (error) {
    console.error("DrMCQ AI library admin check failed:", error);
    return json({ error: "ADMIN_CHECK_UNAVAILABLE", message: "Could not verify administrator access." }, 503);
  }
  if (!admin) return json({ error: "ADMIN_REQUIRED", message: "An active DrMCQ administrator account is required." }, 403);

  if (!env.DB || typeof env.DB.prepare !== "function") {
    return json({
      ok: false,
      error: "D1_BINDING_MISSING",
      message: "The DrMCQ AI library database is not connected to this environment."
    }, 503);
  }

  const url = new URL(request.url);
  if (url.searchParams.get("action") !== "health") {
    return json({ error: "INVALID_ACTION" }, 400);
  }

  try {
    const result = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).all();
    const tables = (result?.results || []).map(row => String(row.name || ""));
    const missingTables = REQUIRED_TABLES.filter(name => !tables.includes(name));

    let configReady = false;
    if (!missingTables.includes("ai_service_config")) {
      const config = await env.DB.prepare(
        "SELECT enabled, daily_neuron_limit, warning_neuron_threshold FROM ai_service_config WHERE config_id = 1"
      ).first();
      configReady = Boolean(config);
    }

    const schemaReady = missingTables.length === 0 && configReady;
    return json({
      ok: schemaReady,
      status: schemaReady ? "ready" : "schema_incomplete",
      database: "drmcq-ai-library",
      tables,
      missingTables,
      configReady
    }, 200);
  } catch (error) {
    console.error("DrMCQ D1 AI library health check failed:", error);
    return json({
      ok: false,
      error: "D1_QUERY_FAILED",
      message: "DrMCQ could not query the AI library database. Check the D1 binding and schema."
    }, 502);
  }
}
