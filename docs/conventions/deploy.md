# deploy — api 仓（Cloudflare Workers + D1 + R2 + Resend + QQ 机器人）

> 什么时候读：准备把 desk-configurator-api 部署到真实 Cloudflare 账号，或做上线后冒烟时。
> 本地测试不需要本文件任何凭据（workers pool 走本地 miniflare）。
> 状态：**远端部署经 GitHub Actions（`.github/workflows/deploy.yml`）执行**；销售侧通知已切换为 QQ 机器人官方 Bot（2026-12-20，REQ-2026-002），旧通用 webhook 方案退役。

## 0. 凭据与前置清单（人工准备）

| 项 | 说明 |
|---|---|
| Cloudflare 账号 + `wrangler login` | 需要 Workers、D1、R2 权限（CI 用 API Token） |
| Domain（Cloudflare 托管） | 用于 api 自定义域 `desk-api.xiangru.uk` |
| Resend 账号 + API Key | 发采购商确认邮件；发信域需验证（`RFQ_FROM_EMAIL` 必须是已验证域地址，163 等公共邮箱域不可验证） |
| QQ 机器人（QQ 开放平台） | AppID / AppSecret；接收方 `user_openid` 或 `group_openid` |

## 1. 远端资源创建与回填

部署前 `wrangler.toml` 里的 `database_id` 是占位值（`00000000-0000-0000-0000-000000000000`），必须替换为真实 ID（CI 的 deploy/qq-targets 工作流会自动 `wrangler d1 create` 并回填工作副本）：

```bash
cd output/desk-configurator-api
npx wrangler d1 create desk-configurator-api-db
# → 把输出的 database_id 填回 wrangler.toml [[d1_databases]].database_id

npx wrangler r2 bucket create desk-configurator-snapshots
```

## 2. D1 迁移

```bash
npx wrangler d1 migrations apply desk-configurator-api-db --remote
```

迁移文件：`migrations/0001_init.sql`（`configs` / `rfqs` / `idx_rfqs_config_id`）+ `migrations/0002_qq_targets.sql`（`qq_targets`：QQ 回调事件观察到的会话 target，仅用于运营侧查 openid，不参与发送决策）。
本地先验迁移：`npm run db:migrate:local`。

## 3. 密钥（不进 wrangler.toml，缺失即 fail-fast 500 server_misconfigured）

```bash
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put RFQ_FROM_EMAIL        # 必须是 Resend 已验证域地址，如 quotes@xiangru.uk
npx wrangler secret put QQ_BOT_APP_ID
npx wrangler secret put QQ_BOT_APP_SECRET
npx wrangler secret put QQ_NOTIFY_TARGET      # user:<user_openid> 或 group:<group_openid>
```

本地开发在 api 目录放 `.dev.vars`（已 gitignore）：

```
RESEND_API_KEY=...
RFQ_FROM_EMAIL=...
QQ_BOT_APP_ID=...
QQ_BOT_APP_SECRET=...
QQ_NOTIFY_TARGET=group:...
```

## 4. Resend 发信域验证（SPF / DKIM）

1. Resend 控制台 → Domains → Add Domain（选择发信域，如 `xiangru.uk` 或 `mail.xiangru.uk`）；
2. 按控制台给出的记录在 Cloudflare DNS 添加：**SPF（TXT）**、**DKIM（CNAME 或 TXT）**，若用子域还需 **MX** 与 DMARC（`_dmarc` TXT）；
3. 等待 Resend 状态变为 Verified，再设置 `RFQ_FROM_EMAIL` 为同域地址。

> DNS 记录的具体值以 Resend 控制台实际给出为准。`zcqiand@163.com` 不可验证（不是自有域名），真实发信会被 Resend 拒绝，`buyerEmail` 记 `failed`。

## 4.5 QQ 机器人回调地址与 target 获取

1. QQ 开放平台 → 开发设置 → 回调地址填 `https://desk-api.xiangru.uk/qq/callback`（仅允许 80/443/8080/8443 端口，需 HTTPS）；
2. Worker 的 `POST /qq/callback` 实现：`op=13` 回调地址验证（Ed25519 签名 `event_ts + plain_token`，密钥由 AppSecret 重复截断 32 字节作 seed，返回 `{plain_token, signature}`）；`op=0` 事件验签（`X-Signature-Ed25519` + `X-Signature-Timestamp` 对 `timestamp + 原始 body` 校验）后返回 ACK `{op:12,d:0}`；
3. 事件订阅至少勾选：单聊消息 `C2C_MESSAGE_CREATE`、群 @ 消息 `GROUP_AT_MESSAGE_CREATE`（群消息 `GROUP_MESSAGE_CREATE` 亦可）；
4. 获取 target：给机器人发一条私聊消息（或把机器人拉进群并 @ 它），回调事件会 upsert 进 D1 `qq_targets` 表；在 GitHub Actions 手动运行 `qq-targets` 工作流（或 `wrangler d1 execute desk-configurator-api-db --remote --command "SELECT scene, target_id, updated_at FROM qq_targets"`）读出 `scene` / `target_id`；
5. 把 `user:<target_id>`（单聊）或 `group:<target_id>`（群聊）写入 GitHub Secret `QQ_NOTIFY_TARGET`，重跑 `deploy-api` 使其写入 Worker 运行时密钥。

