# OpenAI 协议支持

<cite>
**本文引用的文件**   
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/plugin/sdk/provider.ts](file://server/src/plugin/sdk/provider.ts)
- [server/src/plugin/sdk/protocol/openai_chat.ts](file://server/src/plugin/sdk/protocol/openai_chat.ts)
- [server/src/plugin/sdk/protocol/openai_responses.ts](file://server/src/plugin/sdk/protocol/openai_responses.ts)
- [server/plugins/build-in/codex-auth/provider.ts](file://server/plugins/build-in/codex-auth/provider.ts)
- [server/plugins/build-in/grok-auth/grok_test.ts](file://server/plugins/build-in/grok-auth/grok_test.ts)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与可靠性](#性能与可靠性)
8. [故障排查](#故障排查)
9. [结论](#结论)
10. [附录：OpenAI 兼容插件开发示例](#附录openai-兼容插件开发示例)

## 简介

本文面向希望为 Cursor 服务端接入 OpenAI 协议的开发者，说明如何适配 Chat Completions 和 Responses API。文档覆盖以下内容：

- 外部 OpenAI 兼容请求的解析规则。
- 消息、工具、推理、延迟档位、缓存键等参数的映射方式。
- 增量文本、思考内容、工具调用、使用统计等响应事件的标准输出。
- HTTP 错误、流结束异常、工具元数据不完整等错误处理策略。
- 基于 TypeScript SDK 的 OpenAI 兼容提供商插件实现要点。

该能力由外部 API 路由、协议解析层、插件 SDK 类型契约以及两个 OpenAI 协议适配器共同组成。

## 项目结构

OpenAI 协议相关代码主要分布在以下位置：

| 层级 | 路径 | 职责 |
|---|---|---|
| 外部 API | `server/src/api/byok/mod.rs` | 暴露 `/byok/v1/chat/completions` 与 `/byok/v1/responses` 路由，鉴权并分发到协议解析器。 |
| 协议解析 | `server/src/api/byok/protocol.rs` | 把 OpenAI Chat、Responses、Anthropic Messages 请求统一解析为内部 `ModelRequest`。 |
| 插件 SDK | `server/src/plugin/sdk/provider.ts` | 定义 LLM 请求、消息、工具、事件、结果等标准契约。 |
| Chat 适配器 | `server/src/plugin/sdk/protocol/openai_chat.ts` | 构建 Chat Completions 请求体，解析 SSE 文本、思考、工具调用和使用统计。 |
| Responses 适配器 | `server/src/plugin/sdk/protocol/openai_responses.ts` | 构建 Responses 请求体，解析 item 流、函数参数快照、加密推理回放状态。 |
| 插件示例 | `server/plugins/build-in/codex-auth/provider.ts` | 展示如何通过 Responses 适配器调用上游，并控制额外请求体字段。 |
| 测试参考 | `server/plugins/build-in/grok-test/grok_test.ts` | 展示上游对 `reasoning_effort`、`service_tier`、`prompt_cache_key` 的行为差异。 |

```mermaid
graph TB
Client["外部客户端"]
ByokRouter["外部 API 路由<br/>byok/v1/chat/completions<br/>byok/v1/responses"]
ProtocolParser["协议解析器<br/>Chat / Responses / Messages"]
PluginSdk["插件 SDK 契约<br/>LlmRequest / ModelEvent"]
ChatAdapter["OpenAI Chat 适配器"]
ResponsesAdapter["OpenAI Responses 适配器"]
Upstream["上游 OpenAI 或兼容服务"]
Client --> ByokRouter
ByokRouter --> ProtocolParser
ProtocolParser --> PluginSdk
PluginSdk --> ChatAdapter
PluginSdk --> ResponsesAdapter
ChatAdapter --> Upstream
ResponsesAdapter --> Upstream
```

**图表来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/plugin/sdk/provider.ts:54-92](file://server/src/plugin/sdk/provider.ts#L54-L92)
- [server/src/plugin/sdk/protocol/openai_chat.ts:50-107](file://server/src/plugin/sdk/protocol/openai_chat.ts#L50-L107)
- [server/src/plugin/sdk/protocol/openai_responses.ts:69-131](file://server/src/plugin/sdk/protocol/openai_responses.ts#L69-L131)

**章节来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/plugin/sdk/provider.ts:54-92](file://server/src/plugin/sdk/provider.ts#L54-L92)

## 核心组件

### 外部 API 路由

外部路由负责：

- 校验请求头中的密钥。
- 读取 `model` 字段。
- 根据路径选择协议：`chat/completions` 对应 Chat，`responses` 对应 Responses。
- 将请求交给协议解析器。
- 在满足条件时，可转发到原生直连实现。

**章节来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:114-136](file://server/src/api/byok/mod.rs#L114-L136)
- [server/src/api/byok/mod.rs:138-168](file://server/src/api/byok/mod.rs#L138-L168)

### 协议解析器

协议解析器把不同 OpenAI 风格请求转换为统一的内部请求对象。

| 协议 | 输入关键字段 | 历史消息来源 | 工具定义来源 | 最大输出令牌 |
|---|---|---|---|---|
| Chat | `messages` | `messages` 数组 | `tools` | `max_completion_tokens` 或 `max_tokens` |
| Responses | `input` | `input` 字符串或数组 | `tools` | `max_output_tokens` |
| Anthropic Messages | `messages` | `messages` 数组 | `tools` | `max_tokens` |

解析器还负责：

- 校验必填字段。
- 把 system、user、assistant、tool 角色映射到内部消息。
- 解析图片、文本、函数调用、函数结果。
- 把工具定义归一化为内部 `ToolDefinition`。

**章节来源**  
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/protocol.rs:178-272](file://server/src/api/byok/protocol.rs#L178-L272)
- [server/src/api/byok/protocol.rs:274-324](file://server/src/api/byok/protocol.rs#L274-L324)
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

### 插件 SDK 契约

插件 SDK 定义了插件与宿主之间的标准契约：

- `LlmRequest`：系统指令、消息列表、工具列表、推理开关与档位、延迟档位、最大输出令牌、会话级缓存键。
- `LlmMessage`：system、user、assistant、tool 四类消息。
- `ModelEvent`：文本开始、文本增量、文本结束、思考开始、思考增量、思考结束、工具调用开始、工具参数增量、工具调用结束、回放状态、使用统计、完成原因。
- `ProviderResult`：成功、资源错误、请求错误三种结果。

**章节来源**  
- [server/src/plugin/sdk/provider.ts:54-92](file://server/src/plugin/sdk/provider.ts#L54-L92)
- [server/src/plugin/sdk/provider.ts:94-129](file://server/src/plugin/sdk/provider.ts#L94-L129)

## 架构总览

下图展示一次 OpenAI 兼容调用的端到端流程。

```mermaid
sequenceDiagram
participant Client as "外部客户端"
participant Byok as "外部 API 路由"
participant Parser as "协议解析器"
participant Adapter as "OpenAI 协议适配器"
participant Upstream as "上游 OpenAI 或兼容服务"
Client->>Byok : "POST /byok/v1/chat/completions 或 /byok/v1/responses"
Byok->>Byok : "校验密钥并提取 model"
Byok->>Parser : "按协议解析请求体"
Parser-->>Byok : "返回内部 ModelRequest"
Byok->>Adapter : "调用 Chat 或 Responses 适配器"
Adapter->>Upstream : "发送标准化请求"
Upstream-->>Adapter : "SSE 增量响应"
Adapter-->>Byok : "标准化 ModelEvent 流"
Byok-->>Client : "返回文本、思考、工具调用、使用统计和完成原因"
```

**图表来源**  
- [server/src/api/byok/mod.rs:114-168](file://server/src/api/byok/mod.rs#L114-L168)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/plugin/sdk/protocol/openai_chat.ts:196-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L317)
- [server/src/plugin/sdk/protocol/openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)

## 详细组件分析

### Chat Completions 适配

#### 请求映射

Chat 适配器会把内部请求映射为 OpenAI Chat Completions 请求体：

| 内部字段 | Chat 请求字段 | 说明 |
|---|---|---|
| `instructions` | `messages[role="system"].content` | 系统指令放在第一条 system 消息中。 |
| `messages` | `messages` | user、assistant、tool 分别映射。 |
| `tools` | `tools` | 每个工具生成 `type="function"` 及 `function` 对象。 |
| `maxOutputTokens` | `max_completion_tokens` | 为空时不发送。 |
| `reasoning.effort` | `reasoning_effort` | 仅在非空时发送。 |
| `latency === "fast"` | `service_tier = "fast"` | 部分上游可能不接受该值。 |
| `cacheKey` | `prompt_cache_key` | 用于会话级前缀缓存亲和。 |
| `extraBody` | 合并进请求体 | 插件可在最后追加自定义字段。 |

Assistant 消息会保留 `reasoning_content` 回放状态；纯 assistant 且无可见内容时会被跳过，避免上游拒绝空内容。

**章节来源**  
- [server/src/plugin/sdk/protocol/openai_chat.ts:50-107](file://server/src/plugin/sdk/protocol/openai_chat.ts#L50-L107)

#### 响应解析

Chat 适配器从 SSE 流中解析：

- `delta.content`：普通文本增量。
- `delta.reasoning_content` 或 `delta.reasoning`：思考内容增量。
- `delta.tool_calls`：工具调用增量。
- `finish_reason`：映射为 `stop`、`length`、`tool-use`。
- `usage`：输入、输出、总计、缓存读、推理 token。

流结束时，若没有 `finish_reason`，会抛出错误；若存在工具调用但缺少名称，也会抛出错误。

```mermaid
flowchart TD
Start["进入 Chat 流式解析"]
Line["读取 SSE 行"]
Parse["解析 JSON"]
ErrorCheck{"包含 error?"}
Usage["收集 usage"]
Choice["读取 choice.delta"]
Reasoning{"出现 reasoning 增量?"}
Text{"出现 content 增量?"}
ToolCalls{"出现 tool_calls?"}
Finish{"收到 finish_reason?"}
Done["发出 done 事件"]
Throw["抛出流结束异常"]
Start --> Line --> Parse --> ErrorCheck
ErrorCheck --> |是| Throw
ErrorCheck --> |否| Usage --> Choice
Choice --> Reasoning
Reasoning --> |是| Text
Reasoning --> |否| Text
Text --> ToolCalls
ToolCalls --> Finish
Finish --> |是| Done
Finish --> |否| Line
Done --> End["结束"]
Throw --> End
```

**图表来源**  
- [server/src/plugin/sdk/protocol/openai_chat.ts:196-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L317)

### Responses API 适配

#### 请求映射

Responses 适配器会把内部请求映射为 OpenAI Responses 请求体：

| 内部字段 | Responses 请求字段 | 说明 |
|---|---|---|
| `instructions` | `instructions` | 顶层指令。 |
| `messages` | `input` | 用户、助手、工具结果、函数调用项。 |
| `tools` | `tools` | 每个工具生成 `type="function"`，并设置 `strict: false`。 |
| `maxOutputTokens` | `max_output_tokens` | 为空时不发送。 |
| `reasoning.enabled` 或 `reasoning.effort` | `reasoning.summary` 与可选 `effort` | 启用推理或指定 effort 时发送。 |
| `latency === "fast"` | `service_tier = "priority"` | 上游规范值为 `priority`。 |
| `cacheKey` | `prompt_cache_key` | 会话级前缀缓存亲和。 |
| `extraBody` | 合并进请求体 | 例如 `{ store: false }`。 |

助手消息中的回放状态会以 `reasoning` 项形式重新放入 `input`，供下一轮回放。

**章节来源**  
- [server/src/plugin/sdk/protocol/openai_responses.ts:69-131](file://server/src/plugin/sdk/protocol/openai_responses.ts#L69-L131)

#### 响应解析

Responses 适配器处理多种 item 事件：

- `response.output_text.delta`：文本增量。
- `response.output_text.done`：最终文本，用于补齐缺失的后缀。
- `response.reasoning_text.delta` 与 `response.reasoning_summary_text.delta`：思考增量。
- `response.output_item.added`：新增函数调用项。
- `response.function_call_arguments.delta`：函数参数增量。
- `response.function_call_arguments.done`：函数参数快照。
- `response.completed`：使用统计、收尾未结束的工具、回放状态、完成原因。
- `response.incomplete`：长度限制导致的终止。
- `response.failed`：直接抛出错误。

```mermaid
flowchart TD
Start["进入 Responses 流式解析"]
Item["解析 item 类型"]
TextDelta["output_text.delta"]
TextDone["output_text.done"]
ReasoningDelta["reasoning delta"]
FunctionCallAdded["output_item.added"]
FunctionArgsDelta["function_call_arguments.delta"]
FunctionArgsDone["function_call_arguments.done"]
Completed["response.completed"]
Incomplete["response.incomplete"]
Failed["response.failed"]
Terminal{"是否到达终态?"}
Done["发出 done 事件"]
Throw["抛出异常"]
Start --> Item
Item --> TextDelta
Item --> TextDone
Item --> ReasoningDelta
Item --> FunctionCallAdded
Item --> FunctionArgsDelta
Item --> FunctionArgsDone
Item --> Completed
Item --> Incomplete
Item --> Failed
Completed --> Terminal
Incomplete --> Terminal
Failed --> Throw
Terminal --> |是| Done
Terminal --> |否| Start
```

**图表来源**  
- [server/src/plugin/sdk/protocol/openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)

### 工具调用与参数拼接

两个适配器都维护一个工具状态表，处理以下情况：

- 上游可能重发完整片段，而不是严格增量。
- 函数参数可能先以增量到达，再以快照补齐。
- 工具调用可能在流末尾才补全。
- 工具名称或 call_id 缺失时应抛出明确错误。

Chat 适配器使用“去重拼接”策略，Responses 适配器则区分增量与快照，并在最终快照不匹配时抛出错误。

**章节来源**  
- [server/src/plugin/sdk/protocol/openai_chat.ts:117-154](file://server/src/plugin/sdk/protocol/openai_chat.ts#L117-L154)
- [server/src/plugin/sdk/protocol/openai_responses.ts:147-187](file://server/src/plugin/sdk/protocol/openai_responses.ts#L147-L187)

### 使用统计与回放状态

| 协议 | 使用统计字段 | 回放状态 |
|---|---|---|
| Chat | `prompt_tokens`、`completion_tokens`、`total_tokens`、`prompt_tokens_details.cached_tokens`、`completion_tokens_details.reasoning_tokens` | `reasoning_content` |
| Responses | `input_tokens`、`output_tokens`、`total_tokens`、`input_tokens_details.cached_tokens`、`output_tokens_details.reasoning_tokens` | `items` 中的 `reasoning` 项 |

回放状态会在流结束前发出一次，宿主将其存入 assistant 消息，以便下一轮原样回传给上游。

**章节来源**  
- [server/src/plugin/sdk/protocol/openai_chat.ts:163-176](file://server/src/plugin/sdk/protocol/openai_chat.ts#L163-L176)
- [server/src/plugin/sdk/protocol/openai_chat.ts:304-310](file://server/src/plugin/sdk/protocol/openai_chat.ts#L304-L310)
- [server/src/plugin/sdk/protocol/openai_responses.ts:205-218](file://server/src/plugin/sdk/protocol/openai_responses.ts#L205-L218)
- [server/src/plugin/sdk/protocol/openai_responses.ts:289-294](file://server/src/plugin/sdk/protocol/openai_responses.ts#L289-L294)

### 错误处理与重试机制

当前协议适配层的错误处理包括：

- HTTP 非 2xx：抛出携带状态码和完整响应体的 `HttpError`。
- SSE JSON 解析失败：抛出无效 JSON 错误。
- 流内业务错误：如 Responses 的 `response.failed`。
- 流结束异常：Chat 缺少 `finish_reason`、Responses 缺少 `response.completed` 或 `response.incomplete`。
- 工具元数据异常：缺少名称、call_id 或最终参数不一致。

重试逻辑不在协议适配器内部实现，而是由上层 Provider 或调用方根据错误类型决定。例如资源错误可以切换到其他资源重试，网络错误可以指数退避重试。

**章节来源**  
- [server/src/plugin/sdk/protocol/openai_chat.ts:7-12](file://server/src/plugin/sdk/protocol/openai_chat.ts#L7-L12)
- [server/src/plugin/sdk/protocol/openai_chat.ts:210-237](file://server/src/plugin/sdk/protocol/openai_chat.ts#L210-L237)
- [server/src/plugin/sdk/protocol/openai_chat.ts:311-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L311-L317)
- [server/src/plugin/sdk/protocol/openai_responses.ts:7-12](file://server/src/plugin/sdk/protocol/openai_responses.ts#L7-L12)
- [server/src/plugin/sdk/protocol/openai_responses.ts:245-247](file://server/src/plugin/sdk/protocol/openai_responses.ts#L245-L247)
- [server/src/plugin/sdk/protocol/openai_responses.ts:414-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L414-L435)

## 依赖关系分析

```mermaid
graph LR
ByokMod["外部 API 路由"]
ProtocolRs["协议解析器"]
ProviderTs["插件 SDK 契约"]
ChatTs["Chat 适配器"]
ResponsesTs["Responses 适配器"]
CodexProvider["Codex 认证插件"]
GrokTest["Grok 测试用例"]
ByokMod --> ProtocolRs
ProtocolRs --> ProviderTs
ProviderTs --> ChatTs
ProviderTs --> ResponsesTs
ResponsesTs --> CodexProvider
GrokTest --> ResponsesTs
```

**图表来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/plugin/sdk/provider.ts:54-92](file://server/src/plugin/sdk/provider.ts#L54-L92)
- [server/src/plugin/sdk/protocol/openai_chat.ts:50-107](file://server/src/plugin/sdk/protocol/openai_chat.ts#L50-L107)
- [server/src/plugin/sdk/protocol/openai_responses.ts:69-131](file://server/src/plugin/sdk/protocol/openai_responses.ts#L69-L131)
- [server/plugins/build-in/codex-auth/provider.ts:92-110](file://server/plugins/build-in/codex-auth/provider.ts#L92-L110)
- [server/plugins/build-in/grok-auth/grok_test.ts:261-287](file://server/plugins/build-in/grok-auth/grok_test.ts#L261-L287)

**章节来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/plugin/sdk/provider.ts:54-92](file://server/src/plugin/sdk/provider.ts#L54-L92)
- [server/plugins/build-in/codex-auth/provider.ts:92-110](file://server/plugins/build-in/codex-auth/provider.ts#L92-L110)
- [server/plugins/build-in/grok-auth/grok_test.ts:261-287](file://server/plugins/build-in/grok-auth/grok_test.ts#L261-L287)

## 性能与可靠性

### 性能特性

- 流式传输：两个适配器均通过 SSE 流式读取，避免等待完整响应。
- 增量拼接：Chat 适配器对重复片段做去重拼接，减少重复文本。
- 最终文本补齐：Responses 适配器在 `output_text.done` 后补齐缺失后缀。
- 工具参数快照：Responses 适配器用快照校验增量一致性，避免参数错位。
- 使用统计聚合：在流结束前集中发出 `usage` 事件，便于上层记录。

### 可靠性建议

- 对 HTTP 非 2xx 响应，应记录完整响应体，便于区分授权、配额、模型不存在等问题。
- 对 SSE 解析失败，应视为不可恢复的网络或上游格式错误。
- 对工具调用缺失名称或 call_id，应快速失败，避免后续工具执行阶段产生难以定位的错误。
- 对 Responses 的最终参数与流式参数不一致，应立即报错，防止下游执行错误参数。
- 对 `reasoning_effort`、`service_tier`、`prompt_cache_key` 等字段，应根据上游兼容性决定是否发送。

## 故障排查

| 现象 | 可能原因 | 排查方向 |
|---|---|---|
| 请求被拒绝并返回非 2xx | 密钥无效、模型不存在、上游限流 | 检查外部 API 鉴权、`model` 字段、上游状态码和响应体。 |
| SSE 解析失败 | 上游返回非 JSON 或分片不完整 | 查看原始 SSE 行，确认 `data:` 前缀和 JSON 有效性。 |
| 流结束但没有 `finish_reason` | 上游提前断开或未返回完成标记 | 检查上游日志，确认流是否正常结束。 |
| 工具调用没有名称 | 上游只返回 index 或参数，未返回 name | 检查 `delta.tool_calls` 或 `output_item.added` 中的函数元数据。 |
| Responses 参数快照不一致 | 增量与最终快照不一致 | 检查 `function_call_arguments.delta` 与 `done` 快照。 |
| 推理字段不被上游接受 | 上游不支持 `reasoning_effort` 或 `service_tier` | 参考测试用例，按需移除这些字段。 |

**章节来源**  
- [server/src/plugin/sdk/protocol/openai_chat.ts:210-237](file://server/src/plugin/sdk/protocol/openai_chat.ts#L210-L237)
- [server/src/plugin/sdk/protocol/openai_chat.ts:311-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L311-L317)
- [server/src/plugin/sdk/protocol/openai_responses.ts:245-247](file://server/src/plugin/sdk/protocol/openai_responses.ts#L245-L247)
- [server/src/plugin/sdk/protocol/openai_responses.ts:414-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L414-L435)
- [server/plugins/build-in/grok-auth/grok_test.ts:279-287](file://server/plugins/build-in/grok-auth/grok_test.ts#L279-L287)

## 结论

Cursor 对外暴露了 OpenAI 兼容的外部 API，并通过协议解析器和插件 SDK 契约，把 Chat Completions 与 Responses API 的差异收敛为标准事件流。开发者只需遵循 `LlmRequest` 和 `ModelEvent` 契约，即可为任意 OpenAI 兼容上游编写插件。对于字段兼容性、流结束语义、工具参数一致性和使用统计，应优先参考现有 Chat 与 Responses 适配器实现。

## 附录：OpenAI 兼容插件开发示例

### 插件入口与调用流程

插件需要实现 `invoke`，接收模型、资源、请求，并向 `output` 发出标准化事件。以 Responses 适配器为例，典型流程如下：

```mermaid
sequenceDiagram
participant Plugin as "插件 invoke"
participant Adapter as "Responses 适配器"
participant Output as "ProviderOutput"
participant Upstream as "上游服务"
Plugin->>Adapter : "传入 url、model、request、headers、extraBody"
Adapter->>Upstream : "POST 标准化请求体"
Upstream-->>Adapter : "SSE 流"
Adapter->>Output : "text-start / text-delta / thinking-* / tool-call-* / usage / done"
Adapter-->>Plugin : "Promise 完成"
Plugin-->>Plugin : "返回 completed 或错误结果"
```

**图表来源**  
- [server/src/plugin/sdk/protocol/openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)
- [server/plugins/build-in/codex-auth/provider.ts:92-110](file://server/plugins/build-in/codex-auth/provider.ts#L92-L110)

### 关键实现要点

1. **请求构造**  
   - 使用 `buildResponsesBody` 或 `buildChatBody` 构造请求体。
   - 通过 `extraBody` 追加上游需要的额外字段。
   - 对 `reasoning_effort`、`service_tier`、`prompt_cache_key` 等字段，根据上游兼容性决定是否发送。

2. **流式输出**  
   - 不要自行组装文本，直接使用适配器发出的 `text-start`、`text-delta`、`text-end`。
   - 思考内容使用 `thinking-start`、`thinking-delta`、`thinking-end`。
   - 工具调用使用 `tool-call-start`、`tool-call-arguments-delta`、`tool-call-end`。
   - 使用统计使用 `usage`。
   - 完成时使用 `done`，并由适配器决定 `stop`、`length`、`tool-use`。

3. **错误分类**  
   - HTTP 错误携带状态码和响应体，适合区分授权、配额、模型问题。
   - 流内错误适合触发重试或切换资源。
   - 请求级错误适合直接返回 `request-error`。
   - 资源级错误适合返回 `resource-error`，以便宿主更换资源重试。

4. **上游兼容性测试**  
   - 验证 `prompt_cache_key` 是否生效。
   - 验证 `reasoning_effort` 是否被忽略。
   - 验证 `service_tier` 是否被拒绝。
   - 验证 SSE 流是否稳定返回 `[DONE]` 或 `completed`。

**章节来源**  
- [server/src/plugin/sdk/protocol/openai_responses.ts:69-131](file://server/src/plugin/sdk/protocol/openai_responses.ts#L69-L131)
- [server/src/plugin/sdk/protocol/openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)
- [server/plugins/build-in/codex-auth/provider.ts:92-110](file://server/plugins/build-in/codex-auth/provider.ts#L92-L110)
- [server/plugins/build-in/grok-auth/grok_test.ts:261-287](file://server/plugins/build-in/grok-auth/grok_test.ts#L261-L287)