import type {
  JsonValue,
  NetworkEventStream,
  PluginContext,
} from "cursor-byok:plugin";
import type { ModelSnapshot } from "cursor-byok:model";
import type { LlmRequest, ModelEvent } from "cursor-byok:provider";
import { type AccountData, RESOURCE_TYPE } from "./resources.ts";
import {
  defaultReasoningEffort,
  modelIsReasoning,
  modelMaxInputTokens,
  modelSource,
  parseQoderModels,
  reasoningEfforts,
} from "./models.ts";
import { chooseEffort } from "./provider.ts";
import { buildQoderChatBody, HttpError, streamQoderChat } from "./chat.ts";
import { signQoderInferRequest, signQoderRequest } from "./signer.ts";

function assert(condition: unknown, message = "assertion failed"): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals(actual: unknown, expected: unknown): void {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(`expected ${right}, received ${left}`);
}

function jwt(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload)).replace(/=/g, "").replace(/\+/g, "-").replace(
    /\//g,
    "_",
  );
  return `header.${encoded}.signature`;
}

function account(): AccountData {
  return {
    region: "global",
    accessToken: jwt({ sub: "user-1", exp: 2_000_000_000 }),
    refreshToken: null,
    expiresAtMs: null,
    userId: "user-1",
    userName: "person",
    email: "person@example.com",
  };
}

function snapshot(model: ModelSnapshot): ModelSnapshot {
  return model;
}

type StreamHandler = () => NetworkEventStream;

function context(stream?: StreamHandler): PluginContext {
  return {
    network: {
      fetch: () => Promise.reject(new Error("fetch was not expected")),
      stream: () => {
        if (!stream) return Promise.reject(new Error("stream was not expected"));
        return Promise.resolve(stream());
      },
    },
    signal: new AbortController().signal,
  };
}

async function* lines(items: string[]): AsyncGenerator<string> {
  for (const item of items) yield item;
}

function envelope(chunk: unknown, status = 200): string {
  return `data: ${
    JSON.stringify({
      headers: { "Content-Type": ["application/json"] },
      body: JSON.stringify(chunk),
      statusCodeValue: status,
      statusCode: status === 200 ? "OK" : "ERROR",
    })
  }`;
}

function request(): LlmRequest {
  return {
    instructions: "You are a coding assistant.",
    messages: [
      { role: "system", content: [{ type: "text", text: "Project rules." }] },
      { role: "user", content: [{ type: "text", text: "hi" }] },
      {
        role: "assistant",
        text: "reading",
        thinking: "",
        replayState: {
          providerKind: "openai_chat",
          value: { reasoning_content: "need a file" },
        },
        toolCalls: [{
          index: 0,
          callId: "call-1",
          name: "read_file",
          arguments: { path: "a.ts" },
        }],
      },
      {
        role: "tool",
        callId: "call-1",
        name: "read_file",
        content: '{"content":"x"}',
        isError: false,
        parts: [],
      },
      { role: "user", content: [{ type: "text", text: "thanks" }] },
    ],
    tools: [{
      name: "read_file",
      description: "Read a file",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    }],
    reasoning: { enabled: true, effort: "medium" },
    latency: "standard",
    maxOutputTokens: 4096,
    cacheKey: "session-1",
  };
}

