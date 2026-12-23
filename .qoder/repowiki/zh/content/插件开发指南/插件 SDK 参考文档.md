# 插件 SDK 参考文档

<cite>
**本文档引用的文件**   
- [plugin.ts](file://server/src/plugin/sdk/plugin.ts)
- [provider.ts](file://server/src/plugin/sdk/provider.ts)
- [resource.ts](file://server/src/plugin/sdk/resource.ts)
- [model.ts](file://server/src/plugin/sdk/model.ts)
- [openai_chat.ts](file://server/src/plugin/sdk/protocol/openai_chat.ts)
- [anthropic.ts](file://server/src/plugin/sdk/protocol/anthropic.ts)
- [openai_responses.ts](file://server/src/plugin/sdk/protocol/openai_responses.ts)
- [worker.ts](file://server/src/plugin/sdk/worker.ts)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心类型与 API](#核心类型与-api)
4. [架构总览](#架构总览)
5. [组件详解](#组件详解)
6. [依赖关系分析](#依赖关系分析)
7. [性能与可靠性建议](#性能与可靠性建议)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)

## 简介

本文档面向插件开发者，系统性说明 Cursor 插件 SDK 的公开类型、API 约定、网络请求、事件流处理、信号取消、资源定义、模型目录以及协议适配器的使用方法。SDK 通过宿主进程提供运行时能力，插件以声明式方式注册 Provider 和资源，并在调用时接收标准化事件流，最终把上游不同协议的响应统一为宿主可消费的 ModelEvent。

## 项目结构

插件 SDK 位于 `server/src/plugin/sdk`，主要职责如下：

| 模块 | 职责 |
|---|---|
| `plugin.ts` | 定义插件上下文、网络接口、插件注册入口和描述符生成 |
| `provider.ts` | 定义 LLM 请求、消息、工具、输出事件和 Provider 契约 |
| `resource.ts` | 定义资源状态、草稿、视图、添加流程、导入、操作和刷新 |
| `model.ts` | 定义模型定义、快照、目录模式和列表输入 |
| `protocol/*.ts` | 实现 OpenAI Chat、Anthropic Messages、OpenAI Responses 的协议适配 |
| `worker.ts` | 在 Deno 中加载插件、分发宿主调用、桥接网络流和取消信号 |

```mermaid
graph TB
A["插件入口<br/>plugin.ts"] --> B["Provider 契约<br/>provider.ts"]
A --> C["资源契约<br/>resource.ts"]
A --> D["模型契约<br/>model.ts"]
B --> E["协议适配器<br/>openai_chat.ts"]
B --> F["协议适配器<br/>anthropic.ts"]
B --> G["协议适配器<br/>openai_responses.ts"]
H["运行时分发器<br/>worker.ts"] --> A
H --> B
H --> C
H --> D
H --> E
H --> F
H --> G
```

**图表来源**   
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [openai_chat.ts:1-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L1-L318)
- [anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)
- [openai_responses.ts:1-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L1-L436)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

**章节来源**   
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

## 核心类型与 API

### 插件上下文与网络接口

`PluginContext` 是插件每次调用的运行时环境，包含受限的网络能力和宿主取消信号。

| 成员 | 类型 | 说明 |
|---|---|---|
| `network.fetch` | `(url, init?) => Promise<NetworkResponse>` | 发起一次性 HTTP 请求 |
| `network.stream` | `(url, init?) => Promise<NetworkEventStream>` | 发起 SSE 流式请求 |
| `signal` | `AbortSignal` | 宿主取消本次调用时可中止 |

`NetworkRequestInit` 支持 `method`、`headers`、`body`。  
`NetworkResponse` 返回 `status`、`headers`、`body`。  
`NetworkEventStream` 返回 `status`、`headers` 和按行交付的 `AsyncIterable<string>`。

**章节来源**   
- [plugin.ts:14-44](file://server/src/plugin/sdk/plugin.ts#L14-L44)

### 插件注册与描述符

插件入口必须调用 `defineProviderPlugin` 注册一次，之后可通过内部方法获取已注册定义。`__descriptor` 用于生成宿主收集能力摘要时使用的轻量描述，不会执行任何能力方法。

| 名称 | 用途 |
|---|---|
| `defineProviderPlugin` | 注册 Provider 和资源集合 |
| `__getRegisteredPlugin` | 运行时获取已注册插件定义 |
| `__descriptor` | 生成 Provider 和资源元数据 |

**章节来源**   
- [plugin.ts:50-124](file://server/src/plugin/sdk/plugin.ts#L50-L124)

### Provider 输入与输出

Provider 的调用输入由 `ProviderInvokeInput` 组成，包含模型快照、可选资源和标准化 LLM 请求。输出通过 `ProviderOutput.emit` 推送 `ModelEvent`。

| 类型 | 作用 |
|---|---|
| `LlmRequest` | 系统指令、消息、工具、推理开关、延迟等级、最大输出 token、缓存键 |
| `LlmMessage` | system、user、assistant、tool 四类消息 |
| `LlmToolCall` | 工具调用序号、callId、名称和参数 |
| `ModelEvent` | 文本、思考、工具调用、用量、回放状态和结束原因 |
| `ProviderResult` | completed、resource-error、request-error 三种结果 |

**章节来源**   
- [provider.ts:9-129](file://server/src/plugin/sdk/provider.ts#L9-L129)

### 资源定义与生命周期

资源是插件定义的私有记录，通常代表上游账号或凭证。宿主负责持久化、列表和选择；插件负责创建、投影、刷新、撤销和操作。

| 类型 | 说明 |
|---|---|
| `ResourceDraft` | 新增资源的去重 key、私有数据和初始状态 |
| `ResourceSnapshot` | 宿主持久化的资源快照 |
| `ResourcePatch` | 对单条资源的原子部分更新 |
| `ResourceView` | 用户可见投影，不得泄露凭证 |
| `ResourceAction` | 资源级操作，可返回详情卡片和 patch |
| `ResourceSupport` | 资源类型、添加、导入、present、actions、refresh、remove |

**章节来源**   
- [resource.ts:7-212](file://server/src/plugin/sdk/resource.ts#L7-L212)

### 模型目录

模型目录支持两种模式：

| 模式 | 行为 |
|---|---|
| `snapshot` | 列举成功后写入本地目录 |
| `live` | 不落盘，按资源短缓存内存列表 |

`ModelSupport.list` 接收 `ModelListInput`，其中 `resource` 在需要认证时为第一个可用资源，否则为 null。

**章节来源**   
- [model.ts:4-36](file://server/src/plugin/sdk/model.ts#L4-L36)

## 架构总览

插件 SDK 采用“声明式注册 + 运行时分发”的架构。Worker 负责加载插件、构造 `PluginContext`、转发宿主调用，并把 Provider 的事件流回写宿主。协议适配器负责把上游 SSE 响应转换为统一的 `ModelEvent`。

```mermaid
sequenceDiagram
participant Host as "宿主"
participant Worker as "插件 Worker"
participant Plugin as "插件 Provider"
participant Adapter as "协议适配器"
participant Upstream as "上游服务"
Host->>Worker : "provider.invoke"
Worker->>Plugin : "invoke(input, output, context)"
Plugin->>Adapter : "构建请求并发起流式调用"
Adapter->>Upstream : "POST text/event-stream"
Upstream-->>Adapter : "SSE 增量事件"
Adapter-->>Plugin : "标准化 ModelEvent"
Plugin-->>Worker : "output.emit(event)"
Worker-->>Host : "event"
Adapter-->>Plugin : "done"
Plugin-->>Worker : "ProviderResult"
Worker-->>Host : "result"
```

**图表来源**   
- [worker.ts:84-194](file://server/src/plugin/sdk/worker.ts#L84-L194)
- [provider.ts:94-129](file://server/src/plugin/sdk/provider.ts#L94-L129)
- [openai_chat.ts:196-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L317)
- [anthropic.ts:261-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L423)
- [openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)

## 组件详解

### 插件上下文与取消信号

插件不应自行维护全局状态，所有调用所需数据都应通过 `ProviderInvokeInput` 传入。`PluginContext.signal` 来自宿主创建的 `AbortController`，当宿主取消调用时应立即中止网络请求和长时间计算。

```mermaid
flowchart TD
Start(["调用开始"]) --> CreateSignal["宿主创建 AbortController"]
CreateSignal --> BuildContext["构造 PluginContext"]
BuildContext --> CallProvider["调用 Provider.invoke"]
CallProvider --> UseSignal{"是否收到取消信号?"}
UseSignal --> |是| Abort["中止网络请求并抛出错误"]
UseSignal --> |否| Process["继续处理事件流"]
Process --> EmitEvents["输出 ModelEvent"]
EmitEvents --> Done(["完成或失败"])
Abort --> Done
```

**图表来源**   
- [worker.ts:84-88](file://server/src/plugin/sdk/worker.ts#L84-L88)
- [worker.ts:45-64](file://server/src/plugin/sdk/worker.ts#L45-L64)
- [plugin.ts:33-44](file://server/src/plugin/sdk/plugin.ts#L33-L44)

**章节来源**   
- [plugin.ts:33-44](file://server/src/plugin/sdk/plugin.ts#L33-L44)
- [worker.ts:45-64](file://server/src/plugin/sdk/worker.ts#L45-L64)

### 网络请求与流式响应

插件应优先使用 `context.network.stream` 处理上游 SSE。非 2xx 响应应由协议适配器抛出携带状态码和响应体的错误，供上层区分授权、配额和网络问题。

```mermaid
flowchart TD
Request["发起 network.stream"] --> Open["打开远端连接"]
Open --> Status{"HTTP 状态是否为 2xx"}
Status --> |否| ReadBody["读取完整响应体"]
ReadBody --> ThrowError["抛出 HttpError"]
Status --> |是| Iterate["逐行读取 data: 事件"]
Iterate --> Parse["解析 JSON"]
Parse --> Normalize["归一化为 ModelEvent"]
Normalize --> Emit["output.emit"]
Emit --> Terminal{"是否到达终止条件"}
Terminal --> |否| Iterate
Terminal --> |是| Finish["发出 usage 和 done"]
```

**图表来源**   
- [openai_chat.ts:196-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L317)
- [anthropic.ts:261-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L423)
- [openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)

**章节来源**   
- [plugin.ts:14-31](file://server/src/plugin/sdk/plugin.ts#L14-L31)
- [openai_chat.ts:196-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L317)
- [anthropic.ts:261-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L423)
- [openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)

### Provider 事件流规范

`ModelEvent` 是插件与宿主之间的统一事件契约。文本、思考和工具调用都有明确的开始、增量和结束边界；用量信息可在流中多次出现；回放状态在流结束前发出一次，供下一轮回放。

| 事件 | 含义 |
|---|---|
| `text-start` / `text-delta` / `text-end` | 正文文本边界与增量 |
| `thinking-start` / `thinking-delta` / `thinking-end` | 思考内容边界与增量 |
| `tool-call-start` / `tool-call-arguments-delta` / `tool-call-end` | 工具调用边界与参数增量 |
| `replay-state` | 回放所需的 providerKind 与 value |
| `usage` | 输入、输出、总量、缓存和推理 token |
| `done` | 结束原因 stop、length 或 tool-use |

**章节来源**   
- [provider.ts:75-96](file://server/src/plugin/sdk/provider.ts#L75-L96)

### 资源添加流程

资源添加支持三种方式：

| 方式 | 适用场景 |
|---|---|
| `oauth2.0` | 设备码式添加，宿主驱动轮询 |
| `oauth2.authorization-code` | Core 托管浏览器回调、state 与 PKCE |
| `form` | 表单字段提交后返回 ResourceDraft |

```mermaid
flowchart TD
Begin["begin"] --> Show["展示用户代码或授权链接"]
Show --> Poll["poll 或 complete"]
Poll --> Pending{"状态"}
Pending --> |pending| Wait["等待宿主再次轮询"]
Pending --> |slow-down| Backoff["退避重试"]
Pending --> |completed| Draft["返回 ResourceDraft[]"]
Pending --> |denied| Cancel["用户拒绝"]
Pending --> |failed| Error["上报失败"]
```

**图表来源**   
- [resource.ts:93-149](file://server/src/plugin/sdk/resource.ts#L93-L149)

**章节来源**   
- [resource.ts:93-178](file://server/src/plugin/sdk/resource.ts#L93-L178)

### 资源导入与操作

`ResourceImportSupport.parse` 接收宿主选择的文件，插件负责解析和校验，返回 `ResourceImportResult`。`ResourceAction.run` 可返回标题、描述、详情卡片和可选的 `ResourcePatch`。

**章节来源**   
- [resource.ts:180-212](file://server/src/plugin/sdk/resource.ts#L180-L212)

### 协议适配器对比

| 适配器 | 回放种类 | 主要事件来源 | 注意事项 |
|---|---|---|---|
| OpenAI Chat | `openai_chat` | choices.delta | 需合并重复片段，处理 finish_reason |
| Anthropic Messages | `anthropic` | content_block_* | 需处理 thinking、signature_delta 和 redacted_thinking |
| OpenAI Responses | `openai_responses` | response.* | 需对齐最终文本与函数调用快照 |

**章节来源**   
- [openai_chat.ts:1-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L1-L318)
- [anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)
- [openai_responses.ts:1-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L1-L436)

### Worker 分发与宿主通信

Worker 通过标准输入输出与宿主通信，使用 JSON 行协议。它维护请求队列、宿主调用待决对象、流 ID 映射和取消控制器。`host_call` 用于 fetch 和 stream 的跨进程调用，`dispatch` 根据 method 路由到 Provider、模型、资源、OAuth、表单和导入逻辑。

```mermaid
classDiagram
class Worker {
+send(value)
+hostCall(requestId, method, params)
+streamLines(requestId, streamId)
+contextFor(requestId, signal)
+dispatch(message)
}
class PluginContext {
+network
+signal
}
class ProviderSupport {
+id
+displayName
+invoke(input, output, context)
}
class ResourceSupport {
+type
+present(resource)
+refresh(resource, context)
+actions
+remove(resource, context)
}
Worker --> PluginContext : "构造"
Worker --> ProviderSupport : "查找并调用"
Worker --> ResourceSupport : "查找并调用"
```

**图表来源**   
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)
- [plugin.ts:33-44](file://server/src/plugin/sdk/plugin.ts#L33-L44)
- [provider.ts:115-129](file://server/src/plugin/sdk/provider.ts#L115-L129)
- [resource.ts:201-212](file://server/src/plugin/sdk/resource.ts#L201-L212)

**章节来源**   
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

## 依赖关系分析

插件 SDK 的类型依赖方向清晰：协议适配器依赖 Provider 和 PluginContext；Worker 依赖插件注册、Provider、Resource 和 Protocol；宿主只与 Worker 交互。

```mermaid
graph LR
PluginTS["plugin.ts"] --> ProviderTS["provider.ts"]
PluginTS --> ResourceTS["resource.ts"]
PluginTS --> ModelTS["model.ts"]
ProviderTS --> ModelTS
ProviderTS --> ResourceTS
OpenAIChat["openai_chat.ts"] --> ProviderTS
Anthropic["anthropic.ts"] --> ProviderTS
OpenAIResponses["openai_responses.ts"] --> ProviderTS
WorkerTS["worker.ts"] --> PluginTS
WorkerTS --> ProviderTS
WorkerTS --> ResourceTS
WorkerTS --> OpenAIChat
WorkerTS --> Anthropic
WorkerTS --> OpenAIResponses
```

**图表来源**   
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [openai_chat.ts:1-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L1-L318)
- [anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)
- [openai_responses.ts:1-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L1-L436)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

**章节来源**   
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

## 性能与可靠性建议

- 使用 `context.network.stream` 处理长响应，避免一次性读取大响应体。
- 在流处理循环中检查 `context.signal.aborted`，及时中止上游请求。
- 对上游可能重复发送的增量片段进行幂等拼接，防止重复输出。
- 工具调用参数应先累积再发出增量，确保 `tool-call-start`、`tool-call-arguments-delta`、`tool-call-end` 顺序正确。
- 使用 `ModelUsage` 聚合用量，不要假设每个上游都会返回完整用量。
- 回放状态只在流结束前发出一次，避免重复写入 assistant 消息。
- 资源 `privateData` 永不展示给用户，`ResourceView.displayName` 应保持纯字符串。
- 模型目录使用 `snapshot` 减少频繁远程查询，`live` 适合需要实时变化的资源。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南

| 现象 | 可能原因 | 排查方向 |
|---|---|---|
| 流提前结束且没有 `done` | 上游未返回 finish_reason 或终止标记 | 检查适配器中的终止条件和异常路径 |
| 工具调用缺少 name 或 callId | 上游事件缺失必要字段 | 查看 updateTool 或 requiredIndex 的错误分支 |
| 文本与最终结果不一致 | 增量落后于最终文本 | 使用 reconcileText 或补齐缺失后缀 |
| OAuth 轮询卡住 | 未正确处理 slow-down 或超时 | 检查 poll 的状态机 |
| 资源 refresh 报错 | 未实现 refresh 或返回非法 patch | 确认 ResourceSupport.refresh 是否存在 |
| 插件重复注册 | 多次调用 defineProviderPlugin | 确保插件入口只注册一次 |

**章节来源**   
- [openai_chat.ts:196-317](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L317)
- [anthropic.ts:261-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L423)
- [openai_responses.ts:231-435](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L435)
- [resource.ts:201-212](file://server/src/plugin/sdk/resource.ts#L201-L212)
- [plugin.ts:57-67](file://server/src/plugin/sdk/plugin.ts#L57-L67)

## 结论

插件 SDK 通过清晰的类型契约、统一的 ModelEvent 和 Worker 分发机制，把不同上游协议收敛为一致的插件开发体验。开发者只需关注 Provider 的业务逻辑、资源的生命周期和协议适配细节，即可安全地接入宿主的能力。遵循取消信号、流式事件、回放状态和资源隐私约定，可以获得更稳定、可回放、可观测的插件行为。

[本节为总结性内容，不直接分析具体文件]