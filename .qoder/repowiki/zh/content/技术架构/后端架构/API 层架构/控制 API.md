# 控制 API

<cite>
**本文引用的文件**
- [server/src/control/mod.rs](file://server/src/control/mod.rs)
- [server/src/control/service.rs](file://server/src/control/service.rs)
- [server/src/control/settings.rs](file://server/src/control/settings.rs)
- [server/src/control/overview.rs](file://server/src/control/overview.rs)
- [server/src/control/calls.rs](file://server/src/control/calls.rs)
- [server/src/control/plugins.rs](file://server/src/control/plugins.rs)
- [server/src/control/harness.rs](file://server/src/control/harness.rs)
- [server/src/store/overview.rs](file://server/src/store/overview.rs)
- [server/src/store/settings.rs](file://server/src/store/settings.rs)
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
10. [附录：接口清单与使用示例](#附录接口清单与使用示例)

## 简介
本文档面向“控制 API”的开发者与维护者，系统说明本地控制服务的架构设计、设置管理接口、概览统计聚合逻辑与安全机制，并提供集成与排障建议。控制 API 通过统一的 Axum Router 暴露一组 REST 接口，用于模型管理、插件生命周期、调用记录查看、概览统计、设置持久化与热更新等能力。

## 项目结构
控制 API 位于 server/src/control 目录，采用按功能模块划分的组织方式：
- mod.rs：路由装配、CORS 策略、前端静态资源或代理
- service.rs：ControlService 核心服务，封装存储、插件运行时、网络客户端、定价日历等
- settings.rs：设置管理 HTTP 处理器
- overview.rs：概览统计 HTTP 处理器
- calls.rs：LLM 调用记录查询处理器
- plugins.rs：插件发现、OAuth、资源导入导出、模型同步等处理器
- harness.rs：Cursor Harness 状态与控制（如 CA 初始化、启用/禁用）

```mermaid
graph TB
subgraph "控制API"
R["Router<br/>路由装配"] --> S["ControlService<br/>核心服务"]
R --> H1["settings.rs<br/>设置处理器"]
R --> H2["overview.rs<br/>概览处理器"]
R --> H3["calls.rs<br/>调用记录处理器"]
R --> H4["plugins.rs<br/>插件处理器"]
R --> H5["harness.rs<br/>Harness 处理器"]
end
subgraph "存储层"
ST["Store<br/>SQLite 存储"]
end
subgraph "外部依赖"
P["Provider<br/>模型提供方"]
PR["PluginRuntime<br/>插件运行时"]
PC["NetworkClients<br/>网络客户端"]
CAL["PeakCalendar<br/>峰谷日历"]
end
S --> ST
S --> P
S --> PR
S --> PC
S --> CAL
```

图表来源
- [server/src/control/mod.rs:29-241](file://server/src/control/mod.rs#L29-L241)
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)

章节来源
- [server/src/control/mod.rs:1-286](file://server/src/control/mod.rs#L1-L286)

## 核心组件
- ControlService：集中持有 Store、Provider、PluginRuntime、NetworkClients、定价日历和测试任务取消令牌，对外提供模型、调用、概览、设置、插件、Harness 等能力。
- Store：负责 SQLite 数据访问，包括设置持久化、概览聚合、调用记录、模型配置等。
- 各模块处理器：将 HTTP 请求参数解析后委托给 ControlService，再返回 JSON 响应。

章节来源
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)
- [server/src/store/overview.rs:27-155](file://server/src/store/overview.rs#L27-L155)
- [server/src/store/settings.rs:201-484](file://server/src/store/settings.rs#L201-L484)

## 架构总览
控制 API 的请求路径统一以 /__byok-api__/api 为前缀，由 Router 分发到对应处理器；所有处理器均通过 State(ControlService) 获取共享服务实例。CORS 仅允许本地开发来源（localhost、tauri.localhost、回环地址等），并限制常用方法与必要头部。

```mermaid
sequenceDiagram
participant C as "客户端"
participant A as "Axum Router"
participant H as "处理器(如 settings)"
participant SVC as "ControlService"
participant DB as "Store(SQLite)"
participant EXT as "外部依赖(Provider/Plugin/Network)"
C->>A : "GET /__byok-api__/api/settings/observability"
A->>H : "路由分发"
H->>SVC : "observability()"
SVC->>DB : "读取设置"
DB-->>SVC : "设置值"
SVC-->>H : "ObservabilitySettings"
H-->>C : "JSON 响应"
```

图表来源
- [server/src/control/mod.rs:112-241](file://server/src/control/mod.rs#L112-L241)
- [server/src/control/settings.rs:17-26](file://server/src/control/settings.rs#L17-L26)
- [server/src/control/service.rs:695-707](file://server/src/control/service.rs#L695-L707)

## 详细组件分析

### 服务发现、健康检查与状态监控
- 服务发现：模型发现接口支持 OpenAI 与 Anthropic 两种协议，自动推导 models 端点，支持自定义头与分页拉取。
- 健康检查：可通过 Harness 状态接口查看 Cursor Harness 运行状态，支持初始化 CA 与启用/禁用。
- 状态监控：概览统计接口汇总 LLM 调用指标、Token 用量序列与费用估算；调用记录接口支持列表与详情。

```mermaid
flowchart TD
Start(["进入 discover_models"]) --> Parse["规范化 base_url"]
Parse --> Choose{"协议类型?"}
Choose --> |OpenAI| OA["openai_models()"]
Choose --> |Anthropic| AN["anthropic_models()"]
OA --> TryURLs["尝试多个 models URL"]
AN --> TryURLs
TryURLs --> Resp{"响应成功?"}
Resp --> |是| Dedup["去重排序"]
Resp --> |否| Next["记录错误并尝试下一个 URL"]
Next --> TryURLs
Dedup --> End(["返回模型列表"])
```

图表来源
- [server/src/control/service.rs:563-581](file://server/src/control/service.rs#L563-L581)
- [server/src/control/service.rs:880-903](file://server/src/control/service.rs#L880-L903)
- [server/src/control/service.rs:979-1016](file://server/src/control/service.rs#L979-L1016)
- [server/src/control/service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)

章节来源
- [server/src/control/service.rs:563-581](file://server/src/control/service.rs#L563-L581)
- [server/src/control/service.rs:880-903](file://server/src/control/service.rs#L880-L903)
- [server/src/control/service.rs:979-1016](file://server/src/control/service.rs#L979-L1016)
- [server/src/control/service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [server/src/control/harness.rs:11-28](file://server/src/control/harness.rs#L11-L28)

### 设置管理接口：验证、持久化与热重载
- 观察性设置：读写 detailed 日志开关。
- 端口设置：读写 proxy_port 与 service_port。
- 外部 API 设置：开启时需校验 api_key 非空，写入时 trim 并持久化。
- 代理设置：支持默认/自定义模式，自定义模式需校验 URL 方案与合法性，保存后刷新网络客户端。
- TAB 设置：支持公共/直连/自定义模式，自定义需校验 http(s) 且无 query/fragment。
- 桌面设置：静默启动、Dock 图标显示。
- 提交信息设置：model_id 为空表示直连，prompt 为空则使用内置默认提示词，locale 来自界面语言。

```mermaid
classDiagram
class Store {
+external_api_settings()
+set_external_api_settings(settings)
+proxy_settings()
+set_proxy_settings(input)
+tab_settings()
+set_tab_settings(settings)
+port_settings()
+set_port_settings(settings)
+desktop_settings()
+set_desktop_settings(settings)
+commit_settings()
+set_commit_settings(settings)
}
class SettingsHandlers {
+get()
+update()
+get_ports()
+update_ports()
+get_external_api()
+update_external_api()
+get_proxy()
+update_proxy()
+get_tab()
+update_tab()
+get_desktop()
+update_desktop()
+get_commit()
+update_commit()
}
SettingsHandlers --> Store : "读取/写入设置"
```

图表来源
- [server/src/store/settings.rs:201-484](file://server/src/store/settings.rs#L201-L484)
- [server/src/control/settings.rs:17-148](file://server/src/control/settings.rs#L17-L148)

章节来源
- [server/src/control/settings.rs:17-148](file://server/src/control/settings.rs#L17-L148)
- [server/src/store/settings.rs:201-484](file://server/src/store/settings.rs#L201-L484)

### 概览统计 API：指标收集、缓存策略与实时计算
- 指标聚合：统计 LLM 调用次数、成功/失败数、Token 用量（输入、缓存读/写、输出）。
- 时间分桶：根据起止时间与可选 bucket_ms 决定粒度（分钟/小时/天），限制最大桶数，缺失桶补零。
- 费用估算：按模型与北京时间“日期+整点”聚合用量，结合定价与峰谷日历计算人民币费用，未定价 Token 单独统计。
- 缓存策略：概览计算直接基于数据库聚合，未引入应用级缓存；通过 SQL 聚合与分桶减少内存压力。
- 实时计算：概览接口每次请求实时从数据库聚合最新数据，适合仪表盘展示。

```mermaid
flowchart TD
Q(["请求概览 GET /__byok-api__/api/overview"]) --> P["解析查询参数<br/>start_ms/end_ms/model_hashes/bucket_ms"]
P --> M["SQL 聚合指标<br/>llm_calls/successful/failed/token_usage"]
M --> B["计算分桶粒度与范围<br/>minute/hour/day"]
B --> S["SQL 聚合 Token 用量序列<br/>按 bucket_start_ms 分组"]
S --> C["费用估算<br/>按模型×北京日期×小时 × 定价 × 峰谷"]
C --> R(["返回 Overview"])
```

图表来源
- [server/src/control/overview.rs:22-36](file://server/src/control/overview.rs#L22-L36)
- [server/src/store/overview.rs:27-155](file://server/src/store/overview.rs#L27-L155)
- [server/src/store/overview.rs:158-258](file://server/src/store/overview.rs#L158-L258)
- [server/src/store/overview.rs:285-339](file://server/src/store/overview.rs#L285-L339)

章节来源
- [server/src/control/overview.rs:1-37](file://server/src/control/overview.rs#L1-L37)
- [server/src/store/overview.rs:27-155](file://server/src/store/overview.rs#L27-L155)
- [server/src/store/overview.rs:158-258](file://server/src/store/overview.rs#L158-L258)
- [server/src/store/overview.rs:285-339](file://server/src/store/overview.rs#L285-L339)

### 调用记录接口：列表与详情
- 列表：支持 limit 参数（默认 100，上限 500），合并 provider_llm 与 official_cursor_traces 两类调用，按创建时间倒序。
- 详情：优先按 call_id 查找 provider_llm 调用，附带请求体与响应片段；否则按 cursor trace 查找官方调用，附带 trace 摘要与产物。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Calls as "calls.rs"
participant Service as "ControlService"
participant Store as "Store"
Client->>Calls : "GET /__byok-api__/api/llm-calls?limit=100"
Calls->>Service : "calls(limit)"
Service->>Store : "llm_calls(limit)"
Store-->>Service : "provider_llm 列表"
Service->>Store : "official_cursor_traces(limit)"
Store-->>Service : "cursor traces 列表"
Service-->>Calls : "合并后的 CallSummary 列表"
Calls-->>Client : "JSON 数组"
```

图表来源
- [server/src/control/calls.rs:18-30](file://server/src/control/calls.rs#L18-L30)
- [server/src/control/service.rs:617-642](file://server/src/control/service.rs#L617-L642)

章节来源
- [server/src/control/calls.rs:1-34](file://server/src/control/calls.rs#L1-L34)
- [server/src/control/service.rs:617-642](file://server/src/control/service.rs#L617-L642)

### 插件管理接口：生命周期、OAuth、资源与模型同步
- 插件列表与删除：列出已注册插件描述，删除指定插件配置。
- OAuth 流程：开始授权、表单提交、轮询结果。
- 资源导入导出：以附件形式导出 JSON，支持导入。
- 资源刷新与动作：刷新指定资源，执行资源动作。
- 模型同步与启用：同步提供商模型，设置模型启用状态。

章节来源
- [server/src/control/plugins.rs:18-124](file://server/src/control/plugins.rs#L18-L124)
- [server/src/control/service.rs:178-286](file://server/src/control/service.rs#L178-L286)

### 安全机制：权限、审计与限流
- CORS 白名单：仅允许本地开发来源（localhost、tauri.localhost、回环/私有/链路本地地址），限制方法与头部。
- 管理员权限验证：当前控制 API 未实现显式管理员鉴权；如需生产环境保护，应在网关或反向代理层增加认证与授权。
- 操作审计：概览与调用记录可用于审计；设置变更通过 Store 持久化，可结合外部日志系统进行审计。
- 限流保护：当前未内置限流；建议在入口层（如 Nginx/Traefik/网关）对敏感接口进行速率限制。

章节来源
- [server/src/control/mod.rs:243-285](file://server/src/control/mod.rs#L243-L285)

## 依赖关系分析
- Router 依赖 ControlService 作为共享状态。
- ControlService 依赖 Store、Provider、PluginRuntime、NetworkClients、PeakCalendar。
- Store 依赖 SQLite 连接池与 sqlx 查询。
- 概览统计依赖定价与峰谷日历进行费用估算。

```mermaid
graph LR
Router["Router"] --> ControlService["ControlService"]
ControlService --> Store["Store"]
ControlService --> Provider["Provider"]
ControlService --> PluginRuntime["PluginRuntime"]
ControlService --> NetworkClients["NetworkClients"]
ControlService --> PeakCalendar["PeakCalendar"]
Store --> SQLite["SQLite"]
```

图表来源
- [server/src/control/mod.rs:112-241](file://server/src/control/mod.rs#L112-L241)
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)

章节来源
- [server/src/control/mod.rs:112-241](file://server/src/control/mod.rs#L112-L241)
- [server/src/control/service.rs:37-48](file://server/src/control/service.rs#L37-L48)

## 性能考量
- 概览统计：使用 SQL 聚合与分桶，避免在应用层做大规模计算；默认限制最大桶数，防止响应过大。
- 调用记录：列表合并两类数据并截断至 limit，避免全量扫描；详情按需加载请求体与响应片段。
- 模型发现：多 URL 重试与去重，减少无效请求；Anthropic 分页拉取，避免一次性返回过多数据。
- 设置持久化：写入时使用锁保证一致性，避免并发写冲突。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 模型发现失败：检查 base_url 是否包含主机名、是否带版本段；确认自定义头合法；查看错误消息中的 status 与 body。
- 代理设置无效：确保自定义代理地址使用 http/https/socks5/socks5h；密码为空时保留旧密码；保存后刷新网络客户端。
- 概览统计异常：确认时间范围与 bucket_ms 合理；检查 llm_calls 表是否存在数据；核对模型定价与峰谷日历。
- 调用记录缺失：确认 call_id 是否为 provider_llm 或 cursor trace；必要时使用 cursor: 前缀查询官方 trace。

章节来源
- [server/src/control/service.rs:905-942](file://server/src/control/service.rs#L905-L942)
- [server/src/control/service.rs:1001-1016](file://server/src/control/service.rs#L1001-L1016)
- [server/src/store/settings.rs:308-345](file://server/src/store/settings.rs#L308-L345)
- [server/src/store/overview.rs:27-155](file://server/src/store/overview.rs#L27-L155)

## 结论
控制 API 以 ControlService 为核心，围绕 Store 提供的持久化与聚合能力，为模型管理、插件生命周期、调用记录与概览统计提供了完整的本地管理能力。当前安全机制以 CORS 为主，生产环境建议叠加网关层鉴权与限流。概览统计采用实时 SQL 聚合，适合仪表盘展示；模型发现支持多协议与自定义头，具备良好扩展性。

[本节为总结，不直接分析具体文件]

## 附录：接口清单与使用示例

### 路由总览
- 广告与图片：/__byok-api__/api/promotions、/promotions/images/{file_name}、/promotions/{ad_id}/dismissals
- 模型：/models、/models/discover、/models/import-v0049、/models/order、/models/{model_hash}、/models/{model_hash}/test/{test_id}
- 概览：/overview
- 调用记录：/llm-calls、/llm-calls/{call_id}
- 插件：/plugins、/plugins/runtime、/plugins/oauth/{session_id}/poll、/plugins/{plugin_id}、/plugins/{plugin_id}/resources/*、/plugins/{plugin_id}/providers/{provider_id}/models/*
- 设置：/settings/observability、/settings/ports、/settings/external-api、/settings/storage/statistics、/settings/proxy、/settings/tab、/settings/desktop、/settings/commit
- Harness：/harness/cursor/status、/harness/cursor/ca/initialize、/harness/cursor/enabled

章节来源
- [server/src/control/mod.rs:112-241](file://server/src/control/mod.rs#L112-L241)

### 设置管理示例
- 获取观察性设置：GET /__byok-api__/api/settings/observability
- 更新观察性设置：PUT /__byok-api__/api/settings/observability，body 为 ObservabilitySettings
- 获取端口设置：GET /__byok-api__/api/settings/ports
- 更新端口设置：PUT /__byok-api__/api/settings/ports，body 为 PortSettings
- 获取外部 API 设置：GET /__byok-api__/api/settings/external-api
- 更新外部 API 设置：PUT /__byok-api__/api/settings/external-api，body 为 ExternalApiSettings（enabled=true 时必须提供 api_key）
- 获取存储统计：GET /__byok-api__/api/settings/storage/statistics
- 清理存储统计：DELETE /__byok-api__/api/settings/storage/statistics，可选 body 指定 scope（details/all）
- 获取代理设置：GET /__byok-api__/api/settings/proxy
- 更新代理设置：PUT /__byok-api__/api/settings/proxy，body 为 ProxySettingsInput（自定义模式需校验 URL 方案）
- 获取 TAB 设置：GET /__byok-api__/api/settings/tab
- 更新 TAB 设置：PUT /__byok-api__/api/settings/tab，body 为 TabSettings（自定义模式需校验 http(s) 且无 query/fragment）
- 获取桌面设置：GET /__byok-api__/api/settings/desktop
- 更新桌面设置：PUT /__byok-api__/api/settings/desktop，body 为 DesktopSettings
- 获取提交设置：GET /__byok-api__/api/settings/commit
- 更新提交设置：PUT /__byok-api__/api/settings/commit，body 为 CommitSettings（model_id 为空表示直连）

章节来源
- [server/src/control/settings.rs:17-148](file://server/src/control/settings.rs#L17-L148)
- [server/src/store/settings.rs:201-484](file://server/src/store/settings.rs#L201-L484)

### 概览统计示例
- 获取概览：GET /__byok-api__/api/overview?start_ms=&end_ms=&model_hashes=&bucket_ms=
- 参数说明：
  - start_ms/end_ms：时间范围（毫秒）
  - model_hashes：模型哈希过滤（逗号分隔字符串）
  - bucket_ms：自定义桶大小（最小 60000ms）
- 返回字段：metrics、token_usage_granularity、token_usage_series、cost

章节来源
- [server/src/control/overview.rs:22-36](file://server/src/control/overview.rs#L22-L36)
- [server/src/store/overview.rs:27-155](file://server/src/store/overview.rs#L27-L155)

### 调用记录示例
- 列表：GET /__byok-api__/api/llm-calls?limit=100
- 详情：GET /__byok-api__/api/llm-calls/{call_id}

章节来源
- [server/src/control/calls.rs:18-30](file://server/src/control/calls.rs#L18-L30)
- [server/src/control/service.rs:617-672](file://server/src/control/service.rs#L617-L672)

### 插件管理示例
- 列表：GET /__byok-api__/api/plugins
- 删除：DELETE /__byok-api__/api/plugins/{plugin_id}
- OAuth 开始：POST /__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/add/{method_id}/begin
- 表单提交：POST /__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/form/{method_id}
- OAuth 轮询：POST /__byok-api__/api/plugins/oauth/{session_id}/poll
- 导入资源：POST /__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/import
- 导出资源：GET /__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/export
- 刷新资源：POST /__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/refresh
- 资源动作：POST /__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/actions/{action_id}
- 删除资源：DELETE /__byok-api__/api/plugins/{plugin_id}/resources/{resource_type}/{resource_id}
- 同步模型：POST /__byok-api__/api/plugins/{plugin_id}/providers/{provider_id}/models/sync
- 设置模型启用：PUT /__byok-api__/api/plugins/{plugin_id}/providers/{provider_id}/models/enabled

章节来源
- [server/src/control/plugins.rs:18-124](file://server/src/control/plugins.rs#L18-L124)
- [server/src/control/service.rs:178-286](file://server/src/control/service.rs#L178-L286)

### Harness 控制示例
- 状态：GET /__byok-api__/api/harness/cursor/status
- 初始化 CA：POST /__byok-api__/api/harness/cursor/ca/initialize
- 启用/禁用：PUT /__byok-api__/api/harness/cursor/enabled，body 为 SetEnabled

章节来源
- [server/src/control/harness.rs:11-28](file://server/src/control/harness.rs#L11-L28)