Deno.test("model discovery parses the new chat catalog and keeps efficient", () => {
  const models = parseQoderModels({
    chat: [
      {
        key: "auto",
        display_name: "Auto",
        enable: true,
        is_vl: true,
        is_reasoning: true,
        is_default: true,
        source: "system",
        max_input_tokens: 200_000,
        thinking_config: {
          enabled: { efforts: { low: { is_default: true }, high: {} } },
          disabled: {},
        },
      },
      {
        key: "efficient",
        status: "idle",
        format: "openai",
        source: "system",
        enable: true,
        display_name: "Efficient",
        is_vl: true,
        is_reasoning: false,
        is_default: false,
        price_factor: 0,
        original_price_factor: 0.1,
        max_input_tokens: 200_000,
        tags: ["free"],
        is_free: true,
        is_lite_plan: true,
        context_config: { "200K": { token_count: 200_000, is_default: true } },
      },
      { key: "hidden", display_name: "Hidden", enable: false },
      { key: "efficient", display_name: "Duplicate", enable: true },
    ],
  });
  assertEquals(models.map((model) => model.id), ["auto", "efficient"]);
  const auto = snapshot(models[0]);
  assertEquals(reasoningEfforts(auto), ["none", "low", "high"]);
  assertEquals(defaultReasoningEffort(auto), "low");
  assertEquals(modelIsReasoning(auto), true);

  const efficient = snapshot(models[1]);
  assertEquals(efficient.displayName, "Efficient");
  assertEquals(efficient.capabilities, { images: true });
  assertEquals(reasoningEfforts(efficient), []);
  assertEquals(modelIsReasoning(efficient), false);
  assertEquals(modelSource(efficient), "system");
  assertEquals(modelMaxInputTokens(efficient), 200_000);
  assertEquals(efficient.privateData, {
    reasoningEfforts: [],
    isReasoning: false,
    source: "system",
    maxInputTokens: 200_000,
  });
});

Deno.test("legacy qcode shape is rejected instead of yielding an empty model list", () => {
  let failed = false;
  try {
    parseQoderModels({ qcode: [] });
  } catch (error) {
    failed = error instanceof Error && error.message.includes("chat");
  }
  assert(failed, "expected parseQoderModels to reject the legacy catalog shape");
});

Deno.test("always-thinking models omit none and fall back to a supported effort", () => {
  const models = parseQoderModels({
    chat: [{
      key: "gmodel_latest",
      display_name: "GLM-5.4",
      enable: true,
      is_reasoning: true,
      thinking_config: {
        enabled: {
          efforts: { high: { is_default: true }, low: {}, max: {} },
          is_default: true,
        },
      },
    }],
  });
  const glm = snapshot(models[0]);
  assertEquals(reasoningEfforts(glm), ["high", "low", "max"]);
  assertEquals(defaultReasoningEffort(glm), "high");
  assertEquals(
    chooseEffort(reasoningEfforts(glm), defaultReasoningEffort(glm), {
      enabled: false,
      effort: null,
    }),
    "high",
  );
  assertEquals(
    chooseEffort(reasoningEfforts(glm), defaultReasoningEffort(glm), {
      enabled: true,
      effort: "low",
    }),
    "low",
  );
  assertEquals(
    chooseEffort(reasoningEfforts(glm), defaultReasoningEffort(glm), {
      enabled: true,
      effort: "medium",
    }),
    "high",
  );
});

Deno.test("disableable models keep none when thinking is turned off", () => {
  const efforts = ["none", "low", "high"];
  assertEquals(chooseEffort(efforts, "low", { enabled: false, effort: null }), "none");
  assertEquals(chooseEffort(efforts, "low", { enabled: true, effort: "none" }), "none");
  assertEquals(chooseEffort(efforts, "low", { enabled: true, effort: "high" }), "high");
  assertEquals(chooseEffort(efforts, "low", { enabled: true, effort: null }), "low");
  assertEquals(chooseEffort([], null, { enabled: false, effort: null }), null);
});

