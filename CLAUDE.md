# CLAUDE.md — 升降桌 3D 选配询盘站（后端）

> 书稿配套仓 + harness 门禁仓双身份。入口，不是手册。L0 门强制上限 60 行。
> 本仓为《（书稿信息待补）》案例（待补）（升降桌 3D 选配询盘站（后端））的可运行配套工程，是书稿代码块的 **source of truth**。

## 1. 项目定位

升降桌 3D 选配询盘站（后端）（`desk-configurator-api`，技术栈 `cloudflare-workers`）。一句话定位见 README.md。

## 2. 铁律

- **TDD**：每个模块先写失败测试 → 跑确认失败 → 实现 → 跑确认绿 → commit
- **版本钉死**：依赖与 `version-lock.json` 的 `version_lock` 一致；不引入 lock 外的库
- **tag 即放行**：全量回归绿后打 `v<MAJOR>.<MINOR>.<PATCH>-<YYYYMMDD>`（如 `v0.3.54-20260826`）
- **mock-friendly**：安装 + 测试必须在无 Key、无 Docker、无网下全绿
- **功能清单是锚点**：改 `docs/functions/function-tree.md` 走 `/tree-change` 提案，由人批准；
  改功能与改功能清单必须同一个 commit；废弃只改状态，编号永不复用；禁止给 skip 的测试挂功能 ID

- 禁止 any 与 @ts-ignore（除非附 ADR 说明）
- 禁止 env 键写默认值兜底——workers binding / D1 / R2 缺值 fail-fast（suite-hard-rules §1）
- npm 依赖一律走 registry.npmmirror.com
- 禁 cloudflare:test 的 env / SELF（已 deprecated）——新写法用 cloudflare:workers 模块
- 禁止引入已弃用的 @cloudflare/vitest-pool-workers——用 @cloudflare/vitest-plugin
- 禁止绕过 shared 契约生成物手写 API 面（suite-hard-rules §4）

## 3. 技术栈与版本（钉死于 version-lock.json）

Cloudflare Workers 边缘后端（Hono 5 + TypeScript strict + Vitest 4 workers 运行时（@cloudflare/vitest-plugin 1.x）+ ESLint + Prettier + D1/R2 绑定）。trace 走 node-service/react-ts 同款 fnTest/FnReporter：vitest.config.ts 用 cloudflareTest() 作 Vite 插件挂 reporters，TRACE_MAP=1 时写 .state/trace.json，skip 测试 fns 源头抹空；reporter 跑在 node 主进程，node:fs 写盘不受 workers pool 影响（2026-12-19 spike 实测）。workers 运行时无 process.env——绑定走 wrangler.toml，密钥走 wrangler secret，缺值 fail-fast 禁默认兜底。npm 依赖一律走 registry.npmmirror.com。本栈非家族：无家族端口/域名/env 值表可抄。。明细见 `version-lock.json` 与 README.md 技术栈表。

门禁命令见 `.harness/stack.json`。**不要改它来让门变松。**

## 4. 验收

- 在 **suite 根目录** 跑 `python scripts/gate.py -p desk-configurator-api`；exit 0 才算完成
- 本地命令见 README.md「快速开始」

## 5. 指向别处

- 功能清单（唯一锚点） → `docs/functions/function-tree.md`
- 需求 → 任务 → 功能影响 → `docs/requirements/`
- 流程/设计 与功能对齐 → `docs/design/`（人评审，机器只查引用）
- 决策背景 → `docs/adr/`；编码细则 → `docs/conventions/`（不进主上下文）
- 待办与迭代方向 → `PLAN.md`；版本变更 → `CHANGELOG.md`

## 6. 工作循环

0. **开工前分诊**：先过 `using-skills`，把激活 skill 的清单落成 todo。
   顺序：规格(brainstorming)→计划(writing-plans)→测试先红(red-first)→实现(executing-plans)
1. 读 `.state/session.json` 恢复上下文
2. 最小改动
3. 跑 `python scripts/gate.py -p desk-configurator-api`；exit 1 回到第 2 步；exit 2 停下问人
4. `/handoff` 更新 `.state/session.json`
