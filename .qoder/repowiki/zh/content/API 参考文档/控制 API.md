# 控制 API

<cite>
**本文引用的文件**
- [server/src/control/mod.rs](file://server/src/control/mod.rs)
- [server/src/control/service.rs](file://server/src/control/service.rs)
- [server/src/control/settings.rs](file://server/src/control/settings.rs)
- [server/src/control/calls.rs](file://server/src/control/calls.rs)
- [server/src/control/models.rs](file://server/src/control/models.rs)
- [server/src/control/plugins.rs](file://server/src/control/plugins.rs)
- [server/src/control/harness.rs](file://server/src/control/harness.rs)
- [server/src/control/overview.rs](file://server/src/control/overview.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细接口说明](#详细接口说明)
6. [依赖关系分析](#依赖关系分析)
7. [性能与限制](#性能与限制)
8. [故障排查](#故障排查)
9. [结论](#结论)

## 简介
本文件为“控制 API”的完整接口文档，覆盖应用生命周期管理、设置配置、监控数据获取等运维相关能力。所有接口统一挂载在本地控制前缀下，并通过 CORS 限制仅允许桌面端或本地开发环境访问。文档包含：
- 接口清单与请求响应示例
- 权限验证与安全限制（CORS、本地来源校验）
- 错误处理与常见失败场景
- 与其他组件的集成方式（插件运行时、模型提供者、存储层）
- 数据同步机制（代理设置更新后网络客户端失效与重建）

## 项目结构
控制 API 由 Axum Router 组装，按功能模块拆分到多个子模块：
- 路由与中间件：[server/src/control/mod.rs](file://server/src/control/mod.rs)
- 服务状态与业务编排：[server/src/control/service.rs](file://server/src/control/service.rs)
- 设置管理：[server/src/control/settings.rs](file://server/src/control/settings.rs)
- LLM 调用审计：[server/src/control/calls.rs](file://server/src/control/calls.rs)
- 模型配置与连通性测试：[server/src/control/models.rs](file://server/src/control/models.rs)
- 插件生命周期与资源管理：[server/src/control/plugins.rs](file://server/src/control/plugins.rs)
- 本地应用控制（Harness）：[server/src/control/harness.rs](file://server/src/control/harness.rs)
- 概览统计：[server/src/control/overview.rs](file://server/src/control/overview.rs)

```mermaid
graph TB
A["前端/桌面应用"] --> B["控制 API 路由<br/>__byok-api__/api/*"]
B --> C["设置管理 handlers"]
B --> D["LLM 调用审计 handlers"]
B --> E["模型配置 handlers"]
B --> F["插件管理 handlers"]
B --> G["本地应用控制 handlers"]
B --> H["概览统计 handlers"]
C --> I["ControlService"]
D --> I
E --> I
F --> I
G --> I
H --> I
I --> J["Store 存储层"]
I --> K["Provider 模型提供者"]
I --> L["PluginRuntime 插件运行时"]
I --> M["CursorHarness 本地应用控制"]
I --> N["NetworkClients 网络客户端"]
```

**图表来源**
- [server/src/control/mod.rs:112-240](file://server/src/control/mod.rs#L112-L240)
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)

**章节来源**
- [server/src/control/mod.rs:1-286](file://server/src/control/mod.rs#L1-L286)

## 核心组件
- ControlService：控制 API 的业务中枢，聚合 Store、Provider、PluginRuntime、CursorHarness、NetworkClients 等依赖，提供统一的设置、模型、调用审计、插件、概览等方法。
- 路由层：将 HTTP 路径映射到具体 handler，统一通过 State(ControlService) 注入服务实例。
- 安全层：基于 local_origin 的 CORS 白名单，仅允许 Tauri 或 localhost/私有地址来源。

关键职责划分：
- 设置管理：observability、ports、external-api、storage/statistics、proxy、tab、desktop、commit
- 调用审计：llm-calls 列表与详情
- 模型配置：list/create/update/reorder/remove/test/discover/import-v0049
- 插件管理：list/remove/oauth/form/poll/import/export/refresh/action/sync/enabled/runtime
- 本地应用控制：harness/status、initialize-ca、set-enabled
- 概览统计：overview

**章节来源**
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)
- [server/src/control/mod.rs:112-240](file://server/src/control/mod.rs#L112-L240)

## 架构总览
控制 API 的请求流程如下：
- 浏览器/桌面端发起 HTTP 请求到 /__byok-api__/api/*
- 路由匹配对应 handler，从 State 中取出 ControlService
- handler 调用 ControlService 方法，内部可能访问 Store、Provider、PluginRuntime、CursorHarness、NetworkClients
- 返回 JSON 响应；异常统一包装为 Result 并交由上层错误处理

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Router as "Axum 路由"
participant Handler as "具体 Handler"
participant Service as "ControlService"
participant Store as "Store"
participant Provider as "Provider"
participant Plugin as "PluginRuntime"
participant Harness as "CursorHarness"
participant Net as "NetworkClients"
Client->>Router : "HTTP 请求 /__byok-api__/api/*"
Router->>Handler : "路由分发"
Handler->>Service : "调用业务方法"
Service->>Store : "读取/写入设置、调用记录、模型配置"
Service->>Provider : "流式调用/连通性测试"
Service->>Plugin : "插件生命周期/资源操作"
Service->>Harness : "本地应用状态/启用开关"
Service->>Net : "代理设置更新后刷新客户端"
Service-->>Handler : "业务结果"
Handler-->>Client : "JSON 响应"
```

**图表来源**
- [server/src/control/mod.rs:112-240](file://server/src/control/mod.rs#L112-L240)
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)

## 详细接口说明

### 通用约定
- 基础路径：`/__byok-api__/api/...`
- 内容类型：`application/json`
- 跨域策略：仅允许本地来源（Tauri、localhost、私有地址），详见安全限制章节
- 错误格式：统一使用 `Result` 包装，服务端返回非 2xx 时携带错误信息

#### 安全与权限
- CORS 白名单：仅允许来自 `tauri://localhost`、`http(s)://localhost`、私有/回环地址的来源
- 允许的 Header：`Content-Type`、`Accept-Language`、自定义 `disable-ad-ids`
- 允许的 Method：GET、POST、PUT、DELETE

**章节来源**
- [server/src/control/mod.rs:243-285](file://server/src/control/mod.rs#L243-L285)

### 设置管理
- GET `/__byok-api__/api/settings/observability`
  - 作用：获取可观测性设置（是否开启详细日志）
  - 响应：`ObservabilitySettings`
- PUT `/__byok-api__/api/settings/observability`
  - 作用：更新可观测性设置
  - 请求体：`ObservabilitySettings`
  - 响应：`ObservabilitySettings`

- GET `/__byok-api__/api/settings/ports`
  - 作用：获取端口设置
  - 响应：`PortSettings`
- PUT `/__byok-api__/api/settings/ports`
  - 作用：更新端口设置
  - 请求体：`PortSettings`
  - 响应：`PortSettings`

- GET `/__byok-api__/api/settings/external-api`
  - 作用：获取外部 API 设置
  - 响应：`ExternalApiSettings`
- PUT `/__byok-api__/api/settings/external-api`
  - 作用：更新外部 API 设置
  - 请求体：`ExternalApiSettings`
  - 响应：`ExternalApiSettings`

- GET `/__byok-api__/api/settings/storage/statistics`
  - 作用：获取统计数据存储摘要
  - 响应：`StatisticsStorage`
- DELETE `/__byok-api__/api/settings/storage/statistics`
  - 作用：清空统计数据存储
  - 可选参数：`scope`（details/all）
  - 响应：`StatisticsStorage`

- GET `/__byok-api__/api/settings/proxy`
  - 作用：获取代理设置
  - 响应：`ProxySettings`
- PUT `/__byok-api__/api/settings/proxy`
  - 作用：更新代理设置
  - 请求体：`ProxySettingsInput`
  - 行为：若模式为自定义，会拒绝自代理并刷新网络客户端
  - 响应：`ProxySettings`

- GET `/__byok-api__/api/settings/tab`
  - 作用：获取标签页设置
  - 响应：`TabSettings`
- PUT `/__byok-api__/api/settings/tab`
  - 作用：更新标签页设置
  - 请求体：`TabSettings`
  - 响应：`TabSettings`

- GET `/__byok-api__/api/settings/desktop`
  - 作用：获取桌面设置
  - 响应：`DesktopSettings`
- PUT `/__byok-api__/api/settings/desktop`
  - 作用：更新桌面设置
  - 请求体：`DesktopSettings`
  - 响应：`DesktopSettings`

- GET `/__byok-api__/api/settings/commit`
  - 作用：获取提交消息生成设置视图（含默认提示词与语言）
  - 响应：`CommitSettingsView`
- PUT `/__byok-api__/api/settings/commit`
  - 作用：更新提交消息生成设置
  - 请求体：`CommitSettings`
  - 响应：`CommitSettingsView`

**章节来源**
- [server/src/control/settings.rs:17-156](file://server/src/control/settings.rs#L17-L156)
- [server/src/control/mod.rs:196-226](file://server/src/control/mod.rs#L196-L226)

### 监控与审计
- GET `/__byok-api__/api/llm-calls?limit=100`
  - 作用：列出最近 LLM 调用摘要（含官方 trace 与 provider 调用）
  - 查询参数：`limit`（默认 100，上限 500）
  - 响应：`CallSummary[]`
- GET `/__byok-api__/api/llm-calls/{call_id}`
  - 作用：获取指定调用的详细信息（请求、响应块、trace）
  - 路径参数：`call_id`
  - 响应：`CallDetail`

- GET `/__byok-api__/api/overview?start_ms=&end_ms=&model_hashes=&bucket_ms=`
  - 作用：获取概览统计（支持时间范围、模型过滤、桶粒度）
  - 查询参数：`start_ms`、`end_ms`、`model_hashes`、`bucket_ms`
  - 响应：`Overview`

**章节来源**
- [server/src/control/calls.rs:18-34](file://server/src/control/calls.rs#L18-L34)
- [server/src/control/overview.rs:22-36](file://server/src/control/overview.rs#L22-L36)
- [server/src/control/mod.rs:142-143](file://server/src/control/mod.rs#L142-L143)
- [server/src/control/mod.rs:133-133](file://server/src/control/mod.rs#L133-L133)

### 模型配置与连通性测试
- GET `/__byok-api__/api/models`
  - 作用：列出已配置的模型
  - 响应：`ModelConfig[]`
- POST `/__byok-api__/api/models`
  - 作用：批量创建模型
  - 请求体：`SaveModels { models: ModelConfigInput[] }`
  - 响应：`ModelConfig[]`（状态码 201）
- PUT `/__byok-api__/api/models/order`
  - 作用：调整模型顺序
  - 请求体：`ModelOrder { model_hashes: string[] }`
  - 响应：`ModelConfig[]`
- PUT `/__byok-api__/api/models/{model_hash}`
  - 作用：更新模型配置
  - 路径参数：`model_hash`
  - 请求体：`ModelConfigInput`
  - 响应：`ModelConfig`
- DELETE `/__byok-api__/api/models/{model_hash}`
  - 作用：删除模型
  - 路径参数：`model_hash`
  - 响应：204 No Content
- POST `/__byok-api__/api/models/{model_hash}/test/{test_id}`
  - 作用：执行模型连通性测试（流式调用 + 超时控制）
  - 路径参数：`model_hash`、`test_id`
  - 响应：`ModelConnectivityResult`
- DELETE `/__byok-api__/api/models/{model_hash}/test/{test_id}`
  - 作用：取消正在进行的连通性测试
  - 路径参数：`model_hash`、`test_id`
  - 响应：204 No Content
- POST `/__byok-api__/api/models/discover`
  - 作用：根据 OpenAI/Anthropic 端点发现可用模型
  - 请求体：`ModelDiscoveryInput { type, base_url, api_key, custom_headers_enabled, custom_headers }`
  - 响应：`DiscoveredModels { models: string[] }`
- GET `/__byok-api__/api/models/import-v0049`
  - 作用：预览旧版 v0049 模型导入计划
  - 响应：`LegacyModelImportPreview`
- POST `/__byok-api__/api/models/import-v0049`
  - 作用：执行旧版 v0049 模型导入
  - 响应：`LegacyModelImportResult`

**章节来源**
- [server/src/control/models.rs:29-99](file://server/src/control/models.rs#L29-L99)
- [server/src/control/mod.rs:124-141](file://server/src/control/mod.rs#L124-L141)

### 插件管理
- GET `/__byok-api__/api/plugins`
  - 作用：列出已注册插件描述
  - 响应：`PluginDescriptor[]`
- DELETE `/__byok-api__/api/plugins/{plugin_id}`
  - 作用：移除插件配置
  - 路径参数：`plugin_id`
  - 响应：204 No Content
- POST `/__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/add/{method_id}/begin`
  - 作用：开始 OAuth 授权流程
  - 路径参数：`plugin_id`、`resource_type`、`method_id`
  - 响应：`OAuthBeginResponse`
- POST `/__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/form/{method_id}`
  - 作用：提交表单值以完成认证
  - 路径参数：同上
  - 请求体：`{ values: ... }`
  - 响应：`FormSubmitResponse`
- POST `/__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/import`
  - 作用：导入资源文件
  - 路径参数：`plugin_id`、`resource_type`
  - 请求体：`files`
  - 响应：`ImportResponse`
- GET `/__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/export`
  - 作用：导出资源文件（附件形式）
  - 路径参数：`plugin_id`、`resource_type`
  - 响应：JSON 附件
- POST `/__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/refresh`
  - 作用：刷新资源
  - 路径参数：`plugin_id`、`resource_type`、`resource_id`
  - 响应：204 No Content
- POST `/__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/actions/{action_id}`
  - 作用：执行资源动作
  - 路径参数：`plugin_id`、`resource_type`、`resource_id`、`action_id`
  - 请求体：`input`
  - 响应：`json`
- DELETE `/__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/{resource_id}`
  - 作用：删除资源
  - 路径参数：`plugin_id`、`resource_type`、`resource_id`
  - 响应：204 No Content
- POST `/__byok-api__/api/plugins/{plugin_id}/providers/{provider_id}/models/sync`
  - 作用：同步模型列表
  - 路径参数：`plugin_id`、`provider_id`
  - 响应：`{ models: count }`
- PUT `/__byok-api__/api/plugins/{plugin_id}/providers/{provider_id}/models/enabled`
  - 作用：启用/禁用模型
  - 路径参数：`plugin_id`、`provider_id`
  - 请求体：`{ modelId: string, enabled: boolean }`
  - 响应：204 No Content
- GET `/__byok-api__/api/plugins/runtime`
  - 作用：查询插件运行时状态
  - 响应：`PluginRuntimeStatus`
- POST `/__byok-api__/api/plugins/runtime`
  - 作用：初始化插件运行时
  - 响应：`PluginRuntimeStatus`
- DELETE `/__byok-api__/api/plugins/runtime`
  - 作用：取消插件运行时初始化
  - 响应：`PluginRuntimeStatus`
- POST `/__byok-api__/api/plugins/oauth/{session_id}/poll`
  - 作用：轮询 OAuth 会话状态
  - 路径参数：`session_id`
  - 响应：`OAuthPollResponse`

**章节来源**
- [server/src/control/plugins.rs:18-174](file://server/src/control/plugins.rs#L18-L174)
- [server/src/control/mod.rs:144-194](file://server/src/control/mod.rs#L144-L194)

### 本地应用控制（Harness）
- GET `/__byok-api__/api/harness/cursor/status`
  - 作用：查询 Cursor Harness 状态
  - 响应：`CursorHarnessStatus`
- POST `/__byok-api__/api/harness/cursor/ca/initialize`
  - 作用：初始化 CA（证书颁发机构）
  - 响应：`CursorHarnessStatus`
- PUT `/__byok-api__/api/harness/cursor/enabled`
  - 作用：启用/禁用 Cursor Harness
  - 请求体：`SetEnabled { enabled: boolean }`
  - 响应：`CursorHarnessStatus`

**章节来源**
- [server/src/control/harness.rs:11-28](file://server/src/control/harness.rs#L11-L28)
- [server/src/control/mod.rs:228-238](file://server/src/control/mod.rs#L228-L238)

### 请求与响应示例（示意）
以下为典型接口的请求/响应结构示意（字段名与类型来源于代码定义）：

- 获取可观测性设置
  - 请求：`GET /__byok-api__/api/settings/observability`
  - 响应：`{ detailed: boolean }`
- 更新代理设置
  - 请求：`PUT /__byok-api__/api/settings/proxy`
  - 请求体：`{ mode, address, has_password, ... }`
  - 响应：`ProxySettings`
- 列出 LLM 调用
  - 请求：`GET /__byok-api__/api/llm-calls?limit=100`
  - 响应：`[{ call_kind, route, ... }]`
- 模型连通性测试
  - 请求：`POST /__byok-api__/api/models/{model_hash}/test/{test_id}`
  - 响应：`{ duration_ms, first_valid_response_ms, output_tokens, tokens_per_second, tokens_estimated, output }`

**章节来源**
- [server/src/control/settings.rs:17-26](file://server/src/control/settings.rs#L17-L26)
- [server/src/control/settings.rs:74-83](file://server/src/control/settings.rs#L74-L83)
- [server/src/control/calls.rs:18-34](file://server/src/control/calls.rs#L18-L34)
- [server/src/control/models.rs:66-79](file://server/src/control/models.rs#L66-L79)

## 依赖关系分析
- ControlService 依赖：
  - Store：持久化设置、模型配置、调用记录、概览统计
  - Provider：模型流式调用与连通性测试
  - PluginRuntime：插件生命周期与资源管理
  - CursorHarness：本地应用状态与控制
  - NetworkClients：代理设置更新后刷新连接

```mermaid
classDiagram
class ControlService {
+store
+provider
+plugin_runtime
+plugins
+clients
+app_version
+calendar
+model_tests
+methods(...)
}
class Store
class Provider
class PluginRuntime
class CursorHarness
class NetworkClients
ControlService --> Store : "读写设置/模型/调用/概览"
ControlService --> Provider : "流式调用/测试"
ControlService --> PluginRuntime : "插件生命周期"
ControlService --> CursorHarness : "本地应用控制"
ControlService --> NetworkClients : "代理更新后刷新"
```

**图表来源**
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)

**章节来源**
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)

## 性能与限制
- 调用审计列表限制：`limit` 默认 100，最大 500，避免大数据量拉取
- 模型连通性测试超时：固定 45 秒，防止长时间阻塞
- 代理设置更新：若模式为自定义，会进行自代理检查并刷新网络客户端，确保后续请求走新代理
- CORS 严格限制：仅允许本地来源，减少跨站风险

**章节来源**
- [server/src/control/calls.rs:18-34](file://server/src/control/calls.rs#L18-L34)
- [server/src/control/service.rs:434-561](file://server/src/control/service.rs#L434-L561)
- [server/src/control/service.rs:745-756](file://server/src/control/service.rs#L745-L756)
- [server/src/control/mod.rs:243-285](file://server/src/control/mod.rs#L243-L285)

## 故障排查
- 403/跨域错误：检查请求来源是否为 `tauri://localhost`、`http(s)://localhost` 或私有地址；确认 Header 包含允许的 `Content-Type`、`Accept-Language`、`disable-ad-ids`
- 代理设置无效：确认未指向自身代理端口；更新后网络客户端会被刷新
- 模型连通性测试失败：检查超时（45s）、首包有效响应、Provider 流结束标志；查看输出与 token 估算
- 调用审计缺失：确认 `limit` 范围；官方 trace 与 provider 调用合并排序后截断至 limit

**章节来源**
- [server/src/control/mod.rs:243-285](file://server/src/control/mod.rs#L243-L285)
- [server/src/control/service.rs:745-756](file://server/src/control/service.rs#L745-L756)
- [server/src/control/service.rs:434-561](file://server/src/control/service.rs#L434-L561)
- [server/src/control/calls.rs:18-34](file://server/src/control/calls.rs#L18-L34)

## 结论
控制 API 提供了完整的本地运维能力，涵盖设置管理、监控审计、模型配置与插件生命周期。通过严格的 CORS 白名单与本地来源校验保障安全性；通过 Store、Provider、PluginRuntime、CursorHarness、NetworkClients 的解耦设计实现高内聚低耦合。建议在集成时遵循限流与超时策略，并在代理更新后确保网络客户端刷新，以获得稳定可靠的运行体验。