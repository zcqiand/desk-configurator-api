/** 测试用 DDL：与 migrations/0001_init.sql 同构（workers 运行时隔离存储）。 */
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS configs (
    id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rfqs (
    request_id TEXT PRIMARY KEY,
    config_id TEXT NOT NULL,
    buyer_email TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    snapshot_key TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (config_id) REFERENCES configs(id)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_rfqs_config_id ON rfqs(config_id)",
  `CREATE TABLE IF NOT EXISTS qq_targets (
    scene TEXT NOT NULL,
    target_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scene, target_id)
  )`,
];

export async function applySchema(db: D1Database): Promise<void> {
  await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
}
