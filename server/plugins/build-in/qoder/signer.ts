import { type AccountData, CLIENT_VERSION, regionHeader } from "./resources.ts";
import qoderAuthWasmModule, { initQoderAuthWasm } from "./assets/qoder_auth_wasm.ts";
import { QODER_AUTH_WASM_BASE64 } from "./assets/qoder_auth_wasm_b64.ts";

/** qodercli 的客户端归因;签名器把它写进 COSY 头并参与请求签名。 */
const CLIENT_INFO = JSON.stringify({
  client_type: "5",
  client_version: CLIENT_VERSION,
  business_product: "cli",
  business_version: CLIENT_VERSION,
  business_type: "agent",
  scene: "assistant",
});

type WasmRequestResult = {
  url: string;
  headers: unknown;
  body?: string;
  free(): void;
};

type WasmContext = {
  prepareRequest(
    endpoint: string,
    path: string,
    method: string,
    authType: string,
    body: string | undefined,
    headersJson: string | undefined,
  ): WasmRequestResult;
  prepareInferRequest(
    endpoint: string,
    bodyJson: string,
    modelKey: string,
    modelSource: string,
  ): WasmRequestResult;
  free(): void;
};

type QoderAuthWasm = {
  default(options: { module_or_path: Uint8Array }): Promise<unknown>;
  generate_runtime_auth_fields(payload: string): string;
  QoderContext: new (
    machineId: string,
    cosyVersion: string,
    userInfoJson: string,
    clientInfoJson: string,
  ) => WasmContext;
};

export type SignedRequest = {
  url: string;
  headers: Record<string, string>;
  body?: string;
};

export type SignedInferRequest = SignedRequest & { body: string };

export type AuthRequestInput = {
  /** 区域开放接口根地址,如 https://api.qoder.sh */
  endpoint: string;
  path: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
};

export type InferRequestInput = {
  endpoint: string;
  bodyJson: string;
  modelKey: string;
  modelSource: string;
};

let initialized: Promise<void> | null = null;

// glue 带 @ts-nocheck,导出对象类型未声明,这里统一收窄为显式接口。
const qoderAuthWasm: QoderAuthWasm = qoderAuthWasmModule as unknown as QoderAuthWasm;

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function wasm(): Promise<QoderAuthWasm> {
  if (!initialized) {
    initialized = (async () => {
      initQoderAuthWasm();
      const module = qoderAuthWasm as unknown as QoderAuthWasm;
      await module.default({ module_or_path: decodeBase64(QODER_AUTH_WASM_BASE64) });
    })();
  }
  await initialized;
  return qoderAuthWasm as unknown as QoderAuthWasm;
}

function headersToRecord(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  if (value instanceof Map) {
    for (const [key, val] of value) headers[String(key)] = String(val);
    return headers;
  }
  const withForEach = value as { forEach?: unknown } | null;
  if (withForEach && typeof withForEach.forEach === "function") {
    (value as { forEach(callback: (val: unknown, key: unknown) => void): void }).forEach(
      (val, key) => {
        headers[String(key)] = String(val);
      },
    );
    return headers;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, val] of Object.entries(value)) headers[key] = String(val);
  }
  return headers;
}

/** 按账号身份派生稳定机器码;签名器用它生成 COSY 机器头。 */
async function machineId(data: AccountData): Promise<string> {
  const seed = data.userId ?? data.userName ?? data.email ?? "qoder";
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`qoder-machine:${seed}`)),
  ).slice(0, 16);
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function addRegionHeader(
  data: AccountData,
  endpoint: string,
  headers: Record<string, string>,
): void {
  for (const [key, value] of Object.entries(regionHeader(data.region, endpoint))) {
    const exists = Object.keys(headers).some((name) =>
      name.toLowerCase() === key.toLowerCase()
    );
    if (!exists) headers[key] = value;
  }
}

async function contextFor(data: AccountData): Promise<WasmContext> {
  const module = await wasm();
  const runtime = JSON.parse(
    module.generate_runtime_auth_fields(JSON.stringify({
      uid: data.userId ?? "",
      security_oauth_token: data.accessToken,
      organization_id: "",
      organization_tags: [],
      data_policy_agreed: true,
    })),
  ) as { encrypt_user_info?: string; key?: string };
  if (!runtime.encrypt_user_info || !runtime.key) {
    throw new Error("Qoder signer returned incomplete runtime auth fields");
  }
  const userInfo = JSON.stringify({
    uid: data.userId ?? "",
    encrypt_user_info: runtime.encrypt_user_info,
    key: runtime.key,
    organization_id: "",
    organization_tags: [],
    data_policy_agreed: true,
  });
  return new module.QoderContext(
    await machineId(data),
    CLIENT_VERSION,
    userInfo,
    CLIENT_INFO,
  );
}

function readResult(result: WasmRequestResult): SignedRequest {
  const signed: SignedRequest = {
    url: result.url,
    headers: headersToRecord(result.headers),
  };
  if (result.body !== undefined) signed.body = result.body;
  return signed;
}

/** 为模型目录等普通开放接口生成 COSY 签名请求。 */
export async function signQoderRequest(
  data: AccountData,
  input: AuthRequestInput,
): Promise<SignedRequest> {
  const headers: Record<string, string> = { ...input.headers };
  addRegionHeader(data, input.endpoint, headers);
  const context = await contextFor(data);
  try {
    const result = context.prepareRequest(
      input.endpoint,
      input.path,
      input.method,
      "auth",
      input.body,
      JSON.stringify(headers),
    );
    try {
      const signed = readResult(result);
      for (const [key, value] of Object.entries(headers)) {
        const exists = Object.keys(signed.headers).some((name) =>
          name.toLowerCase() === key.toLowerCase()
        );
        if (!exists) signed.headers[key] = value;
      }
      return signed;
    } finally {
      result.free();
    }
  } finally {
    context.free();
  }
}

/** 为 remoteChat 推理生成加密请求体与 COSY 签名请求。 */
export async function signQoderInferRequest(
  data: AccountData,
  input: InferRequestInput,
): Promise<SignedInferRequest> {
  const context = await contextFor(data);
  try {
    const result = context.prepareInferRequest(
      input.endpoint,
      input.bodyJson,
      input.modelKey,
      input.modelSource,
    );
    try {
      const signed = readResult(result);
      if (!signed.body) {
        throw new Error("Qoder signer did not return an encrypted request body");
      }
      addRegionHeader(data, input.endpoint, signed.headers);
      return { ...signed, body: signed.body };
    } finally {
      result.free();
    }
  } finally {
    context.free();
  }
}
