# deploy — api 仓（Cloudflare Workers + D1 + R2 + Resend）

> 什么时候读：准备把 desk-configurator-api 部署到真实 Cloudflare 账号，或做上线后冒烟时。
> 本地测试不需要本文件任何凭据（workers pool 走本地 miniflare）。
> 状态：**本文件描述的远端步骤未在本环境执行**（无 Cloudflare/Resend/域名凭据）；已执行的是本地 wrangler 实测，见文末「本地已验证」。

## 0. 凭据与前置清单（人工准备）

| 项 | 说明 |
|---|---|
| Cloudflare 账号 + `wrangler login` | 需要 Workers、D1、R2 权限 |
| Domain（Cloudflare 托管） | 用于 api 自定义域（如 `api.example.com`）和 Resend 发信域 |
| Resend 账号 + API Key | 发采购商确认邮件；发信域需验证 |
| 销售通知 webhook URL | 飞书/企微/Telegram 机器人端点（通用卡片 JSON） |

## 1. 远端资源创建与回填

部署前 `wrangler.toml` 里的 `database_id` 是占位值（`00000000-0000-0000-0000-000000000000`），必须替换为真实 ID：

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

迁移文件：`migrations/0001_init.sql`（表 `configs` / `rfqs` / 索引 `idx_rfqs_config_id`）。
本地先验迁移：`npm run db:migrate:local`（本环境已实测成功，4 条命令）。

## 3. 密钥（不进 wrangler.toml，缺失即 fail-fast 500 server_misconfigured）

```bash
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put RFQ_FROM_EMAIL     # 例如 "XR·DESK <quotes@yourdomain>"
npx wrangler secret put RFQ_NOTIFY_WEBHOOK_URL
```

本地开发在 api 目录放 `.dev.vars`（已 gitignore）：
```
RESEND_API_KEY=...
RFQ_FROM_EMAIL=...
RFQ_NOTIFY_WEBHOOK_URL=...
```

## 4. Resend 发信域验证（SPF / DKIM）

1. Resend 控制台 → Domains → Add Domain（选择发信域，如 `mail.example.com`）；
2. 按控制台给出的记录在 Cloudflare DNS 添加：**SPF（TXT）**、**DKIM（CNAME 或 TXT）**，若用子域还需 **MX** 与 DMARC（`_dmarc` TXT）；
3. 等待 Resend 状态变为 Verified，再设置 `RFQ_FROM_EMAIL` 为同域地址。

> DNS 记录的具体值以 Resend 控制台实际给出为准，此处不复制示例值避免误导。

## 5. 部署

```bash
npx wrangler deploy
```

上线前可先本地打包校验：`npx wrangler deploy --dry-run --outdir ../../_work/api-dryrun`（本环境已实测：Total Upload 838.63 KiB / gzip 137.64 KiB，识别到 D1 DB 与 R2 SNAPSHOTS 绑定）。

自定义域：Cloudflare 控制台 → Workers & Pages → desk-configurator-api → Settings → Domains & Routes → Add Custom Domain（如 `api.example.com`），并把该地址写入 web 仓 `DESK_API_BASE_URL`。

## 6. 冒烟验收清单（线上，逐条打勾）

```bash
BASE=https://api.example.com
curl -s $BASE/healthz
# 期望 {"ok":true}
```

| # | 操作 | 期望 |
|---|---|---|
| 1 | 由 web 站提交一次真实 RFQ（浏览器） | 返回 201；D1 `configs`/`rfqs` 各新增 1 行；R2 `snapshots/<configId>.png` 存在 |
| 2 | 查看采购商邮箱 | 收到 Resend 确认邮件，正文含 RFQ 编号与配置 ID |
| 3 | 查看销售通知渠道 | 收到巡检卡片 JSON（rfqId/configId/buyerEmail/country/quantity/plugStandard/oemBranding/configRestorePath） |
| 4 | 用同一 requestId 重放 POST /api/rfq | 200 `duplicate:true`，不重复落库、不重发邮件/通知 |
| 5 | `GET $BASE/api/config/<configId>` | 200，config 与提交时一致，createdAt 为 ISO 串 |
| 6 | 缺失任一 secret 时（可临时删除并重试） | 500 `server_misconfigured`，message 指名缺失键 |

## 7. 回滚

- Worker 回滚：`npx wrangler deployments list` 查看历史版本，Cloudflare 控制台选择上一个版本回滚（或 `wrangler rollback`）；
- D1 结构回滚：本仓迁移只做加法（新建表/索引）；如需回退先备份 `wrangler d1 export`，再执行逆向 SQL；
- R2 对象：快照键为 `snapshots/<configId>.png`，按前缀清理不会影响其他数据。

## 7.5 CI 自动部署（GitHub Actions，推送即部署）

`.github/workflows/deploy.yml`：push `master` 或手动 `workflow_dispatch` 触发 → 预检 Secrets（缺失 fail-fast）→ 自动 `wrangler d1 create`（不存在时）并把真实 `database_id` `sed` 回填 `wrangler.toml` → 确保 R2 bucket → `wrangler d1 migrations apply --remote` → `wrangler deploy`（首个版本，绑定自定义域 `desk-api.xiangru.uk`）→ `wrangler secret put` 三个运行时密钥 → 冒烟 `GET https://desk-api.xiangru.uk/healthz`。

- 所需 GitHub Secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`RESEND_API_KEY`、`RFQ_FROM_EMAIL`、`RFQ_NOTIFY_WEBHOOK_URL`
- 前置：`xiangru.uk` 区域须在本 Cloudflare 账号下（wrangler 才能自动建 DNS 与证书）；R2 需在账号内已开通。
- 本地 `wrangler.toml` 保留全 0 占位 `database_id` 供无凭据本地测试，CI 每次部署时用真实 ID 替换工作副本。

## 8. 本地已验证（本环境，无真实凭据）

- `npx wrangler deploy --dry-run` exit 0（打包 + 绑定识别）；
- `npx wrangler d1 migrations apply desk-configurator-api-db --local` exit 0（0001_init.sql 4 条命令）；
- `npx wrangler dev --port 8787 --local` + 占位密钥：`GET /healthz` 200 `{"ok":true}`；`POST /api/rfq` 201（notifications 两路 failed，询盘照常落库、快照落本地 R2）；同 requestId 重放 200 `duplicate:true`；`GET /api/config/<configId>` 200；未知 ID 404；
- web 端经代理提交（浏览器实测）201 → 报价单 PDF 文件名沿用服务端 rfqId。
- **未验证**：真实 Resend 送达、真实 webhook 渠道收到卡片、远端 D1/R2 迁移与自定义域（均需真实凭据）。
