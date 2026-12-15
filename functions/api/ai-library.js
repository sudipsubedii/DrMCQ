import { authorizeRegisteredRequest, enforceUserRateLimit, json } from "../_shared/security.js";


const REQUIRED_TABLES = [
  "questions",
  "ai_explanations",
  "generation_queue",
  "ai_daily_usage",
  "source_references",
  "ai_service_config"
];

let reportTableReady;
async function ensureReportTable(db) {
  if (!reportTableReady) {
    reportTableReady = (async () => {
      await db.prepare("CREATE TABLE IF NOT EXISTS ai_explanation_reports (report_id TEXT PRIMARY KEY, explanation_id TEXT NOT NULL, reporter_uid TEXT NOT NULL, reason TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, review_state TEXT NOT NULL DEFAULT 'open', reviewed_by_uid TEXT, reviewed_at TEXT, UNIQUE (explanation_id, reporter_uid))").run();
      const columns = await db.prepare("PRAGMA table_info(ai_explanation_reports)").all();
      const names = new Set((columns?.results || []).map(column => String(column.name || "")));
      if (!names.has("review_state")) await db.prepare("ALTER TABLE ai_explanation_reports ADD COLUMN review_state TEXT NOT NULL DEFAULT 'open'").run();
      if (!names.has("reviewed_by_uid")) await db.prepare("ALTER TABLE ai_explanation_reports ADD COLUMN reviewed_by_uid TEXT").run();
      if (!names.has("reviewed_at")) await db.prepare("ALTER TABLE ai_explanation_reports ADD COLUMN reviewed_at TEXT").run();
    })().catch(error => { reportTableReady = null; throw error; });
  }
  await reportTableReady;
}

