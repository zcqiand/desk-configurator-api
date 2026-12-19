import { env as workerEnv } from "cloudflare:workers";
import { beforeAll, describe, expect } from "vitest";
import { createApp } from "../src/app";
import type { AppEnv } from "../src/app-env";
import { applySchema } from "./db-schema";
import { fnTest } from "./fn";

type FetchCall = { url: string; init?: RequestInit };

function makeFetchStub(statuses: { email?: number; webhook?: number } = {}) {
  const calls: FetchCall[] = [];
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    if (url.includes("api.resend.com")) {
      return new Response(JSON.stringify({ id: "email_1" }), {
        status: statuses.email ?? 200,
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: statuses.webhook ?? 200,
    });
  };
  return { calls, fetchImpl };
}

function baseEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    DB: workerEnv.DB,
    SNAPSHOTS: workerEnv.SNAPSHOTS,
    RESEND_API_KEY: "re_test_key",
    RFQ_FROM_EMAIL: "sales@example.com",
    RFQ_NOTIFY_WEBHOOK_URL: "https://hooks.example.com/rfq",
    ...overrides,
  };
}

let seq = 0;
function rfqBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  return {
    requestId: `req-test-${Date.now()}-${seq}`,
    config: {
      selection: {
        size: "top-1400x700",
        material: "oak",
        frame: "frame-dual-2s",
        motor: "motor-basic",
        accessories: [],
      },
    },
    buyer: {
      email: "buyer@example.com",
      country: "US",
      quantity: 50,
      plugStandard: "US",
      oemBranding: "ACME",
    },
    snapshotDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    ...overrides,
  };
}

function postRfq(
  app: ReturnType<typeof createApp>,
  body: unknown,
  env: AppEnv = baseEnv(),
  rawBody?: string,
): Promise<Response> {
  return Promise.resolve(
    app.fetch(
      new Request("https://api.local/api/rfq", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rawBody ?? JSON.stringify(body),
      }),
      env,
    ),
  );
}

type RfqResponse = {
  rfqId: string;
  configId: string;
  snapshotKey: string | null;
  duplicate: boolean;
  notifications?: { buyerEmail: string; salesNotify: string };
};

beforeAll(async () => {
  await applySchema(workerEnv.DB);
});

