# REQ-2026-001 询盘闭环：RFQ 接收、幂等、配置还原、D1/R2 存取与通知投递

| 项 | 值 |
|---|---|
| 提出人 | 用户（立项计划 _work/2026-12-19-desk-configurator-plan.md B5） |
| 提出日期 | 2026-12-19 |
| 优先级 | P0 |
| 状态 | 已完成 |
| 关联 ADR | — |

## 1. 需求描述

> 原话（计划书 B5）：api 仓：`POST /api/rfq`（配置 JSON + 快照 + 采购商字段 → D1 入库 → R2 存快照 → Resend 发确认信 → 飞书/企微/Telegram 卡片）；`GET /api/config/:id`（业务员配置还原链接）。幂等：RFQ 提交带客户端生成的 request-id，重放不重复发信。env 键全部 fail-fast（`RESEND_API_KEY` / R2 凭据 / D1 binding 缺失即启动报错，禁默认值兜底 —— suite-hard-rules §1）。前端经 route handler 代理（D3=A）。验证：本地 wrangler 起服 + 真实提交一次，收件箱与通知群双达。

理解：落地 api 仓 M01/M02/M03 全部功能（F 级），无 key、无网可测：

1. `POST /api/rfq`：zod 校验 → 幂等查重 → R2 存快照（data URL PNG）→ D1 写 `configs` + `rfqs` → Resend 发采购商确认邮件 + 销售侧 webhook 卡片；
2. `GET /api/config/:id`：按配置 ID 返回已存配置快照 JSON（404 语义）；
3. 幂等：同一 `requestId` 重放返回 200 + `duplicate: true`，不重复落库、不写 R2、不重发通知；
4. env fail-fast：绑定 `DB` / `SNAPSHOTS` 与密钥 `RESEND_API_KEY` / `RFQ_FROM_EMAIL` / `RFQ_NOTIFY_WEBHOOK_URL` 缺失时在副作用之前返回 500 `server_misconfigured`，并指名缺失键；不写默认值兜底；
5. 通知通过可注入 `fetchImpl` 发送（生产默认全局 fetch），测试用 stub 断言出站请求，无网全绿。

### 澄清记录

| 疑问 | 澄清结论 | 澄清人 | 日期 |
|---|---|---|---|
| 飞书/企微/Telegram 三渠道怎么统一？ | 统一出站 webhook（`RFQ_NOTIFY_WEBHOOK_URL`）+ 通用询盘卡片 JSON；渠道侧格式转换由 webhook 端点/适配层承担（B8 按实际渠道配置） | 计划书 B5 + 单端点简化 | 2026-12-19 |
| 通知失败是否丢询盘？ | 不丢：先落库落 R2，再投递通知；单渠道失败只影响 `notifications` 状态字段（`sent`/`failed`），仍返回 201 | B2B 线索优先原则 | 2026-12-19 |
| 幂等键是什么？ | 请求体 `requestId`（字符串 ≥8 字符，客户端生成）；重放返回 200 `duplicate:true` 且不重发通知 | 计划书 B5 | 2026-12-19 |
| 快照怎么传？ | 请求体可选 `snapshotDataUrl`（`data:image/png;base64,...`），存 R2 键 `snapshots/<configId>.png`；无快照则 `snapshotKey=null` | 与前端 `captureSnapshot` 产物一致 | 2026-12-19 |
| 没有 Resend / 渠道账号怎么验证？ | 测试注入 stub fetch 断言两路出站（Resend 邮件 + webhook 卡片）与失败降级；真实送达 + wrangler 起服留 B8/人工验证 | 项目铁律 mock-friendly | 2026-12-19 |
| 数据库表结构在哪？ | `migrations/0001_init.sql`（wrangler d1 migrations 用）；测试内用同构 DDL 建表（workers 运行时隔离存储） | D1 迁移约定 | 2026-12-19 |
| 测试挂什么 ID？ | 挂 M01/M02/M03 的 F 级 ID；I 级子项（接口/查询）待验收后另提 tree-change 拆分 | 与 web 仓一致 | 2026-12-19 |

## 2. 验收标准

