import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import type {
  LlmContentPart,
  LlmMessage,
  LlmRequest,
  ModelEvent,
  ProviderOutput,
} from "cursor-byok:provider";
import { REPLAY_KIND } from "cursor-byok:protocol/openai-chat";
import { AGENT_ID } from "./resources.ts";

/** 上游返回非 2xx(含流内非 200 状态信封)时抛出,携带响应体供调用方分类。 */
export class HttpError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`HTTP ${status}: ${body}`);
  }
}

const NOTIFICATIONS_PREFIX = "[NOTIFICATIONS]#";
const IMAGE_OMITTED =
  "[Image omitted: the current model does not support image input. Ask the user to switch to a vision-capable model if the image content is needed.]";

export type QoderChatProfile = {
  /** 模型 key,同时写入 model_config.key 与签名元数据。 */
  modelKey: string;
  displayName: string;
  /** 模型来源,写入 model_config.source。 */
  source: string;
  isReasoning: boolean;
  isVision: boolean;
  maxInputTokens: number | null;
};

export type QoderChatBodyInput = {
  request: LlmRequest;
  profile: QoderChatProfile;
  sessionId: string;
  /** global 为 qodercli,cn 为 qoderclicn。 */
  sessionType: string;
  reasoningEffort: string | null;
};

type AssistantMessage = Extract<LlmMessage, { role: "assistant" }>;
type ToolMessage = Extract<LlmMessage, { role: "tool" }>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function partsText(parts: LlmContentPart[]): string {
  return parts.map((part) => part.type === "text" ? part.text : "").join("");
}

/** 纯文本保持字符串形式;带图片时展开为分块数组,与 remoteChat 的入参形状一致。 */
function contentValue(
  parts: LlmContentPart[],
  vision: boolean,
): { content: JsonValue; contents?: JsonValue } {
  if (parts.every((part) => part.type === "text")) {
    return { content: partsText(parts) };
  }
  const blocks: JsonValue[] = [];
  let hasImage = false;
  for (const part of parts) {
    if (part.type === "text") {
      blocks.push({ type: "text", text: part.text });
      continue;
    }
    if (!vision) {
      blocks.push({ type: "text", text: IMAGE_OMITTED });
      continue;
    }
    hasImage = true;
    blocks.push({
      type: "image_url",
      image_url: { url: `data:${part.mediaType};base64,${part.dataBase64}` },
    });
  }
  return hasImage ? { content: blocks, contents: blocks } : { content: blocks };
}

function assistantValue(message: AssistantMessage): Record<string, JsonValue> | null {
  const replay = message.replayState?.providerKind === REPLAY_KIND
    ? record(message.replayState.value)
    : null;
  const reasoning = text(replay?.reasoning_content);
  if (!message.text && message.toolCalls.length === 0 && !reasoning) return null;
  const value: Record<string, JsonValue> = {
    role: "assistant",
    content: message.text,
  };
  if (reasoning) value.reasoning_content = reasoning;
  if (message.toolCalls.length > 0) {
    value.tool_calls = message.toolCalls.map((toolCall) => ({
      id: toolCall.callId,
      type: "function",
      function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments) },
    }));
  }
  return value;
}

function toolValue(message: ToolMessage, vision: boolean): Record<string, JsonValue> {
  const content = message.parts.length === 0
    ? { content: message.content }
    : contentValue(message.parts, vision);
  return {
    role: "tool",
    ...content,
    tool_call_id: message.callId,
    ...(message.isError ? { is_error: true } : {}),
  };
}

/**
 * 把宿主的规范会话转换成 remoteChat 请求体。形状对齐 qodercli:
 * 系统指令同时进入 system 字段与首条 system 消息(服务端以消息内的 system 为准)。
 */