describe("M01.F01 RFQ 接收", () => {
  fnTest(
    ["M01.F01", "M02.F01", "M02.F02", "M03.F01", "M03.F02"],
    "合法 RFQ：落库 + R2 存快照 + Resend 与 webhook 双达",
    async () => {
      const { calls, fetchImpl } = makeFetchStub();
      const app = createApp({ fetchImpl });
      const body = rfqBody();
      const res = await postRfq(app, body);
      expect(res.status).toBe(201);
      const data = (await res.json()) as RfqResponse;
      expect(data.duplicate).toBe(false);
      expect(data.rfqId).toBe(body.requestId);
      expect(data.snapshotKey).toBe(`snapshots/${data.configId}.png`);
      expect(data.notifications).toEqual({ buyerEmail: "sent", salesNotify: "sent" });

      const rfqRow = await workerEnv.DB.prepare(
        "SELECT request_id, config_id, buyer_email, snapshot_key FROM rfqs WHERE request_id = ?",
      )
        .bind(data.rfqId)
        .first<{
          request_id: string;
          config_id: string;
          buyer_email: string;
          snapshot_key: string | null;
        }>();
      expect(rfqRow?.config_id).toBe(data.configId);
      expect(rfqRow?.buyer_email).toBe("buyer@example.com");
      expect(rfqRow?.snapshot_key).toBe(data.snapshotKey);
      const configRow = await workerEnv.DB.prepare(
        "SELECT config_json FROM configs WHERE id = ?",
      )
        .bind(data.configId)
        .first<{ config_json: string }>();
      expect(JSON.parse(configRow?.config_json ?? "{}")).toEqual(body.config);

      const stored = await workerEnv.SNAPSHOTS.get(data.snapshotKey ?? "");
      expect(stored).not.toBeNull();
      const bytes = await stored?.arrayBuffer();
      expect(bytes?.byteLength ?? 0).toBeGreaterThan(0);
      expect(stored?.httpMetadata?.contentType).toBe("image/png");

      expect(calls).toHaveLength(2);
      const emailCall = calls[0];
      expect(emailCall?.url).toBe("https://api.resend.com/emails");
      const emailHeaders = new Headers(emailCall?.init?.headers);
      expect(emailHeaders.get("Authorization")).toBe("Bearer re_test_key");
      const emailPayload = JSON.parse(String(emailCall?.init?.body)) as {
        from: string;
        to: string[];
        subject: string;
        html: string;
      };
      expect(emailPayload.from).toBe("sales@example.com");
      expect(emailPayload.to).toEqual(["buyer@example.com"]);
      expect(emailPayload.html).toContain(data.rfqId);
      expect(emailPayload.html).toContain(data.configId);

      const webhookCall = calls[1];
      expect(webhookCall?.url).toBe("https://hooks.example.com/rfq");
      const card = JSON.parse(String(webhookCall?.init?.body)) as Record<string, unknown>;
      expect(card.rfqId).toBe(data.rfqId);
      expect(card.configId).toBe(data.configId);
      expect(card.buyerEmail).toBe("buyer@example.com");
      expect(card.country).toBe("US");
      expect(card.quantity).toBe(50);
      expect(card.plugStandard).toBe("US");
      expect(card.oemBranding).toBe("ACME");
    },
  );

  fnTest(
    ["M01.F01"],
    "校验失败返回 400：邮箱格式/缺 requestId/快照非 PNG/非法 JSON",
    async () => {
      const { calls, fetchImpl } = makeFetchStub();
      const app = createApp({ fetchImpl });

      const badEmail = rfqBody({
        buyer: { email: "not-an-email", country: "US", quantity: 50, plugStandard: "US" },
      });
      const resEmail = await postRfq(app, badEmail);
      expect(resEmail.status).toBe(400);
      const emailBody = (await resEmail.json()) as {
        error: string;
        issues: { path: string }[];
      };
      expect(emailBody.error).toBe("validation_error");
      expect(emailBody.issues.some((issue) => issue.path === "buyer.email")).toBe(true);

      const missingId = rfqBody({ requestId: undefined });
      expect((await postRfq(app, missingId)).status).toBe(400);

      const badSnapshot = rfqBody({ snapshotDataUrl: "data:image/jpeg;base64,AAAA" });
      expect((await postRfq(app, badSnapshot)).status).toBe(400);

      const invalidJson = await postRfq(app, undefined, baseEnv(), "{not-json");
      expect(invalidJson.status).toBe(400);
      expect(((await invalidJson.json()) as { error: string }).error).toBe(
        "invalid_json",
      );

      expect(calls).toHaveLength(0);
    },
  );

  fnTest(
    ["M01.F01"],
    "缺少绑定或密钥 fail-fast：500 server_misconfigured 且无副作用",
    async () => {
      const cases: { key: string; env: AppEnv }[] = [
        { key: "DB", env: baseEnv({ DB: undefined }) },
        { key: "SNAPSHOTS", env: baseEnv({ SNAPSHOTS: undefined }) },
        { key: "RESEND_API_KEY", env: baseEnv({ RESEND_API_KEY: undefined }) },
        { key: "RFQ_FROM_EMAIL", env: baseEnv({ RFQ_FROM_EMAIL: "" }) },
        {
          key: "RFQ_NOTIFY_WEBHOOK_URL",
          env: baseEnv({ RFQ_NOTIFY_WEBHOOK_URL: undefined }),
        },
      ];
      for (const item of cases) {
        const { calls, fetchImpl } = makeFetchStub();
        const app = createApp({ fetchImpl });
        const body = rfqBody();
        const res = await postRfq(app, body, item.env);
        expect(res.status, item.key).toBe(500);
        const data = (await res.json()) as { error: string; message: string };
        expect(data.error, item.key).toBe("server_misconfigured");
        expect(data.message, item.key).toContain(item.key);
        expect(calls, item.key).toHaveLength(0);
        const row = await workerEnv.DB.prepare(
          "SELECT COUNT(*) AS n FROM rfqs WHERE request_id = ?",
        )
          .bind(body.requestId)
          .first<{ n: number }>();
        expect(Number(row?.n ?? -1), item.key).toBe(0);
      }
    },
  );

  fnTest(
    ["M01.F01", "M03.F01"],
    "通知失败不丢询盘：201 且 notifications 记录 failed",
    async () => {
      const { fetchImpl } = makeFetchStub({ email: 500, webhook: 200 });
      const app = createApp({ fetchImpl });
      const body = rfqBody();
      const res = await postRfq(app, body);
      expect(res.status).toBe(201);
      const data = (await res.json()) as RfqResponse;
      expect(data.notifications).toEqual({ buyerEmail: "failed", salesNotify: "sent" });
      const row = await workerEnv.DB.prepare(
        "SELECT COUNT(*) AS n FROM rfqs WHERE request_id = ?",
      )
        .bind(body.requestId)
        .first<{ n: number }>();
      expect(Number(row?.n ?? 0)).toBe(1);
    },
  );

  fnTest(["M01.F01", "M02.F02"], "无快照时不写 R2，snapshotKey 为 null", async () => {
    const { calls, fetchImpl } = makeFetchStub();
    const app = createApp({ fetchImpl });
    const body = rfqBody({ snapshotDataUrl: undefined });
    const res = await postRfq(app, body);
    expect(res.status).toBe(201);
    const data = (await res.json()) as RfqResponse;
    expect(data.snapshotKey).toBeNull();
    expect(await workerEnv.SNAPSHOTS.get(`snapshots/${data.configId}.png`)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  fnTest(["M01.F01"], "请求带 configId 时沿用该值", async () => {
    const { fetchImpl } = makeFetchStub();
    const app = createApp({ fetchImpl });
    const body = rfqBody({ configId: "cfg-fixed-001" });
    const res = await postRfq(app, body);
    expect(res.status).toBe(201);
    const data = (await res.json()) as RfqResponse;
    expect(data.configId).toBe("cfg-fixed-001");
  });
});

describe("M01.F02 幂等", () => {
  fnTest(
    ["M01.F02"],
    "同 requestId 重放返回 200 duplicate:true，不重复落库不重发",
    async () => {
      const { calls, fetchImpl } = makeFetchStub();
      const app = createApp({ fetchImpl });
      const body = rfqBody();
      const first = await postRfq(app, body);
      expect(first.status).toBe(201);
      const firstData = (await first.json()) as RfqResponse;
      expect(calls).toHaveLength(2);

      const replay = await postRfq(app, body);
      expect(replay.status).toBe(200);
      const replayData = (await replay.json()) as RfqResponse;
      expect(replayData.duplicate).toBe(true);
      expect(replayData.rfqId).toBe(firstData.rfqId);
      expect(replayData.configId).toBe(firstData.configId);
      expect(replayData.snapshotKey).toBe(firstData.snapshotKey);
      expect(calls).toHaveLength(2);

      const row = await workerEnv.DB.prepare(
        "SELECT COUNT(*) AS n FROM rfqs WHERE request_id = ?",
      )
        .bind(firstData.rfqId)
        .first<{ n: number }>();
      expect(Number(row?.n ?? 0)).toBe(1);
    },
  );
});
