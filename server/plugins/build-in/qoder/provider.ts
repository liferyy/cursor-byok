import type { ProviderInvokeInput, ProviderOutput, ProviderResult, ProviderSupport } from "cursor-byok:provider";
import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type { ResourcePatch } from "cursor-byok:resource";
import { buildQoderChatBody, HttpError, streamQoderChat } from "./chat.ts";
import {
  defaultReasoningEffort,
  modelIsReasoning,
  modelMaxInputTokens,
  modelSource,
  qoderModels,
  reasoningEfforts,
} from "./models.ts";
import {
  type AccountData,
  accountData,
  ENDPOINTS,
  EXPIRED_MESSAGE,
  isExpired,
  QoderAuthError,
  refreshAccessToken,
  RESOURCE_TYPE,
} from "./resources.ts";
import { signQoderInferRequest } from "./signer.ts";

const ONE_HOUR_MS = 60 * 60 * 1000;
const UPSTREAM_MODEL_PREFIX = "qoder/";

/** 上游模型键可能带 qoder/ 前缀,请求体只接受裸模型名。 */
export function upstreamModelId(modelId: string): string {
  return modelId.startsWith(UPSTREAM_MODEL_PREFIX)
    ? modelId.slice(UPSTREAM_MODEL_PREFIX.length)
    : modelId;
}

/**
 * 选择推理档位:非 reasoning 模型不发 reasoning;只有模型声明可关闭思考时才发 none,
 * 始终思考的模型退回默认档;否则按显式档位、模型默认档、首个非 none 档的顺序落位。
 */
export function chooseEffort(
  efforts: string[],
  fallback: string | null,
  reasoning: { enabled: boolean; effort: string | null },
): string | null {
  if (efforts.length === 0) return null;
  if (reasoning.effort !== null && efforts.includes(reasoning.effort)) return reasoning.effort;
  if (!reasoning.enabled && efforts.includes("none")) return "none";
  if (fallback !== null && efforts.includes(fallback)) return fallback;
  return efforts.find((effort) => effort !== "none") ?? efforts[0];
}

/** 流内错误只有文本可用,按额度/限流关键词分类。 */
export function isQuotaError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("insufficient_quota") ||
    lower.includes("quota_exceeded") ||
    lower.includes("usage_limit") ||
    lower.includes("usage limit") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests") ||
    (lower.includes("429") && (lower.includes("quota") || lower.includes("limit")));
}

function invalidResult(message: string, stateMessage: string): ProviderResult {
  return {
    status: "resource-error",
    message,
    patch: { state: { status: "invalid", message: stateMessage } },
  };
}

export function rateLimitPatch(nowMs = Date.now()): ResourcePatch {
  return {
    state: {
      status: "cooling",
      retryAtMs: nowMs + ONE_HOUR_MS,
      message: "Qoder rate limit reached",
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withPatch(result: ProviderResult, patch: ResourcePatch | undefined): ProviderResult {
  if (!patch) return result;
  return { ...result, patch: { ...patch, ...result.patch } };
}

/**
 * 构造 remoteChat 请求体并签名后发起流式调用;签名器会加密请求体并附带 COSY 头。
 */
async function stream(
  data: AccountData,
  input: ProviderInvokeInput,
  output: ProviderOutput,
  context: PluginContext,
): Promise<void> {
  const effort = chooseEffort(
    reasoningEfforts(input.model),
    defaultReasoningEffort(input.model),
    input.request.reasoning,
  );
  const body = buildQoderChatBody({
    request: input.request,
    profile: {
      modelKey: upstreamModelId(input.model.id),
      displayName: input.model.displayName,
      source: modelSource(input.model),
      isReasoning: modelIsReasoning(input.model),
      isVision: input.model.capabilities?.images === true,
      maxInputTokens: modelMaxInputTokens(input.model),
    },
    sessionId: input.request.cacheKey ?? crypto.randomUUID(),
    sessionType: data.region === "cn" ? "qoderclicn" : "qodercli",
    reasoningEffort: effort,
  });
  const signed = await signQoderInferRequest(data, {
    endpoint: ENDPOINTS[data.region].openApiBaseUrl,
    bodyJson: JSON.stringify(body),
    modelKey: upstreamModelId(input.model.id),
    modelSource: modelSource(input.model),
  });
  await streamQoderChat({ url: signed.url, headers: signed.headers, body: signed.body }, output, context);
}

type Refreshed = { data: AccountData; patch: ResourcePatch };

async function refreshForCall(
  data: AccountData,
  context: PluginContext,
): Promise<Refreshed | ProviderResult> {
  try {
    const refreshed = await refreshAccessToken(data, context);
    return {
      data: refreshed,
      patch: {
        privateData: refreshed as unknown as JsonValue,
        state: { status: "ready" },
      },
    };
  } catch (error) {
    if (error instanceof QoderAuthError) {
      if (error.code === "invalid_grant" || error.code === "unauthorized") {
        return invalidResult(error.message, EXPIRED_MESSAGE);
      }
    }
    return { status: "request-error", message: errorMessage(error) };
  }
}

function classify(error: unknown): ProviderResult {
  if (error instanceof HttpError) {
    if (error.status === 401) return invalidResult(error.message, EXPIRED_MESSAGE);
    if (error.status === 429 || isQuotaError(error.body)) {
      return { status: "resource-error", message: error.message, patch: rateLimitPatch() };
    }
    return { status: "request-error", message: error.message };
  }
  const message = errorMessage(error);
  if (isQuotaError(message)) {
    return { status: "resource-error", message, patch: rateLimitPatch() };
  }
  return { status: "request-error", message };
}

async function invoke(
  input: ProviderInvokeInput,
  output: ProviderOutput,
  context: PluginContext,
): Promise<ProviderResult> {
  if (!input.resource) {
    return { status: "request-error", message: "add a Qoder account before calling Qoder" };
  }
  let data: AccountData;
  try {
    data = accountData(input.resource);
  } catch (error) {
    const message = errorMessage(error);
    return invalidResult(message, message);
  }
  let patch: ResourcePatch | undefined;
  let refreshed = false;
  if (isExpired(data) && data.refreshToken) {
    const result = await refreshForCall(data, context);
    if ("status" in result) return result;
    data = result.data;
    patch = result.patch;
    refreshed = true;
  }
  try {
    await stream(data, input, output, context);
    return patch ? { status: "completed", patch } : { status: "completed" };
  } catch (error) {
    // token 可能在到期前被上游提前吊销:刷新一次后重试,补丁仍会保存新凭证。
    if (error instanceof HttpError && error.status === 401 && !refreshed && data.refreshToken) {
      const result = await refreshForCall(data, context);
      if ("status" in result) return result;
      data = result.data;
      patch = result.patch;
      try {
        await stream(data, input, output, context);
        return { status: "completed", patch };
      } catch (retryError) {
        return withPatch(classify(retryError), patch);
      }
    }
    return withPatch(classify(error), patch);
  }
}

export const qoderProvider: ProviderSupport = {
  id: "qoder",
  displayName: "Qoder",
  description: {
    "en-US": "Qoder subscription access through the official Qoder remoteChat API.",
    "zh-CN": "通过官方 Qoder remoteChat API 使用 Qoder 订阅。",
  },
  providerType: "qoder",
  resourceType: RESOURCE_TYPE,
  models: qoderModels,
  invoke,
};
