import { Hono } from "hono";

/**
 * Hono 应用 + Workers 绑定类型。
 * Cloudflare.Env 的全局声明在 src/env.d.ts（`wrangler types` 可再生成，别手改出冲突）。
 */
export interface Env {
  DB: D1Database;
}

const app = new Hono<{ Bindings: Env }>();

/** 健康探针（GET /healthz → {"ok":true}，与 node-service 栈探活契约同形）。 */
app.get("/healthz", (c) => c.json({ ok: true }));

export default app;
