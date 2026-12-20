# REQ-2026-002 销售侧通知切换为 QQ 机器人（官方 Bot + Webhook 回调）

| 项 | 值 |
|---|---|
| 提出人 | 用户（2026-12-20 部署对话确认：「确定」把 QQ 机器人作为销售通知渠道，单聊/群聊两种都支持） |
| 提出日期 | 2026-12-20 |
| 优先级 | P0 |
| 状态 | 已完成（本地验证；真实回调/送达待上线验收） |
| 关联 ADR | —（取代 REQ-2026-001 中 M03.F02 的通用 webhook 方案） |

## 1. 需求描述

> 原话（2026-12-20）：「回调地址（HTTPS 地址）… QQ 机器人 … 确定」「两种都支持」「AppID 和 AppSecret：1906763333 …」

理解：销售侧通知从「统一 webhook + 通用卡片 JSON」切换为 QQ 机器人官方 Bot：

1. 通知发送（M03.F02）：`POST /api/rfq` 落库后，用 `QQ_BOT_APP_ID` + `QQ_BOT_APP_SECRET` 换 access_token（`POST https://api.bot.qq.com/app/getAppAccessToken`），再按 `QQ_NOTIFY_TARGET` 前缀发文本消息（`msg_type:0`）：
   - `user:<user_openid>` → `POST https://api.sgroup.qq.com/v2/users/{openid}/messages`
   - `group:<group_openid>` → `POST https://api.sgroup.qq.com/v2/groups/{group_openid}/messages`
   - 请求头 `Authorization: QQBot <access_token>`；正文含 RFQ 编号、配置 ID、采购商邮箱、国家/地区、数量、插头标准、OEM 贴牌、配置还原路径；
2. QQ 回调端点（`POST /qq/callback`）：
   - `op=13` 回调地址验证：以 AppSecret 重复截断 32 字节作 Ed25519 seed，对 `event_ts + plain_token` 签名，hex 返回 `{plain_token, signature}`；
   - `op=0` 事件：校验 `X-Signature-Ed25519` + `X-Signature-Timestamp`（对 `timestamp + 原始 body`），通过后从 `C2C_MESSAGE_CREATE`（`author.user_openid`）或 `GROUP_AT_MESSAGE_CREATE`/`GROUP_MESSAGE_CREATE`（`group_openid`）提取 target 并 upsert D1 `qq_targets`，返回 HTTP 回调 ACK `{op:12,d:0}`；
3. env fail-fast：`QQ_BOT_APP_ID` / `QQ_BOT_APP_SECRET` / `QQ_NOTIFY_TARGET` 缺失或 target 格式非法 → 500 `server_misconfigured` 指名键，且无副作用；旧的 `RFQ_NOTIFY_WEBHOOK_URL` 退役；
4. 通知失败降级：token 换取失败、发消息非 2xx 或网络异常 → `notifications.salesNotify = "failed"`，询盘仍 201 落库。

### 澄清记录

| 疑问 | 澄清结论 | 澄清人 | 日期 |
|---|---|---|---|
| 通知渠道选哪家？ | QQ 机器人官方 Bot（用户「确定」） | 用户 | 2026-12-20 |
| 单聊还是群聊？ | 两种都支持，由 env `QQ_NOTIFY_TARGET` 前缀决定 | 用户 | 2026-12-20 |
| openid 从哪来？ | 平台只在事件回调里给；`/qq/callback` 把事件观察到的 target 落 D1 `qq_targets`，运营经 `qq-targets` 工作流查得后写入 `QQ_NOTIFY_TARGET`（显式配置，不采用「谁消息谁收通知」的隐式回退） | 设计约束 | 2026-12-20 |
| 与旧 webhook 方案关系？ | `RFQ_NOTIFY_WEBHOOK_URL` 与通用卡片 JSON 退役，由本需求替代 | 用户确认 | 2026-12-20 |

## 2. 验收标准

