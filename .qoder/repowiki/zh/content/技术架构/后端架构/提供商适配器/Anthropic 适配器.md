# Anthropic 适配器

<cite>
**本文引用的文件**   
- [server/src/provider/anthropic.rs](file://server/src/provider/anthropic.rs)
- [server/src/plugin/sdk/protocol/anthropic.ts](file://server/src/plugin/sdk/protocol/anthropic.ts)
- [server/src/provider/mod.rs](file://server/src/provider/mod.rs)
- [server/src/config.rs](file://server/src/config.rs)
- [server/src/control/service.rs](file://server/src/control/service.rs)
- [server/src/api/byok/direct.rs](file://server/src/api/byok/direct.rs)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与成本](#性能与成本)
8. [故障排查](#故障排查)
9. [结论](#结论)
10. [附录：API 调用示例与安全实践](#附录api-调用示例与安全实践)

## 简介

本文件面向需要集成或维护 Anthropic Claude API 的工程师，系统性说明 AnthropicProvider 的配置、初始化、请求构建、响应处理、协议适配、错误处理、安全与性能要点。文档同时覆盖 Rust 内置 Provider 与插件 SDK 中的 TypeScript 实现，帮助读者理解两端在消息格式、事件流、Token 计数和回放状态上的对齐方式。

## 项目结构

Anthropic 相关代码主要分布在以下位置：

- Rust 内置 Provider：`server/src/provider/anthropic.rs`
- 插件 SDK 协议层：`server/src/plugin/sdk/protocol/anthropic.ts`
- Provider 接口与通用工具：`server/src/provider/mod.rs`
- 配置模型：`server/src/config.rs`
- 模型发现与上游直连：`server/src/control/service.rs`、`server/src/api/byok/direct.rs`

```mermaid
graph TB
A["调用方<br/>服务层/插件"] --> B["Provider 接口<br/>mod.rs"]
B --> C["AnthropicProvider<br/>anthropic.rs"]
B --> D["插件 SDK<br/>anthropic.ts"]
C --> E["reqwest HTTP 客户端"]
D --> F["PluginContext.network.stream"]
C --> G["Anthropic Messages API<br/>SSE 事件流"]
D --> G
H["配置<br/>config.rs"] --> C
H --> D
I["模型发现/直连<br/>service.rs / direct.rs"] --> C
I --> D
```

**图表来源**
- [server/src/provider/anthropic.rs:23-42](file://server/src/provider/anthropic.rs#L23-L42)
- [server/src/plugin/sdk/protocol/anthropic.ts:17-24](file://server/src/plugin/sdk/protocol/anthropic.ts#L17-L24)
- [server/src/provider/mod.rs:19-49](file://server/src/provider/mod.rs#L19-L49)
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/control/service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [server/src/api/byok/direct.rs:115-147](file://server/src/api/byok/direct.rs#L115-L147)

**章节来源**
- [server/src/provider/anthropic.rs:1-553](file://server/src/provider/anthropic.rs#L1-L553)
- [server/src/plugin/sdk/protocol/anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)
- [server/src/provider/mod.rs:1-221](file://server/src/provider/mod.rs#L1-L221)
- [server/src/config.rs:1-171](file://server/src/config.rs#L1-L171)
- [server/src/control/service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [server/src/api/byok/direct.rs:115-147](file://server/src/api/byok/direct.rs#L115-L147)

## 核心组件

- `AnthropicProvider`：Rust 侧的 Anthropic 适配器，负责将内部消息、工具、系统提示、推理开关等转换为 Anthropic Messages API 的请求体，并解析 SSE 事件流为统一事件。
- `buildMessagesBody` / `streamAnthropic`：插件 SDK 中 TypeScript 实现的请求构建与流式解析，与 Rust 端保持一致的事件语义。
- `ProviderConfig`：Provider 级配置，包含请求地址、API Key、自定义头、最大输出 Token、超时与允许写入的请求体字段白名单。
- 模型发现与直连：`control/service.rs` 提供 Anthropic 模型列表发现；`api/byok/direct.rs` 支持 BYOK 场景下的上游直连与头部注入。

**章节来源**
- [server/src/provider/anthropic.rs:23-42](file://server/src/provider/anthropic.rs#L23-L42)
- [server/src/plugin/sdk/protocol/anthropic.ts:135-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L135-L163)
- [server/src/plugin/sdk/protocol/anthropic.ts:261-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L424)
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/control/service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [server/src/api/byok/direct.rs:115-147](file://server/src/api/byok/direct.rs#L115-L147)

## 架构总览

下图展示从调用方到 Anthropic 服务的端到端流程，包括请求构建、SSE 事件流解析、Token 合并与结束原因判定。

```mermaid
sequenceDiagram
participant Caller as "调用方"
participant Provider as "AnthropicProvider"
participant PluginSDK as "插件 SDK"
participant Upstream as "Anthropic Messages API"
Caller->>Provider : "stream(invocation, cancellation)"
Provider->>Provider : "构建 messages/system/tools/thinking"
Provider->>Upstream : "POST /messages (SSE)"
Upstream-->>Provider : "message_start / content_block_* / message_delta / message_stop"
Provider->>Provider : "解析事件、合并 Usage、判定 FinishReason"
Provider-->>Caller : "ModelEvent 流"
Caller->>PluginSDK : "streamAnthropic(call, output, context)"
PluginSDK->>PluginSDK : "buildMessagesBody()"
PluginSDK->>Upstream : "POST /messages (SSE)"
Upstream-->>PluginSDK : "SSE 事件"
PluginSDK->>PluginSDK : "合并 Usage、thinking 回放状态"
PluginSDK-->>Caller : "标准化 ModelEvent 流"
```

**图表来源**
- [server/src/provider/anthropic.rs:44-278](file://server/src/provider/anthropic.rs#L44-L278)
- [server/src/plugin/sdk/protocol/anthropic.ts:261-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L424)

## 详细组件分析

### AnthropicProvider 配置与初始化

- 构造器接收 `reqwest::Client` 与 `ProviderConfig`，可选附加 `CallRecorder` 用于记录请求与响应。
- `ProviderConfig` 包含：
  - `kind`：Provider 类型（OpenAI Chat、OpenAI Responses、Anthropic）。
  - `request_url`：请求地址。
  - `api_key`：API Key。
  - `custom_headers`：自定义请求头。
  - `max_output_tokens`：默认最大输出 Token。
  - `request_timeout`：请求超时。
  - `allowed_body_fields`：允许写入请求体的字段白名单。

```mermaid
classDiagram
class ProviderConfig {
+kind
+request_url
+api_key
+custom_headers
+max_output_tokens
+request_timeout
+allowed_body_fields
}
class AnthropicProvider {
-client
-config
-recorder
+new(client, config)
+with_recorder(recorder)
+stream(invocation, cancellation)
}
AnthropicProvider --> ProviderConfig : "使用"
```

**图表来源**
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/provider/anthropic.rs:23-42](file://server/src/provider/anthropic.rs#L23-L42)

**章节来源**
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/provider/anthropic.rs:23-42](file://server/src/provider/anthropic.rs#L23-L42)

### 请求构建逻辑

- 消息转换：
  - 用户消息、助手消息、工具结果分别映射为 Anthropic 的 `user`、`assistant`、`tool_result`。
  - 图片仅允许出现在用户消息中，非用户角色图片会报错。
  - 系统提示以 `system` 数组形式发送，空时为空字符串。
- 工具定义：
  - 当存在工具时，按顺序生成 `tools` 数组，最后一个工具标记 `cache_control` 为 `ephemeral`。
- 元数据注入：
  - 推理开关：若启用 reasoning，则注入 `thinking` 与可选 `output_config.effort`。
  - 额外参数：通过 `merge_extra_params` 合并，但禁止覆盖受保护字段（如 `model`、`messages`、`tools`、`system` 等）。
- 缓存断点：
  - 对最近一条用户消息内容块进行反向扫描，为符合条件的文本/图片/工具结果块注入 `cache_control`。

```mermaid
flowchart TD
Start(["开始"]) --> BuildMessages["构建 messages"]
BuildMessages --> SystemPrompt{"是否存在 system?"}
SystemPrompt --> |是| AddSystem["添加 system 数组"]
SystemPrompt --> |否| KeepEmpty["保持空字符串"]
AddSystem --> ToolsCheck{"是否存在 tools?"}
KeepEmpty --> ToolsCheck
ToolsCheck --> |是| AddTools["添加 tools 数组<br/>最后一个标记 cache_control"]
ToolsCheck --> |否| ReasoningCheck{"是否启用 reasoning?"}
AddTools --> ReasoningCheck
ReasoningCheck --> |是| AddThinking["添加 thinking 与 output_config"]
ReasoningCheck --> |否| ExtraParams["合并 extra params"]
AddThinking --> ExtraParams
ExtraParams --> CacheBreakpoint["标记缓存断点"]
CacheBreakpoint --> End(["完成"])
```

**图表来源**
- [server/src/provider/anthropic.rs:54-85](file://server/src/provider/anthropic.rs#L54-L85)
- [server/src/provider/anthropic.rs:308-322](file://server/src/provider/anthropic.rs#L308-L322)
- [server/src/provider/anthropic.rs:347-463](file://server/src/provider/anthropic.rs#L347-L463)
- [server/src/provider/anthropic.rs:408-429](file://server/src/provider/anthropic.rs#L408-L429)
- [server/src/provider/mod.rs:97-123](file://server/src/provider/mod.rs#L97-L123)

**章节来源**
- [server/src/provider/anthropic.rs:54-85](file://server/src/provider/anthropic.rs#L54-L85)
- [server/src/provider/anthropic.rs:308-322](file://server/src/provider/anthropic.rs#L308-L322)
- [server/src/provider/anthropic.rs:347-463](file://server/src/provider/anthropic.rs#L347-L463)
- [server/src/provider/anthropic.rs:408-429](file://server/src/provider/anthropic.rs#L408-L429)
- [server/src/provider/mod.rs:97-123](file://server/src/provider/mod.rs#L97-L123)

### 响应处理流程

- 事件流解析：
  - 使用 `eventsource_stream` 解析 SSE 事件，统一处理 `message_start`、`content_block_start`、`content_block_delta`、`content_block_stop`、`message_delta`、`message_stop`。
  - 错误事件通过 `provider_event_error` 提取 `type`、`error.message`、`response.error.message` 等路径，包装为 `Error::Provider`。
- Token 计数与成本计算：
  - 从 `message.usage` 与 `message_delta.usage` 中提取输入、输出、缓存读/写、总计 Token。
  - `merge_usage` 合并多次增量，`context_input_tokens` 包含输入与缓存读/写之和，`total_tokens` 由上下文输入与输出相加得到。
- 结束原因判定：
  - `stop_reason` 映射为 `FinishReason`：`tool_use`、`max_tokens`、`model_context_window_exceeded`、`end_turn`、`stop_sequence`、`pause_turn`、`refusal`。
  - 若未显式返回结束原因，根据是否出现工具调用决定最终原因。
- Thinking 与回放状态：
  - 收集 `thinking` 与 `signature_delta`，在关闭块时生成 `thinking-end` 与 `thinking-signature` 事件。
  - 若存在 `redacted_thinking` 或未闭合的 thinking 块，发出 `ProviderReplayState`，以便下一轮原样提交。

```mermaid
flowchart TD
StreamStart(["SSE 流开始"]) --> ParseEvent["解析事件"]
ParseEvent --> EventType{"事件类型"}
EventType --> |message_start| MergeUsageStart["合并初始 usage"]
EventType --> |content_block_start| TrackBlock["跟踪 block 类型"]
EventType --> |content_block_delta| EmitDelta["发射 delta 事件"]
EventType --> |content_block_stop| CloseBlock["关闭 block"]
EventType --> |message_delta| UpdateFinish["更新 finish 原因"]
EventType --> |message_stop| Terminal["终止流"]
MergeUsageStart --> NextEvent["下一个事件"]
TrackBlock --> NextEvent
EmitDelta --> NextEvent
CloseBlock --> NextEvent
UpdateFinish --> NextEvent
Terminal --> Finalize["收尾：关闭剩余块、回放状态、usage、done"]
Finalize --> End(["结束"])
```

**图表来源**
- [server/src/provider/anthropic.rs:104-278](file://server/src/provider/anthropic.rs#L104-L278)
- [server/src/provider/anthropic.rs:324-345](file://server/src/provider/anthropic.rs#L324-L345)
- [server/src/provider/anthropic.rs:488-508](file://server/src/provider/anthropic.rs#L488-L508)
- [server/src/provider/mod.rs:66-95](file://server/src/provider/mod.rs#L66-L95)

**章节来源**
- [server/src/provider/anthropic.rs:104-278](file://server/src/provider/anthropic.rs#L104-L278)
- [server/src/provider/anthropic.rs:324-345](file://server/src/provider/anthropic.rs#L324-L345)
- [server/src/provider/anthropic.rs:488-508](file://server/src/provider/anthropic.rs#L488-L508)
- [server/src/provider/mod.rs:66-95](file://server/src/provider/mod.rs#L66-L95)

### 与 Anthropic Messages API 的协议适配

- 版本兼容：
  - 所有请求均设置 `anthropic-version: 2023-06-01`。
  - 插件 SDK 与服务层直连同样使用该版本头。
- 特性支持：
  - 流式响应、工具调用、思考模式（thinking）、缓存控制（cache_control）。
  - 图片仅在用户消息中支持。
- 插件 SDK 与 Rust 端一致性：
  - 两者都实现了相同的消息构建、事件解析、Token 合并与回放状态机制，确保跨语言行为一致。

**章节来源**
- [server/src/provider/anthropic.rs:86-98](file://server/src/provider/anthropic.rs#L86-L98)
- [server/src/plugin/sdk/protocol/anthropic.ts:261-275](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L275)
- [server/src/api/byok/direct.rs:115-119](file://server/src/api/byok/direct.rs#L115-L119)
- [server/src/control/service.rs:1043-1049](file://server/src/control/service.rs#L1043-L1049)

### 完整的 API 调用示例与错误处理模式

- 调用入口：
  - Rust：`AnthropicProvider::stream(invocation, cancellation)`。
  - 插件 SDK：`streamAnthropic(call, output, context)`。
- 典型调用步骤：
  1. 准备 `ModelInvocation` 或 `AnthropicCall`，包含模型 ID、历史消息、工具、系统提示、推理开关。
  2. 构建请求体，注入 `anthropic-version`、`x-api-key`（Rust）或 `Authorization`（BYOK 直连）。
  3. 发起 POST 请求至 `config.request_url`。
  4. 解析 SSE 事件，发射 `text-start`、`text-delta`、`thinking-start`、`thinking-delta`、`tool-call-start`、`tool-call-arguments-delta`、`usage`、`done` 等事件。
- 错误处理模式：
  - HTTP 非 2xx：插件 SDK 抛出 `HttpError(status, body)`；Rust 侧通过 `send_once` 与 `map_sse_error` 包装传输错误。
  - 事件错误：`provider_event_error` 提取嵌套错误信息，包装为 `Error::Provider`。
  - 流提前结束：若未收到 `message_stop`，抛出“流结束但未收到 message_stop”的错误。

**章节来源**
- [server/src/provider/anthropic.rs:93-101](file://server/src/provider/anthropic.rs#L93-L101)
- [server/src/provider/anthropic.rs:125-278](file://server/src/provider/anthropic.rs#L125-L278)
- [server/src/plugin/sdk/protocol/anthropic.ts:261-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L424)
- [server/src/provider/mod.rs:51-95](file://server/src/provider/mod.rs#L51-L95)
- [server/src/api/byok/direct.rs:115-147](file://server/src/api/byok/direct.rs#L115-L147)

## 依赖关系分析

```mermaid
graph LR
Config["ProviderConfig<br/>config.rs"] --> Provider["AnthropicProvider<br/>anthropic.rs"]
Mod["Provider 接口<br/>mod.rs"] --> Provider
PluginSDK["插件 SDK<br/>anthropic.ts"] --> Provider
Service["模型发现<br/>service.rs"] --> Provider
Direct["BYOK 直连<br/>direct.rs"] --> Provider
Provider --> Upstream["Anthropic Messages API"]
```

**图表来源**
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/provider/anthropic.rs:23-42](file://server/src/provider/anthropic.rs#L23-L42)
- [server/src/provider/mod.rs:19-49](file://server/src/provider/mod.rs#L19-L49)
- [server/src/plugin/sdk/protocol/anthropic.ts:17-24](file://server/src/plugin/sdk/protocol/anthropic.ts#L17-L24)
- [server/src/control/service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [server/src/api/byok/direct.rs:115-147](file://server/src/api/byok/direct.rs#L115-L147)

**章节来源**
- [server/src/config.rs:41-50](file://server/src/config.rs#L41-L50)
- [server/src/provider/anthropic.rs:23-42](file://server/src/provider/anthropic.rs#L23-L42)
- [server/src/provider/mod.rs:19-49](file://server/src/provider/mod.rs#L19-L49)
- [server/src/plugin/sdk/protocol/anthropic.ts:17-24](file://server/src/plugin/sdk/protocol/anthropic.ts#L17-L24)
- [server/src/control/service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [server/src/api/byok/direct.rs:115-147](file://server/src/api/byok/direct.rs#L115-L147)

## 性能与成本

- Token 合并策略：
  - `merge_usage` 对输入、输出、缓存读/写、总计 Token 取最大值合并，避免重复计数。
  - `context_input_tokens` 包含输入与缓存读/写之和，`total_tokens` 由上下文输入与输出相加得到。
- 缓存优化：
  - 对用户消息内容块注入 `cache_control: ephemeral`，提升缓存命中率。
  - 工具定义最后一个工具也标记 `cache_control`。
- 推理模式：
  - 启用 reasoning 时注入 `thinking` 与 `output_config.effort`，影响输出长度与成本。
- 超时与空闲：
  - 全局 Provider 请求超时与流空闲超时由 `Config` 控制，避免长连接占用资源。

**章节来源**
- [server/src/provider/anthropic.rs:324-345](file://server/src/provider/anthropic.rs#L324-L345)
- [server/src/provider/anthropic.rs:408-429](file://server/src/provider/anthropic.rs#L408-L429)
- [server/src/provider/anthropic.rs:308-322](file://server/src/provider/anthropic.rs#L308-L322)
- [server/src/config.rs:70-115](file://server/src/config.rs#L70-L115)

## 故障排查

- 常见错误：
  - HTTP 非 2xx：插件 SDK 抛出 `HttpError`，携带状态码与响应体；Rust 侧通过 `send_once` 与 `map_sse_error` 包装传输错误。
  - 事件错误：`provider_event_error` 提取 `type`、`error.message`、`response.error.message` 等路径，包装为 `Error::Provider`。
  - 流提前结束：若未收到 `message_stop`，抛出“流结束但未收到 message_stop”的错误。
- 调试建议：
  - 检查 `anthropic-version` 是否正确设置为 `2023-06-01`。
  - 确认 `x-api-key` 或 `Authorization` 头部已正确注入。
  - 查看 `extra_params` 是否尝试覆盖受保护字段（如 `model`、`messages`、`tools`、`system`）。
  - 监控 `Usage` 合并结果，确认 `context_input_tokens` 与 `total_tokens` 是否符合预期。

**章节来源**
- [server/src/provider/anthropic.rs:125-278](file://server/src/provider/anthropic.rs#L125-L278)
- [server/src/plugin/sdk/protocol/anthropic.ts:261-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L424)
- [server/src/provider/mod.rs:51-95](file://server/src/provider/mod.rs#L51-L95)
- [server/src/provider/mod.rs:97-123](file://server/src/provider/mod.rs#L97-L123)

## 结论

AnthropicProvider 提供了完整的 Anthropic Messages API 适配能力，涵盖配置管理、请求构建、事件流解析、Token 计数、成本计算与错误处理。插件 SDK 与 Rust 端保持一致的消息格式、事件语义与回放状态机制，确保跨语言行为一致。通过缓存控制、推理模式与超时配置，可在性能与成本之间取得平衡。建议在集成时严格遵循版本头、认证头部与字段白名单限制，并结合监控与日志进行故障排查。

## 附录：API 调用示例与安全实践

- 调用示例：
  - Rust：`AnthropicProvider::new(client, config).with_recorder(recorder).stream(invocation, cancellation)`。
  - 插件 SDK：`streamAnthropic({ url, model, request, headers, extraBody }, output, context)`。
- 安全实践：
  - 请求签名：Rust 使用 `x-api-key`，BYOK 直连使用 `Authorization: Bearer <api_key>`。
  - 速率限制与配额：通过上游返回的错误事件（如 `overloaded_error`）与 `max_tokens`、`model_context_window_exceeded` 进行控制。
  - 头部过滤：日志记录时过滤敏感头部，避免泄露 API Key。

**章节来源**
- [server/src/provider/anthropic.rs:86-98](file://server/src/provider/anthropic.rs#L86-L98)
- [server/src/api/byok/direct.rs:115-147](file://server/src/api/byok/direct.rs#L115-L147)
- [server/src/provider/mod.rs:66-95](file://server/src/provider/mod.rs#L66-L95)