## 5. 部署

```bash
npx wrangler deploy
```

上线前可先本地打包校验：`npx wrangler deploy --dry-run --outdir ../../_work/api-dryrun`。

自定义域：Cloudflare 控制台 → Workers & Pages → desk-configurator-api → Settings → Domains & Routes → Add Custom Domain（`desk-api.xiangru.uk`），并把该地址写入 web 仓 `DESK_API_BASE_URL`。

## 6. 冒烟验收清单（线上，逐条打勾）

```bash
BASE=https://desk-api.xiangru.uk
curl -s $BASE/healthz
# 期望 {"ok":true}
```

| # | 操作 | 期望 |
|---|---|---|
| 1 | 由 web 站提交一次真实 RFQ（浏览器） | 返回 201；D1 `configs`/`rfqs` 各新增 1 行；R2 `snapshots/<configId>.png` 存在 |
| 2 | 查看采购商邮箱 | 收到 Resend 确认邮件，正文含 RFQ 编号与配置 ID（需已验证发信域） |
| 3 | 查看 QQ 通知接收方 | 收到「【新询盘】RFQ ...」文本消息，含 rfqId/configId/buyerEmail/country/quantity/plugStandard/oemBranding/配置还原路径 |
| 4 | 用同一 requestId 重放 POST /api/rfq | 200 `duplicate:true`，不重复落库、不重发邮件/通知 |
| 5 | `GET $BASE/api/config/<configId>` | 200，config 与提交时一致，createdAt 为 ISO 串 |
| 6 | 缺失任一 secret 时（可临时删除并重试） | 500 `server_misconfigured`，message 指名缺失键 |
| 7 | QQ 开放平台保存回调地址 | 平台校验通过（`op=13` 应答签名正确） |
| 8 | 给机器人发私聊/群 @ 消息 | `qq-targets` 工作流能查出对应 `scene`/`target_id` |

## 7. 回滚

- Worker 回滚：`npx wrangler deployments list` 查看历史版本，Cloudflare 控制台选择上一个版本回滚（或 `wrangler rollback`）；
- D1 结构回滚：本仓迁移只做加法（新建表/索引），`0002_qq_targets.sql` 可直接 `DROP TABLE qq_targets`；如需回退先备份 `wrangler d1 export`；
- R2 对象：快照键为 `snapshots/<configId>.png`，按前缀清理不会影响其他数据。

## 7.5 CI 自动部署（GitHub Actions，推送即部署）

`.github/workflows/deploy.yml`：push `master` 或手动 `workflow_dispatch` 触发 → 预检 Secrets（缺失/格式错 fail-fast）→ `npm ci` → 确保 D1/R2 存在并回填 `database_id` → 远端迁移 → `wrangler deploy` → `wrangler secret put` 五个运行时密钥 → 冒烟 `GET https://desk-api.xiangru.uk/healthz`。

- 所需 GitHub Secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`RESEND_API_KEY`、`RFQ_FROM_EMAIL`、`QQ_BOT_APP_ID`、`QQ_BOT_APP_SECRET`、`QQ_NOTIFY_TARGET`
- 前置：`xiangru.uk` 区域须在本 Cloudflare 账号下；R2 需在账号内已开通。
- 辅助工作流 `.github/workflows/qq-targets.yml`：手动触发查询 D1 `qq_targets`，用于拿 openid 拼 `QQ_NOTIFY_TARGET`。
- 本地 `wrangler.toml` 保留全 0 占位 `database_id` 供无凭据本地测试，CI 每次部署/查询时用真实 ID 替换工作副本。

## 8. 本地已验证（本环境，无真实凭据）

- `npx wrangler deploy --dry-run` exit 0（打包 + 绑定识别）；
- `npx wrangler d1 migrations apply desk-configurator-api-db --local` exit 0（0001_init.sql + 0002_qq_targets.sql）；
- `npx vitest run` 18 passed / 4 files：含 `op=13` 官方示例向量 Ed25519 签名对拍、`op=0` 事件验签 + `qq_targets` 落库、QQ token 换取 + 单聊/群聊发消息出站 stub、失败降级；
- **未验证（需真实凭据）**：真实 Resend 送达（163 发件域不可验证）、真实 QQ 平台回调地址校验与消息送达、远端 D1/R2 迁移与自定义域。
