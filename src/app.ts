import { Hono } from "hono";
import type { AppEnv } from "./app-env";
import { ConfigError, requireBinding, requireSecret } from "./app-env";
import type { FetchLike } from "./notify";
import { notifyRfq } from "./notify";
import {
  extractCallbackTarget,
  parseNotifyTarget,
  signCallbackValidation,
  verifyCallbackSignature,
} from "./qq";
import { rfqRequestSchema } from "./rfq-schema";

export type AppDeps = {
  fetchImpl?: FetchLike;
  now?: () => Date;
};

type ExistingRfqRow = {
  request_id: string;
  config_id: string;
  snapshot_key: string | null;
};

type ConfigRow = {
  id: string;
  config_json: string;
  created_at: string;
};

function decodePngDataUrl(dataUrl: string): Uint8Array {
  const commaIndex = dataUrl.indexOf(",");
  const base64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function createApp(deps: AppDeps = {}) {
  const fetchImpl: FetchLike = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => new Date());
  const app = new Hono<{ Bindings: AppEnv }>();

  app.onError((err, c) => {
    if (err instanceof ConfigError) {
      return c.json({ error: "server_misconfigured", message: err.message }, 500);
    }
    return c.json({ error: "internal_error", message: "服务器内部错误" }, 500);
  });

  /** 健康探针（与 node-service 栈探活契约同形）。 */
  app.get("/healthz", (c) => c.json({ ok: true }));

  /** QQ 机器人回调：op=13 地址校验（Ed25519 签名应答）；op=0 事件验签后记录会话 target 并回 ACK。 */
  app.post("/qq/callback", async (c) => {
    const raw = await c.req.text();
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    if (payload === null || typeof payload !== "object") {
      return c.json({ error: "invalid_payload" }, 400);
    }
    const body = payload as { op?: unknown; t?: unknown; d?: unknown };
    if (body.op === 13) {
      const secret = requireSecret(c.env, "QQ_BOT_APP_SECRET");
      const d = (body.d ?? {}) as { plain_token?: unknown; event_ts?: unknown };
      if (typeof d.plain_token !== "string" || typeof d.event_ts !== "string") {
        return c.json({ error: "invalid_payload" }, 400);
      }
      return c.json({
        plain_token: d.plain_token,
        signature: signCallbackValidation(secret, d.plain_token, d.event_ts),
      });
    }
    if (body.op !== 0) {
      return c.json({ error: "unsupported_op" }, 400);
    }
    const secret = requireSecret(c.env, "QQ_BOT_APP_SECRET");
    const signature = c.req.header("X-Signature-Ed25519");
    const timestamp = c.req.header("X-Signature-Timestamp");
    if (
      !signature ||
      !timestamp ||
      !verifyCallbackSignature(secret, timestamp, raw, signature)
    ) {
      return c.json({ error: "invalid_signature" }, 401);
    }
    const db = requireBinding(c.env, "DB");
    const target = extractCallbackTarget(body.t, body.d);
    if (target !== null) {
      await db
        .prepare(
          "INSERT INTO qq_targets (scene, target_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(scene, target_id) DO UPDATE SET updated_at = excluded.updated_at",
        )
        .bind(target.scene, target.id, now().toISOString())
        .run();
    }
    return c.json({ op: 12, d: 0 });
  });

  app.post("/api/rfq", async (c) => {
    // 1) env fail-fast：绑定与密钥缺失在任何副作用之前失败，禁默认值兜底。
    const db = requireBinding(c.env, "DB");
    const snapshots = requireBinding(c.env, "SNAPSHOTS");
    requireSecret(c.env, "RESEND_API_KEY");
    requireSecret(c.env, "RFQ_FROM_EMAIL");
    requireSecret(c.env, "QQ_BOT_APP_ID");
    requireSecret(c.env, "QQ_BOT_APP_SECRET");
    parseNotifyTarget(requireSecret(c.env, "QQ_NOTIFY_TARGET"));

    // 2) 解析与校验请求体。
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const parsed = rfqRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "validation_error",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }
    const rfq = parsed.data;
    const createdAt = now().toISOString();

    // 3) 幂等：同 requestId 重放直接返回既有结果，不重复落库/写 R2/发通知。
    const existing = await db
      .prepare(
        "SELECT request_id, config_id, snapshot_key FROM rfqs WHERE request_id = ?",
      )
      .bind(rfq.requestId)
      .first<ExistingRfqRow>();
    if (existing) {
      return c.json(
        {
          rfqId: existing.request_id,
          configId: existing.config_id,
          snapshotKey: existing.snapshot_key,
          duplicate: true,
        },
        200,
      );
    }

    const configId = rfq.configId ?? crypto.randomUUID();

    // 4) 快照入 R2（可选）。
    let snapshotKey: string | null = null;
    if (rfq.snapshotDataUrl) {
      snapshotKey = `snapshots/${configId}.png`;
      await snapshots.put(snapshotKey, decodePngDataUrl(rfq.snapshotDataUrl), {
        httpMetadata: { contentType: "image/png" },
      });
    }

    // 5) 配置快照与询盘记录入 D1。
    await db.batch([
      db
        .prepare("INSERT INTO configs (id, config_json, created_at) VALUES (?, ?, ?)")
        .bind(configId, JSON.stringify(rfq.config), createdAt),
      db
        .prepare(
          "INSERT INTO rfqs (request_id, config_id, buyer_email, payload_json, snapshot_key, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(
          rfq.requestId,
          configId,
          rfq.buyer.email,
          JSON.stringify(rfq),
          snapshotKey,
          createdAt,
        ),
    ]);

    // 6) 通知投递：数据已落库，单渠道失败只记状态不丢询盘。
    const notifications = await notifyRfq(c.env, rfq, rfq.requestId, configId, fetchImpl);

    return c.json(
      {
        rfqId: rfq.requestId,
        configId,
        snapshotKey,
        duplicate: false,
        notifications,
      },
      201,
    );
  });

  app.get("/api/config/:id", async (c) => {
    const db = requireBinding(c.env, "DB");
    const id = c.req.param("id");
    if (id === "") {
      return c.json({ error: "invalid_id" }, 400);
    }
    const row = await db
      .prepare("SELECT id, config_json, created_at FROM configs WHERE id = ?")
      .bind(id)
      .first<ConfigRow>();
    if (!row) {
      return c.json({ error: "not_found" }, 404);
    }
    let config: unknown = null;
    try {
      config = JSON.parse(row.config_json);
    } catch {
      config = null;
    }
    return c.json({ configId: row.id, config, createdAt: row.created_at });
  });

  return app;
}