| 编号 | 场景（给定） | 操作（当） | 预期（则） |
|---|---|---|---|
| AC-1 | 完整 env，`QQ_NOTIFY_TARGET=group:<id>` | POST /api/rfq（合法） | 201；出站顺序为 Resend 邮件 → 换 token → 群消息；群消息 URL `/v2/groups/<id>/messages`、`Authorization: QQBot tok_test`、`{msg_type:0, content}` 含 rfqId/configId/邮箱/国家/数量/插头/OEM/还原路径；`notifications={buyerEmail:"sent",salesNotify:"sent"}` |
| AC-2 | `QQ_NOTIFY_TARGET=user:<openid>` | POST /api/rfq | 201；消息 URL 为 `/v2/users/<openid>/messages` |
| AC-3 | QQ token 接口返回业务错误（HTTP 200 但无 access_token） | POST /api/rfq | 201；`salesNotify=failed`，不调发消息接口，询盘已落库 |
| AC-4 | QQ 发消息返回 500 且 Resend 500 | POST /api/rfq | 201；`{buyerEmail:"failed",salesNotify:"failed"}`，询盘已落库 |
| AC-5 | 缺 `QQ_BOT_APP_ID`/`QQ_BOT_APP_SECRET`/`QQ_NOTIFY_TARGET`，或 target 非 `user:`/`group:` 格式 | POST /api/rfq | 500 `server_misconfigured`，message 含键名；无 D1 写、无出站调用 |
| AC-6 | 官方示例 secret/plain_token/event_ts | POST /qq/callback `{op:13,d}` | 200；返回 `plain_token` 与官方示例一致的 Ed25519 签名（hex） |
| AC-7 | 缺 `QQ_BOT_APP_SECRET` | POST /qq/callback op=13 | 500 `server_misconfigured`，message 含 `QQ_BOT_APP_SECRET` |
| AC-8 | `C2C_MESSAGE_CREATE` 事件带合法签名头 | POST /qq/callback | 200 `{op:12,d:0}`；D1 `qq_targets` upsert `(scene=user, target_id=user_openid)` |
| AC-9 | `GROUP_AT_MESSAGE_CREATE` 事件带合法签名头 | POST /qq/callback | 200 `{op:12,d:0}`；D1 `qq_targets` upsert `(scene=group, target_id=group_openid)` |
| AC-10 | op=0 事件缺签名头或签名错误 | POST /qq/callback | 401；不写 `qq_targets` |

## 3. 任务拆解

| 任务 ID | 任务描述 | 类型 | 负责人 | 预估 | 状态 |
|---|---|---|---|---|---|
| T-1 | `src/qq.ts`：Ed25519 地址校验签名/事件验签、target 解析与事件提取、token 换取、单聊/群聊发消息与失败降级；`src/node-crypto.d.ts` 最小声明 | 实现 | 模型 | 0.5h | 已完成 |
| T-2 | `src/app.ts`：新增 `POST /qq/callback`；`POST /api/rfq` fail-fast 切到 QQ_* 三键；`src/app-env.ts` / `src/notify.ts` 换键 | 实现 | 模型 | 0.3h | 已完成 |
| T-3 | `migrations/0002_qq_targets.sql` + `tests/db-schema.ts` 同步 `qq_targets` 表 | 实现 | 模型 | 0.2h | 已完成 |
| T-4 | 测试先红后绿：`tests/qq-callback.test.ts`（5 条）+ `tests/rfq.test.ts` / `tests/config-restore.test.ts` 改 QQ 断言 | 测试 | 模型 | 0.5h | 已完成 |
| T-5 | 部署面：`deploy.yml` 密钥切 QQ_*、新增 `qq-targets.yml`、`docs/conventions/deploy.md` 更新 | 配置/文档 | 模型 | 0.3h | 已完成 |

## 4. 功能影响（需求与功能对齐的唯一位置）

| 功能 ID | 功能名称 | 影响类型 | 说明 | 关联任务 |
|---|---|---|---|---|
| M03.F02 | 销售侧通知（QQ 机器人） | 变更 | 通用 webhook 退役，换 QQ 官方 Bot 主动消息；新增 `/qq/callback` 验证/事件接收与 `qq_targets` 观察表 | T-1 / T-2 / T-3 / T-4 / T-5 |

## 5. 流程影响

无（前端调用面 `POST /api/rfq` 与响应结构不变）。

## 6. 风险与回滚

| 风险 | 影响面 | 缓解 | 回滚方式 |
|---|---|---|---|
| QQ 官方主动消息频控（单聊/群聊 qpm 与日上限） | M03.F02 | 新询盘量低，超限时状态记 `failed` 不阻断询盘落库 | 切回 webhook 方案（git revert 本需求批） |
| 回调事件验签算法与平台实现不一致 | `/qq/callback` | op=13 用官方示例向量做单测对拍；事件验签失败 401 不落库 | 以 QQ 开放平台当前文档对齐 |
| 发信域未验证导致邮件 `failed` | M03.F01 | 文档明确 163 不可验证；换已验证域地址即可 | 更新 `RFQ_FROM_EMAIL` secret 重部署 |
| QQ AppSecret 泄露 | 全仓 | 只走 GitHub Secrets / `wrangler secret put`，不进仓库与日志 | 轮换 AppSecret |

## 7. 实施记录

- 2026-12-20：T-1–T-5 完成；vitest 18 passed / 4 files（新增 `tests/qq-callback.test.ts` 5 条）；phase lock 红区证据 `L4` 入账后出红。
- 落盘文件：`src/qq.ts`、`src/node-crypto.d.ts`、`src/app.ts`、`src/app-env.ts`、`src/notify.ts`、`migrations/0002_qq_targets.sql`、`tests/qq-callback.test.ts`、`tests/rfq.test.ts`、`tests/config-restore.test.ts`、`tests/db-schema.ts`、`.github/workflows/deploy.yml`、`.github/workflows/qq-targets.yml`、`wrangler.toml`、`docs/conventions/deploy.md`。
- 未实测项（如实登记）：真实 QQ 平台回调地址校验、真实 token/消息送达、真实 `qq_targets` 查询——需部署后人工验收。