export function buildQoderChatBody(input: QoderChatBodyInput): Record<string, JsonValue> {
  const { request, profile } = input;
  const systemTexts: string[] = [];
  if (request.instructions) systemTexts.push(request.instructions);
  const messages: JsonValue[] = [];
  if (request.instructions) {
    messages.push({ role: "system", content: request.instructions });
  }
  let lastUserText = "";
  for (const message of request.messages) {
    if (message.role === "system") {
      const value = partsText(message.content);
      systemTexts.push(value);
      messages.push({ role: "system", content: value });
    } else if (message.role === "user") {
      lastUserText = partsText(message.content);
      messages.push({ role: "user", ...contentValue(message.content, profile.isVision) });
    } else if (message.role === "assistant") {
      const value = assistantValue(message);
      if (value) messages.push(value);
    } else if (message.role === "tool") {
      messages.push(toolValue(message, profile.isVision));
    }
  }

  const parameters: Record<string, JsonValue> = {};
  if (request.maxOutputTokens !== null) parameters.max_tokens = request.maxOutputTokens;
  if (input.reasoningEffort !== null) {
    parameters.reasoning_effort = input.reasoningEffort;
    parameters.enable_thinking = input.reasoningEffort !== "none";
  }

  const requestId = crypto.randomUUID();
  return {
    request_id: requestId,
    chat_record_id: requestId,
    request_set_id: requestId,
    session_id: input.sessionId,
    stream: true,
    chat_task: "FREE_INPUT",
    is_reply: true,
    is_retry: false,
    source: 1,
    version: "3",
    agent_id: AGENT_ID,
    aliyun_user_type: "",
    chat_context: {
      text: lastUserText,
      features: [],
      extra: {
        context: [],
        modelConfig: { key: profile.modelKey, is_reasoning: profile.isReasoning },
        originalContent: lastUserText,
      },
      chatPrompt: "",
      imageUrls: null,
    },
    session_type: input.sessionType,
    task_id: "common",
    system: systemTexts.join("\n\n"),
    messages,
    tools: request.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description ?? "",
        parameters: tool.parameters ?? {},
      },
    })),
    parameters,
    model_config: {
      key: profile.modelKey,
      display_name: profile.displayName,
      model: "",
      is_vl: profile.isVision,
      is_reasoning: profile.isReasoning,
      max_input_tokens: profile.maxInputTokens ?? 200_000,
      source: profile.source,
      format: "openai",
      api_key: "",
      url: "",
    },
  };
}

type ToolState = {
  callId: string;
  name: string;
  arguments: string;
  emitted: number;
  started: boolean;
};

/** 部分上游会重发完整片段而不是增量;去重后再拼接。 */
function mergeFragment(target: string, fragment: string): string {
  if (target === fragment || target.endsWith(fragment)) return target;
  if (fragment.startsWith(target)) return fragment;
  return target + fragment;
}

function updateTool(
  index: number,
  callId: string | null,
  name: string | null,
  argumentsDelta: string | null,
  tools: Map<number, ToolState>,
): ModelEvent[] {
  let tool = tools.get(index);
  if (!tool) {
    tool = { callId: "", name: "", arguments: "", emitted: 0, started: false };
    tools.set(index, tool);
  }
  if (callId !== null) tool.callId = mergeFragment(tool.callId, callId);
  if (name !== null) tool.name = mergeFragment(tool.name, name);
  if (argumentsDelta !== null) tool.arguments += argumentsDelta;

  const events: ModelEvent[] = [];
  if (!tool.started && tool.callId && tool.name) {
    tool.started = true;
    events.push({ type: "tool-call-start", index, callId: tool.callId, name: tool.name });
  }
  if (tool.started && tool.emitted < tool.arguments.length) {
    events.push({
      type: "tool-call-arguments-delta",
      index,
      delta: tool.arguments.slice(tool.emitted),
    });
    tool.emitted = tool.arguments.length;
  }
  return events;
}

function eventError(value: Record<string, unknown>): string | null {
  const error = value.error;
  if (error === undefined || error === null) return null;
  if (typeof error === "string") return error;
  return text(record(error)?.message) ?? JSON.stringify(error);
}

function usageEvent(value: unknown): ModelEvent {
  const usage = record(value) ?? {};
  return {
    type: "usage",
    usage: {
      inputTokens: count(usage.prompt_tokens),
      outputTokens: count(usage.completion_tokens),
      totalTokens: count(usage.total_tokens),
      cacheReadTokens: count(record(usage.prompt_tokens_details)?.cached_tokens),
      cacheWriteTokens: null,
      reasoningTokens: count(record(usage.completion_tokens_details)?.reasoning_tokens),
    },
  };
}

function mapFinish(reason: string, hasTools: boolean): "stop" | "length" | "tool-use" {
  if (reason === "tool_calls" || reason === "function_call") return "tool-use";
  if (reason === "length") return "length";
  if (reason === "stop" || reason === "content_filter") return "stop";
  return hasTools ? "tool-use" : "stop";
}

function isQuotaMarker(payload: string): boolean {
  return payload === "[NOT_EXCEED_QUOTA]" || payload.startsWith("[EXCEED_QUOTA]");
}

async function readBody(lines: AsyncIterable<string>): Promise<string> {
  const collected: string[] = [];
  for await (const line of lines) collected.push(line);
  return collected.join("\n");
}

export type QoderChatCall = {
  url: string;
  headers: Record<string, string>;
  body: string;
};

/**
 * 执行一次 Qoder remoteChat 流式调用。上游把 OpenAI Chat chunk 包在
 * `{statusCodeValue, body}` 信封里,这里拆封后映射为宿主统一事件集。
 */