export async function onRequestGet({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  const admin = auth.user.isAdmin === true;
  if (!admin) return json({ error: "ADMIN_REQUIRED", message: "An active DrMCQ administrator account is required." }, 403);

  if (!env.DB || typeof env.DB.prepare !== "function") {
    return json({
      ok: false,
      error: "D1_BINDING_MISSING",
      message: "The DrMCQ AI library database is not connected to this environment."
    }, 503);
  }

  try { await ensureReportTable(env.DB); }
  catch (error) {
    console.error("DrMCQ AI explanation report table is unavailable:", error);
    return json({ error: "AI_LIBRARY_UNAVAILABLE", message: "The explanation library could not be opened." }, 503);
  }

  const url = new URL(request.url);
  const action = url.searchParams.get("action") || "health";

  if (action === "folders" || action === "list") {
    const status = url.searchParams.get("status") || "reported";
    const allowedStatuses = ["reported"];
    if (!allowedStatuses.includes(status)) return json({ error: "INVALID_STATUS" }, 400);
    const search = String(url.searchParams.get("q") || "").trim().slice(0, 120);
    const where = [];
    const binds = [];
    // The administrator queue is report-driven. Routine AI publications do not
    // require approval and are not listed here unless a student reports them.
    where.push("EXISTS (SELECT 1 FROM ai_explanation_reports r WHERE r.explanation_id = e.explanation_id AND r.review_state = 'open')");
    if (search) {
      where.push("(LOWER(q.question_text) LIKE ? OR LOWER(q.subject) LIKE ? OR LOWER(q.topic) LIKE ? OR LOWER(q.program) LIKE ?)");
      const term = "%" + search.toLocaleLowerCase("en").replace(/[%_\\]/g, value => "\\" + value) + "%";
      binds.push(term, term, term, term);
    }

    const summaryRows = (await env.DB.prepare(`
      SELECT verification_status, COUNT(*) AS total,
        (SELECT COUNT(DISTINCT explanation_id) FROM ai_explanation_reports WHERE review_state = 'open') AS reported
      FROM ai_explanations GROUP BY verification_status
    `).all())?.results || [];
    const summary = { unreviewed: 0, approved: 0, rejected: 0, total: 0 };
    for (const row of summaryRows) {
      const key = String(row.verification_status || "");
      const count = Math.max(0, Number(row.total) || 0);
      if (Object.prototype.hasOwnProperty.call(summary, key) && key !== "total") summary[key] = count;
      summary.total += count;
    }
    summary.reported = Math.max(0, Number(summaryRows[0]?.reported) || 0);

    if (action === "folders") {
      try {
        // Keep folder navigation visible regardless of the selected review-status filter.
        // Status filtering is applied only after the admin opens a topic.
        const folderWhere = [];
        const folderBinds = [];
        folderWhere.push("EXISTS (SELECT 1 FROM ai_explanation_reports r WHERE r.explanation_id = e.explanation_id AND r.review_state = 'open')");
        if (search) {
          folderWhere.push("(LOWER(q.question_text) LIKE ? OR LOWER(q.subject) LIKE ? OR LOWER(q.topic) LIKE ? OR LOWER(q.program) LIKE ?)");
          const term = "%" + search.toLocaleLowerCase("en").replace(/[%_\\]/g, value => "\\" + value) + "%";
          folderBinds.push(term, term, term, term);
        }
        const clause = folderWhere.length ? "WHERE " + folderWhere.join(" AND ") : "";
        const rows = await env.DB.prepare(`
          SELECT q.program, q.academic_year, q.subject, q.topic,
            COUNT(*) AS total,
            SUM(CASE WHEN e.verification_status = 'unreviewed' THEN 1 ELSE 0 END) AS unreviewed,
            SUM(CASE WHEN e.verification_status = 'approved' THEN 1 ELSE 0 END) AS approved,
            SUM(CASE WHEN e.verification_status = 'rejected' THEN 1 ELSE 0 END) AS rejected
          FROM ai_explanations e
          INNER JOIN questions q ON q.question_hash = e.question_hash
          ${clause}
          GROUP BY q.program, q.academic_year, q.subject, q.topic
          ORDER BY LOWER(q.program), CAST(q.academic_year AS INTEGER), LOWER(q.subject), LOWER(q.topic)
        `).bind(...folderBinds).all();
        const folders = (rows?.results || []).map(row => ({
          program: String(row.program || ""),
          year: Number(row.academic_year) || 0,
          subject: String(row.subject || ""),
          topic: String(row.topic || ""),
          total: Math.max(0, Number(row.total) || 0),
          unreviewed: Math.max(0, Number(row.unreviewed) || 0),
          approved: Math.max(0, Number(row.approved) || 0),
          rejected: Math.max(0, Number(row.rejected) || 0)
        }));
        return json({ ok: true, folders, summary, status, query: search });
      } catch (error) {
        console.error("DrMCQ AI explanation folders failed:", error);
        return json({ error: "Could not load AI explanation folders." }, 502);
      }
    }

    const program = String(url.searchParams.get("program") || "").trim();
    const year = Number(url.searchParams.get("year"));
    const subject = String(url.searchParams.get("subject") || "").trim();
    const topic = String(url.searchParams.get("topic") || "").trim();
    if (!program || !Number.isInteger(year) || year < 1 || !subject || !topic) {
      return json({ error: "TOPIC_REQUIRED", message: "Open a programme, year, subject and topic folder before loading explanations." }, 400);
    }
    where.push("q.program = ?", "q.academic_year = ?", "q.subject = ?", "q.topic = ?");
    binds.push(program, year, subject, topic);
    const clause = "WHERE " + where.join(" AND ");
    const limit = Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 30));
    const offset = Math.max(0, Math.min(1000000, Number(url.searchParams.get("offset")) || 0));
    try {
      const [rows, totalRow] = await Promise.all([
        env.DB.prepare(`
          SELECT e.explanation_id, e.question_hash, e.model_id, e.prompt_version,
            e.explanation_json, e.verification_status, e.reviewed_by_uid,
            e.reviewed_at, e.created_at,
            (SELECT COUNT(*) FROM ai_explanation_reports r WHERE r.explanation_id = e.explanation_id AND r.review_state = 'open') AS report_count,
            q.program, q.academic_year, q.subject, q.topic, q.question_text,
            q.options_json, q.correct_option_index
          FROM ai_explanations e
          INNER JOIN questions q ON q.question_hash = e.question_hash
          ${clause}
          ORDER BY e.created_at DESC
          LIMIT ? OFFSET ?
        `).bind(...binds, limit, offset).all(),
        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM ai_explanations e
          INNER JOIN questions q ON q.question_hash = e.question_hash
          ${clause}
        `).bind(...binds).first()
      ]);
      const resultRows = rows?.results || [];
      const explanationIds = resultRows.map(row => String(row.explanation_id || "")).filter(Boolean);
      const reportMap = new Map();
      if (explanationIds.length) {
        const placeholders = explanationIds.map(() => "?").join(", ");
        const reportRows = await env.DB.prepare(`
          SELECT explanation_id, reason, details, created_at
          FROM ai_explanation_reports
          WHERE explanation_id IN (${placeholders}) AND review_state = 'open'
          ORDER BY created_at DESC
        `).bind(...explanationIds).all();
        for (const report of reportRows?.results || []) {
          const key = String(report.explanation_id || "");
          if (!reportMap.has(key)) reportMap.set(key, []);
          reportMap.get(key).push({
            reason: String(report.reason || "incorrect"),
            details: String(report.details || ""),
            createdAt: String(report.created_at || "")
          });
        }
      }
      const explanations = resultRows.map(row => {
        let explanation = {};
        try { explanation = JSON.parse(row.explanation_json || "{}"); } catch {}
        let options = [];
        try { options = JSON.parse(row.options_json || "[]"); } catch {}
        return {
          explanationId: row.explanation_id,
          questionHash: row.question_hash,
          model: row.model_id,
          promptVersion: row.prompt_version,
          text: String(explanation.text || explanation.explanation || ""),
          correctAnswer: String(explanation.correctAnswer || ""),
          program: row.program,
          year: Number(row.academic_year),
          subject: row.subject,
          topic: row.topic,
          question: row.question_text,
          options,
          correctOption: Number(row.correct_option_index),
          verificationStatus: row.verification_status,
          reportCount: Math.max(0, Number(row.report_count) || 0),
          reports: reportMap.get(String(row.explanation_id || "")) || [],
          reviewedAt: row.reviewed_at,
          createdAt: row.created_at
        };
      });
      const total = Math.max(0, Number(totalRow?.total) || 0);
      return json({
        ok: true, explanations, summary, total, limit, offset,
        hasMore: offset + explanations.length < total,
        folder: { program, year, subject, topic }, status
      });
    } catch (error) {
      console.error("DrMCQ AI explanation topic list failed:", error);
      return json({ error: "Could not load explanations in this topic." }, 502);
    }
  }
  if (action !== "health") return json({ error: "INVALID_ACTION" }, 400);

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

async function appendAiReviewAuditEvent(env, user, explanationId, action, metadata = {}) {
  if (!env.DB || typeof env.DB.prepare !== "function") throw new Error("ADMIN_AUDIT_UNAVAILABLE");
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS admin_audit_events (
      event_id TEXT PRIMARY KEY,
      actor_uid TEXT NOT NULL,
      actor_email TEXT,
      action TEXT NOT NULL,
      resource_type TEXT,
      resource_id TEXT,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `).run();
  await env.DB.prepare(`
    INSERT INTO admin_audit_events
      (event_id, actor_uid, actor_email, action, resource_type, resource_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    crypto.randomUUID(),
    user.uid,
    String(user.email || "").slice(0, 254),
    "ai-explanation." + String(action || "review").slice(0, 40),
    "ai-explanation",
    explanationId,
    JSON.stringify(metadata).slice(0, 500),
    new Date().toISOString()
  ).run();
}

export async function onRequestPost({ request, env }) {
  const auth = await authorizeRegisteredRequest(request, env);
  if (auth.response) return auth.response;
  const admin = auth.user.isAdmin === true;
  if (!env.DB || typeof env.DB.prepare !== "function") return json({ error: "D1_BINDING_MISSING" }, 503);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return json({ error: "JSON_REQUIRED" }, 415);
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400); }
  if (body?.action === "report") {
    const explanationId = String(body.explanationId || "");
    const reason = String(body.reason || "incorrect");
    const details = typeof body.details === "string" ? body.details.trim().slice(0, 500) : "";
    if (!/^[A-Za-z0-9-]{20,64}$/.test(explanationId) || !["incorrect", "unclear", "unsafe"].includes(reason)) {
      return json({ error: "INVALID_REPORT", message: "Choose a valid explanation and report reason." }, 400);
    }
    const rate = await enforceUserRateLimit(env, "ai-explanation-report:" + auth.user.uid, 10, 86400);
    if (!rate.allowed) return json({ error: "REPORT_RATE_LIMITED", message: "You have reached today's explanation report limit." }, rate.status || 429);
    try {
      await ensureReportTable(env.DB);
      const explanation = await env.DB.prepare("SELECT explanation_id FROM ai_explanations WHERE explanation_id = ? AND verification_status != 'rejected'").bind(explanationId).first();
      if (!explanation) return json({ error: "EXPLANATION_NOT_FOUND", message: "This explanation is no longer available." }, 404);
      const result = await env.DB.prepare(`
        INSERT INTO ai_explanation_reports
          (report_id, explanation_id, reporter_uid, reason, details, created_at, review_state, reviewed_by_uid, reviewed_at)
        VALUES (?, ?, ?, ?, ?, ?, 'open', NULL, NULL)
        ON CONFLICT (explanation_id, reporter_uid) DO UPDATE SET
          reason = excluded.reason,
          details = excluded.details,
          created_at = excluded.created_at,
          review_state = 'open',
          reviewed_by_uid = NULL,
          reviewed_at = NULL
      `).bind(crypto.randomUUID(), explanationId, auth.user.uid, reason, details, new Date().toISOString()).run();
      return json({ ok: true, alreadyReported: false });
    } catch (error) {
      console.error("DrMCQ explanation report could not be saved:", error);
      return json({ error: "REPORT_UNAVAILABLE", message: "Your report could not be saved. Please try again." }, 503);
    }
  }
  if (!admin) return json({ error: "ADMIN_REQUIRED" }, 403);
  try { await ensureReportTable(env.DB); }
  catch (error) {
    console.error("DrMCQ explanation review table is unavailable:", error);
    return json({ error: "AI_LIBRARY_UNAVAILABLE", message: "The explanation review queue is unavailable." }, 503);
  }
  const explanationId = String(body?.explanationId || "");
  if (!/^[A-Za-z0-9-]{20,64}$/.test(explanationId)) {
    return json({ error: "INVALID_EXPLANATION_ID", message: "Choose a valid shared explanation." }, 400);
  }
  if (body?.action === "edit") {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (text.length < 30 || text.length > 5000) {
      return json({ error: "INVALID_EXPLANATION_TEXT", message: "The edited explanation must contain between 30 and 5,000 characters." }, 400);
    }
    const editedAt = new Date().toISOString();
    try {
      const existing = await env.DB.prepare(
        "SELECT explanation_json FROM ai_explanations WHERE explanation_id = ? LIMIT 1"
      ).bind(explanationId).first();
      if (!existing) return json({ error: "EXPLANATION_NOT_FOUND" }, 404);
      let explanationData = {};
      try { explanationData = JSON.parse(existing.explanation_json || "{}"); } catch {}
      const updatedExplanation = {
        ...explanationData,
        text,
        adminEditedAt: editedAt,
        adminEditedBy: auth.user.uid
      };
      await appendAiReviewAuditEvent(env, auth.user, explanationId, "edit", { textLength: text.length });
      const updated = await env.DB.prepare(`
        UPDATE ai_explanations
        SET explanation_json = ?, updated_at = ?
        WHERE explanation_id = ?
        RETURNING explanation_id, verification_status
      `).bind(JSON.stringify(updatedExplanation), editedAt, explanationId).first();
      if (!updated) return json({ error: "EXPLANATION_NOT_FOUND" }, 404);
      return json({ ok: true, explanationId: updated.explanation_id, status: updated.verification_status, editedAt });
    } catch (error) {
      console.error("DrMCQ AI explanation edit failed:", error);
      return json({ error: "Could not save the edited explanation." }, 502);
    }
  }
  const status = String(body?.status || "");
  if (!/^[A-Za-z0-9-]{20,64}$/.test(explanationId) || !["approved", "rejected"].includes(status)) {
    return json({ error: "INVALID_REVIEW", message: "Choose an explanation and approve or reject it." }, 400);
  }
  const reviewedAt = new Date().toISOString();
  try {
    await appendAiReviewAuditEvent(env, auth.user, explanationId, "review", { status });
  } catch (error) {
    console.error("DrMCQ AI library audit log unavailable:", error);
    return json({ error: "ADMIN_AUDIT_UNAVAILABLE", message: "The audit log is unavailable. No review change was made." }, 503);
  }
  try {
    const writes = await env.DB.batch([
      env.DB.prepare(`
        UPDATE ai_explanations
        SET verification_status = ?, reviewed_by_uid = ?, reviewed_at = ?, updated_at = ?
        WHERE explanation_id = ?
        RETURNING explanation_id, verification_status, reviewed_at
      `).bind(status, auth.user.uid, reviewedAt, reviewedAt, explanationId),
      env.DB.prepare(`
        UPDATE ai_explanation_reports
        SET review_state = 'resolved', reviewed_by_uid = ?, reviewed_at = ?
        WHERE explanation_id = ? AND review_state = 'open'
      `).bind(auth.user.uid, reviewedAt, explanationId)
    ]);
    const result = writes?.[0]?.results?.[0] || null;
    if (!result) return json({ error: "EXPLANATION_NOT_FOUND" }, 404);
    return json({
      ok: true,
      explanationId: result.explanation_id,
      status: result.verification_status,
      reviewedAt: result.reviewed_at,
      reportsResolved: Number(writes?.[1]?.meta?.changes) || 0
    });
  } catch (error) {
    console.error("DrMCQ AI explanation review failed:", error);
    return json({ error: "Could not save the explanation review." }, 502);
  }
}
