import { env as workerEnv } from "cloudflare:workers";
import { createPrivateKey, sign } from "node:crypto";
import { beforeAll, describe, expect } from "vitest";
import { createApp } from "../src/app";
import type { AppEnv } from "../src/app-env";
import { applySchema } from "./db-schema";
import { fnTest } from "./fn";

const PKCS8_ED25519_PREFIX = "302e020100300506032b657004220420";
const OFFICIAL_SECRET = "DG5g3B4j9X2KOErG";

function baseEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    DB: workerEnv.DB,
    SNAPSHOTS: workerEnv.SNAPSHOTS,
    RESEND_API_KEY: "re_test_key",
    RFQ_FROM_EMAIL: "sales@example.com",
    QQ_BOT_APP_ID: "11111111",
    QQ_BOT_APP_SECRET: OFFICIAL_SECRET,
    QQ_NOTIFY_TARGET: "group:GROUP_OPENID_TEST",
    ...overrides,
  };
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function signEvent(secret: string, timestamp: string, rawBody: string): string {
  let seed = secret;
  while (seed.length < 32) seed = seed + seed;
  const seedBytes = new TextEncoder().encode(seed.slice(0, 32));
  const prefix = hexToBytes(PKCS8_ED25519_PREFIX);
  const der = new Uint8Array(prefix.length + seedBytes.length);
  der.set(prefix);
  der.set(seedBytes, prefix.length);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const message = new TextEncoder().encode(timestamp + rawBody);
  return toHex(sign(null, message, privateKey));
}

function postCallback(
  app: ReturnType<typeof createApp>,
  body: unknown,
  env: AppEnv = baseEnv(),
  headers: Record<string, string> = {},
): Promise<Response> {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return Promise.resolve(
    app.fetch(
      new Request("https://api.local/qq/callback", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: raw,
      }),
      env,
    ),
  );
}

beforeAll(async () => {
  await applySchema(workerEnv.DB);
});

describe("M03.F02 QQ 回调地址验证（op=13）", () => {
  fnTest(["M03.F02"], "返回 official 示例一致的 Ed25519 签名", async () => {
    const app = createApp();
    const res = await postCallback(app, {
      op: 13,
      d: { plain_token: "Arq0D5A61EgUu4OxUvOp", event_ts: "1725442341" },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { plain_token: string; signature: string };
    expect(data.plain_token).toBe("Arq0D5A61EgUu4OxUvOp");
    expect(data.signature).toBe(
      "87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706",
    );
  });

  fnTest(
    ["M03.F02"],
    "缺少 QQ_BOT_APP_SECRET 时 fail-fast：500 server_misconfigured",
    async () => {
      const app = createApp();
      const res = await postCallback(
        app,
        { op: 13, d: { plain_token: "Arq0D5A61EgUu4OxUvOp", event_ts: "1725442341" } },
        baseEnv({ QQ_BOT_APP_SECRET: undefined }),
      );
      expect(res.status).toBe(500);
      const data = (await res.json()) as { error: string; message: string };
      expect(data.error).toBe("server_misconfigured");
      expect(data.message).toContain("QQ_BOT_APP_SECRET");
    },
  );
});

describe("M03.F02 QQ 回调事件（op=0）", () => {
  fnTest(["M03.F02"], "验签通过：C2C 事件记录 user target 并回 ACK", async () => {
    const app = createApp();
    const ts = "1725442341";
    const raw = JSON.stringify({
      id: "evt-1",
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      s: 1,
      d: { id: "m1", author: { user_openid: "USER_OPENID_1" } },
    });
    const res = await postCallback(app, raw, baseEnv(), {
      "X-Signature-Ed25519": signEvent(OFFICIAL_SECRET, ts, raw),
      "X-Signature-Timestamp": ts,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ op: 12, d: 0 });
    const row = await workerEnv.DB.prepare(
      "SELECT scene, target_id FROM qq_targets WHERE target_id = ?",
    )
      .bind("USER_OPENID_1")
      .first<{ scene: string; target_id: string }>();
    expect(row).toEqual({ scene: "user", target_id: "USER_OPENID_1" });
  });

  fnTest(["M03.F02"], "验签通过：群 @ 事件记录 group target 并回 ACK", async () => {
    const app = createApp();
    const ts = "1725442342";
    const raw = JSON.stringify({
      id: "evt-2",
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      s: 2,
      d: {
        id: "m2",
        group_openid: "GROUP_OPENID_1",
        author: { member_openid: "MEMBER_OPENID_1" },
      },
    });
    const res = await postCallback(app, raw, baseEnv(), {
      "X-Signature-Ed25519": signEvent(OFFICIAL_SECRET, ts, raw),
      "X-Signature-Timestamp": ts,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ op: 12, d: 0 });
    const row = await workerEnv.DB.prepare(
      "SELECT scene, target_id FROM qq_targets WHERE target_id = ?",
    )
      .bind("GROUP_OPENID_1")
      .first<{ scene: string; target_id: string }>();
    expect(row).toEqual({ scene: "group", target_id: "GROUP_OPENID_1" });
  });

  fnTest(["M03.F02"], "缺签名或签名错误返回 401 且不落库", async () => {
    const app = createApp();
    const raw = JSON.stringify({
      id: "evt-3",
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      s: 3,
      d: { id: "m3", author: { user_openid: "USER_OPENID_BAD_SIG" } },
    });
    const missing = await postCallback(app, raw);
    expect(missing.status).toBe(401);

    const wrong = await postCallback(app, raw, baseEnv(), {
      "X-Signature-Ed25519": "00".repeat(64),
      "X-Signature-Timestamp": "1725442343",
    });
    expect(wrong.status).toBe(401);

    const row = await workerEnv.DB.prepare(
      "SELECT COUNT(*) AS n FROM qq_targets WHERE target_id = ?",
    )
      .bind("USER_OPENID_BAD_SIG")
      .first<{ n: number }>();
    expect(Number(row?.n ?? 0)).toBe(0);
  });
});
