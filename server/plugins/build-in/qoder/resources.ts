import type { JsonValue, LocalizedText, PluginContext } from "cursor-byok:plugin";
import type { ResourceDraft, ResourcePatch, ResourceSnapshot, ResourceView } from "cursor-byok:resource";

export const RESOURCE_TYPE = "qoder-account";
export const AGENT_ID = "agent_common";
export const CLIENT_VERSION = "1.2.3";
export const EXPIRED_MESSAGE = "Qoder authorization expired; sign in again";

export type Region = "global" | "cn";

/** Qoder 的区域端点表;国际区与国内区是两套独立域名和账号体系。 */
export const ENDPOINTS: Record<Region, { websiteBaseUrl: string; openApiBaseUrl: string }> = {
  global: {
    websiteBaseUrl: "https://qoder.com",
    openApiBaseUrl: "https://api.qoder.sh",
  },
  cn: {
    websiteBaseUrl: "https://qoder.cn",
    openApiBaseUrl: "https://gateway.qoder.com.cn",
  },
};

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const EXPIRY_SKEW_MS = 60_000;

/** 单条 qoder-account 资源的 privateData 形状。 */
export type AccountData = {
  region: Region;
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number | null;
  userId: string | null;
  userName: string | null;
  email: string | null;
};

export type QoderProfile = {
  uid: string | null;
  name: string | null;
  nickName: string | null;
  email: string | null;
};

export type QoderAuthErrorCode = "invalid_grant" | "unauthorized" | "http" | "invalid_response";

/** 带分类的认证错误,供调用方区分"需要重新登录"与瞬时故障。 */
export class QoderAuthError extends Error {
  readonly code: QoderAuthErrorCode;

