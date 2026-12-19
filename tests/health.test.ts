import { exports as workerExports } from "cloudflare:workers";
import { expect, test } from "vitest";

/**
 * 工程设施测试不挂业务 fn-ID（tests/fn.ts 纪律）；
 * 各域端点测试用 fnTest 挂 ID。
 *
 * workers 运行时拿入口用 `import { exports } from "cloudflare:workers"`
 * ——旧的 cloudflare:test 的 env / SELF 已 deprecated，禁回退（见 adapter README）。
 */
test("GET /healthz 返回 200 {ok:true}", async () => {
  const app = workerExports.default;
  const res = await app.fetch(new Request("https://placeholder.local/healthz"));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});
