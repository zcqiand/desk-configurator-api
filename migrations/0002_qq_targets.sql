-- 0002_qq_targets.sql — QQ 回调事件观察到的会话 target（仅用于运营侧查 openid）
-- 发消息目标以 env QQ_NOTIFY_TARGET 显式配置为准，本表不参与发送决策。

CREATE TABLE IF NOT EXISTS qq_targets (
  scene TEXT NOT NULL,
  target_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scene, target_id)
);
