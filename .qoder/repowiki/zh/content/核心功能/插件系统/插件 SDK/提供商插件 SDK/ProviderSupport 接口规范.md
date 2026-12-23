# ProviderSupport 接口规范

<cite>
**本文引用的文件**
- [server/src/plugin/sdk/provider.ts](file://server/src/plugin/sdk/provider.ts)
- [server/src/plugin/sdk/plugin.ts](file://server/src/plugin/sdk/plugin.ts)
- [server/src/plugin/sdk/model.ts](file://server/src/plugin/sdk/model.ts)
- [server/plugins/build-in/antigravity-auth/provider.ts](file://server/plugins/build-in/antigravity-auth/provider.ts)
- [server/plugins/build-in/antigravity-auth/models.ts](file://server/plugins/build-in/antigravity-auth/models.ts)
- [server/plugins/build-in/codex-auth/provider.ts](file://server/plugins/build-in/codex-auth/provider.ts)
- [server/plugins/build-in/codex-auth/models.ts](file://server/plugins/build-in/codex-auth/models.ts)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与可靠性考虑](#性能与可靠性考虑)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)

## 简介

`ProviderSupport` 是 Cursor 插件体系中“模型提供商”的核心契约。它把宿主应用、插件运行时和上游 LLM 服务连接起来：

- 宿主负责发现、注册、展示和调度 Provider。
- 插件实现 `ProviderSupport`，声明自身身份、资源类型、模型目录以及推理调用逻辑。
- 宿主在用户选择模型和资源后，调用 `invoke`，由插件完成协议适配、流式事件上报和错误归因。

本文聚焦以下目标：

- 解释 `id`、`displayName`、`description`、`providerType`、`resourceType` 等基础字段。
- 说明 `models` 字段中 `ModelSupport` 的目录模式、列表行为和私有数据用途。
- 完整解析 `invoke` 的输入输出契约，包括 `ProviderInvokeInput`、`ProviderOutput`、`PluginContext` 和 `ProviderResult`。
- 通过内置插件给出可对照的实现示例。
- 总结错误处理策略和最佳实践。

## 项目结构

`ProviderSupport` 相关代码集中在插件 SDK 和内置插件两个位置：

- 插件 SDK 定义类型契约。
- 内置插件提供真实实现。

```mermaid
graph TB
PluginSdk["插件 SDK<br/>类型契约"] --> ProviderType["ProviderSupport 类型"]
PluginSdk --> ModelType["ModelSupport 类型"]
PluginSdk --> PluginContext["PluginContext 类型"]
PluginSdk --> OutputType["ProviderOutput 类型"]
PluginSdk --> InputType["ProviderInvokeInput 类型"]
Antigravity["Antigravity 插件<br/>provider.ts"] --> ProviderType
Antigravity --> ModelType
Antigravity --> PluginContext
Antigravity --> OutputType
Antigravity --> InputType
Codex["Codex 插件<br/>provider.ts"] --> ProviderType
Codex --> ModelType
Codex --> PluginContext
Codex --> OutputType
Codex --> InputType
```

**图表来源**
- [server/src/plugin/sdk/provider.ts:115-129](file://server/src/plugin/sdk/provider.ts#L115-L129)
- [server/src/plugin/sdk/model.ts:28-36](file://server/src/plugin/sdk/model.ts#L28-L36)
- [server/src/plugin/sdk/plugin.ts:38-44](file://server/src/plugin/sdk/plugin.ts#L38-L44)
- [server/plugins/build-in/antigravity-auth/provider.ts:696-710](file://server/plugins/build-in/antigravity-auth/provider.ts#L696-L710)
- [server/plugins/build-in/codex-auth/provider.ts:133-144](file://server/plugins/build-in/codex-auth/provider.ts#L133-L144)

**章节来源**
- [server/src/plugin/sdk/provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)
- [server/src/plugin/sdk/plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [server/src/plugin/sdk/model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)

## 核心组件

### ProviderSupport 基础属性

`ProviderSupport` 描述一个模型提供商的身份和行为。

| 字段 | 是否必填 | 含义 | 典型用途 |
|---|---:|---|---|
| `id` | 是 | 提供商唯一标识 | 插件内部查找、路由、回放过滤 |
| `displayName` | 是 | 显示名称，支持本地化文本 | 界面展示 |
| `description` | 否 | 可选描述，支持本地化文本 | 帮助信息、设置页说明 |
| `providerType` | 是 | 产品身份，如 `openai`、`google` | 图标归类、分组展示 |
| `resourceType` | 否 | 每次调用消费的资源类型 | 绑定账号、API Key 或 OAuth 资源 |
| `models` | 否 | 模型目录能力 | 列举可用模型、缓存策略、私有元数据 |
| `invoke` | 是 | 执行一次推理调用 | 协议适配、流式事件、结果归因 |

`displayName` 和 `description` 使用 `LocalizedText`，可以是纯字符串，也可以是按语言码映射的对象。这样宿主可以原样透传给界面，由界面根据当前语言渲染。

`providerType` 不是业务主键，而是面向产品的分类标签。例如 Antigravity 插件使用 `google`，Codex 插件使用 `openai`。

`resourceType` 表示该 Provider 需要哪种资源快照。如果 Provider 不需要认证资源，可以省略；如果需要，则宿主会在调用时把对应资源注入 `ProviderInvokeInput.resource`。

**章节来源**
- [server/src/plugin/sdk/provider.ts:115-129](file://server/src/plugin/sdk/provider.ts#L115-L129)
- [server/src/plugin/sdk/plugin.ts:7-12](file://server/src/plugin/sdk/plugin.ts#L7-L12)
- [server/plugins/build-in/antigravity-auth/provider.ts:696-710](file://server/plugins/build-in/antigravity-auth/provider.ts#L696-L710)
- [server/plugins/build-in/codex-auth/provider.ts:133-144](file://server/plugins/build-in/codex-auth/provider.ts#L133-L144)

### resourceType 的作用机制

`resourceType` 是 Provider 与资源系统的桥梁：

1. 插件在 `ProviderSupport` 上声明 `resourceType`。
2. 宿主收集插件描述符时，会把 `resourceType` 暴露给 UI 和配置层。
3. 用户为 Provider 绑定资源后，宿主在调用 `invoke` 时传入 `resource`。
4. Provider 从资源快照中读取凭证、项目 ID、刷新令牌等数据。
5. 如果调用失败且属于资源问题，Provider 返回 `resource-error`，宿主据此更新资源状态。

Antigravity 和 Codex 都通过 `RESOURCE_TYPE` 声明资源类型，并在 `invoke` 开头检查 `input.resource` 是否为空。

```mermaid
flowchart TD
Start["宿主准备调用 invoke"] --> HasResource{"是否存在 resourceType?"}
HasResource --> |否| CallWithoutResource["直接调用 invoke"]
HasResource --> |是| BindResource["用户绑定资源"]
BindResource --> InjectResource["宿主注入 resource 快照"]
InjectResource --> CallWithResource["调用 invoke"]
CallWithoutResource --> ValidateResource{"Provider 是否需要资源?"}
CallWithResource --> ValidateResource
ValidateResource --> |需要但为空| RequestError["返回 request-error"]
ValidateResource --> |已提供| ParseResource["解析资源数据"]
ParseResource --> InvokeUpstream["调用上游服务"]
InvokeUpstream --> Success["completed"]
InvokeUpstream --> ResourceProblem["resource-error"]
InvokeUpstream --> NetworkProblem["request-error"]
```

**图表来源**
- [server/src/plugin/sdk/provider.ts:98-113](file://server/src/plugin/sdk/provider.ts#L98-L113)
- [server/plugins/build-in/antigravity-auth/provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [server/plugins/build-in/codex-auth/provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)

**章节来源**
- [server/src/plugin/sdk/provider.ts:98-113](file://server/src/plugin/sdk/provider.ts#L98-L113)
- [server/plugins/build-in/antigravity-auth/provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [server/plugins/build-in/codex-auth/provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)

### models 字段与 ModelSupport

`models` 字段用于管理模型目录。它由 `ModelSupport` 描述，包含两个关键部分：

- `catalog`：目录模式，默认 `snapshot`，也可设为 `live`。
- `list`：获取模型定义的函数。

#### snapshot 模式

`snapshot` 是默认模式。宿主成功拿到模型列表后，会把目录写入持久化文件。后续调用通常直接使用缓存目录，减少重复网络请求。

#### live 模式

`live` 模式下，目录不落盘，宿主按资源进行较短时间的内存缓存。适合模型列表变化频繁、必须实时拉取的场景。

#### list 函数的输入输出

`list` 接收 `ModelListInput`，其中 `resource` 可能是首个可用资源，也可能为 `null`。插件应优先尝试动态发现，再回退到静态模型。

`list` 返回 `ModelDefinition[]`，每个模型至少包含 `id` 和 `displayName`，还可包含 `description`、`maxOutputTokens`、`capabilities` 和 `privateData`。

`privateData` 不会展示给用户，但会随模型快照一起持久化，供后续推理时使用。Antigravity 和 Codex 都用它保存 `reasoningEfforts`。

```mermaid
classDiagram
class ModelSupport {
+catalog : "snapshot" | "live"
+list(input, context) Promise~ModelDefinition[]~
}
class ModelListInput {
+resource : ResourceSnapshot | null
}
class ModelDefinition {
+id : string
+displayName : string
+description : string
+maxOutputTokens : number
+capabilities : ModelCapabilities
+privateData : JsonValue
}
class ModelCapabilities {
+images : boolean
}
ModelSupport --> ModelListInput : "接收"
ModelSupport --> ModelDefinition : "返回"
ModelDefinition --> ModelCapabilities : "包含"
```

**图表来源**
- [server/src/plugin/sdk/model.ts:4-36](file://server/src/plugin/sdk/model.ts#L4-L36)

**章节来源**
- [server/src/plugin/sdk/model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [server/plugins/build-in/antigravity-auth/models.ts:332-376](file://server/plugins/build-in/antigravity-auth/models.ts#L332-L376)
- [server/plugins/build-in/codex-auth/models.ts:105-128](file://server/plugins/build-in/codex-auth/models.ts#L105-L128)

### invoke 方法签名

`invoke` 是 Provider 的核心方法。它的完整签名如下：

```ts
invoke(
  input: ProviderInvokeInput,
  output: ProviderOutput,
  context: PluginContext,
): Promise<ProviderResult>;
```

#### ProviderInvokeInput

`ProviderInvokeInput` 包含：

- `model`：本次调用的模型快照。
- `resource`：本次调用的资源快照；无资源 Provider 为 `null`。
- `request`：标准化 LLM 请求，包含指令、消息、工具、推理开关、延迟档位、最大输出 token 和会话级缓存键。

#### ProviderOutput

`ProviderOutput` 只有一个 `emit` 方法。插件通过它向宿主发送流式事件，包括：

- 文本开始、增量、结束。
- 思考开始、增量、结束。
- 工具调用开始、参数增量、结束。
- 回放状态。
- Token 用量。
- 完成原因。

#### PluginContext

`PluginContext` 提供宿主能力：

- `network.fetch`：普通 HTTP 请求。
- `network.stream`：SSE 流式响应。
- `signal`：宿主取消信号。

插件不应持有全局可变状态。所有持久数据应通过 `ProviderResult.patch` 返回。

#### ProviderResult

`ProviderResult` 有三种状态：

| 状态 | 含义 | 适用场景 |
|---|---|---|
| `completed` | 调用成功 | 正常结束，可选择返回 patch |
| `resource-error` | 资源问题 | 凭证过期、额度耗尽、账号失效 |
| `request-error` | 请求问题 | 网络异常、上游协议错误 |

`resource-error` 允许宿主把失败归因到具体资源，并可替换资源重试。`patch` 可用于刷新 access token 或更新资源状态。

```mermaid
sequenceDiagram
participant Host as "宿主"
participant Provider as "ProviderSupport.invoke"
participant Context as "PluginContext"
participant Upstream as "上游 LLM 服务"
Host->>Provider : 调用 invoke
Provider->>Provider : 校验 resource 与 model
Provider->>Context : network.fetch 或 network.stream
Context->>Upstream : 发起请求
Upstream-->>Context : 返回流式数据
Context-->>Provider : 逐行交付事件
Provider->>Host : emit text-start / thinking-delta / tool-call-* / usage / done
Provider-->>Host : completed 或 resource-error 或 request-error
```

**图表来源**
- [server/src/plugin/sdk/provider.ts:94-129](file://server/src/plugin/sdk/provider.ts#L94-L129)
- [server/src/plugin/sdk/plugin.ts:38-44](file://server/src/plugin/sdk/plugin.ts#L38-L44)
- [server/plugins/build-in/antigravity-auth/provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [server/plugins/build-in/codex-auth/provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)

**章节来源**
- [server/src/plugin/sdk/provider.ts:94-129](file://server/src/plugin/sdk/provider.ts#L94-L129)
- [server/src/plugin/sdk/plugin.ts:38-44](file://server/src/plugin/sdk/plugin.ts#L38-L44)

## 架构总览

下图展示 `ProviderSupport` 在插件体系中的位置。

```mermaid
graph TB
subgraph "宿主"
Registry["插件注册表"]
Catalog["模型目录"]
ResourceStore["资源存储"]
Runner["推理调度器"]
end
subgraph "插件运行时"
Worker["插件工作线程"]
Descriptor["插件描述符"]
end
subgraph "插件实现"
ProviderA["Antigravity Provider"]
ProviderB["Codex Provider"]
end
subgraph "上游服务"
Google["Google Cloud Code"]
OpenAI["OpenAI Responses"]
end
Registry --> Descriptor
Descriptor --> ProviderA
Descriptor --> ProviderB
Runner --> Worker
Worker --> ProviderA
Worker --> ProviderB
ProviderA --> Google
ProviderB --> OpenAI
Catalog --> ProviderA
Catalog --> ProviderB
ResourceStore --> ProviderA
ResourceStore --> ProviderB
```

**图表来源**
- [server/src/plugin/sdk/plugin.ts:50-67](file://server/src/plugin/sdk/plugin.ts#L50-L67)
- [server/src/plugin/sdk/plugin.ts:70-124](file://server/src/plugin/sdk/plugin.ts#L70-L124)
- [server/plugins/build-in/antigravity-auth/provider.ts:696-710](file://server/plugins/build-in/antigravity-auth/provider.ts#L696-L710)
- [server/plugins/build-in/codex-auth/provider.ts:133-144](file://server/plugins/build-in/codex-auth/provider.ts#L133-L144)

## 详细组件分析

### ProviderSupport 字段设计

`ProviderSupport` 的设计目标是让宿主在不了解上游协议的情况下，统一调度不同模型提供商。

- `id` 是稳定标识，适合做日志、回放和调试关联。
- `displayName` 和 `description` 面向用户，应清晰表达产品身份和能力边界。
- `providerType` 面向系统，用于图标、分组和策略归类。
- `resourceType` 明确 Provider 对资源的依赖。
- `models` 让宿主知道如何发现模型，以及是否应该缓存。
- `invoke` 是唯一的行为入口。

```mermaid
classDiagram
class ProviderSupport {
+id : string
+displayName : LocalizedText
+description : LocalizedText
+providerType : string
+resourceType : string
+models : ModelSupport
+invoke(input, output, context) Promise~ProviderResult~
}
class ProviderInvokeInput {
+model : ModelSnapshot
+resource : ResourceSnapshot | null
+request : LlmRequest
}
class ProviderOutput {
+emit(event) void
}
class PluginContext {
+network : NetworkService
+signal : AbortSignal
}
class ProviderResult {
+status : "completed" | "resource-error" | "request-error"
+message : string
+patch : ResourcePatch
}
ProviderSupport --> ProviderInvokeInput : "接收"
ProviderSupport --> ProviderOutput : "发送事件"
ProviderSupport --> PluginContext : "使用宿主能力"
ProviderSupport --> ProviderResult : "返回"
```

**图表来源**
- [server/src/plugin/sdk/provider.ts:94-129](file://server/src/plugin/sdk/provider.ts#L94-L129)
- [server/src/plugin/sdk/plugin.ts:38-44](file://server/src/plugin/sdk/plugin.ts#L38-L44)

**章节来源**
- [server/src/plugin/sdk/provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)

### Antigravity Provider 实现要点

Antigravity Provider 展示了完整的资源校验、令牌刷新、流式事件上报和配额错误归因流程。

关键行为包括：

- 没有资源时返回 `request-error`。
- 解析资源数据失败时返回 `resource-error`。
- 自动检测刷新令牌是否过期并尝试刷新。
- 使用 `context.network.stream` 接收 SSE 流。
- 将上游文本、思考和工具调用转换为标准 `ModelEvent`。
- 在结束时发出 `usage` 和 `done`。
- 区分额度耗尽和其他请求错误。

```mermaid
flowchart TD
Start["进入 invoke"] --> CheckResource{"resource 是否为空?"}
CheckResource --> |是| RequestError["返回 request-error"]
CheckResource --> |否| ParseAccount["解析账户数据"]
ParseAccount --> ParseOk{"解析成功?"}
ParseOk --> |否| ResourceInvalid["返回 resource-error"]
ParseOk --> |是| RefreshCheck{"令牌是否过期?"}
RefreshCheck --> |是| RefreshToken["尝试刷新令牌"]
RefreshCheck --> |否| BuildRequest["构建上游请求"]
RefreshToken --> BuildRequest
BuildRequest --> StreamCall["发起流式调用"]
StreamCall --> EmitEvents["持续 emit 事件"]
EmitEvents --> Done{"上游完成?"}
Done --> |是| ReturnCompleted["返回 completed"]
Done --> |否| HandleError["捕获错误"]
HandleError --> QuotaError{"是否额度耗尽?"}
QuotaError --> |是| ResourceExhausted["返回 resource-error"]
QuotaError --> |否| RequestFailed["返回 request-error"]
```

**图表来源**
- [server/plugins/build-in/antigravity-auth/provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)

**章节来源**
- [server/plugins/build-in/antigravity-auth/provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [server/plugins/build-in/antigravity-auth/models.ts:280-376](file://server/plugins/build-in/antigravity-auth/models.ts#L280-L376)

### Codex Provider 实现要点

Codex Provider 更简洁，主要演示 OpenAI Responses 风格的上游适配。

关键行为包括：

- 没有资源时返回 `request-error`。
- 解析资源失败时返回 `resource-error`。
- 根据模型和请求决定 reasoning effort。
- 使用共享协议库转发流式响应。
- 对 401 返回无效授权状态。
- 对额度耗尽返回 `resource-error`。
- 其他错误返回 `request-error`。

```mermaid
flowchart TD
Start["进入 invoke"] --> CheckResource{"resource 是否为空?"}
CheckResource --> |是| RequestError["返回 request-error"]
CheckResource --> |否| ParseAccount["解析账户数据"]
ParseAccount --> ParseOk{"解析成功?"}
ParseOk --> |否| ResourceInvalid["返回 resource-error"]
ParseOk --> |是| ComputeEffort["计算推理强度"]
ComputeEffort --> StreamResponses["调用 OpenAI Responses 流"]
StreamResponses --> Success["返回 completed"]
StreamResponses --> HttpError{"HTTP 错误?"}
HttpError --> |401| InvalidAuth["返回 resource-error"]
HttpError --> |额度耗尽| ResourceExhausted["返回 resource-error"]
HttpError --> |其他| RequestFailed["返回 request-error"]
```

**图表来源**
- [server/plugins/build-in/codex-auth/provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)

**章节来源**
- [server/plugins/build-in/codex-auth/provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)
- [server/plugins/build-in/codex-auth/models.ts:51-128](file://server/plugins/build-in/codex-auth/models.ts#L51-L128)

### 模型目录实现对比

Antigravity 和 Codex 都实现了 `ModelSupport.list`，但策略不同。

| 维度 | Antigravity | Codex |
|---|---|---|
| 无资源时的行为 | 返回静态模型 | 抛出错误 |
| 动态发现方式 | 多端点 POST 探测 | GET 官方模型接口 |
| 失败回退 | 回退到静态模型 | 抛出错误 |
| 私有数据 | 保存 `reasoningEfforts` | 保存 `reasoningEfforts` |
| 默认模型排序 | 不强制排序 | 把上游默认模型排到最前 |

两者都使用 `privateData` 保存推理强度列表，避免重复解析上游字段。

```mermaid
flowchart TD
ListStart["调用 list"] --> HasResource{"resource 是否为空?"}
HasResource --> |是| StaticOnly["返回静态模型"]
HasResource --> |否| FetchDynamic["请求动态模型"]
FetchDynamic --> DynamicOk{"请求成功?"}
DynamicOk --> |是| ParseModels["解析模型定义"]
DynamicOk --> |否| Fallback["回退策略"]
ParseModels --> PrivateData["写入 privateData"]
PrivateData --> ReturnModels["返回模型列表"]
Fallback --> StaticOnly
```

**图表来源**
- [server/plugins/build-in/antigravity-auth/models.ts:332-376](file://server/plugins/build-in/antigravity-auth/models.ts#L332-L376)
- [server/plugins/build-in/codex-auth/models.ts:105-128](file://server/plugins/build-in/codex-auth/models.ts#L105-L128)

**章节来源**
- [server/plugins/build-in/antigravity-auth/models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)
- [server/plugins/build-in/codex-auth/models.ts:1-129](file://server/plugins/build-in/codex-auth/models.ts#L1-L129)

## 依赖关系分析

`ProviderSupport` 依赖三类外部类型：

- `plugin.ts` 提供 `PluginContext`、`LocalizedText` 和插件注册描述符。
- `model.ts` 提供 `ModelSupport`、`ModelDefinition` 和 `ModelSnapshot`。
- `provider.ts` 提供 `LlmRequest`、`ModelEvent`、`ProviderOutput`、`ProviderInvokeInput` 和 `ProviderResult`。

```mermaid
graph LR
PluginTs["plugin.ts"] --> ProviderTs["provider.ts"]
ModelTs["model.ts"] --> ProviderTs
ProviderTs --> ProviderTs
ProviderTs --> BuiltInA["Antigravity provider.ts"]
ProviderTs --> BuiltInB["Codex provider.ts"]
ModelTs --> BuiltInA
ModelTs --> BuiltInB
```

**图表来源**
- [server/src/plugin/sdk/plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [server/src/plugin/sdk/model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [server/src/plugin/sdk/provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)

**章节来源**
- [server/src/plugin/sdk/plugin.ts:1-125](file://server/src/plugin/sdk/plugin.ts#L1-L125)
- [server/src/plugin/sdk/model.ts:1-37](file://server/src/plugin/sdk/model.ts#L1-L37)
- [server/src/plugin/sdk/provider.ts:1-130](file://server/src/plugin/sdk/provider.ts#L1-L130)

## 性能与可靠性考虑

### 流式事件应尽量早发出

宿主依赖 `text-start`、`thinking-start`、`tool-call-start` 等边界事件维护 UI 状态。插件应在收到上游数据后立即发出对应开始事件，避免长时间阻塞。

### 不要持有全局可变状态

插件运行时要求每次调用所需数据通过参数传入。全局状态会导致并发调用互相污染，也会让回放和重试难以预测。

### 合理使用 cacheKey

`LlmRequest.cacheKey` 可用于上游前缀缓存路由亲和。Codex 插件把它映射到 `session-id`、`thread-id` 和 `x-client-request-id`，保证同源请求落在相同分片。

### 区分资源错误与请求错误

- `resource-error` 表示当前资源不可用，宿主可提示用户重新登录或切换账号。
- `request-error` 表示网络或上游协议问题，通常不应让用户修改账号。

### 模型目录应提供回退策略

动态发现可能失败。Antigravity 在多个端点和请求体之间尝试，最终回退到静态模型；Codex 在无资源或无可用模型时抛出错误，由宿主决定是否降级。

### 私有数据只存必要元数据

`privateData` 会随模型快照持久化。应避免存入大对象，只保存推理强度、厂商扩展字段等小体积元数据。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南

### 常见问题与定位方式

| 现象 | 可能原因 | 建议处理方式 |
|---|---|---|
| 调用立即失败并提示缺少账号 | Provider 需要 `resourceType`，但用户未绑定资源 | 引导用户添加账号或 API Key |
| 调用中途失败且无法重试 | 返回了 `request-error` | 检查网络、上游协议和超时 |
| 提示额度耗尽 | 上游返回 429 或额度相关错误 | 返回 `resource-error`，宿主更新资源状态 |
| 授权过期 | 上游返回 401 | 尝试刷新令牌，失败后返回 `resource-error` |
| 模型列表为空 | 动态发现失败且未回退 | 检查网络、权限和静态模型配置 |
| 流式文本未显示 | 未正确发出 `text-start` 或 `text-delta` | 核对事件顺序和边界 |

### 推荐错误分类

插件应把错误分为三类：

1. **资源类错误**：账号无效、令牌过期、额度耗尽。
2. **请求类错误**：网络失败、JSON 解析失败、上游非预期响应。
3. **成功结果**：即使没有文本输出，只要上游完成也应返回 `completed`。

### 调试建议

- 记录 `provider.id`、`model.id` 和 `resource.type`。
- 保留上游状态码和错误体，但不要泄露敏感凭证。
- 对 SSE 流增加行级日志，便于定位中断位置。
- 对模型目录增加成功、失败和回退分支日志。

**章节来源**
- [server/plugins/build-in/antigravity-auth/provider.ts:27-58](file://server/plugins/build-in/antigravity-auth/provider.ts#L27-L58)
- [server/plugins/build-in/codex-auth/provider.ts:20-53](file://server/plugins/build-in/codex-auth/provider.ts#L20-L53)

## 结论

`ProviderSupport` 是 Cursor 插件体系中连接宿主与上游模型服务的核心接口。它通过清晰的字段约定、标准化的流式事件和明确的错误分类，让不同提供商可以被统一发现、统一展示、统一调度。

实现一个正确的 Provider 应遵循以下原则：

- 明确声明 `id`、`displayName`、`providerType` 和可选的 `resourceType`。
- 使用 `models` 提供稳定的模型目录，并合理选择 `snapshot` 或 `live`。
- 在 `invoke` 中严格区分资源错误、请求错误和成功结果。
- 通过 `ProviderOutput.emit` 发出完整的事件边界。
- 通过 `PluginContext` 访问宿主能力，不持有全局可变状态。
- 通过 `ProviderResult.patch` 安全地更新资源副作用。

Antigravity 和 Codex 两个内置插件提供了可直接对照的实现参考。开发者在编写新 Provider 时，应以这两个实现为基准，补充自身上游协议的适配逻辑。

[本节为总结性内容，不直接分析具体文件]