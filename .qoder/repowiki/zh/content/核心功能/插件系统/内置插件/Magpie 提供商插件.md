# Magpie 提供商插件

<cite>
**本文引用的文件**
- [provider.ts](file://server/plugins/build-in/magpie/provider.ts)
- [resources.ts](file://server/plugins/build-in/magpie/resources.ts)
- [catalog.ts](file://server/plugins/build-in/magpie/catalog.ts)
- [main.ts](file://server/plugins/build-in/magpie/main.ts)
- [plugin.json](file://server/plugins/build-in/magpie/plugin.json)
- [deno.json](file://server/plugins/build-in/magpie/deno.json)
- [magpie_test.ts](file://server/plugins/build-in/magpie/magpie_test.ts)
- [provider.ts](file://server/src/plugin/sdk/provider.ts)
- [model.ts](file://server/src/plugin/sdk/model.ts)
- [resource.ts](file://server/src/plugin/sdk/resource.ts)
- [worker.ts](file://server/src/plugin/sdk/worker.ts)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与扩展性](#性能与扩展性)
8. [测试与自定义测试指南](#测试与自定义测试指南)
9. [配置示例与使用场景](#配置示例与使用场景)
10. [故障排除](#故障排除)
11. [结论](#结论)

## 简介
Magpie 提供商插件是一个通用模型提供商，用于从 Magpie 网关动态发现并调用模型。它支持三种原生协议适配：OpenAI Responses、Anthropic Messages 和 OpenAI Chat。插件通过资源（Gateway）管理网关地址与 API Key，并在每次推理时根据模型的 native_endpoints 自动选择最优协议进行转发。该插件遵循 Cursor BYOK 的插件 SDK 契约，提供统一的 Provider 接口、资源管理与模型目录能力。

## 项目结构
Magpie 插件位于 server/plugins/build-in/magpie 目录下，主要包含以下文件：
- main.ts：插件入口，注册 Provider 与资源类型
- provider.ts：Provider 实现，负责协议选择与流式调用
- resources.ts：资源定义与表单添加方法，处理网关连接
- catalog.ts：模型目录解析与列表逻辑
- plugin.json：插件清单，声明权限与入口
- deno.json：导入映射与格式化配置
- magpie_test.ts：单元测试，覆盖表单提交、目录解析、协议选择与调用流程

```mermaid
graph TB
A["main.ts<br/>插件入口"] --> B["provider.ts<br/>Provider 实现"]
A --> C["resources.ts<br/>资源与表单"]
B --> D["catalog.ts<br/>模型目录"]
B --> E["protocol/openai-responses"]
B --> F["protocol/openai-chat"]
B --> G["protocol/anthropic"]
H["plugin.json<br/>插件清单"] --> A
I["deno.json<br/>导入映射"] --> A
```

**图表来源**
- [main.ts:1-14](file://server/plugins/build-in/magpie/main.ts#L1-L14)
- [provider.ts:1-116](file://server/plugins/build-in/magpie/provider.ts#L1-L116)
- [resources.ts:1-97](file://server/plugins/build-in/magpie/resources.ts#L1-L97)
- [catalog.ts:1-90](file://server/plugins/build-in/magpie/catalog.ts#L1-L90)
- [plugin.json:1-15](file://server/plugins/build-in/magpie/plugin.json#L1-L15)
- [deno.json:1-16](file://server/plugins/build-in/magpie/deno.json#L1-L16)

**章节来源**
- [main.ts:1-14](file://server/plugins/build-in/magpie/main.ts#L1-L14)
- [plugin.json:1-15](file://server/plugins/build-in/magpie/plugin.json#L1-L15)
- [deno.json:1-16](file://server/plugins/build-in/magpie/deno.json#L1-L16)

## 核心组件
- Provider 实现：在 provider.ts 中导出 magpieProvider，暴露 id、displayName、description、providerType、resourceType、models 与 invoke 方法。invoke 负责读取资源数据、选择协议、构造请求并流式转发结果。
- 资源管理：resources.ts 定义了 RESOURCE_TYPE、默认值、表单添加方法 magpieConnect、资源投影 presentGateway 以及网关数据与头部的生成函数 gatewayData/gatewayHeaders。
- 模型目录：catalog.ts 提供 parseMagpieModels 解析上游模型列表，并通过 magpieModels 暴露 live 目录模式，按资源调用 /v1/models 获取模型并过滤媒体类型、去重、提取 native_endpoints。
- 插件入口：main.ts 使用 defineProviderPlugin 注册 providers 与 resources，声明资源类型为 "gateway"，并提供表单添加方法与展示函数。

**章节来源**
- [provider.ts:1-116](file://server/plugins/build-in/magpie/provider.ts#L1-L116)
- [resources.ts:1-97](file://server/plugins/build-in/magpie/resources.ts#L1-L97)
- [catalog.ts:1-90](file://server/plugins/build-in/magpie/catalog.ts#L1-L90)
- [main.ts:1-14](file://server/plugins/build-in/magpie/main.ts#L1-L14)

## 架构总览
Magpie 插件通过宿主提供的 PluginContext 访问网络能力，依据资源中的 origin 与 apiKey 构建请求头，并根据模型的 privateData.nativeEndpoints 选择协议：
- 若存在 /v1/responses → 使用 OpenAI Responses 流
- 若存在 /v1/messages → 使用 Anthropic Messages 流
- 否则回退到 OpenAI Chat 流

```mermaid
sequenceDiagram
participant Host as "宿主"
participant Plugin as "Magpie 插件"
participant Catalog as "目录服务"
participant Gateway as "Magpie 网关"
participant Protocol as "协议适配器"
Host->>Plugin : 初始化插件(入口 main.ts)
Host->>Catalog : models.list(resource)
Catalog->>Gateway : GET /v1/models
Gateway-->>Catalog : JSON 模型列表
Catalog-->>Host : ModelDefinition[]
Host->>Plugin : invoke(model, resource, request)
Plugin->>Plugin : 解析资源(gatewayData)
Plugin->>Plugin : 选择协议(endpointFor/selectProtocol)
Plugin->>Protocol : streamOpenAiResponses/streamAnthropic/streamOpenAiChat
Protocol->>Gateway : 流式请求(带 Authorization/x-api-key)
Gateway-->>Protocol : SSE 事件
Protocol-->>Plugin : 标准化 ModelEvent
Plugin-->>Host : ProviderResult(completed/request-error/resource-error)
```

**图表来源**
- [provider.ts:34-100](file://server/plugins/build-in/magpie/provider.ts#L34-L100)
- [catalog.ts:69-89](file://server/plugins/build-in/magpie/catalog.ts#L69-L89)
- [resources.ts:49-63](file://server/plugins/build-in/magpie/resources.ts#L49-L63)

## 详细组件分析

### Provider 实现（provider.ts）
- 协议选择：selectProtocol 根据 nativeEndpoints 决定 responses、messages 或 chat；endpointFor 拼接最终 URL。
- 错误处理：requestError 将 HTTP 401 识别为授权失败，返回 resource-error 并附带 patch 状态 invalid；其他错误返回 request-error。
- 调用流程：invoke 从 input.resource 解析 origin 与 headers，构造 call 对象，按协议调用对应流式函数，返回 completed 或错误结果。

```mermaid
flowchart TD
Start(["invoke 入口"]) --> CheckResource{"是否存在 resource?"}
CheckResource --> |否| ErrNoRes["返回 request-error"]
CheckResource --> |是| ParseData["解析 gatewayData(origin, apiKey)"]
ParseData --> Endpoints["读取 nativeEndpoints"]
Endpoints --> SelectProto["selectProtocol(endpoints)"]
SelectProto --> BuildCall["构造 call(url, model, request, headers)"]
BuildCall --> Stream{"协议分支"}
Stream --> |responses| SResp["streamOpenAiResponses"]
Stream --> |messages| SMsg["streamAnthropic"]
Stream --> |chat| SChat["streamOpenAiChat"]
SResp --> Done["返回 completed"]
SMsg --> Done
SChat --> Done
ErrNoRes --> End(["结束"])
Done --> End
```

**图表来源**
- [provider.ts:34-100](file://server/plugins/build-in/magpie/provider.ts#L34-L100)

**章节来源**
- [provider.ts:1-116](file://server/plugins/build-in/magpie/provider.ts#L1-L116)

### 资源管理（resources.ts）
- 资源类型：RESOURCE_TYPE = "gateway"
- 默认值：DEFAULT_ORIGIN、DEFAULT_API_KEY
- 表单添加：magpieConnect 提供 base-url 与 api-key 字段，submit 校验并生成 ResourceDraft
- 网关数据：gatewayOrigin 校验 URL 协议与主机名，拒绝含凭据的 URL；gatewayData 提取 origin 与 apiKey；gatewayHeaders 生成 accept、authorization、x-api-key 头部
- 资源投影：presentGateway 仅显示 origin，不泄露密钥

```mermaid
classDiagram
class Resources {
+RESOURCE_TYPE : string
+CONNECT_METHOD_ID : string
+DEFAULT_ORIGIN : string
+DEFAULT_API_KEY : string
+gatewayOrigin(value) string
+gatewayData(resource) GatewayData
+gatewayHeaders(apiKey) Record<string,string>
+presentGateway(resource) ResourceView
+magpieConnect : FormAddMethod
}
class GatewayData {
+origin : string
+apiKey : string
}
Resources --> GatewayData : "创建/解析"
```

**图表来源**
- [resources.ts:1-97](file://server/plugins/build-in/magpie/resources.ts#L1-L97)

**章节来源**
- [resources.ts:1-97](file://server/plugins/build-in/magpie/resources.ts#L1-L97)

### 模型目录管理（catalog.ts）
- 解析函数：parseMagpieModels 支持 data 或 models 根字段，过滤 media kind（image/video），去重，提取 displayName 与 maxOutputTokens，保留 nativeEndpoints
- 目录模式：magpieModels.catalog = "live"，list 调用 context.network.fetch 获取 /v1/models，解析 JSON 并返回 ModelDefinition[]
- 错误处理：HTTP 非 2xx 抛出错误；JSON 解析失败抛出错误

```mermaid
flowchart TD
ListStart(["models.list"]) --> Fetch["GET /v1/models (带鉴权头)"]
Fetch --> Status{"HTTP 2xx?"}
Status --> |否| ThrowErr["抛出错误(HTTP 状态)"]
Status --> |是| Parse["JSON.parse(response.body)"]
Parse --> Valid{"有效 JSON?"}
Valid --> |否| ThrowJson["抛出错误(JSON 无效)"]
Valid --> |是| ParseModels["parseMagpieModels(body)"]
ParseModels --> Filter["过滤 image/video、去重、提取字段"]
Filter --> Return["返回 ModelDefinition[]"]
```

**图表来源**
- [catalog.ts:38-89](file://server/plugins/build-in/magpie/catalog.ts#L38-L89)

**章节来源**
- [catalog.ts:1-90](file://server/plugins/build-in/magpie/catalog.ts#L1-L90)

### 插件入口（main.ts）
- 使用 defineProviderPlugin 注册 providers 与 resources
- resources.type = RESOURCE_TYPE，add = [magpieConnect]，present = presentGateway

**章节来源**
- [main.ts:1-14](file://server/plugins/build-in/magpie/main.ts#L1-L14)

## 依赖关系分析
- 插件 SDK 契约：
  - ProviderSupport、ModelSupport、ResourceSupport 等类型定义在 server/src/plugin/sdk 下
  - worker.ts 负责在宿主侧调度 provider.invoke 与 models.list
- 外部协议适配器：
  - openai-responses、openai-chat、anthropic 三个协议模块由 deno.json 的 imports 映射引入

```mermaid
graph LR
P["provider.ts"] --> SDKP["sdk/provider.ts"]
P --> SDKM["sdk/model.ts"]
P --> SDKR["sdk/resource.ts"]
P --> ProtoR["protocol/openai-responses"]
P --> ProtoC["protocol/openai-chat"]
P --> ProtoA["protocol/anthropic"]
M["catalog.ts"] --> SDKM
R["resources.ts"] --> SDKR
W["worker.ts"] --> SDKP
```

**图表来源**
- [provider.ts:1-116](file://server/plugins/build-in/magpie/provider.ts#L1-L116)
- [catalog.ts:1-90](file://server/plugins/build-in/magpie/catalog.ts#L1-L90)
- [resources.ts:1-97](file://server/plugins/build-in/magpie/resources.ts#L1-L97)
- [worker.ts:95-127](file://server/src/plugin/sdk/worker.ts#L95-L127)
- [provider.ts](file://server/src/plugin/sdk/provider.ts)
- [model.ts](file://server/src/plugin/sdk/model.ts)
- [resource.ts](file://server/src/plugin/sdk/resource.ts)

**章节来源**
- [worker.ts:95-127](file://server/src/plugin/sdk/worker.ts#L95-L127)
- [provider.ts](file://server/src/plugin/sdk/provider.ts)
- [model.ts](file://server/src/plugin/sdk/model.ts)
- [resource.ts](file://server/src/plugin/sdk/resource.ts)

## 性能与扩展性
- 流式传输：所有调用均通过流式函数（streamOpenAiResponses/streamAnthropic/streamOpenAiChat）进行，减少首字节延迟
- 协议选择：基于 nativeEndpoints 精确选择协议，避免不必要的转换开销
- 目录缓存：catalog 使用 live 模式，宿主对 list 返回值做内存短缓存，降低频繁网络请求
- 可扩展点：
  - 新增协议：在 provider.ts 中添加新的 selectProtocol 分支与对应的 stream 函数
  - 新增资源类型：在 resources.ts 中扩展 FormAddMethod 或 OAuth 流程
  - 模型字段扩展：在 catalog.ts 的 parseMagpieModels 中增加新字段的解析与映射

[本节为通用指导，不直接分析具体文件]

## 测试与自定义测试指南
- 运行测试：使用 Deno 执行 magpie_test.ts，覆盖表单提交、目录解析、协议选择与调用流程
- 测试要点：
  - 表单提交：验证 origin 规范化、拒绝含凭据的 URL、视图不泄露密钥
  - 目录解析：验证过滤媒体类型、去重、nativeEndpoints 保留
  - 协议选择：验证 responses/messages/chat 的选择规则与回退
  - 调用流程：验证 URL、body 字段、SSE 事件完成标志
  - 错误处理：验证 401 映射为 resource-error 且 state.status=invalid

```mermaid
flowchart TD
TStart["开始测试"] --> FormTest["表单提交测试"]
FormTest --> CatalogTest["目录解析测试"]
CatalogTest --> ProtocolTest["协议选择测试"]
ProtocolTest --> InvokeTest["调用流程测试"]
InvokeTest --> ErrorTest["错误处理测试"]
ErrorTest --> TEnd["结束"]
```

**图表来源**
- [magpie_test.ts:71-265](file://server/plugins/build-in/magpie/magpie_test.ts#L71-L265)

**章节来源**
- [magpie_test.ts:1-265](file://server/plugins/build-in/magpie/magpie_test.ts#L1-L265)

## 配置示例与使用场景
- 插件清单（plugin.json）：
  - id、name、version、author、minAppVersion、icon、entry、permissions（network、resourceOrigin）
- 导入映射（deno.json）：
  - 映射 cursor-byok:* 到 SDK 与协议模块
- 资源表单（resources.ts）：
  - base-url：网关地址（http/https）
  - api-key：API 密钥（secret）
- 使用场景：
  - 本地开发：连接 http://127.0.0.1:3425，使用默认密钥
  - 局域网部署：连接内网 IP 网关，独立密钥
  - 多协议模型：根据 nativeEndpoints 自动选择最佳协议

**章节来源**
- [plugin.json:1-15](file://server/plugins/build-in/magpie/plugin.json#L1-L15)
- [deno.json:1-16](file://server/plugins/build-in/magpie/deno.json#L1-L16)
- [resources.ts:69-97](file://server/plugins/build-in/magpie/resources.ts#L69-L97)

## 故障排除
- 常见问题：
  - 网关 URL 无效或缺少主机名：检查 URL 格式与协议
  - 凭据出现在 URL 中：移除用户名/密码，改用 api-key 字段
  - 模型列表为空或解析失败：确认 /v1/models 返回有效 JSON 且包含 data 或 models 数组
  - 401 授权失败：检查 api-key 是否正确，资源状态会变为 invalid
- 调试建议：
  - 启用日志：查看 network.fetch 与 stream 调用的 URL 与头部
  - 单元测试：运行 magpie_test.ts 定位问题范围
  - 协议选择：确认 nativeEndpoints 是否包含目标路径

**章节来源**
- [provider.ts:51-71](file://server/plugins/build-in/magpie/provider.ts#L51-L71)
- [resources.ts:29-63](file://server/plugins/build-in/magpie/resources.ts#L29-L63)
- [catalog.ts:71-89](file://server/plugins/build-in/magpie/catalog.ts#L71-L89)
- [magpie_test.ts:246-265](file://server/plugins/build-in/magpie/magpie_test.ts#L246-L265)

## 结论
Magpie 提供商插件以简洁的架构实现了通用模型提供商能力，通过资源管理、动态目录与协议自适应，为多种上游模型提供了统一调用接口。其清晰的扩展点与完善的测试用例便于二次开发与集成。在生产环境中，建议结合网络超时、重试策略与监控指标进一步优化稳定性与性能。

[本节为总结，不直接分析具体文件]