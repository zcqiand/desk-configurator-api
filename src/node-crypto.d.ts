// Workers nodejs_compat 运行时提供 node:crypto；本仓不引 @types/node，这里只声明用到的 Ed25519 面。
declare module "node:crypto" {
  export interface KeyLike {
    readonly type: string;
  }
  export function createPrivateKey(input: {
    key: Uint8Array;
    format: "der";
    type: "pkcs8";
  }): KeyLike;
  export function createPublicKey(key: KeyLike): KeyLike;
  export function sign(algorithm: null, data: Uint8Array, key: KeyLike): Uint8Array;
  export function verify(
    algorithm: null,
    data: Uint8Array,
    key: KeyLike,
    signature: Uint8Array,
  ): boolean;
}