Deno.test("chat body keeps system instructions in messages and replays reasoning", () => {
  const body = buildQoderChatBody({
    request: request(),
    profile: {
      modelKey: "efficient",
      displayName: "Efficient",
      source: "system",
      isReasoning: false,
      isVision: true,
      maxInputTokens: 200_000,
    },
    sessionId: "session-1",
    sessionType: "qodercli",
    reasoningEffort: null,
  });
  assertEquals(body.session_id, "session-1");
  assertEquals(body.session_type, "qodercli");
  assertEquals(body.agent_id, "agent_common");
  assertEquals(body.task_id, "common");
  assertEquals(body.system, "You are a coding assistant.\n\nProject rules.");
  assertEquals(body.model_config, {
    key: "efficient",
    display_name: "Efficient",
    model: "",
    is_vl: true,
    is_reasoning: false,
    max_input_tokens: 200_000,
    source: "system",
    format: "openai",
    api_key: "",
    url: "",
  });
  assertEquals(body.parameters, { max_tokens: 4096 });
  const messages = body.messages as Record<string, JsonValue>[];
  assertEquals(messages.map((message) => message.role), [
    "system",
    "system",
    "user",
    "assistant",
    "tool",
    "user",
  ]);
  assertEquals(messages[2].content, "hi");
  assertEquals(messages[3], {
    role: "assistant",
    content: "reading",
    reasoning_content: "need a file",
    tool_calls: [{
      id: "call-1",
      type: "function",
      function: { name: "read_file", arguments: '{"path":"a.ts"}' },
    }],
  });
  assertEquals(messages[4], {
    role: "tool",
    content: '{"content":"x"}',
    tool_call_id: "call-1",
  });
  assertEquals((body.chat_context as Record<string, JsonValue>).text, "thanks");
  assertEquals(body.tools, [{
    type: "function",
    function: {
      name: "read_file",
      description: "Read a file",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  }]);
});

Deno.test("chat body maps reasoning effort and omits images for non-vision models", () => {
  const body = buildQoderChatBody({
    request: {
      ...request(),
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", mediaType: "image/png", dataBase64: "AAAA" },
        ],
      }],
    },
    profile: {
      modelKey: "efficient",
      displayName: "Efficient",
      source: "system",
      isReasoning: true,
      isVision: false,
      maxInputTokens: null,
    },
    sessionId: "session-2",
    sessionType: "qoderclicn",
    reasoningEffort: "high",
  });
  assertEquals(body.parameters, {
    max_tokens: 4096,
    reasoning_effort: "high",
    enable_thinking: true,
  });
  const messages = body.messages as Record<string, JsonValue>[];
  const user = messages.find((message) => message.role === "user") as {
    content: Record<string, JsonValue>[];
  };
  assertEquals(user.content.map((part) => part.type), ["text", "text"]);
  assert(
    String(user.content[1].text).includes("Image omitted"),
    "non-vision models should receive an image placeholder",
  );
});

Deno.test("stream unwraps SSE envelopes into normalized events", async () => {
  const events: ModelEvent[] = [];
  await streamQoderChat(
    {
      url: "https://api.qoder.sh/algo/api/v2/service/pro/sse/agent_chat_generation",
      headers: {},
      body: "{}",
    },
    { emit: (event) => events.push(event) },
    context(() => ({
      status: 200,
      headers: {},
      lines: lines([
        envelope({ choices: [{ delta: { reasoning_content: "think" } }] }),
        envelope({ choices: [{ delta: { content: "Hel" } }] }),
        envelope({ choices: [{ delta: { content: "lo" } }] }),
        envelope({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "call-1",
                function: { name: "read_file", arguments: '{"path":' },
              }],
            },
          }],
        }),
        envelope({
          choices: [{
            delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] },
          }],
        }),
        envelope({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
        envelope({
          usage: {
            prompt_tokens: 10,
            completion_tokens: 4,
            total_tokens: 14,
            prompt_tokens_details: { cached_tokens: 2 },
            completion_tokens_details: { reasoning_tokens: 1 },
          },
        }),
        'data: {"statusCodeValue":200,"body":"[DONE]"}',
      ]),
    })),
  );
  assertEquals(events, [
    { type: "thinking-start" },
    { type: "thinking-delta", text: "think" },
    { type: "thinking-end" },
    { type: "text-start" },
    { type: "text-delta", text: "Hel" },
    { type: "text-delta", text: "lo" },
    { type: "tool-call-start", index: 0, callId: "call-1", name: "read_file" },
    { type: "tool-call-arguments-delta", index: 0, delta: '{"path":' },
    { type: "tool-call-arguments-delta", index: 0, delta: '"a.ts"}' },
    { type: "text-end" },
    { type: "tool-call-end", index: 0 },
    {
      type: "usage",
      usage: {
        inputTokens: 10,
        outputTokens: 4,
        totalTokens: 14,
        cacheReadTokens: 2,
        cacheWriteTokens: null,
        reasoningTokens: 1,
      },
    },
    {
      type: "replay-state",
      providerKind: "openai_chat",
      value: { reasoning_content: "think" },
    },
    { type: "done", reason: "tool-use" },
  ]);
});

