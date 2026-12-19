import type { AppEnv } from "./app-env";
import { requireSecret } from "./app-env";
import type { RfqRequest } from "./rfq-schema";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type NotifyStatus = "sent" | "failed";
export type NotifyResult = { buyerEmail: NotifyStatus; salesNotify: NotifyStatus };

/** 采购商确认邮件（Resend）。失败降级为 failed，不抛错、不阻断询盘落库。 */
export async function sendBuyerConfirmation(
  env: AppEnv,
  rfq: RfqRequest,
  rfqId: string,
  configId: string,
  fetchImpl: FetchLike,
): Promise<NotifyStatus> {
  const apiKey = requireSecret(env, "RESEND_API_KEY");
  const from = requireSecret(env, "RFQ_FROM_EMAIL");
  const restorePath = `/api/config/${configId}`;
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [rfq.buyer.email],
        subject: `RFQ ${rfqId} 已收到 — 升降桌选配询盘`,
        html: `<p>感谢您的询盘，我们已收到您的配置请求。</p><p>询盘编号：${rfqId}</p><p>配置还原链接：${restorePath}</p><p>数量：${rfq.buyer.quantity} 套；目的国家/地区：${rfq.buyer.country}</p>`,
      }),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/** 销售侧通知：统一 webhook + 通用询盘卡片（飞书/企微/Telegram 由 webhook 端点适配）。 */
export async function sendSalesNotification(
  env: AppEnv,
  rfq: RfqRequest,
  rfqId: string,
  configId: string,
  fetchImpl: FetchLike,
): Promise<NotifyStatus> {
  const webhookUrl = requireSecret(env, "RFQ_NOTIFY_WEBHOOK_URL");
  const card = {
    title: "新询盘（RFQ）",
    rfqId,
    configId,
    buyerEmail: rfq.buyer.email,
    country: rfq.buyer.country,
    quantity: rfq.buyer.quantity,
    plugStandard: rfq.buyer.plugStandard,
    oemBranding: rfq.buyer.oemBranding ?? null,
    configRestorePath: `/api/config/${configId}`,
  };
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(card),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

export async function notifyRfq(
  env: AppEnv,
  rfq: RfqRequest,
  rfqId: string,
  configId: string,
  fetchImpl: FetchLike,
): Promise<NotifyResult> {
  const buyerEmail = await sendBuyerConfirmation(env, rfq, rfqId, configId, fetchImpl);
  const salesNotify = await sendSalesNotification(env, rfq, rfqId, configId, fetchImpl);
  return { buyerEmail, salesNotify };
}
