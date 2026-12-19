import { createApp } from "./app";
import type { AppEnv } from "./app-env";

export type { AppEnv };

/**
 * Workers 入口：Hono 应用由 createApp 装配（路由与依赖注入见 src/app.ts）。
 * 绑定与密钥走 src/env.ts fail-fast，缺值即 500 server_misconfigured，禁默认值兜底。
 * 数据库结构见 migrations/0001_init.sql（wrangler d1 migrations apply）。
 */
export default createApp();
