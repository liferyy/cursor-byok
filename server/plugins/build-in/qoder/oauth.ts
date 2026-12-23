import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type { OAuth2AddMethod, OAuth2Begin, OAuth2Poll } from "cursor-byok:resource";
import {
  type AccountData,
  credentialDraft,
  ENDPOINTS,
  fetchUserInfo,
  type QoderProfile,
  type Region,
  regionHeader,
  tokenExpiryMs,
} from "./resources.ts";

const CLIENT_ID = "ecaf4a7a-5e5b-4659-9a95-7a1570012a41";
const SOURCE_TYPE = "QwenCode";
const SESSION_TTL_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 1_000;

type Session = {
  region: Region;
  nonce: string;
  verifier: string;
};

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseBody(body: string): Record<string, unknown> {
  try {
    return object(JSON.parse(body)) ?? {};
  } catch {
    return {};
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

function parseSession(value: JsonValue): Session {
  const session = object(value);
  const region = session?.region;
  const nonce = text(session?.nonce);
  const verifier = text(session?.verifier);
  if ((region !== "global" && region !== "cn") || !nonce || !verifier) {
    throw new Error("Qoder OAuth session is invalid");
  }
  return { region, nonce, verifier };
}

/**
 * Qoder 设备码登录:浏览器打开官网授权页,插件轮询开放接口换取 token。
 * begin 不发网络请求;poll 期间 404 表示仍在等待用户在网页完成授权。
 */
export function qoderDeviceOAuth(region: Region): OAuth2AddMethod {
  const endpoints = ENDPOINTS[region];

  async function begin(_context: PluginContext): Promise<OAuth2Begin> {
    const { verifier, challenge } = await pkce();
    const nonce = crypto.randomUUID();
    const query = new URLSearchParams({
      sourceType: SOURCE_TYPE,
      challenge,
      challenge_method: "S256",
      nonce,
      client_id: CLIENT_ID,
    });
    const verificationUrl = `${endpoints.websiteBaseUrl}/device/selectAccounts?${query.toString()}`;
    const session: Session = { region, nonce, verifier };
    return {
      session: session as unknown as JsonValue,
      userCode: "",
      verificationUrl,
      verificationUrlComplete: verificationUrl,
      expiresAtMs: Date.now() + SESSION_TTL_MS,
      pollIntervalMs: POLL_INTERVAL_MS,
    };
  }

  async function poll(sessionValue: JsonValue, context: PluginContext): Promise<OAuth2Poll> {
    let session: Session;
    try {
      session = parseSession(sessionValue);
    } catch (error) {
      return {
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const query = new URLSearchParams({
      nonce: session.nonce,
      verifier: session.verifier,
      challenge_method: "S256",
    });
    const response = await context.network.fetch(
      `${endpoints.openApiBaseUrl}/api/v1/deviceToken/poll?${query.toString()}`,
      {
        method: "GET",
        headers: {
          ...regionHeader(session.region, endpoints.openApiBaseUrl),
          accept: "application/json",
        },
      },
    );
    // 404 表示尚未完成授权。
    if (response.status === 404) return { status: "pending" };
    if (response.status < 200 || response.status >= 300) {
      return {
        status: "failed",
        message: `Qoder sign-in failed (HTTP ${response.status}): ${response.body}`,
      };
    }
    const body = parseBody(response.body);
    const accessToken = text(body.token);
    if (!accessToken) return { status: "pending" };
    const refreshToken = text(body.refresh_token);
    if (!refreshToken) {
      return { status: "failed", message: "Qoder sign-in did not return a refresh token." };
    }
    const candidate: AccountData = {
      region: session.region,
      accessToken,
      refreshToken,
      expiresAtMs: tokenExpiryMs(body),
      userId: text(body.user_id),
      userName: text(body.user_name),
      email: null,
    };
    let profile: QoderProfile | null = null;
    try {
      profile = await fetchUserInfo(candidate, context);
    } catch {
      // 资料只用于展示与去重,失败不阻塞登录。
    }
    const uid = profile?.uid ?? candidate.userId;
    if (!uid) {
      return { status: "failed", message: "Qoder sign-in did not return a user id." };
    }
    candidate.userId = uid;
    candidate.userName = profile?.nickName ?? profile?.name ?? candidate.userName ?? uid;
    candidate.email = profile?.email ?? null;
    try {
      return { status: "completed", resources: [await credentialDraft(candidate)] };
    } catch (error) {
      return {
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const china = region === "cn";
  return {
    type: "oauth2.0",
    id: china ? "qoder-device-cn" : "qoder-device-global",
    displayName: china
      ? { "en-US": "Sign in with Qoder (China)", "zh-CN": "使用 Qoder 登录（中国区）" }
      : { "en-US": "Sign in with Qoder", "zh-CN": "使用 Qoder 登录（国际区）" },
    description: china
      ? {
        "en-US": "Authorize this device on qoder.cn, then add the resulting Qoder account.",
        "zh-CN": "在 qoder.cn 完成设备授权后，自动添加对应的 Qoder 账号。",
      }
      : {
        "en-US": "Authorize this device on qoder.com, then add the resulting Qoder account.",
        "zh-CN": "在 qoder.com 完成设备授权后，自动添加对应的 Qoder 账号。",
      },
    begin,
    poll,
  };
}
