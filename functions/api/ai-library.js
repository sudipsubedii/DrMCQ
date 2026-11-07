import { authorizeRegisteredRequest, json } from "../_shared/security.js";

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
