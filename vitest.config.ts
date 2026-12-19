import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import FnReporter from "./tests/fnReporter.mjs";

/**
 * vitest 配置（cloudflare-workers）：
 *  - cloudflareTest() 作 Vite 插件注入 workers 运行时池（@cloudflare/vitest-plugin 1.x 新 API）。
 *    旧的 @cloudflare/vitest-pool-workers / defineWorkersConfig 已弃用，禁回退。
 *  - FnReporter 仍跑在 node 主进程：落 .state/trace.json 用 node:fs，不受 workers pool 影响
 *    （2026-12-19 spike 实测：reporter 零改动直接可用）。
 *  - TRACE_MAP=1 才落盘（trace_cmd 传，node-service / react-ts 同款职责切分）。
 *
 * 坑：package.json 缺 "type": "module" 时本配置加载直接失败（failed to load config）——
 * 插件是 ESM-only。详见 mold/adapters/cloudflare-workers/README.md。
 */
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.toml" } })],
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    reporters: ["default", new FnReporter()],
  },
});