  constructor(code: QoderAuthErrorCode, message: string) {
    super(message);
    this.name = "QoderAuthError";
    this.code = code;
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function number(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseBody(body: string): Record<string, unknown> {
  try {
    return object(JSON.parse(body)) ?? {};
  } catch {
    return {};
  }
}

function region(value: unknown): Region {
  return value === "cn" ? "cn" : "global";
}

/** 国际区开放接口要求 X-Qoder-Region: 2;国内区不带该头。 */
export function regionHeader(region: Region, baseUrl: string): Record<string, string> {
  if (region !== "global") return {};
  try {
    if (new URL(baseUrl).origin === ENDPOINTS.global.openApiBaseUrl) {
      return { "X-Qoder-Region": "2" };
    }
  } catch {
    // 非法 URL 不追加区域头,交给网络层报错。
  }
  return {};
}

/**
 * 解析上游过期时间:毫秒/秒时间戳或日期字符串优先,其次相对秒数折算,
 * 都拿不到时返回 null 由调用方兜底。
 */
export function expiryMs(
  value: unknown,
  relativeSeconds: number | null,
  nowMs: number,
): number | null {
  if (value !== null && value !== undefined && value !== "") {
    const numeric = number(value);
    if (numeric !== null) {
      if (numeric > 1_000_000_000_000) return numeric;
      if (numeric > 1_000_000_000) return numeric * 1000;
    }
    if (typeof value === "string") {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  if (relativeSeconds !== null && Number.isFinite(relativeSeconds)) {
    return nowMs + relativeSeconds * 1000;
  }
  return null;
}

/** 上游未给出有效过期时间时按 30 天兜底。 */
export function tokenExpiryMs(body: Record<string, unknown>, nowMs = Date.now()): number {
  return expiryMs(body.expires_at, number(body.expires_in), nowMs) ?? nowMs + THIRTY_DAYS_MS;
}

export function accountData(resource: ResourceSnapshot): AccountData {
  const data = object(resource.privateData);
  const accessToken = text(data?.accessToken);
  if (!accessToken) throw new Error("Qoder account resource is missing its access token");
  return {
    region: region(data?.region),
    accessToken,
    refreshToken: text(data?.refreshToken),
    expiresAtMs: number(data?.expiresAtMs),
    userId: text(data?.userId),
    userName: text(data?.userName),
    email: text(data?.email),
  };
}

export function isExpired(data: AccountData, nowMs = Date.now()): boolean {
  return data.expiresAtMs !== null && data.expiresAtMs - EXPIRY_SKEW_MS <= nowMs;
}

/** 用 refresh_token 轮换 access_token;被拒绝(400/401)归为 invalid_grant。 */
export async function refreshAccessToken(
  data: AccountData,
  context: PluginContext,
): Promise<AccountData> {
  const refreshToken = data.refreshToken;
  if (!refreshToken) {
    throw new QoderAuthError("invalid_grant", "Qoder account has no refresh token");
  }
  const endpoints = ENDPOINTS[data.region];
  const response = await context.network.fetch(
    `${endpoints.openApiBaseUrl}/api/v1/deviceToken/refresh`,
    {
      method: "POST",
      headers: {
        ...regionHeader(data.region, endpoints.openApiBaseUrl),
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
    },
  );
  if (response.status === 400 || response.status === 401) {
    throw new QoderAuthError(
      "invalid_grant",
      `Qoder token refresh was rejected (HTTP ${response.status}): ${response.body}`,
    );
  }
  if (response.status < 200 || response.status >= 300) {
    throw new QoderAuthError(
      "http",
      `Qoder token refresh failed (HTTP ${response.status}): ${response.body}`,
    );
  }
  const body = parseBody(response.body);
  const accessToken = text(body.device_token ?? body.token ?? body.access_token);
  if (!accessToken) {
    throw new QoderAuthError("invalid_response", "Qoder token refresh response is missing a token");
  }
  return {
    ...data,
    accessToken,
    refreshToken: text(body.refresh_token) ?? refreshToken,
    expiresAtMs: tokenExpiryMs(body),
  };
}

/** 读取用户资料;仅用于展示与去重,失败由调用方决定是否忽略。 */
export async function fetchUserInfo(
  data: AccountData,
  context: PluginContext,
): Promise<QoderProfile> {
  const endpoints = ENDPOINTS[data.region];
  const response = await context.network.fetch(`${endpoints.openApiBaseUrl}/api/v1/userinfo`, {
    method: "GET",
    headers: {
      ...regionHeader(data.region, endpoints.openApiBaseUrl),
      authorization: `Bearer ${data.accessToken}`,
      accept: "application/json",
    },
  });
  if (response.status === 401 || response.status === 403) {
    throw new QoderAuthError(
      "unauthorized",
      `Qoder user info request was rejected (HTTP ${response.status})`,
    );
  }
  if (response.status < 200 || response.status >= 300) {
    throw new QoderAuthError(
      "http",
      `Qoder user info lookup failed (HTTP ${response.status}): ${response.body}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    throw new QoderAuthError("invalid_response", "Qoder user info lookup returned invalid JSON");
  }
  const root = object(parsed);
  if (!root) {
    throw new QoderAuthError("invalid_response", "Qoder user info response is not an object");
  }
  return {
    uid: text(root.id) ?? text(root.user_id) ?? text(root.uid),
    name: text(root.name) ?? text(root.username) ?? text(root.user_name),
    nickName: text(root.nick_name) ?? text(root.nickName),
    email: text(root.email),
  };
}

async function tokenFingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(
    new Uint8Array(digest).slice(0, 8),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function credentialDraft(credential: AccountData): Promise<ResourceDraft> {
  const identity = credential.userId ?? credential.userName ?? credential.email ??
    await tokenFingerprint(credential.accessToken);
  return {
    key: `qoder:${credential.region}:${identity}`,
    privateData: credential as unknown as JsonValue,
  };
}

function regionDescription(region: Region): LocalizedText {
  return region === "cn"
    ? { "en-US": "Qoder (China)", "zh-CN": "Qoder 中国区" }
    : { "en-US": "Qoder (Global)", "zh-CN": "Qoder 国际区" };
}

export function presentAccount(resource: ResourceSnapshot): ResourceView {
  const data = accountData(resource);
  return {
    displayName: data.email ?? data.userName ?? data.userId ?? "Qoder account",
    description: regionDescription(data.region),
  };
}

function isExpiredError(error: unknown): boolean {
  return error instanceof QoderAuthError &&
    (error.code === "invalid_grant" || error.code === "unauthorized");
}

export async function refreshAccount(
  resource: ResourceSnapshot,
  context: PluginContext,
): Promise<ResourcePatch> {
  const stored = accountData(resource);
  let data = stored;
  if (isExpired(data) && data.refreshToken) {
    try {
      data = await refreshAccessToken(data, context);
    } catch (error) {
      if (isExpiredError(error)) {
        return { state: { status: "invalid", message: EXPIRED_MESSAGE } };
      }
      throw error;
    }
  }
  try {
    const profile = await fetchUserInfo(data, context);
    data = {
      ...data,
      userId: profile.uid ?? data.userId,
      userName: profile.nickName ?? profile.name ?? data.userName,
      email: profile.email ?? data.email,
    };
  } catch (error) {
    if (isExpiredError(error)) {
      return { state: { status: "invalid", message: EXPIRED_MESSAGE } };
    }
    // 刚轮换成功时保住新凭证,避免瞬时资料查询失败把 token 丢掉。
    if (data === stored) throw error;
  }
  return {
    privateData: data as unknown as JsonValue,
    state: { status: "ready" },
  };
}
