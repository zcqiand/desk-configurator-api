import type { AppEnv } from "./app-env";
import { requireSecret } from "./app-env";
import { sendQqNotification } from "./qq";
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

/** 销售侧通知：QQ 机器人官方主动消息（单聊/群聊由 QQ_NOTIFY_TARGET 前缀决定）。 */
export async function sendSalesNotification(
  env: AppEnv,
  rfq: RfqRequest,
  rfqId: string,
  configId: string,
  fetchImpl: FetchLike,
): Promise<NotifyStatus> {
  return sendQqNotification(env, rfq, rfqId, configId, fetchImpl);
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