Deno.test("stream turns a non-200 envelope into HttpError and skips quota markers", async () => {
  let caught: unknown = null;
  try {
    await streamQoderChat(
      { url: "https://api.qoder.sh/x", headers: {}, body: "{}" },
      { emit: () => {} },
      context(() => ({
        status: 200,
        headers: {},
        lines: lines([
          "data: [NOT_EXCEED_QUOTA]",
          "data: [NOTIFICATIONS]#ping",
          envelope({ message: "too many requests" }, 429),
        ]),
      })),
    );
  } catch (error) {
    caught = error;
  }
  assert(caught instanceof HttpError, "expected HttpError for non-200 envelope");
  assertEquals(caught.status, 429);

  const events: ModelEvent[] = [];
  await streamQoderChat(
    { url: "https://api.qoder.sh/x", headers: {}, body: "{}" },
    { emit: (event) => events.push(event) },
    context(() => ({
      status: 200,
      headers: {},
      lines: lines([
        envelope({ choices: [{ delta: { content: "ok" } }] }),
        envelope({ choices: [{ delta: {}, finish_reason: "stop" }] }),
        "data: [DONE]",
      ]),
    })),
  );
  assertEquals(events, [
    { type: "text-start" },
    { type: "text-delta", text: "ok" },
    { type: "text-end" },
    { type: "done", reason: "stop" },
  ]);
});

Deno.test("signer produces COSY headers and an encrypted body for efficient", async () => {
  const data = account();
  const signedList = await signQoderRequest(data, {
    endpoint: "https://api.qoder.sh",
    path: "/algo/api/v2/model/list?Encode=1",
    method: "GET",
    headers: { Accept: "application/json" },
  });
  assertEquals(signedList.url, "https://api.qoder.sh/algo/api/v2/model/list?Encode=1");
  assertEquals(signedList.headers["X-Qoder-Region"], "2");
  assertEquals(signedList.headers["Accept"], "application/json");
  assert(
    Object.keys(signedList.headers).some((key) => key.toLowerCase() === "authorization"),
    "signed list request must carry an authorization header",
  );

  const signed = await signQoderInferRequest(data, {
    endpoint: "https://api.qoder.sh",
    bodyJson: JSON.stringify({ model_config: { key: "efficient" } }),
    modelKey: "efficient",
    modelSource: "system",
  });
  assert(
    signed.url.includes("/algo/api/v2/service/pro/sse/agent_chat_generation"),
    `unexpected inference url: ${signed.url}`,
  );
  assertEquals(signed.headers["X-Qoder-Region"], "2");
  assert(signed.body.length > 0, "inference request body must be encrypted");
  assert(!signed.body.includes('"model_config"'), "inference body must not be plaintext");
});

Deno.test("cn region inference skips the global region header", async () => {
  const signed = await signQoderInferRequest({ ...account(), region: "cn" }, {
    endpoint: "https://gateway.qoder.com.cn",
    bodyJson: "{}",
    modelKey: "efficient",
    modelSource: "system",
  });
  assert(signed.url.startsWith("https://gateway.qoder.com.cn/"), `unexpected url: ${signed.url}`);
  assert(!("X-Qoder-Region" in signed.headers), "cn requests must not send X-Qoder-Region");
});

Deno.test("resource type stays stable for existing accounts", () => {
  assertEquals(RESOURCE_TYPE, "qoder-account");
});
