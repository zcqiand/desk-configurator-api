-- 0001_init.sql — 配置快照（configs）与询盘记录（rfqs）
-- 应用：wrangler d1 migrations apply desk-configurator-api-db --local|--remote

CREATE TABLE IF NOT EXISTS configs (
  id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfqs (
  request_id TEXT PRIMARY KEY,
  config_id TEXT NOT NULL,
  buyer_email TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  snapshot_key TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (config_id) REFERENCES configs(id)
);

CREATE INDEX IF NOT EXISTS idx_rfqs_config_id ON rfqs(config_id);
