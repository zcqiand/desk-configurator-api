declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      SNAPSHOTS: R2Bucket;
    }
    // 让 cloudflare:workers 的 exports.default 有类型（wrangler types 可自动生成）
    interface GlobalProps {
      mainModule: typeof import("./index");
    }
  }
}

export {};