export async function streamQoderChat(
  call: QoderChatCall,
  output: ProviderOutput,
  context: PluginContext,
): Promise<void> {
  const response = await context.network.stream(call.url, {
    method: "POST",
    headers: call.headers,
    body: call.body,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new HttpError(response.status, await readBody(response.lines));
  }

  let textOpen = false;
  let thinkingOpen = false;
  let reasoning = "";
  const tools = new Map<number, ToolState>();
  let finalUsage: ModelEvent | null = null;
  let finish: "stop" | "length" | "tool-use" | null = null;
  let sawDoneMarker = false;
  let eventName = "";

  for await (const line of response.lines) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    if (payload === "[DONE]") {
      sawDoneMarker = true;
      break;
    }
    if (isQuotaMarker(payload) || payload.startsWith(NOTIFICATIONS_PREFIX)) continue;

    let envelope: Record<string, unknown>;
    try {
      envelope = record(JSON.parse(payload)) ?? {};
    } catch {
      throw new Error("Qoder chat SSE returned invalid JSON");
    }

    let chunk: Record<string, unknown>;
    const status = count(envelope.statusCodeValue);
    if (status !== null && typeof envelope.body === "string") {
      const inner = envelope.body.trim();
      if (status !== 200 && eventName !== "finish" && inner !== "[DONE]") {
        throw new HttpError(status, inner);
      }
      if (!inner || inner === "[DONE]") {
        if (inner === "[DONE]") {
          sawDoneMarker = true;
          break;
        }
        continue;
      }
      if (isQuotaMarker(inner) || inner.startsWith(NOTIFICATIONS_PREFIX)) continue;
      try {
        chunk = record(JSON.parse(inner)) ?? {};
      } catch {
        throw new Error("Qoder chat SSE returned invalid chunk");
      }
    } else {
      chunk = envelope;
    }

    const error = eventError(chunk);
    if (error !== null) throw new Error(`Qoder chat error: ${error}`);
    if (chunk.usage !== undefined && chunk.usage !== null) {
      finalUsage = usageEvent(chunk.usage);
    }
    const choice = Array.isArray(chunk.choices) ? record(chunk.choices[0]) : null;
    if (!choice) continue;
    const delta = record(choice.delta) ?? {};
    const reasoningDelta = text(delta.reasoning_content) ?? text(delta.reasoning);
    if (reasoningDelta) {
      if (!thinkingOpen) {
        thinkingOpen = true;
        output.emit({ type: "thinking-start" });
      }
      reasoning += reasoningDelta;
      output.emit({ type: "thinking-delta", text: reasoningDelta });
    }
    const content = text(delta.content);
    if (content) {
      if (thinkingOpen) {
        thinkingOpen = false;
        output.emit({ type: "thinking-end" });
      }
      if (!textOpen) {
        textOpen = true;
        output.emit({ type: "text-start" });
      }
      output.emit({ type: "text-delta", text: content });
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const [position, rawTool] of delta.tool_calls.entries()) {
        const toolDelta = record(rawTool);
        if (!toolDelta) continue;
        const index = count(toolDelta.index) ?? position;
        const fn = record(toolDelta.function) ?? {};
        for (
          const event of updateTool(
            index,
            text(toolDelta.id),
            text(fn.name),
            text(fn.arguments),
            tools,
          )
        ) {
          output.emit(event);
        }
      }
    }
    const finishReason = text(choice.finish_reason);
    if (finishReason !== null) finish = mapFinish(finishReason, tools.size > 0);
  }

  if (thinkingOpen) output.emit({ type: "thinking-end" });
  if (textOpen) output.emit({ type: "text-end" });
  for (const [index, tool] of tools) {
    if (!tool.started) {
      if (!tool.name) throw new Error("Qoder chat tool call is missing name");
      if (!tool.callId) tool.callId = `call-${index}`;
      tool.started = true;
      output.emit({ type: "tool-call-start", index, callId: tool.callId, name: tool.name });
      if (tool.arguments) {
        tool.emitted = tool.arguments.length;
        output.emit({ type: "tool-call-arguments-delta", index, delta: tool.arguments });
      }
    }
    output.emit({ type: "tool-call-end", index });
  }
  if (finalUsage !== null) output.emit(finalUsage);
  if (reasoning) {
    output.emit({
      type: "replay-state",
      providerKind: REPLAY_KIND,
      value: { reasoning_content: reasoning },
    });
  }
  const reason = finish ?? (sawDoneMarker ? (tools.size > 0 ? "tool-use" : "stop") : null);
  if (reason === null) {
    throw new Error("Qoder chat stream ended without finish_reason");
  }
  output.emit({ type: "done", reason });
}