| 编号 | 场景（给定） | 操作（当） | 预期（则） |
|---|---|---|---|
| AC-1 | 合法 RFQ（requestId、config、buyer、PNG snapshotDataUrl）与完整 env | POST /api/rfq | 201；返回 rfqId、configId、snapshotKey=`snapshots/<configId>.png`、duplicate=false、notifications 两路 sent |
| AC-2 | 同 AC-1 | 检查 D1 与 R2 | `configs` 与 `rfqs` 各新增 1 行（buyer_email/ config_json/ payload_json/ snapshot_key 正确）；R2 对象存在且 contentType=image/png、内容非空 |
| AC-3 | 同 AC-1 | 检查 stub 出站 | 调 Resend `POST https://api.resend.com/emails`：Authorization Bearer=密钥、body.to 含采购商邮箱、from=RFQ_FROM_EMAIL、正文含 rfqId/configId；再调 webhook：body 含 rfqId、configId、buyerEmail、country、quantity、plugStandard、oemBranding |
| AC-4 | 已成功提交的 requestId | 原样重放 POST /api/rfq | 200、duplicate=true、rfqId/configId 与首次一致；rfqs 行数仍为 1；出站调用次数不增加（不重发） |
| AC-5 | 请求体非法（邮箱格式错/缺 requestId/快照非 PNG/非法 JSON） | POST /api/rfq | 400；error 为 validation_error（附带 issues 路径）或 invalid_json；不写库不发通知 |
| AC-6 | 缺任一绑定/密钥（DB、SNAPSHOTS、RESEND_API_KEY、RFQ_FROM_EMAIL、RFQ_NOTIFY_WEBHOOK_URL） | POST /api/rfq | 500；error=server_misconfigured 且 message 指名缺失键；无落库、无 R2 写入、无出站调用 |
| AC-7 | Resend 返回 500 / webhook 返回 200 | POST /api/rfq | 201；notifications.buyerEmail=failed、salesNotify=sent；询盘仍已落库 |
| AC-8 | 请求不带 snapshotDataUrl | POST /api/rfq | 201；snapshotKey=null；不写 R2；通知照发 |
| AC-9 | 请求带 configId | POST /api/rfq | 响应的 configId 沿用请求值；GET /api/config/<configId> 返回 200 与提交时 config 深度相等、createdAt 为 ISO 串 |
| AC-10 | 不存在的配置 ID | GET /api/config/unknown-id | 404；error=not_found |
| AC-11 | 只有 DB 绑定、无密钥 env | GET /api/config/<id> | 200（查询接口不依赖通知密钥） |

## 3. 任务拆解

| 任务 ID | 任务描述 | 类型 | 负责人 | 预估 | 状态 |
|---|---|---|---|---|---|
| T-1 | 环境与依赖注入基线：src/app-env.ts（AppEnv + requireBinding/requireSecret + ConfigError；原拟 src/env.ts，因与 env.d.ts 同名冲突改名） | 实现 | 模型 | 0.3h | 已完成 |
| T-2 | 请求校验 src/rfq-schema.ts（zod）与通知投递 src/notify.ts（Resend + webhook 卡片） | 实现 | 模型 | 0.5h | 已完成 |
| T-3 | 路由 src/app.ts（POST /api/rfq、GET /api/config/:id、fail-fast 错误映射）与 src/index.ts 装配 | 实现 | 模型 | 0.5h | 已完成 |
| T-4 | wrangler.toml 加 R2 绑定、src/env.d.ts 补 SNAPSHOTS、migrations/0001_init.sql | 实现 | 模型 | 0.3h | 已完成 |
| T-5 | 先红后绿测试 tests/rfq.test.ts + tests/config-restore.test.ts（挂 M01/M02/M03 F 级 ID） | 测试 | 模型 | 1h | 已完成 |

## 4. 功能影响（需求与功能对齐的唯一位置）

| 功能 ID | 功能名称 | 影响类型 | 说明 | 关联任务 |
|---|---|---|---|---|
| M01.F01 | RFQ 接收（POST /api/rfq） | 新增 | zod 校验 + 落库 + 快照 + 触发通知 | T-2 / T-3 / T-5 |
| M01.F02 | 幂等（request-id 重放不重发） | 新增 | 按 requestId 查重，重放返回 duplicate:true 不重复副作用 | T-3 / T-5 |
| M01.F03 | 配置还原（GET /api/config/:id） | 新增 | 按配置 ID 返回已存配置快照 JSON 与创建时间，404 语义 | T-3 / T-5 |
| M02.F01 | 配置快照入库（D1） | 新增 | configs / rfqs 两表批量写入 | T-3 / T-4 / T-5 |
| M02.F02 | 快照对象存储（R2） | 新增 | PNG data URL 解码后写入 R2 对象 | T-3 / T-4 / T-5 |
| M03.F01 | 采购商确认邮件（Resend） | 新增 | 出站 Resend API，失败降级为 failed 不阻断落库 | T-2 / T-5 |
| M03.F02 | 销售侧通知（飞书/企微/Telegram） | 新增 | 通用 webhook 询盘卡片出站，失败降级 | T-2 / T-5 |

