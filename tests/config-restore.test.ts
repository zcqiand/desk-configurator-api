import { env as workerEnv } from "cloudflare:workers";
import { beforeAll, describe, expect } from "vitest";
import { createApp } from "../src/app";
import type { AppEnv } from "../src/app-env";
import { applySchema } from "./db-schema";
import { fnTest } from "./fn";

const fullEnv: AppEnv = {
  DB: workerEnv.DB,
  SNAPSHOTS: workerEnv.SNAPSHOTS,
  RESEND_API_KEY: "re_test_key",
  RFQ_FROM_EMAIL: "sales@example.com",
  QQ_BOT_APP_ID: "test-app-id",
  QQ_BOT_APP_SECRET: "test-app-secret",
  QQ_NOTIFY_TARGET: "group:GROUP_OPENID_TEST",
};

const fetchStub = async (): Promise<Response> => new Response("{}", { status: 200 });

beforeAll(async () => {
  await applySchema(workerEnv.DB);
});

describe("M01.F03 配置还原", () => {
  fnTest(["M01.F03"], "提交后按 configId 取回配置快照，内容深度相等", async () => {
    const app = createApp({ fetchImpl: fetchStub });
    const config = {
      selection: {
        size: "top-1600x800",
        material: "walnut",
        frame: "frame-dual-3s",
        motor: "motor-bluetooth",
        accessories: ["cable-tray"],
      },
      quote: { quantity: 100, exwUnitNetUsd: 272.28 },
    };
    const res = await app.fetch(
      new Request("https://api.local/api/rfq", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId: "req-restore-0001",
          configId: "cfg-restore-0001",
          config,
          buyer: {
            email: "buyer2@example.com",
            country: "DE",
            quantity: 100,
            plugStandard: "EU",
          },
        }),
      }),
      fullEnv,
    );
    expect(res.status).toBe(201);

    const got = await app.fetch(
      new Request("https://api.local/api/config/cfg-restore-0001"),
      fullEnv,
    );
    expect(got.status).toBe(200);
    const data = (await got.json()) as {
      configId: string;
      config: unknown;
      createdAt: string;
    };
    expect(data.configId).toBe("cfg-restore-0001");
    expect(data.config).toEqual(config);
    expect(Number.isNaN(Date.parse(data.createdAt))).toBe(false);
  });

  fnTest(["M01.F03"], "不存在的配置返回 404 not_found", async () => {
    const app = createApp({ fetchImpl: fetchStub });
    const res = await app.fetch(
      new Request("https://api.local/api/config/no-such-config"),
      fullEnv,
    );
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe("not_found");
  });

  fnTest(["M01.F03"], "查询接口只需要 DB 绑定，不依赖通知密钥", async () => {
    const app = createApp({ fetchImpl: fetchStub });
    const res = await app.fetch(
      new Request("https://api.local/api/config/cfg-restore-0001"),
      { DB: workerEnv.DB },
    );
    expect(res.status).toBe(200);
  });
});
