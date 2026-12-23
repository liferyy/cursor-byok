# OpenAI Responses 适配器

<cite>
**本文引用的文件**
- [server/src/provider/openai_responses.rs](file://server/src/provider/openai_responses.rs)
- [server/src/provider/openai_chat.rs](file://server/src/provider/openai_chat.rs)
- [server/src/provider/mod.rs](file://server/src/provider/mod.rs)
- [server/src/provider/router.rs](file://server/src/provider/router.rs)
- [server/src/config.rs](file://server/src/config.rs)
- [server/src/model/mod.rs](file://server/src/model/mod.rs)
- [server/plugins/build-in/codex-auth/provider.ts](file://server/plugins/build-in/codex-auth/provider.ts)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与流式处理](#性能与流式处理)
8. [与传统 Chat Completions API 的差异与迁移](#与传统-chat-completions-api-的差异与迁移)
9. [API 调用示例与最佳实践](#api-调用示例与最佳实践)
10. [故障排查](#故障排查)
11. [结论](#结论)

## 简介

OpenAI Responses 适配器用于将 Cursor 内部统一的模型调用协议适配到 OpenAI 的 Responses API。它负责：

- 构造符合 Responses API 的请求体，包括消息、工具、推理摘要和额外参数。
- 通过 Server-Sent Events 流式接收响应事件。
- 识别文本增量、思考内容、函数调用、完成状态和用量统计。
- 将 Responses API 的事件转换为内部统一事件流。
- 在路由层与配置层之间建立可观测、可记录、可超时的调用链路。

该适配器适合需要更结构化输出、原生函数调用、推理摘要以及更清晰事件边界的场景。

## 项目结构

Responses 适配器位于服务端的 Provider 层，与 Chat Completions 适配器并列实现。Router 根据模型类型选择具体 Provider；ProviderConfig 提供请求地址、密钥、超时、允许写入的请求字段等配置；Usage 解析逻辑由适配器暴露，供上层统一消费。

```mermaid
graph TB
Router["ProviderRouter<br/>选择内置或插件模型"] --> Config["ProviderConfig<br/>请求地址/密钥/超时/允许字段"]
Router --> Responses["OpenAiResponsesProvider<br/>Responses API 适配器"]
Router --> Chat["OpenAiChatProvider<br/>Chat Completions 适配器"]
Responses --> Usage["responses_usage<br/>统计信息解析"]
Chat --> ChatUsage["openai_usage<br/>统计信息解析"]
Responses --> SSE["SSE 事件流<br/>文本/思考/工具/完成"]
Chat --> ChatSSE["SSE 事件流<br/>文本/思考/工具/完成"]
```

**图表来源**
- [server/src/provider/router.rs:335-370](file://server/src/provider/router.rs#L335-L370)
- [server/src/provider/openai_responses.rs:40-59](file://server/src/provider/openai_responses.rs#L40-L59)
- [server/src/provider/openai_chat.rs:36-55](file://server/src/provider/openai_chat.rs#L36-L55)
- [server/src/provider/mod.rs:26-38](file://server/src/provider/mod.rs#L26-L38)

**章节来源**
- [server/src/provider/router.rs:1-45](file://server/src/provider/router.rs#L1-L45)
- [server/src/config.rs:34-50](file://server/src/config.rs#L34-L50)
- [server/src/provider/mod.rs:1-24](file://server/src/provider/mod.rs#L1-L24)

## 核心组件

### OpenAiResponsesProvider

`OpenAiResponsesProvider` 是 Responses API 的核心适配器。它持有 HTTP 客户端、Provider 配置和可选的调用记录器，并通过 `Provider::stream` 暴露统一流式接口。

关键职责包括：

- 将内部消息历史转换为 Responses API 的 input 数组。
- 注入 model、instructions、tools、reasoning、max_output_tokens、service_tier 等字段。
- 合并模型 extra_params，并应用 allowed_body_fields 白名单。
- 发送 POST 请求并读取 SSE 字节流。
- 解析 response.output_text、response.reasoning、function_call、usage、completed、incomplete 等事件。
- 生成 TextStart、TextDelta、ThinkingStart、ToolCallStart、ToolCallArgumentsDelta、Usage、Done 等内部事件。

```mermaid
classDiagram
class OpenAiResponsesProvider {
- client : reqwest : : Client
- config : ProviderConfig
- recorder : Option~CallRecorder~
+ new(client, config) OpenAiResponsesProvider
+ with_recorder(recorder) OpenAiResponsesProvider
+ stream(invocation, cancellation) ProviderStream
}
class ProviderConfig {
+ kind : ProviderKind
+ request_url : String
+ api_key : String
+ custom_headers : HeaderMap
+ max_output_tokens : Option~u64~
+ request_timeout : Duration
+ allowed_body_fields : Option~HashSet~String~~
}
class CallRecorder {
+ request(headers, body)
+ response_chunk(bytes)
+ event(event)
+ failed(error)
+ cancelled()
}
OpenAiResponsesProvider --> ProviderConfig : "使用"
OpenAiResponsesProvider --> CallRecorder : "可选记录"
```

**图表来源**
- [server/src/provider/openai_responses.rs:40-59](file://server/src/provider/openai_responses.rs#L40-L59)
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/provider/router.rs:198-229](file://server/src/provider/router.rs#L198-L229)

**章节来源**
- [server/src/provider/openai_responses.rs:40-59](file://server/src/provider/openai_responses.rs#L40-L59)
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)

### Provider 接口与路由

Provider 接口定义统一的 `stream` 方法，返回内部 `ModelEvent` 流。Router 根据模型类型构建具体 Provider，并为每个调用启动 CallRecorder，处理空闲超时、错误归一化和结束状态。

```mermaid
sequenceDiagram
participant Caller as "调用方"
participant Router as "ProviderRouter"
participant Responses as "OpenAiResponsesProvider"
participant Recorder as "CallRecorder"
participant OpenAI as "OpenAI Responses API"
Caller->>Router : stream(ModelInvocation, CancellationToken)
Router->>Recorder : start(调用元数据)
Router->>Responses : stream(invocation, cancellation)
Responses->>OpenAI : POST /v1/responses
OpenAI-->>Responses : SSE 事件流
Responses->>Recorder : request(headers, body)
Responses->>Recorder : response_chunk(bytes)
Responses-->>Router : ModelEvent 流
Router->>Recorder : event(event)
Router-->>Caller : ModelEvent 流
Responses->>Recorder : failed/error 或 finish
```

**图表来源**
- [server/src/provider/router.rs:47-175](file://server/src/provider/router.rs#L47-L175)
- [server/src/provider/openai_responses.rs:61-273](file://server/src/provider/openai_responses.rs#L61-L273)
- [server/src/provider/mod.rs:41-49](file://server/src/provider/mod.rs#L41-L49)

**章节来源**
- [server/src/provider/router.rs:47-175](file://server/src/provider/router.rs#L47-L175)
- [server/src/provider/mod.rs:41-49](file://server/src/provider/mod.rs#L41-L49)

## 架构总览

整体调用链从 Router 开始，Router 决定使用 Responses 还是 Chat Completions Provider。Provider 负责协议转换和事件解析，Router 负责可观测性、超时和错误归一化。

```mermaid
graph TB
subgraph "路由层"
R1["ProviderRouter<br/>选择 Provider"]
R2["CallRecorder<br/>记录请求/事件/失败"]
end
subgraph "Provider 层"
P1["OpenAiResponsesProvider"]
P2["OpenAiChatProvider"]
P3["AnthropicProvider"]
end
subgraph "外部 API"
A1["OpenAI Responses API"]
A2["OpenAI Chat Completions API"]
A3["Anthropic API"]
end
R1 --> P1
R1 --> P2
R1 --> P3
P1 --> A1
P2 --> A2
P3 --> A3
R1 --> R2
```

**图表来源**
- [server/src/provider/router.rs:335-370](file://server/src/provider/router.rs#L335-L370)
- [server/src/provider/openai_responses.rs:61-273](file://server/src/provider/openai_responses.rs#L61-L273)
- [server/src/provider/openai_chat.rs:57-215](file://server/src/provider/openai_chat.rs#L57-L215)

## 详细组件分析

### 请求构建过程

Responses 适配器的请求构建分为输入转换、工具注入、模型参数注入、额外参数合并、缓存键注入和白名单过滤。

主要步骤如下：

1. 将内部消息历史转换为 Responses input 数组。
2. 构造基础请求体，包含 model、input、stream、instructions 和 include reasoning 加密内容。
3. 如果存在工具，则注入 function 类型工具定义。
4. 应用模型参数，包括 max_output_tokens、reasoning.summary、reasoning.effort、service_tier。
5. 合并模型 extra_params，但禁止覆盖 model、stream、input、tools、system、instructions、prompt_cache_key。
6. 对 GPT 系列模型自动注入 prompt_cache_key。
7. 应用 allowed_body_fields 白名单，仅保留允许的字段。
8. 记录请求头与请求体，然后发起 POST 请求。

```mermaid
flowchart TD
Start(["进入 stream"]) --> BuildInput["构建 responses_input"]
BuildInput --> BaseBody["构造基础请求体"]
BaseBody --> Tools{"是否有工具?"}
Tools --> |是| InjectTools["注入 function 工具"]
Tools --> |否| ApplyModel
InjectTools --> ApplyModel["应用模型参数"]
ApplyModel --> ExtraParams["合并 extra_params"]
ExtraParams --> CacheKey["注入 prompt_cache_key"]
CacheKey --> Allowlist["应用 allowed_body_fields"]
Allowlist --> Record["记录请求头与请求体"]
Record --> Send["POST /v1/responses"]
Send --> Stream["读取 SSE 事件流"]
Stream --> End(["生成内部事件流"])
```

**图表来源**
- [server/src/provider/openai_responses.rs:61-98](file://server/src/provider/openai_responses.rs#L61-L98)
- [server/src/provider/openai_responses.rs:361-384](file://server/src/provider/openai_responses.rs#L361-L384)
- [server/src/provider/openai_responses.rs:386-442](file://server/src/provider/openai_responses.rs#L386-L442)
- [server/src/provider/mod.rs:97-149](file://server/src/provider/mod.rs#L97-L149)

**章节来源**
- [server/src/provider/openai_responses.rs:61-98](file://server/src/provider/openai_responses.rs#L61-L98)
- [server/src/provider/openai_responses.rs:361-384](file://server/src/provider/openai_responses.rs#L361-L384)
- [server/src/provider/openai_responses.rs:386-442](file://server/src/provider/openai_responses.rs#L386-L442)
- [server/src/provider/mod.rs:97-149](file://server/src/provider/mod.rs#L97-L149)

### 输入格式转换

输入转换支持三种内部消息形态：

- 多部分消息：文本和图片会被转换为 input_text 或 output_text。
- 工具结果：转换为 function_call_output，包含 call_id 和 output。
- 助手消息：支持 replay_state，可将上一次 Responses 的 reasoning items 重新作为输入。

图片以 data URL 形式 base64 编码，空文本会被过滤。角色映射为 system、user、assistant、tool。

```mermaid
flowchart TD
Msg["内部消息"] --> Type{"消息类型"}
Type --> |Parts| Parts["push_responses_parts"]
Type --> |ToolResult| ToolOut["function_call_output"]
Type --> |Assistant| Assistant["replay reasoning + text + calls"]
Parts --> Content["responses_content"]
Content --> Input["input 数组"]
ToolOut --> Input
Assistant --> Input
```

**图表来源**
- [server/src/provider/openai_responses.rs:386-442](file://server/src/provider/openai_responses.rs#L386-L442)
- [server/src/provider/openai_responses.rs:461-516](file://server/src/provider/openai_responses.rs#L461-L516)

**章节来源**
- [server/src/provider/openai_responses.rs:386-442](file://server/src/provider/openai_responses.rs#L386-L442)
- [server/src/provider/openai_responses.rs:461-516](file://server/src/provider/openai_responses.rs#L461-L516)

### 工具调用处理

Responses API 的工具调用通过 function_call 事件流式传输。适配器维护一个按 output_index 索引的工具状态表，处理以下情况：

- output_item.added：检测到 function_call 时初始化工具状态。
- function_call_arguments.delta：累积参数增量。
- function_call_arguments.done：根据最终参数快照校验已累积参数。
- output_item.done：完成工具调用，生成 ToolCallEnd。

若最终参数快照与流式累积不一致，会抛出 Provider 错误。若 completed 时存在未结束的工具，也会报错。

```mermaid
flowchart TD
Added["output_item.added"] --> Init["初始化工具状态"]
Delta["function_call_arguments.delta"] --> Accumulate["累积参数"]
Done["function_call_arguments.done"] --> Validate{"最终参数是否匹配?"}
Validate --> |是| EmitArgs["补发剩余参数增量"]
Validate --> |否| Error["抛出参数不匹配错误"]
ItemDone["output_item.done"] --> Finish["生成 ToolCallEnd"]
Accumulate --> EmitArgs
EmitArgs --> Finish
Init --> EmitStart["生成 ToolCallStart"]
EmitStart --> Accumulate
```

**图表来源**
- [server/src/provider/openai_responses.rs:156-218](file://server/src/provider/openai_responses.rs#L156-L218)
- [server/src/provider/openai_responses.rs:305-359](file://server/src/provider/openai_responses.rs#L305-L359)

**章节来源**
- [server/src/provider/openai_responses.rs:156-218](file://server/src/provider/openai_responses.rs#L156-L218)
- [server/src/provider/openai_responses.rs:305-359](file://server/src/provider/openai_responses.rs#L305-L359)

### 流式响应处理

流式处理循环读取 SSE 事件，并根据事件类型分发：

- response.output_text.delta：输出文本增量。
- response.output_text.done：收尾文本，可能触发 reconcile_response_text。
- response.reasoning_summary_text.* 和 response.reasoning_text.*：思考内容。
- response.output_item.added/done：处理 message、reasoning、function_call。
- response.function_call_arguments.delta/done：处理函数参数。
- response.completed：收集 usage、结束思考/文本/工具、生成 Done。
- response.incomplete：标记长度限制并完成流。

```mermaid
flowchart TD
Event["SSE 事件"] --> Kind{"事件类型"}
Kind --> |output_text.delta| TextDelta["TextDelta"]
Kind --> |output_text.done| TextDone["TextEnd 或 reconcile"]
Kind --> |reasoning.*| Thinking["ThinkingStart/Delta/End"]
Kind --> |output_item.added| ItemAdded["检测 function_call"]
Kind --> |output_item.done| ItemDone["message/reasoning/function_call"]
Kind --> |function_call_arguments.delta| ArgsDelta["ToolCallArgumentsDelta"]
Kind --> |function_call_arguments.done| ArgsDone["校验并结束工具"]
Kind --> |completed| Completed["Usage + ThinkingEnd + TextEnd + ToolCallEnd + Done"]
Kind --> |incomplete| Incomplete["Length + Done"]
Kind --> |其他| Ignore["忽略"]
```

**图表来源**
- [server/src/provider/openai_responses.rs:122-273](file://server/src/provider/openai_responses.rs#L122-L273)

**章节来源**
- [server/src/provider/openai_responses.rs:122-273](file://server/src/provider/openai_responses.rs#L122-L273)

### 响应解析与统计信息

响应解析集中在事件分发和 usage 提取中。文本内容通过 delta 和 final text 进行 reconcile，避免重复或丢失。统计信息从 `/response/usage` 中提取输入、输出、总量、缓存读、推理 token 等字段。

```mermaid
flowchart TD
Response["response.completed"] --> Usage["提取 /response/usage"]
Usage --> Map["映射到 Usage"]
Map --> Fields["input_tokens<br/>output_tokens<br/>total_tokens<br/>cache_read_tokens<br/>reasoning_tokens"]
Fields --> Event["ModelEvent::Usage"]
```

**图表来源**
- [server/src/provider/openai_responses.rs:219-240](file://server/src/provider/openai_responses.rs#L219-L240)
- [server/src/provider/openai_responses.rs:525-540](file://server/src/provider/openai_responses.rs#L525-L540)

**章节来源**
- [server/src/provider/openai_responses.rs:219-240](file://server/src/provider/openai_responses.rs#L219-L240)
- [server/src/provider/openai_responses.rs:525-540](file://server/src/provider/openai_responses.rs#L525-L540)

### 与传统 Chat Completions API 的差异

| 维度 | Responses API | Chat Completions API |
|---|---|---|
| 输入结构 | input 数组，支持 message、function_call、function_call_output、reasoning | messages 数组，role/content/tool_calls |
| 工具定义 | tools 数组，type 为 function | tools 数组，function.name/description/parameters |
| 推理内容 | reasoning.summary、reasoning_text、reasoning_summary_text | reasoning_content 或 reasoning |
| 完成事件 | response.completed、response.incomplete | choices.finish_reason |
| 用量位置 | /response/usage | usage 字段 |
| 文本收尾 | output_text.done 或 message 项 | content 增量 |
| 工具参数 | function_call_arguments.delta/done | tool_calls[].function.arguments |

迁移策略建议：

- 优先使用 Responses API 获取更清晰的工具调用边界和推理摘要。
- 若现有系统强依赖 Chat Completions 的消息结构，可逐步迁移到 Responses input 格式。
- 注意 max_output_tokens 字段名差异：Responses 使用 max_output_tokens，Chat 使用 max_completion_tokens。
- 注意 reasoning 字段差异：Responses 使用 reasoning.summary 和 reasoning.effort，Chat 使用 reasoning_effort。

**章节来源**
- [server/src/provider/openai_responses.rs:361-384](file://server/src/provider/openai_responses.rs#L361-L384)
- [server/src/provider/openai_chat.rs:218-236](file://server/src/provider/openai_chat.rs#L218-L236)
- [server/src/provider/openai_chat.rs:238-310](file://server/src/provider/openai_chat.rs#L238-L310)

## 依赖关系分析

Responses 适配器依赖以下模块：

- ProviderConfig：提供请求地址、密钥、超时、允许字段。
- ModelInvocation：提供模型、历史消息、提示词、工具。
- CallRecorder：记录请求、响应块、事件和失败。
- Router：选择 Provider 并管理生命周期。
- Usage 解析：由适配器暴露，供上层统一消费。

```mermaid
graph LR
Config["ProviderConfig"] --> Responses["OpenAiResponsesProvider"]
Invocation["ModelInvocation"] --> Responses
Recorder["CallRecorder"] --> Responses
Router["ProviderRouter"] --> Responses
Responses --> Usage["responses_usage"]
```

**图表来源**
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/provider/router.rs:335-370](file://server/src/provider/router.rs#L335-L370)
- [server/src/provider/openai_responses.rs:40-59](file://server/src/provider/openai_responses.rs#L40-L59)
- [server/src/provider/openai_responses.rs:525-540](file://server/src/provider/openai_responses.rs#L525-L540)

**章节来源**
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/provider/router.rs:335-370](file://server/src/provider/router.rs#L335-L370)
- [server/src/provider/openai_responses.rs:40-59](file://server/src/provider/openai_responses.rs#L40-L59)

## 性能与流式处理

Responses 适配器使用字节流和事件源解析，避免一次性加载完整响应。Router 层提供空闲超时保护，防止长时间无事件的连接占用资源。CallRecorder 记录每个响应块，便于调试和审计。

优化建议：

- 合理设置 request_timeout 和 stream_idle_timeout。
- 使用 allowed_body_fields 限制请求体大小。
- 避免在 extra_params 中注入过大字段。
- 对于长对话，注意 history 长度对 token 和延迟的影响。

**章节来源**
- [server/src/config.rs:70-130](file://server/src/config.rs#L70-L130)
- [server/src/provider/router.rs:114-175](file://server/src/provider/router.rs#L114-L175)
- [server/src/provider/openai_responses.rs:101-113](file://server/src/provider/openai_responses.rs#L101-L113)

## 与传统 Chat Completions API 的差异与迁移

Responses API 提供更明确的事件边界和工具调用语义，适合复杂工具链和推理摘要场景。Chat Completions 更适合简单文本对话和已有系统集成。

迁移步骤：

1. 确认模型支持 Responses API。
2. 将 messages 转换为 input 数组。
3. 将 tools 定义从 function 嵌套改为 type 为 function。
4. 将 max_completion_tokens 改为 max_output_tokens。
5. 将 reasoning_effort 改为 reasoning.effort。
6. 更新事件处理逻辑，适配 output_text、reasoning、function_call_arguments。
7. 更新用量解析路径，从 usage 改为 /response/usage。

**章节来源**
- [server/src/provider/openai_responses.rs:361-384](file://server/src/provider/openai_responses.rs#L361-L384)
- [server/src/provider/openai_chat.rs:218-236](file://server/src/provider/openai_chat.rs#L218-L236)
- [server/src/provider/openai_chat.rs:422-437](file://server/src/provider/openai_chat.rs#L422-L437)
- [server/src/provider/openai_responses.rs:525-540](file://server/src/provider/openai_responses.rs#L525-L540)

## API 调用示例与最佳实践

### 基本调用流程

1. 通过 Router 选择 OpenAiResponsesProvider。
2. 传入 ModelInvocation，包含模型 ID、历史消息、提示词和工具。
3. Provider 构造请求体并发送 POST 到 /v1/responses。
4. 读取 SSE 事件流，生成内部事件。
5. Router 记录事件并转发给调用方。

### 工具调用示例

当模型返回 function_call 时，适配器会生成 ToolCallStart、ToolCallArgumentsDelta 和 ToolCallEnd。调用方应执行工具并将结果以 function_call_output 形式回传。

### 推理摘要示例

当启用 reasoning 时，适配器会生成 ThinkingStart、ThinkingDelta 和 ThinkingEnd。若模型返回 reasoning items，会在 completed 时通过 ProviderReplayState 回放。

### 最佳实践

- 始终启用 stream，以获得低延迟体验。
- 合理设置 max_output_tokens，避免过长响应。
- 使用 allowed_body_fields 控制请求体字段。
- 监控空闲超时和请求超时。
- 对工具调用进行参数校验和错误处理。

**章节来源**
- [server/src/provider/router.rs:47-175](file://server/src/provider/router.rs#L47-L175)
- [server/src/provider/openai_responses.rs:61-273](file://server/src/provider/openai_responses.rs#L61-L273)
- [server/src/provider/mod.rs:97-149](file://server/src/provider/mod.rs#L97-L149)

## 故障排查

常见问题及处理方式：

- 工具参数不匹配：当最终参数快照与流式累积不一致时，抛出 Provider 错误。
- 未完成工具调用：completed 时存在未结束工具，抛出 Provider 错误。
- 流结束无完成事件：stream 结束但未收到 completed 或 incomplete，抛出 Provider 错误。
- SSE 解析错误：map_sse_error 将传输、UTF-8、解析错误统一包装。
- 空闲超时：Router 层在指定时间内无事件时抛出空闲超时错误。

排查建议：

- 查看 CallRecorder 记录的请求头和响应块。
- 检查 provider_event_error 提取的错误消息。
- 确认模型支持 Responses API 和工具调用。
- 调整超时配置和网络代理设置。

**章节来源**
- [server/src/provider/openai_responses.rs:219-273](file://server/src/provider/openai_responses.rs#L219-L273)
- [server/src/provider/mod.rs:51-95](file://server/src/provider/mod.rs#L51-L95)
- [server/src/provider/router.rs:271-303](file://server/src/provider/router.rs#L271-L303)

## 结论

OpenAI Responses 适配器提供了比 Chat Completions 更清晰的事件边界、工具调用语义和推理摘要支持。它在请求构建、输入转换、流式处理和统计解析方面实现了完整的适配逻辑。通过 Router 和 CallRecorder，调用过程具备可观测性和健壮性。对于需要结构化输出和复杂工具链的场景，Responses API 是更合适的选择。迁移时应关注字段名差异、事件类型变化和用量路径变化。