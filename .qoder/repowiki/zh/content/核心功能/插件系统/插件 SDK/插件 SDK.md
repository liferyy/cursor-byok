# 插件 SDK

<cite>
**本文引用的文件**
- [plugin.ts](file://server/src/plugin/sdk/plugin.ts)
- [provider.ts](file://server/src/plugin/sdk/provider.ts)
- [model.ts](file://server/src/plugin/sdk/model.ts)
- [resource.ts](file://server/src/plugin/sdk/resource.ts)
- [worker.ts](file://server/src/plugin/sdk/worker.ts)
- [openai_chat.ts](file://server/src/plugin/sdk/protocol/openai_chat.ts)
- [openai_responses.ts](file://server/src/plugin/sdk/protocol/openai_responses.ts)
- [anthropic.ts](file://server/src/plugin/sdk/protocol/anthropic.ts)
- [antigravity main.ts](file://server/plugins/build-in/antigravity-auth/main.ts)
- [antigravity provider.ts](file://server/plugins/build-in/antigravity-auth/provider.ts)
- [antigravity resources.ts](file://server/plugins/build-in/antigravity-auth/resources.ts)
- [codex main.ts](file://server/plugins/build-in/codex-auth/main.ts)
- [codex provider.ts](file://server/plugins/build-in/codex-auth/provider.ts)
- [codex resources.ts](file://server/plugins/build-in/codex-auth/resources.ts)
- [grok main.ts](file://server/plugins/build-in/grok-auth/main.ts)
- [grok provider.ts](file://server/plugins/build-in/grok-auth/provider.ts)
- [grok resources.ts](file://server/plugins/build-in/grok-auth/resources.ts)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录](#附录)

## 简介
本文件为 cursor-byok 的插件 SDK 提供系统化文档，覆盖插件定义、提供商抽象、模型管理、资源处理、认证流程、请求转发与错误映射、工具注册与执行、打包发布与版本管理等主题。SDK 通过 TypeScript 类型契约与 Deno Worker 通信机制，将宿主（Cursor）与上游 LLM 提供商解耦，使插件以声明式方式暴露能力，并以标准化事件流驱动推理过程。

## 项目结构
SDK 位于 server/src/plugin/sdk，包含：
- 插件入口与上下文：plugin.ts
- 提供商接口与事件契约：provider.ts
- 模型清单与发现：model.ts
- 资源生命周期与 OAuth：resource.ts
- Worker 运行时与消息路由：worker.ts
- 协议适配层：protocol/openai_chat.ts、protocol/openai_responses.ts、protocol/anthropic.ts
- 内置插件示例：plugins/build-in/*

```mermaid
graph TB
subgraph "SDK 类型契约"
P["plugin.ts"]
R["resource.ts"]
M["model.ts"]
V["provider.ts"]
end
subgraph "协议适配"
OAI_C["openai_chat.ts"]
OAI_R["openai_responses.ts"]
ANTH["anthropic.ts"]
end
subgraph "运行时"
W["worker.ts"]
end
subgraph "内置插件"
AG["antigravity main.ts"]
AGP["antigravity provider.ts"]
AGR["antigravity resources.ts"]
CDX["codex main.ts"]
CDXP["codex provider.ts"]
CDXR["codex resources.ts"]
GRK["grok main.ts"]
GRKP["grok provider.ts"]
GRKR["grok resources.ts"]
end
P --> V
P --> R
P --> M
V --> OAI_C
V --> OAI_R
V --> ANTH
W --> P
W --> V
W --> R
AG --> AGP
AG --> AGR
CDX --> CDXP
CDX --> CDXR
GRK --> GRKP
GRK --> GRKR
```

**图表来源**
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)
- [openai_chat.ts:1-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L1-L318)
- [openai_responses.ts:1-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L1-L436)
- [anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)
- [antigravity main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [antigravity provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [antigravity resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [codex main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [codex provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)
- [codex resources.ts:1-612](file://server/plugins/build-in/codex-auth/resources.ts#L1-L612)
- [grok main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [grok provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [grok resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)

**章节来源**
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

## 核心组件
- 插件定义与上下文
  - defineProviderPlugin 用于声明 Provider 与 Resource 能力；__descriptor 生成可序列化摘要供宿主展示。
  - PluginContext 提供受限网络访问（fetch/stream）与取消信号（signal）。
- 提供商抽象
  - ProviderSupport 描述 id、displayName、providerType、resourceType、models 与 invoke 方法。
  - LlmRequest/LlmMessage/LlmTool 统一会话投影；ModelEvent 标准化文本、思考、工具调用与用量事件。
- 模型管理
  - ModelSupport 支持 snapshot/live 两种目录模式；list 返回 ModelDefinition 数组。
- 资源处理
  - ResourceSupport 定义 add/import/present/actions/refresh/remove；OAuth2AddMethod 与 OAuth2AuthorizationCodeAddMethod 分别实现设备码与授权码流程；FormAddMethod 表单提交。
- Worker 运行时
  - worker.ts 负责加载插件、分发 host_call、维护流式读取与结果队列，并桥接 PluginContext 到宿主网络。

**章节来源**
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

## 架构总览
SDK 采用“声明式插件 + 运行时 Worker + 协议适配”的分层架构：
- 插件侧：通过 defineProviderPlugin 声明 Provider 与 Resource；在 invoke 中调用 protocol 适配层发起上游请求，并通过 output.emit 发出标准化事件。
- 运行时侧：worker.ts 解析宿主请求，按 method 分派到对应能力；通过 context.network 进行受控网络访问，保证安全边界。
- 协议侧：openai_chat、openai_responses、anthropic 将上游 SSE 流转换为统一的 ModelEvent 序列，包括文本、思考、工具参数增量、usage 与 done。

```mermaid
sequenceDiagram
participant Host as "宿主"
participant Worker as "Worker 运行时"
participant Plugin as "插件(Provider)"
participant Protocol as "协议适配层"
participant Upstream as "上游 LLM 服务"
Host->>Worker : "provider.invoke / models.list / resource.*"
Worker->>Plugin : "调用 Provider.invoke / list / present / actions"
Plugin->>Protocol : "构建请求体并发起 stream"
Protocol->>Upstream : "SSE 流式请求"
Upstream-->>Protocol : "SSE 事件"
Protocol-->>Plugin : "标准化事件(ModelEvent)"
Plugin-->>Worker : "output.emit(event)"
Worker-->>Host : "event/result"
```

**图表来源**
- [worker.ts:84-194](file://server/src/plugin/sdk/worker.ts#L84-L194)
- [provider.ts:94-129](file://server/src/plugin/sdk/provider.ts#L94-L129)
- [openai_chat.ts:196-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L318)
- [openai_responses.ts:231-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L436)
- [anthropic.ts:261-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L424)

## 详细组件分析

### 插件定义与上下文
- defineProviderPlugin 仅允许调用一次，确保插件唯一性。
- __descriptor 生成 providers 与 resources 的只读摘要，便于 UI 渲染与权限校验。
- PluginContext.network.fetch/stream 限制域名白名单；signal 用于取消本次调用。

```mermaid
classDiagram
class PluginContext {
+network.fetch(url, init)
+network.stream(url, init)
+signal : AbortSignal
}
class ProviderPluginDefinition {
+providers : ProviderSupport[]
+resources? : ResourceSupport[]
}
class ProviderSupport {
+id : string
+displayName : LocalizedText
+providerType : string
+resourceType? : string
+models? : ModelSupport
+invoke(input, output, context)
}
class ResourceSupport {
+type : string
+add? : ResourceAddMethod[]
+import? : ResourceImportSupport
+present(resource) : ResourceView
+actions? : ResourceAction[]
+refresh?(resource, context)
+remove?(resource, context)
}
ProviderPluginDefinition --> ProviderSupport : "包含"
ProviderPluginDefinition --> ResourceSupport : "可选"
```

**图表来源**
- [plugin.ts:50-124](file://server/src/plugin/sdk/plugin.ts#L50-L124)
- [provider.ts:115-129](file://server/src/plugin/sdk/provider.ts#L115-L129)
- [resource.ts:201-213](file://server/src/plugin/sdk/resource.ts#L201-L213)

**章节来源**
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)

### 提供商抽象与事件流
- LlmRequest 承载系统指令、消息、工具、推理开关、延迟档位、最大输出 token 与会话缓存键。
- ModelEvent 统一文本、思考、工具调用与用量事件，确保宿主一致消费。
- ProviderOutput.emit 由 Worker 包装为跨进程消息。

```mermaid
flowchart TD
Start(["Provider.invoke 入口"]) --> Build["构建上游请求体<br/>根据协议适配层"]
Build --> Stream["发起 SSE 流式请求"]
Stream --> Parse{"解析上游事件"}
Parse --> |文本| EmitText["emit text-start/delta/end"]
Parse --> |思考| EmitThink["emit thinking-start/delta/end"]
Parse --> |工具| EmitTool["emit tool-call-start/arguments-delta/end"]
Parse --> |用量| EmitUsage["emit usage"]
Parse --> |结束| EmitDone["emit done(reason)"]
EmitText --> End(["完成"])
EmitThink --> End
EmitTool --> End
EmitUsage --> End
EmitDone --> End
```

**图表来源**
- [provider.ts:54-92](file://server/src/plugin/sdk/provider.ts#L54-L92)
- [openai_chat.ts:196-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L196-L318)
- [openai_responses.ts:231-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L231-L436)
- [anthropic.ts:261-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L424)

**章节来源**
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)

### 模型管理
- ModelCatalogMode 支持 snapshot（落盘）与 live（内存缓存）。
- list 接收资源快照与上下文，返回 ModelDefinition 列表。

```mermaid
flowchart TD
A["models.list(input, context)"] --> B{"catalog 模式?"}
B --> |snapshot| C["返回列表并写入 models-*.json"]
B --> |live| D["更新内存缓存"]
C --> E["返回 ModelDefinition[]"]
D --> E
```

**图表来源**
- [model.ts:21-36](file://server/src/plugin/sdk/model.ts#L21-L36)

**章节来源**
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)

### 资源处理与认证插件开发规范
- 资源状态：ready/cooling/invalid；冷却时间由额度耗尽或令牌过期决定。
- 添加流程：
  - OAuth2AddMethod（设备码）：begin 返回 userCode/verificationUrl，poll 轮询直至 completed/denied/failed。
  - OAuth2AuthorizationCodeAddMethod（授权码）：begin 返回 authorizationUrl，complete 使用 code/codeVerifier 换取凭证。
  - FormAddMethod：表单字段校验后返回 ResourceDraft。
- 导入：ResourceImportSupport.parse 解析 JSON/TXT/.env，提取凭据并生成 ResourceDraft。
- 刷新与撤销：refresh 拉取最新额度/有效性；remove 调用上游撤销。

```mermaid
stateDiagram-v2
[*] --> Ready
Ready --> Cooling : "额度耗尽/令牌即将过期"
Cooling --> Ready : "冷却到期/刷新成功"
Ready --> Invalid : "授权失效/凭证无效"
Invalid --> Ready : "重新登录/刷新成功"
```

**图表来源**
- [resource.ts:7-36](file://server/src/plugin/sdk/resource.ts#L7-L36)
- [resource.ts:98-178](file://server/src/plugin/sdk/resource.ts#L98-L178)
- [resource.ts:180-213](file://server/src/plugin/sdk/resource.ts#L180-L213)

**章节来源**
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)

### 工具插件的开发方法
- 工具注册：ProviderSupport.models 中的 tools 以 JSON Schema 描述参数；协议适配层将其映射为上游 function/tool 定义。
- 参数验证：SDK 不强制校验，插件应基于 schema 做基础校验并在错误时返回 resource-error/request-error。
- 执行逻辑：上游返回 tool_calls 增量，插件通过 updateTool 合并片段，发出 tool-call-start/arguments-delta/end。

```mermaid
flowchart TD
TStart["工具开始(tool-call-start)"] --> TArgs["参数增量(arguments-delta)"]
TArgs --> TEnd["工具结束(tool-call-end)"]
TStart --> TErr["参数非法/上游错误"]
TErr --> TEnd
```

**图表来源**
- [provider.ts:47-52](file://server/src/plugin/sdk/provider.ts#L47-L52)
- [openai_chat.ts:117-154](file://server/src/plugin/sdk/protocol/openai_chat.ts#L117-L154)
- [openai_responses.ts:147-187](file://server/src/plugin/sdk/protocol/openai_responses.ts#L147-L187)

**章节来源**
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)

### 协议适配层与错误映射
- OpenAI Chat：buildChatBody 组装 messages/tools/reasoning/cacheKey；streamOpenAiChat 解析 delta 并映射 finish_reason。
- OpenAI Responses：buildResponsesBody 组装 input/instructions/reasoning；streamOpenSiResponses 处理 output_text/reasoning/function_call_arguments。
- Anthropic：buildMessagesBody 组装 system/messages/tools/thinking；streamAnthropic 处理 content_block/message_delta/message_stop。
- 错误分类：HttpError 携带 status/body；各插件根据关键词判断额度耗尽、授权失效等。

```mermaid
flowchart TD
EStart["上游非 2xx"] --> EH["抛出 HttpError(status,body)"]
EH --> Classify{"错误分类"}
Classify --> |额度耗尽| QErr["resource-error + quotaExhaustedPatch"]
Classify --> |授权失效| AuthErr["request-error 或 invalid 状态"]
Classify --> |其他| GenErr["request-error"]
```

**图表来源**
- [openai_chat.ts:7-12](file://server/src/plugin/sdk/protocol/openai_chat.ts#L7-L12)
- [openai_responses.ts:7-12](file://server/src/plugin/sdk/protocol/openai_responses.ts#L7-L12)
- [anthropic.ts:10-15](file://server/src/plugin/sdk/protocol/anthropic.ts#L10-L15)
- [antigravity provider.ts:27-50](file://server/plugins/build-in/antigravity-auth/provider.ts#L27-L50)
- [codex provider.ts:20-45](file://server/plugins/build-in/codex-auth/provider.ts#L20-L45)
- [grok provider.ts:14-37](file://server/plugins/build-in/grok-auth/provider.ts#L14-L37)

**章节来源**
- [openai_chat.ts:1-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L1-L318)
- [openai_responses.ts:1-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L1-L436)
- [anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)

### 内置插件示例与最佳实践
- Antigravity（Google）
  - 主入口声明 provider 与 resource；资源支持 OAuth 授权码、导入、刷新与配额展示。
  - provider 实现 CloudCode 流式调用，自动重试端点，处理 thoughtSignature 回放与用量统计。
- Codex（ChatGPT）
  - 使用 Responses API，注入 session-id/thread-id/x-client-request-id 以实现缓存亲和。
  - 提供重置卡查看与消耗操作，结合额度窗口计算冷却时间。
- Grok（xAI）
  - 使用 Chat Completions，屏蔽 reasoning_effort/service_tier，按 429 一律视为额度耗尽。

```mermaid
classDiagram
class AntigravityProvider {
+id : "antigravity"
+providerType : "google"
+invoke(...)
}
class CodexProvider {
+id : "codex"
+providerType : "openai"
+invoke(...)
}
class GrokProvider {
+id : "grok"
+providerType : "xai"
+invoke(...)
}
AntigravityProvider --> "使用" OpenAiChat
CodexProvider --> "使用" OpenAiResponses
GrokProvider --> "使用" OpenAiChat
```

**图表来源**
- [antigravity main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [antigravity provider.ts:696-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L696-L711)
- [codex main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [codex provider.ts:133-145](file://server/plugins/build-in/codex-auth/provider.ts#L133-L145)
- [grok main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [grok provider.ts:101-113](file://server/plugins/build-in/grok-auth/provider.ts#L101-L113)

**章节来源**
- [antigravity resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [codex resources.ts:1-612](file://server/plugins/build-in/codex-auth/resources.ts#L1-L612)
- [grok resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)

## 依赖关系分析
- 插件对 SDK 的依赖：
  - plugin.ts 提供 defineProviderPlugin 与 PluginContext。
  - provider.ts 提供 LlmRequest/ModelEvent/ProviderSupport。
  - model.ts 提供 ModelSupport。
  - resource.ts 提供 ResourceSupport 与 OAuth 流程。
- Worker 对插件的依赖：
  - 通过 __getRegisteredPlugin 获取已注册插件，按 method 分派。
- 协议适配对 SDK 的依赖：
  - 使用 PluginContext 发起网络请求，输出 ModelEvent。

```mermaid
graph LR
Plugin["插件(main.ts)"] --> SDK_P["plugin.ts"]
Plugin --> SDK_V["provider.ts"]
Plugin --> SDK_M["model.ts"]
Plugin --> SDK_R["resource.ts"]
SDK_V --> Proto_OAIC["openai_chat.ts"]
SDK_V --> Proto_OAIR["openai_responses.ts"]
SDK_V --> Proto_ANT["anthropic.ts"]
Worker["worker.ts"] --> SDK_P
Worker --> SDK_V
Worker --> SDK_R
```

**图表来源**
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)
- [openai_chat.ts:1-318](file://server/src/plugin/sdk/protocol/openai_chat.ts#L1-L318)
- [openai_responses.ts:1-436](file://server/src/plugin/sdk/protocol/openai_responses.ts#L1-L436)
- [anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)

**章节来源**
- [worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

## 性能考虑
- 流式处理：协议适配层逐行解析 SSE，避免全量缓冲；工具参数增量去重拼接，减少重复事件。
- 缓存亲和：Codex 通过 session-id/thread-id/x-client-request-id 与 prompt_cache_key 提升前缀缓存命中率。
- 冷却策略：额度耗尽时设置冷却时间，避免频繁重试导致雪崩。
- 并发控制：Worker 串行写队列保证事件顺序；AbortController 支持取消长耗时调用。

[本节为通用指导，无需引用具体文件]

## 故障排查指南
- 常见错误分类
  - 额度耗尽：根据关键词匹配（如 insufficient_quota、quota_exceeded、credits exhausted），返回 resource-error 并应用 quotaExhaustedPatch。
  - 授权失效：401/403 且非额度问题，标记资源为 invalid，提示重新登录。
  - 上游异常：HttpError 携带 status/body，记录日志并返回 request-error。
- 调试技巧
  - 启用本地日志：在插件 invoke 中打印关键步骤（构建请求、SSE 事件、工具调用）。
  - 检查冷却状态：presentAccount 展示 metrics 与 resetAtMs，确认冷却是否合理。
  - 断点 Worker：host_call 与 event 发送路径可用于定位跨进程通信问题。

**章节来源**
- [antigravity provider.ts:27-50](file://server/plugins/build-in/antigravity-auth/provider.ts#L27-L50)
- [codex provider.ts:20-45](file://server/plugins/build-in/codex-auth/provider.ts#L20-L45)
- [grok provider.ts:14-37](file://server/plugins/build-in/grok-auth/provider.ts#L14-L37)
- [antigravity resources.ts:303-344](file://server/plugins/build-in/antigravity-auth/resources.ts#L303-L344)
- [codex resources.ts:257-303](file://server/plugins/build-in/codex-auth/resources.ts#L257-L303)
- [grok resources.ts:168-195](file://server/plugins/build-in/grok-auth/resources.ts#L168-L195)

## 结论
cursor-byok 插件 SDK 通过清晰的类型契约与 Worker 运行时，实现了插件与宿主的松耦合集成。协议适配层统一了不同上游的流式响应，使插件专注于业务逻辑与错误分类。内置插件展示了 OAuth 认证、资源管理、额度冷却与工具调用的完整范式，可作为扩展新提供商与工具的参考模板。

[本节为总结，无需引用具体文件]

## 附录
- 使用示例与代码模板
  - 新建插件：复制任意内置插件 main.ts，替换 provider 与 resource 实现。
  - 注册能力：在 defineProviderPlugin 中声明 providers 与 resources。
  - 网络访问：通过 context.network.fetch/stream 发起请求，遵守主机白名单。
- 类型定义与接口规范
  - 参见 plugin.ts、provider.ts、model.ts、resource.ts 的类型定义。
- 打包、发布与版本管理
  - 插件以 Deno 模块组织，遵循 import-map.json 与 deno.json 配置。
  - 版本变更需同步更新 __descriptor 摘要，确保 UI 与权限一致。

[本节为补充说明，无需引用具体文件]