## 5. 流程影响

无（流程对齐表待 B7 前端落地页并入主流程后补）。

## 6. 风险与回滚

| 风险 | 影响面 | 缓解 | 回滚方式 |
|---|---|---|---|
| 真实 Resend/渠道 webhook 未在本环境实测 | M03 | stub 断言出站请求形状与失败降级；B8 用真实密钥 + wrangler dev 实测 | 回退 provider 调用参数 |
| 幂等竞态（并发同 requestId） | M01.F02 | request_id 为 D1 主键；顺序查重足够当前单写场景，并发冲突由主键约束兜底（返回 500 可重试） | 改 INSERT OR IGNORE 策略 |
| D1 迁移与测试 DDL 漂移 | M02.F01 | migrations/0001_init.sql 与 tests/db-schema.ts 同步维护；表名/列逐个断言 | 以 migrations 为准同步测试 |
| 快照 base64 过大 | M02.F02 | 请求体上限由客户端快照分辨率控制（B3 画布 698×460 级别）；后续按需加大小限制 | 加 413 校验 |
| secret 误配泄露 | 全仓 | 密钥仅经 wrangler secret 注入，不进 wrangler.toml [vars] 与日志；错误消息只报键名不报值 | 轮换 secret |

## 7. 实施记录

- 2026-12-19：按 T-1–T-5 完成 B5 询盘闭环，全门 L0–L5 exit 0（11 tests / 3 files），trace 刷新 anchor 统计：M01.F01 6、M01.F02 1、M01.F03 3、M02.F01 1、M02.F02 2、M03.F01 2、M03.F02 1，inert 0。
- 落盘文件：
  - `src/app-env.ts`：AppEnv（DB? / SNAPSHOTS? / RESEND_API_KEY? / RFQ_FROM_EMAIL? / RFQ_NOTIFY_WEBHOOK_URL? 全部可选声明，运行时 fail-fast）、ConfigError、`requireBinding` / `requireSecret`（缺值或空串抛错，指名键）。
  - `src/rfq-schema.ts`：zod `rfqRequestSchema`（requestId ≥8、config record、buyer{email,country≥2,quantity 正整数,plugStandard,oemBranding?}、snapshotDataUrl 必须 PNG data URL）。
  - `src/notify.ts`：`sendBuyerConfirmation`（Resend API）+ `sendSalesNotification`（通用 webhook 卡片）+ `notifyRfq`（顺序投递，失败降级 failed 不抛错）；出站可注入 `FetchLike`。
  - `src/app.ts`：`createApp({fetchImpl, now})`；`POST /api/rfq` 顺序为 fail-fast（副作用前）→ 校验（400）→ requestId 查重（200 duplicate）→ R2 写快照 → D1 `db.batch` 写 configs + rfqs → 通知（201）；`GET /api/config/:id` 仅依赖 DB；`GET /healthz`。
  - `src/index.ts`、`src/env.d.ts`（Cloudflare.Env 增 SNAPSHOTS: R2Bucket）、`wrangler.toml`（R2 绑定）、`migrations/0001_init.sql`（configs / rfqs / idx_rfqs_config_id）、`tests/db-schema.ts`（同构测试 DDL）、`tests/rfq.test.ts`（7 条）、`tests/config-restore.test.ts`（3 条）、`package.json`（db:migrate:local / remote）。
- 关键坑与处置：
  - 依赖 zod `^4.6.7`（registry.npmmirror.com）。
  - TS 6.0 `include` 不收录与同目录 `.ts` 同名的 `.d.ts`：原 `src/env.ts` 导致 `src/env.d.ts` 的 `Cloudflare.Env` / `GlobalProps` 全局增强丢失（tsc 报 DB 不存在 / default 不存在）。处置：改名 `src/app-env.ts` 并同步引用，`tsconfig.json` include 补 `src/**/*.d.ts`。
- 未实测项（如实登记）：真实 Resend 出站、真实 webhook 渠道、`wrangler dev` 起服与 D1/R2 远端迁移 —— 本环境无凭据/账号，留 B8 人工验收。
- 测试策略：`createApp({fetchImpl})` 注入 stub 断言两路出站请求形状与失败降级；D1/R2 用 workers pool 本地 miniflare 绑定；env 缺失用自定义 env 对象覆盖。

