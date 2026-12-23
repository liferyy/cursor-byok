# 提供商插件 SDK

<cite>
**本文引用的文件**   
- [provider.ts](file://server/src/plugin/sdk/provider.ts)
- [model.ts](file://server/src/plugin/sdk/model.ts)
- [plugin.ts](file://server/src/plugin/sdk/plugin.ts)
- [resource.ts](file://server/src/plugin/sdk/resource.ts)
- [worker.ts](file://server/src/plugin/sdk/worker.ts)
- [antigravity-provider.ts](file://server/plugins/build-in/antigravity-auth/provider.ts)
- [codex-provider.ts](file://server/plugins/build-in/codex-auth/provider.ts)
- [grok-provider.ts](file://server/plugins/build-in/grok-auth/provider.ts)
- [magpie-provider.ts](file://server/plugins/build-in/magpie/provider.ts)
- [models.rs](file://server/src/api/byok/models.rs)
- [direct.rs](file://server/src/api/byok/direct.rs)
- [service.rs](file://server/src/control/service.rs)
- [models_handler.rs](file://server/src/control/models.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考量](#性能考量)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)

## 简介
本文件面向“提供商插件 SDK”的开发者与维护者，系统性说明 ProviderSupport 接口的设计模式与实现要求，模型管理（模型目录、元数据、价格信息）、提供商认证流程（凭据验证、会话管理、令牌刷新）、请求转发逻辑（参数转换、协议适配、响应处理），并提供完整的插件开发示例（OpenAI 兼容 API 与自定义协议）。文档同时覆盖错误处理策略、重试机制与性能优化建议。

## 项目结构
SDK 位于 server/src/plugin/sdk，提供 TypeScript 类型与运行时桥接；内置插件位于 server/plugins/build-in，演示多种上游协议的适配方式；Rust 侧控制面负责模型配置、发现与 BYOK 直转能力。

```mermaid
graph TB
subgraph "SDK 类型与运行时"
P["provider.ts<br/>ProviderSupport / LlmRequest / ModelEvent"]
M["model.ts<br/>ModelDefinition / ModelSupport"]
R["resource.ts<br/>ResourceSnapshot / ResourcePatch / OAuth2"]
PL["plugin.ts<br/>PluginContext / defineProviderPlugin"]
W["worker.ts<br/>消息分发 / invoke 调度"]
end
subgraph "内置插件"
A["antigravity-provider.ts"]
C["codex-provider.ts"]
G["grok-provider.ts"]
MG["magpie-provider.ts"]
end
subgraph "Rust 控制面"
S["service.rs<br/>模型服务"]
H["models_handler.rs<br/>HTTP 路由"]
BM["models.rs<br/>公开模型列表"]
D["direct.rs<br/>原生协议直转"]
end
W --> P
P --> M
P --> R
P --> PL
A --> P
C --> P
G --> P
MG --> P
H --> S
S --> BM
S --> D
```

**图示来源** 
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [worker.ts:84-127](file://server/src/plugin/sdk/worker.ts#L84-L127)
- [antigravity-provider.ts:696-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L696-L711)
- [codex-provider.ts:133-145](file://server/plugins/build-in/codex-auth/provider.ts#L133-L145)
- [grok-provider.ts:101-113](file://server/plugins/build-in/grok-auth/provider.ts#L101-L113)
- [magpie-provider.ts:103-116](file://server/plugins/build-in/magpie/provider.ts#L103-L116)
- [service.rs:364-408](file://server/src/control/service.rs#L364-L408)
- [models_handler.rs:29-98](file://server/src/control/models.rs#L29-L98)
- [models.rs:14-39](file://server/src/api/byok/models.rs#L14-L39)
- [direct.rs:26-55](file://server/src/api/byok/direct.rs#L26-L55)

**章节来源**
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [worker.ts:84-127](file://server/src/plugin/sdk/worker.ts#L84-L127)
- [service.rs:364-408](file://server/src/control/service.rs#L364-L408)
- [models_handler.rs:29-98](file://server/src/control/models.rs#L29-L98)
- [models.rs:14-39](file://server/src/api/byok/models.rs#L14-L39)
- [direct.rs:26-55](file://server/src/api/byok/direct.rs#L26-L55)

## 核心组件
- ProviderSupport：插件对外暴露的统一入口，包含标识、展示信息、产品类别、可选资源类型、模型目录支持以及 invoke 调用契约。
- LlmRequest/LlmMessage/LlmTool：宿主投影后的标准化请求，插件需将其转换为上游协议。
- ModelEvent：标准化流式事件，文本、思考、工具调用、用量与结束原因均通过 emit 上报。
- PluginContext：网络访问与取消信号，限制仅允许 plugin.json 声明的 HTTPS 主机，资源 origin 在授权后可用。
- ResourceSnapshot/ResourcePatch：资源快照与原子更新，用于凭证、状态与副作用持久化。
- ModelDefinition/ModelSupport：模型元数据与目录获取策略（snapshot/live）。

**章节来源**
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)

## 架构总览
SDK 通过 worker.ts 将宿主的消息分发到具体 provider.invoke，并桥接 output.emit 回宿主。Rust 控制面提供模型配置、发现与 BYOK 直转能力，配合插件完成端到端推理。

```mermaid
sequenceDiagram
participant Host as "宿主"
participant Worker as "worker.ts"
participant Provider as "ProviderSupport"
participant Upstream as "上游服务"
Host->>Worker : "provider.invoke"(providerId, model, resource, request)
Worker->>Provider : invoke(input, output, context)
Provider->>Upstream : 按协议发起请求(可流式)
Upstream-->>Provider : 增量数据/错误
Provider-->>Worker : output.emit(ModelEvent)
Worker-->>Host : 事件透传
Provider-->>Worker : 返回 ProviderResult
Worker-->>Host : 结果
```

**图示来源** 
- [worker.ts:84-127](file://server/src/plugin/sdk/worker.ts#L84-L127)
- [provider.ts:115-130](file://server/src/plugin/sdk/provider.ts#L115-L130)

## 详细组件分析

### ProviderSupport 接口设计与实现要求
- 设计要点
  - id/displayName/providerType：用于分类、图标与 UI 展示。
  - resourceType：可选，表示每次调用消费的资源类型，便于宿主选择与校验。
  - models：可选，提供 ModelSupport 以列举模型；catalog 决定 snapshot 或 live 行为。
  - invoke：核心方法，接收输入、输出上下文与宿主上下文，返回 ProviderResult。
- 实现要求
  - 严格遵循 LlmRequest 到上游协议的映射，保持消息角色与工具调用的顺序一致性。
  - 使用 output.emit 发出标准化的 ModelEvent，确保 text/thinking/tool-call/usage/done 边界完整。
  - 对资源错误与请求错误进行区分，必要时返回 ResourcePatch 以更新凭证或状态。
  - 利用 PluginContext.network.fetch/stream 进行受限网络访问，尊重 AbortSignal。

```mermaid
classDiagram
class ProviderSupport {
+string id
+LocalizedText displayName
+string providerType
+string resourceType
+ModelSupport models
+invoke(input, output, context) Promise~ProviderResult~
}
class ModelSupport {
+ModelCatalogMode catalog
+list(input, context) Promise~ModelDefinition[]~
}
class ModelDefinition {
+string id
+string displayName
+number maxOutputTokens
+ModelCapabilities capabilities
+JsonValue privateData
}
class PluginContext {
+network.fetch(url, init) Promise~NetworkResponse~
+network.stream(url, init) Promise~NetworkEventStream~
+signal AbortSignal
}
class ProviderInvokeInput {
+ModelSnapshot model
+ResourceSnapshot resource
+LlmRequest request
}
class ProviderResult {
+status completed|resource-error|request-error
+message string
+patch ResourcePatch
}
ProviderSupport --> ModelSupport : "可选"
ProviderSupport --> PluginContext : "使用"
ProviderSupport --> ProviderInvokeInput : "接收"
ProviderSupport --> ProviderResult : "返回"
```

**图示来源** 
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)

**章节来源**
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)

### 模型管理功能
- 模型目录获取
  - snapshot：插件列举成功后，宿主写入 models-*.json，后续直接读取落盘目录。
  - live：不落盘，宿主按资源短缓存 list 返回值。
- 模型元数据
  - ModelDefinition 包含 id、displayName、maxOutputTokens、capabilities、privateData。
  - privateData 原样回传，不展示给用户，可用于 nativeEndpoints 等私有字段。
- 价格信息与分组
  - Rust 控制面维护模型配置与排序，公开列表按 group_name/base_url 推导分组。
  - 前端通过 API 查询模型列表、测试连通性、导入旧版本配置。

```mermaid
flowchart TD
Start(["开始"]) --> Mode{"catalog 模式"}
Mode --> |snapshot| ListSnap["插件 list() 返回模型定义"]
ListSnap --> Persist["宿主写入 models-*.json"]
Mode --> |live| CacheLive["宿主内存缓存 list() 结果"]
Persist --> Expose["对外暴露公开模型列表"]
CacheLive --> Expose
Expose --> End(["结束"])
```

**图示来源** 
- [model.ts:21-37](file://server/src/plugin/sdk/model.ts#L21-L37)
- [models.rs:14-39](file://server/src/api/byok/models.rs#L14-L39)
- [models_handler.rs:29-98](file://server/src/control/models.rs#L29-L98)

**章节来源**
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [models.rs:14-39](file://server/src/api/byok/models.rs#L14-L39)
- [models_handler.rs:29-98](file://server/src/control/models.rs#L29-L98)

### 提供商认证流程
- 凭据验证
  - 插件从 ResourceSnapshot.privateData 解析凭据，失败时返回 resource-error 并标记 invalid。
- 会话管理
  - OAuth2 设备码与授权码流程由宿主驱动 UI 与轮询，插件仅实现 begin/poll 或 begin/complete。
- 令牌刷新
  - 插件可在 invoke 前检测过期并自动刷新；或在 HTTP 401/403 时尝试刷新并重试一次。
  - 刷新成功则返回 patch 更新 privateData 与 state。

```mermaid
sequenceDiagram
participant Plugin as "插件 invoke"
participant Res as "ResourceSnapshot"
participant Net as "PluginContext.network"
participant Up as "上游 OAuth/Token"
Plugin->>Res : 解析 privateData
alt 凭据无效
Plugin-->>Host : resource-error + invalid
else 凭据有效
Plugin->>Net : fetch(stream) 上游请求
Up-->>Net : 返回错误或成功
alt 401/403 且可刷新
Plugin->>Net : refreshAccount()
Net-->>Up : 刷新令牌
Up-->>Net : 新令牌
Plugin->>Net : 使用新令牌重试
Plugin-->>Host : completed + patch
else 额度耗尽
Plugin-->>Host : resource-error + quota patch
else 其他错误
Plugin-->>Host : request-error
end
end
```

**图示来源** 
- [resource.ts:98-178](file://server/src/plugin/sdk/resource.ts#L98-L178)
- [antigravity-provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [codex-provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)
- [grok-provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)

**章节来源**
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [antigravity-provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [codex-provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)
- [grok-provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)

### 请求转发逻辑
- 参数转换
  - LlmRequest.messages/tools/reasoning/cacheKey 被映射为上游协议字段。
  - Magpie 根据 nativeEndpoints 选择 responses/messages/chat 三种协议。
- 协议适配
  - OpenAI Chat/Responses、Anthropic、自定义 CloudCode v1internal 均有对应适配器。
  - Codex 使用 Responses 端点并注入 session-id/thread-id/x-client-request-id 以实现缓存亲和。
- 响应处理
  - 统一通过 ModelEvent 上报 text-start/delta/end、thinking-start/delta/end、tool-call-*、usage、done。
  - 流内错误与 HTTP 错误分别归类，额度耗尽与授权失效有专门分支。

```mermaid
flowchart TD
In["LlmRequest"] --> Map["参数转换<br/>messages/tools/reasoning/cacheKey"]
Map --> Proto{"协议选择"}
Proto --> |OpenAI Chat| OChat["streamOpenAiChat"]
Proto --> |OpenAI Responses| OResp["streamOpenAiResponses"]
Proto --> |Anthropic| Anth["streamAnthropic"]
Proto --> |自定义| Custom["CloudCode v1internal"]
OChat --> Events["ModelEvent 标准化"]
OResp --> Events
Anth --> Events
Custom --> Events
Events --> Out["output.emit(...)"]
```

**图示来源** 
- [magpie-provider.ts:26-49](file://server/plugins/build-in/magpie/provider.ts#L26-L49)
- [magpie-provider.ts:73-101](file://server/plugins/build-in/magpie/provider.ts#L73-L101)
- [codex-provider.ts:55-70](file://server/plugins/build-in/codex-auth/provider.ts#L55-L70)
- [antigravity-provider.ts:309-605](file://server/plugins/build-in/antigravity-auth/provider.ts#L309-L605)

**章节来源**
- [magpie-provider.ts:1-116](file://server/plugins/build-in/magpie/provider.ts#L1-L116)
- [codex-provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)
- [antigravity-provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)

### 完整的提供商插件开发示例
- OpenAI 兼容 API
  - Grok：使用 streamOpenAiChat，忽略 reasoning_effort/service_tier，按 429/额度关键词分类错误。
  - Codex：使用 streamOpenAiResponses，注入缓存亲和头，处理 401/额度耗尽。
- 自定义协议
  - Antigravity：将 LlmRequest 转换为 CloudCode v1internal contents/systemInstruction/tools，解析 SSE 流中的 thought/text/functionCall，输出标准事件。
  - Magpie：根据 nativeEndpoints 选择 responses/messages/chat，透明转发。

```mermaid
sequenceDiagram
participant Host as "宿主"
participant Prov as "插件 invoke"
participant Proto as "协议适配器"
participant Up as "上游"
Host->>Prov : invoke(model, resource, request)
Prov->>Proto : 转换请求参数
Proto->>Up : 发起请求(可流式)
Up-->>Proto : 增量数据/错误
Proto-->>Prov : 标准化事件
Prov-->>Host : output.emit(ModelEvent)
Prov-->>Host : ProviderResult
```

**图示来源** 
- [grok-provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)
- [codex-provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)
- [antigravity-provider.ts:309-605](file://server/plugins/build-in/antigravity-auth/provider.ts#L309-L605)
- [magpie-provider.ts:73-101](file://server/plugins/build-in/magpie/provider.ts#L73-L101)

**章节来源**
- [grok-provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [codex-provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)
- [antigravity-provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [magpie-provider.ts:1-116](file://server/plugins/build-in/magpie/provider.ts#L1-L116)

### 错误处理策略、重试机制与性能优化
- 错误分类
  - resource-error：资源无效或额度耗尽，附带 ResourcePatch 更新状态。
  - request-error：上游或网络错误，不更新资源状态。
- 重试机制
  - 授权失效时尝试刷新令牌并重试一次；额度耗尽立即返回 resource-error。
  - 多端点回退：Antigravity 遍历多个 endpoint，遇到 5xx/404 继续尝试。
- 性能优化
  - 使用 snapshot 模式减少频繁 list 开销；live 模式结合短缓存。
  - 注入缓存亲和头（session-id/thread-id/x-client-request-id）提升命中率。
  - 流式处理避免全量缓冲，及时 emit 事件降低延迟。

**章节来源**
- [antigravity-provider.ts:371-605](file://server/plugins/build-in/antigravity-auth/provider.ts#L371-L605)
- [codex-provider.ts:55-70](file://server/plugins/build-in/codex-auth/provider.ts#L55-L70)
- [model.ts:21-37](file://server/src/plugin/sdk/model.ts#L21-L37)

## 依赖关系分析
- SDK 内部依赖
  - provider.ts 依赖 model.ts、resource.ts、plugin.ts 的类型定义。
  - worker.ts 作为运行时桥接，查找 provider/resource/addMethod 并分发消息。
- 插件与协议库
  - 各内置插件依赖 protocol/openai-chat、openai-responses、anthropic 等适配器。
- Rust 控制面
  - service.rs 提供模型 CRUD 与测试；models_handler.rs 暴露 HTTP 路由；models.rs 生成公开列表；direct.rs 提供原生协议直转。

```mermaid
graph LR
PL["plugin.ts"] --> PR["provider.ts"]
PR --> MD["model.ts"]
PR --> RS["resource.ts"]
WR["worker.ts"] --> PR
AG["antigravity-provider.ts"] --> PR
CD["codex-provider.ts"] --> PR
GK["grok-provider.ts"] --> PR
MP["magpie-provider.ts"] --> PR
SRV["service.rs"] --> MH["models_handler.rs"]
SRV --> DM["models.rs"]
SRV --> DF["direct.rs"]
```

**图示来源** 
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [worker.ts:84-127](file://server/src/plugin/sdk/worker.ts#L84-L127)
- [service.rs:364-408](file://server/src/control/service.rs#L364-L408)
- [models_handler.rs:29-98](file://server/src/control/models.rs#L29-L98)
- [models.rs:14-39](file://server/src/api/byok/models.rs#L14-L39)
- [direct.rs:26-55](file://server/src/api/byok/direct.rs#L26-L55)

**章节来源**
- [plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [worker.ts:84-127](file://server/src/plugin/sdk/worker.ts#L84-L127)
- [service.rs:364-408](file://server/src/control/service.rs#L364-L408)
- [models_handler.rs:29-98](file://server/src/control/models.rs#L29-L98)
- [models.rs:14-39](file://server/src/api/byok/models.rs#L14-L39)
- [direct.rs:26-55](file://server/src/api/byok/direct.rs#L26-L55)

## 性能考量
- 目录缓存：优先使用 snapshot 模式，减少上游压力；live 模式结合短缓存。
- 流式传输：使用 network.stream 与 ModelEvent 增量上报，避免阻塞。
- 缓存亲和：为需要缓存的上游注入 session-id/thread-id/x-client-request-id。
- 超时与空闲：Rust 层配置请求超时与流空闲超时，避免长连接占用。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 常见问题
  - 授权失效：检查 401/403 分支，确认是否触发刷新与重试。
  - 额度耗尽：识别额度关键词与 429，返回 resource-error 并更新冷却状态。
  - 协议不匹配：确认 nativeEndpoints 与 selectProtocol 选择是否正确。
- 定位步骤
  - 查看插件日志与 output.emit 事件序列，确认 text/thinking/tool-call 边界。
  - 核对 ResourcePatch 是否包含 privateData/state 更新。
  - 检查 Rust 控制面的模型配置与公开列表分组。

**章节来源**
- [antigravity-provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [codex-provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)
- [grok-provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)
- [magpie-provider.ts:73-101](file://server/plugins/build-in/magpie/provider.ts#L73-L101)

## 结论
ProviderSupport 接口以清晰的契约与标准化事件体系，屏蔽了上游协议的差异，使插件专注于参数转换、认证与会话管理。结合模型目录的 snapshot/live 策略、资源 Patch 的原子更新与错误分类，插件可实现高可用、低延迟的推理链路。内置插件展示了 OpenAI 兼容与自定义协议的典型实现，可作为扩展新提供商的参考模板。