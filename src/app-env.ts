/** Workers 绑定与密钥：全部 fail-fast，缺失即抛 ConfigError，禁默认值兜底。 */
export interface AppEnv {
  DB?: D1Database;
  SNAPSHOTS?: R2Bucket;
  RESEND_API_KEY?: string;
  RFQ_FROM_EMAIL?: string;
  QQ_BOT_APP_ID?: string;
  QQ_BOT_APP_SECRET?: string;
  QQ_NOTIFY_TARGET?: string;
}

export class ConfigError extends Error {
  readonly key: string;

  constructor(key: string, message: string) {
    super(message);
    this.name = "ConfigError";
    this.key = key;
  }
}

export function requireBinding<K extends "DB" | "SNAPSHOTS">(
  env: AppEnv,
  key: K,
): NonNullable<AppEnv[K]> {
  const value = env[key];
  if (!value) throw new ConfigError(key, `缺少绑定：${key}`);
  return value;
}

export function requireSecret(
  env: AppEnv,
  key:
    | "RESEND_API_KEY"
    | "RFQ_FROM_EMAIL"
    | "QQ_BOT_APP_ID"
    | "QQ_BOT_APP_SECRET"
    | "QQ_NOTIFY_TARGET",
): string {
  const value = env[key];
  if (value === undefined || value === "") {
    throw new ConfigError(key, `缺少环境变量：${key}`);
  }
  return value;
}
