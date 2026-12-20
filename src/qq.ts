import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import type { AppEnv } from "./app-env";
import { ConfigError, requireSecret } from "./app-env";
import type { RfqRequest } from "./rfq-schema";

export type QqFetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type QqNotifyStatus = "sent" | "failed";
export type QqScene = "user" | "group";
export type QqTarget = { scene: QqScene; id: string };

const PKCS8_ED25519_PREFIX_HEX = "302e020100300506032b657004220420";
const QQ_TOKEN_URL = "https://api.bot.qq.com/app/getAppAccessToken";
const QQ_API_BASE = "https://api.sgroup.qq.com";

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function ed25519PrivateKey(secret: string) {
  let seed = secret;
  while (seed.length < 32) {
    seed += seed;
  }
  const seedBytes = new TextEncoder().encode(seed.slice(0, 32));
  const prefix = hexToBytes(PKCS8_ED25519_PREFIX_HEX);
  const der = new Uint8Array(prefix.length + seedBytes.length);
  der.set(prefix);
  der.set(seedBytes, prefix.length);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

/** QQ 回调地址验证（op=13）：Ed25519 签名 event_ts + plain_token，密钥由 AppSecret 重复截断 32 字节作 seed。 */
export function signCallbackValidation(
  botSecret: string,
  plainToken: string,
  eventTs: string,
): string {
  const privateKey = ed25519PrivateKey(botSecret);
  const message = new TextEncoder().encode(eventTs + plainToken);
  return bytesToHex(sign(null, message, privateKey));
}

/** 回调事件验签：X-Signature-Timestamp + 原始请求体，Ed25519 公钥由 AppSecret 派生。 */
export function verifyCallbackSignature(
  botSecret: string,
  timestamp: string,
  rawBody: string,
  signatureHex: string,
): boolean {
  try {
    const privateKey = ed25519PrivateKey(botSecret);
    const publicKey = createPublicKey(privateKey);
    const message = new TextEncoder().encode(timestamp + rawBody);
    return verify(null, message, publicKey, hexToBytes(signatureHex));
  } catch {
    return false;
  }
}

/** 解析 QQ_NOTIFY_TARGET：user:<user_openid> | group:<group_openid>；非法格式 fail-fast。 */
export function parseNotifyTarget(raw: string): QqTarget {
  const index = raw.indexOf(":");
  const scene = raw.slice(0, index);
  const id = raw.slice(index + 1).trim();
  if ((scene !== "user" && scene !== "group") || id === "") {
    throw new ConfigError(
      "QQ_NOTIFY_TARGET",
      "QQ_NOTIFY_TARGET 必须是 user:<openid> 或 group:<group_openid>",
    );
  }
  return { scene, id };
}

/** 从回调事件体提取可记录的会话 target（仅用于运营侧查 openid，不参与发送决策）。 */
export function extractCallbackTarget(
  eventType: unknown,
  data: unknown,
): QqTarget | null {
  const d = (data ?? {}) as Record<string, unknown>;
  if (eventType === "C2C_MESSAGE_CREATE") {
    const author = (d.author ?? {}) as Record<string, unknown>;
    return typeof author.user_openid === "string" && author.user_openid !== ""
      ? { scene: "user", id: author.user_openid }
      : null;
  }
  if (eventType === "GROUP_AT_MESSAGE_CREATE" || eventType === "GROUP_MESSAGE_CREATE") {
    return typeof d.group_openid === "string" && d.group_openid !== ""
      ? { scene: "group", id: d.group_openid }
      : null;
  }
  return null;
}

export function buildRfqMessage(
  rfq: RfqRequest,
  rfqId: string,
  configId: string,
): string {
  return [
    `【新询盘】RFQ ${rfqId}`,
    `配置 ID：${configId}`,
    `采购商邮箱：${rfq.buyer.email}`,
    `国家/地区：${rfq.buyer.country}`,
    `数量：${rfq.buyer.quantity} 套`,
    `插头标准：${rfq.buyer.plugStandard}`,
    `OEM 贴牌：${rfq.buyer.oemBranding ?? "无"}`,
    `配置还原：/api/config/${configId}`,
  ].join("\n");
}

async function fetchAccessToken(
  env: AppEnv,
  fetchImpl: QqFetchLike,
): Promise<string | null> {
  const appId = requireSecret(env, "QQ_BOT_APP_ID");
  const appSecret = requireSecret(env, "QQ_BOT_APP_SECRET");
  const res = await fetchImpl(QQ_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, clientSecret: appSecret }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { access_token?: unknown };
  return typeof data.access_token === "string" && data.access_token !== ""
    ? data.access_token
    : null;
}

/** 销售侧通知（QQ 机器人主动文本消息 msg_type=0）。失败降级 failed，不抛错、不阻断询盘落库。 */
export async function sendQqNotification(
  env: AppEnv,
  rfq: RfqRequest,
  rfqId: string,
  configId: string,
  fetchImpl: QqFetchLike,
): Promise<QqNotifyStatus> {
  const target = parseNotifyTarget(requireSecret(env, "QQ_NOTIFY_TARGET"));
  try {
    const token = await fetchAccessToken(env, fetchImpl);
    if (token === null) return "failed";
    const path =
      target.scene === "user"
        ? `/v2/users/${encodeURIComponent(target.id)}/messages`
        : `/v2/groups/${encodeURIComponent(target.id)}/messages`;
    const res = await fetchImpl(`${QQ_API_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `QQBot ${token}` },
      body: JSON.stringify({
        msg_type: 0,
        content: buildRfqMessage(rfq, rfqId, configId),
      }),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
