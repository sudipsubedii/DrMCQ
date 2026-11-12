-- DrMCQ Production D1 schema
-- Apply only to the dedicated Cloudflare D1 database:
-- drmcq-production-db (58fb15bd-fa1c-42ba-9bc7-1b48bacb8d1b).
-- Preview uses a separate database and migration copy.

CREATE TABLE IF NOT EXISTS questions (
  question_hash TEXT PRIMARY KEY,
  bank_id TEXT,
  source_question_id TEXT,
  program TEXT NOT NULL,
  academic_year INTEGER NOT NULL,
  subject TEXT NOT NULL,
  topic TEXT NOT NULL,
  question_text TEXT NOT NULL,
  options_json TEXT NOT NULL CHECK (json_valid(options_json)),
  correct_option_index INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ai_explanations (
  explanation_id TEXT PRIMARY KEY,
  question_hash TEXT NOT NULL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  explanation_json TEXT NOT NULL CHECK (json_valid(explanation_json)),
  verification_status TEXT NOT NULL DEFAULT 'unreviewed',
  reviewed_by_uid TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (question_hash) REFERENCES questions(question_hash) ON DELETE CASCADE,
  UNIQUE (question_hash, prompt_version)
);

CREATE TABLE IF NOT EXISTS generation_queue (
  job_id TEXT PRIMARY KEY,
  question_hash TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  lock_token TEXT,
  locked_until TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  request_count INTEGER NOT NULL DEFAULT 1,
  requested_by_uid TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (question_hash) REFERENCES questions(question_hash) ON DELETE CASCADE,
  UNIQUE (question_hash, prompt_version)
);

CREATE TABLE IF NOT EXISTS ai_daily_usage (
  usage_date TEXT NOT NULL,
  model_id TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  neurons_used INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (usage_date, model_id)
);

CREATE TABLE IF NOT EXISTS ai_service_config (
  config_id INTEGER PRIMARY KEY CHECK (config_id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  daily_neuron_limit INTEGER NOT NULL DEFAULT 9000,
  warning_neuron_threshold INTEGER NOT NULL DEFAULT 8000,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Ensure the AI library health check sees its default service configuration immediately.
INSERT OR IGNORE INTO ai_service_config (config_id) VALUES (1);

CREATE TABLE IF NOT EXISTS ai_user_daily_usage (
  usage_date TEXT NOT NULL,
  user_id TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (usage_date, user_id)
);

CREATE TABLE IF NOT EXISTS api_rate_limits (
  bucket_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE TABLE IF NOT EXISTS source_references (
  source_id TEXT PRIMARY KEY,
  explanation_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  publisher TEXT,
  edition TEXT,
  chapter TEXT,
  page_reference TEXT,
  doi TEXT,
  source_url TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (explanation_id) REFERENCES ai_explanations(explanation_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS admin_audit_events (
  event_id TEXT PRIMARY KEY,
  actor_uid TEXT NOT NULL,
  actor_email TEXT,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_explanations_status_created
  ON ai_explanations (verification_status, created_at);
CREATE INDEX IF NOT EXISTS idx_generation_queue_status_updated
  ON generation_queue (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_questions_bank_year
  ON questions (bank_id, academic_year);
CREATE INDEX IF NOT EXISTS idx_source_references_explanation
  ON source_references (explanation_id);
