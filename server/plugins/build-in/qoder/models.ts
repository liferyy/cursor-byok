import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type { ModelDefinition, ModelSnapshot, ModelSupport } from "cursor-byok:model";
import { accountData, ENDPOINTS } from "./resources.ts";
import { signQoderRequest } from "./signer.ts";

const ALLOWED_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const DEFAULT_EFFORTS = ["low", "medium", "high"];

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function positiveInteger(value: unknown): number | null {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string"
    ? Number(value)
    : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
}

type ThinkingConfig = {
  efforts: string[];
  defaultEffort: string | null;
  canDisable: boolean;
};

/** 解析上游 thinking_config:保留原始 effort 键,按插入序记录默认档。 */
function thinkingConfig(value: unknown): ThinkingConfig | null {
  const config = object(value);
  if (!config) return null;
  const enabled = object(config.enabled);
  const configured = object(enabled?.efforts);
  const efforts: string[] = [];
  let defaultEffort: string | null = null;
  if (configured) {
    for (const [key, entry] of Object.entries(configured)) {
      if (!key.trim()) continue;
      efforts.push(key);
      if (defaultEffort === null && object(entry)?.is_default === true) defaultEffort = key;
    }
  }
  const canDisable = object(config.disabled) !== null;
  if (efforts.length === 0 && !canDisable) return null;
  return { efforts, defaultEffort, canDisable };
}

/** 非 reasoning 模型不暴露档位;配置为空时回退 low/medium/high。 */
function reasoningEffortsOf(isReasoning: boolean, config: ThinkingConfig | null): string[] {
  if (!isReasoning) return [];
  const configured = (config?.efforts ?? []).filter((effort, index, all) =>
    ALLOWED_EFFORTS.includes(effort) && all.indexOf(effort) === index
  );
  const efforts = configured.length > 0 ? configured : [...DEFAULT_EFFORTS];
  if (config?.canDisable && !efforts.includes("none")) efforts.unshift("none");
  return efforts;
}

function defaultReasoningEffortOf(isReasoning: boolean, config: ThinkingConfig | null): string | null {
  if (!isReasoning) return null;
  const effort = config?.defaultEffort ?? null;
  return effort !== null && ALLOWED_EFFORTS.includes(effort) ? effort : null;
}

export function parseQoderModels(body: unknown): ModelDefinition[] {
  const root = object(body);
  const source = root?.chat;
  if (!Array.isArray(source)) {
    throw new Error("Qoder model discovery response does not contain a chat model list");
  }
  const seen = new Set<string>();
  const defaultModels: ModelDefinition[] = [];
  const otherModels: ModelDefinition[] = [];
  for (const raw of source) {
    const model = object(raw);
    if (!model || model.enable === false) continue;
    const id = text(model.key);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const isReasoning = model.is_reasoning === true;
    const config = thinkingConfig(model.thinking_config);
    const efforts = reasoningEffortsOf(isReasoning, config);
    const defaultEffort = defaultReasoningEffortOf(isReasoning, config);
    const maxOutputTokens = positiveInteger(model.max_output_tokens);
    const maxInputTokens = positiveInteger(model.max_input_tokens) ?? defaultContextTokens(model);
    const privateData: Record<string, JsonValue> = {
      reasoningEfforts: efforts,
      isReasoning,
      source: text(model.source) ?? "system",
    };
    if (defaultEffort !== null) privateData.defaultReasoningEffort = defaultEffort;
    if (maxInputTokens !== null) privateData.maxInputTokens = maxInputTokens;
    const definition: ModelDefinition = {
      id,
      displayName: text(model.display_name) ?? id,
      ...(maxOutputTokens !== null ? { maxOutputTokens } : {}),
      capabilities: { images: model.is_vl === true },
      privateData,
    };
    // 上游默认模型排在最前,让宿主自然选中它。
    (model.is_default === true ? defaultModels : otherModels).push(definition);
  }
  return [...defaultModels, ...otherModels];
}

/** 模型上下文上限;缺失时从 context_config 的条目里取。 */
function defaultContextTokens(model: Record<string, unknown>): number | null {
  const config = object(model.context_config);
  if (!config) return null;
  for (const entry of Object.values(config)) {
    const tokens = positiveInteger(object(entry)?.token_count);
    if (tokens !== null) return tokens;
  }
  return null;
}

export function reasoningEfforts(model: ModelSnapshot): string[] {
  const data = object(model.privateData);
  const efforts = data?.reasoningEfforts;
  return Array.isArray(efforts)
    ? efforts.filter((item): item is string => typeof item === "string")
    : [];
}

export function defaultReasoningEffort(model: ModelSnapshot): string | null {
  const data = object(model.privateData);
  return text(data?.defaultReasoningEffort);
}

/** 模型在 catalog 中的来源,写进 remoteChat 的 model_config.source。 */
export function modelSource(model: ModelSnapshot): string {
  return text(object(model.privateData)?.source) ?? "system";
}

export function modelIsReasoning(model: ModelSnapshot): boolean {
  const flag = object(model.privateData)?.isReasoning;
  return typeof flag === "boolean" ? flag : reasoningEfforts(model).length > 0;
}

export function modelMaxInputTokens(model: ModelSnapshot): number | null {
  return positiveInteger(object(model.privateData)?.maxInputTokens);
}

export const qoderModels: ModelSupport = {
  catalog: "live",
  list: async ({ resource }, context: PluginContext): Promise<ModelDefinition[]> => {
    if (!resource) throw new Error("add a Qoder account before listing models");
    const data = accountData(resource);
    const endpoints = ENDPOINTS[data.region];
    const signed = await signQoderRequest(data, {
      endpoint: endpoints.openApiBaseUrl,
      path: "/algo/api/v2/model/list?Encode=1",
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const response = await context.network.fetch(signed.url, {
      method: "GET",
      headers: signed.headers,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Qoder model discovery failed (HTTP ${response.status}): ${response.body}`);
    }
    let body: unknown;
    try {
      body = JSON.parse(response.body);
    } catch {
      throw new Error("Qoder model discovery returned invalid JSON");
    }
    const models = parseQoderModels(body);
    if (models.length === 0) {
      throw new Error("Qoder model discovery returned no models");
    }
    return models;
  },
};
