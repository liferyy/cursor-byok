# API 层架构

<cite>
**本文档引用的文件**
- [server/src/api/mod.rs](file://server/src/api/mod.rs)
- [server/src/api/router.rs](file://server/src/api/router.rs)
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/api/byok/direct.rs](file://server/src/api/byok/direct.rs)
- [server/src/api/cursor/handlers.rs](file://server/src/api/cursor/handlers.rs)
- [server/src/api/cursor/proxy.rs](file://server/src/api/cursor/proxy.rs)
- [server/src/api/cursor/bidi.rs](file://server/src/api/cursor/bidi.rs)
- [server/src/api/cursor/run_sse.rs](file://server/src/api/cursor/run_sse.rs)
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

## 简介
本文件面向 cursor-byok 项目的 API 层，重点阐述基于 Axum 的 Web 框架使用、路由设计、中间件管道与请求处理流程；解释 Cursor 代理 API 的实现原理（协议适配、请求转发与响应处理）；说明 BYOK API 的设计模式（模型管理接口、数据验证与错误处理）。文档包含 API 架构图、请求处理流程图和错误传播机制，并讨论安全性、认证授权与速率限制策略。

## 项目结构
API 层位于 server/src/api 下，分为两大子模块：
- byok：对外暴露 OpenAI/Anthropic 兼容接口，负责鉴权、协议解析、模型列表、流式与非流式输出转换。
- cursor：面向 Cursor 客户端的内部 HTTP/Connect 端点，负责 SSE 流、Bidi 双向追加、上游代理与本地推理调度。

顶层 router 将 Cursor 路由挂载到服务上，BYOK 路由通过独立入口注册。

```mermaid
graph TB
A["Axum Router<br/>顶层路由"] --> B["Cursor API 路由<br/>handlers.rs"]
A --> C["BYOK API 路由<br/>byok/mod.rs"]
B --> D["Cursor 上游代理<br/>proxy.rs"]
B --> E["Bidi 解码与路由<br/>bidi.rs"]
B --> F["RunSSE 流式封装<br/>run_sse.rs"]
C --> G["协议解析<br/>protocol.rs"]
C --> H["模型列表<br/>models.rs"]
C --> I["输出转换<br/>output.rs"]
C --> J["原生直转<br/>direct.rs"]
```

**图表来源**
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)

**章节来源**
- [server/src/api/mod.rs:1-8](file://server/src/api/mod.rs#L1-L8)
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)

## 核心组件
- BYOK 路由与状态
  - 提供 /byok/v1/models、/byok/v1/chat/completions、/byok/v1/responses、/byok/v1/messages 等端点。
  - ApiState 持有 Store、PluginRegistry、Provider、可选 NativeForwarder。
- 认证与鉴权
  - authorized 校验外部 API 开关与 API Key（支持 Authorization Bearer 或 x-api-key），使用常量时间比较防止时序攻击。
- 协议适配
  - protocol.rs 将 OpenAI Chat、OpenAI Responses、Anthropic Messages 三种协议统一解析为内部 ModelRequest。
- 模型管理
  - models.rs 聚合数据库配置模型与插件模型，生成公开 ID 与显示名。
- 输出转换
  - output.rs 将 ProviderStream 事件转换为各协议的 JSON/SSE 格式，支持工具调用与用量统计。
- 原生直转
  - direct.rs 对匹配的原生上游进行透传，保留上游协议格式，记录调用与用量。
- Cursor 代理
  - handlers.rs 定义大量 Cursor 内部端点，结合 proxy.rs 将未命中本地逻辑的请求转发至官方上游。
  - bidi.rs 解析 BidiAppend 消息，按 request_id 路由到本地或上游。
  - run_sse.rs 将本地 Transport 输出包装为 SSE，或透传上游响应。

**章节来源**
- [server/src/api/byok/mod.rs:26-51](file://server/src/api/byok/mod.rs#L26-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:26-250](file://server/src/api/byok/direct.rs#L26-L250)
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/cursor/proxy.rs:15-135](file://server/src/api/cursor/proxy.rs#L15-L135)
- [server/src/api/cursor/bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [server/src/api/cursor/run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)

## 架构总览
下图展示从客户端到 BYOK/Cursor 后端的核心交互路径，包括认证、协议解析、模型选择、上游转发与输出转换。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Router as "Axum Router"
participant Byok as "BYOK 路由"
participant Auth as "authorized 鉴权"
participant Models as "模型列表"
participant Proto as "协议解析"
participant Prov as "Provider 流"
participant Out as "输出转换"
participant Direct as "原生直转"
participant Upstream as "上游服务"
Client->>Router : POST /byok/v1/chat/completions
Router->>Byok : 分发到 chat()
Byok->>Auth : 校验 API Key 与开关
Auth-->>Byok : 通过/拒绝
Byok->>Models : list_models()
Models-->>Byok : 模型清单
Byok->>Proto : parse(protocol, body)
Proto-->>Byok : ParsedRequest
alt 原生直转可用且类型匹配
Byok->>Direct : forward(protocol, headers, body, model)
Direct->>Upstream : HTTP 请求(携带上游鉴权头)
Upstream-->>Direct : 响应/流
Direct-->>Client : 透传响应
else 标准 Provider 流
Byok->>Prov : stream(invocation, cancel)
Prov-->>Out : ModelEvent 流
Out-->>Client : JSON/SSE 输出
end
```

**图表来源**
- [server/src/api/byok/mod.rs:114-201](file://server/src/api/byok/mod.rs#L114-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-250](file://server/src/api/byok/direct.rs#L49-L250)

## 详细组件分析

### BYOK API 设计与实现
- 路由与状态
  - 路由集中注册于 byok/mod.rs，ApiState 注入 Store、Plugins、Provider、NativeForwarder。
- 认证与鉴权
  - authorized 检查 external API 开关，读取 Authorization/Bearer 或 x-api-key，使用常量时间比较避免侧信道。
- 协议解析
  - Protocol::Chat/Responses/Messages 分别映射到 ProviderType，解析 messages/input/tools 等字段，构建内部 PromptSpec/History/ModelSpec。
- 模型管理
  - models.rs 合并数据库模型与插件模型，去重后返回公开 ID 与显示名。
- 输出转换
  - output.rs 将 ModelEvent 序列化为 Chat/Responses/Messages 的 JSON 或 SSE 事件，维护工具调用与用量统计。
- 原生直转
  - direct.rs 在满足条件时直接转发到上游，保持上游协议格式，记录请求/响应与用量。

```mermaid
flowchart TD
Start(["进入 generate"]) --> CheckAuth["authorized 鉴权"]
CheckAuth --> |失败| ErrAuth["返回 401/403"]
CheckAuth --> |成功| GetModels["list_models()"]
GetModels --> FindModel{"找到模型?"}
FindModel --> |否| ErrNotFound["返回 404"]
FindModel --> |是| TryNative{"原生直转可用?"}
TryNative --> |是| NativeForward["forward(protocol, headers, body, model)"]
NativeForward --> ReturnNative["返回上游响应"]
TryNative --> |否| Parse["protocol.parse()"]
Parse --> BuildInvocation["构造 ModelInvocation"]
BuildInvocation --> Stream["provider.stream()"]
Stream --> IsStream{"是否流式?"}
IsStream --> |是| OutputSSE["output.streamed()"]
IsStream --> |否| OutputComplete["output.complete()"]
OutputSSE --> End(["结束"])
OutputComplete --> End
ErrAuth --> End
ErrNotFound --> End
ReturnNative --> End
```

**图表来源**
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-250](file://server/src/api/byok/direct.rs#L49-L250)

**章节来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-250](file://server/src/api/byok/direct.rs#L49-L250)

### Cursor 代理 API 与请求处理
- 路由与中间件
  - handlers.rs 注册大量 Cursor 内部端点，启用 RequestDecompressionLayer、DefaultBodyLimit::disable，设置 fallback 与 method_not_allowed_fallback 指向 proxy::forward。
- 上游代理
  - proxy.rs 负责去除跳站头、拼接上游 URL、转发请求与响应，支持缓冲与流式两种模式。
- Bidi 双向追加
  - bidi.rs 解析 BidiAppend 消息，提取 request_id、seqno、message，按模型 ID 与上下文决定本地或上游路由。
- RunSSE 流式
  - run_sse.rs 将本地 Transport 输出包装为 SSE，或透传上游响应，附带追踪与清理逻辑。

```mermaid
sequenceDiagram
participant Client as "Cursor 客户端"
participant Handlers as "handlers.rs"
participant Proxy as "proxy.rs"
participant Bidi as "bidi.rs"
participant RunSSE as "run_sse.rs"
participant Upstream as "Cursor 上游"
Client->>Handlers : POST /aiserver.v1.BidiService/BidiAppend
Handlers->>Bidi : decode(request)
Bidi-->>Handlers : DecodedAppend
alt 本地推理
Handlers->>RunSSE : append -> local
RunSSE-->>Client : text/event-stream
else 上游代理
Handlers->>Proxy : forward(request)
Proxy->>Upstream : HTTP 请求
Upstream-->>Proxy : 响应/流
Proxy-->>Client : 透传响应
end
```

**图表来源**
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [server/src/api/cursor/proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)
- [server/src/api/cursor/bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [server/src/api/cursor/run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)

**章节来源**
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/cursor/proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)
- [server/src/api/cursor/bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [server/src/api/cursor/run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)

### 错误传播机制
- BYOK 层
  - api_error 统一构造错误响应，区分客户端错误与服务端错误类型。
  - generate 中针对模型缺失、协议解析失败、上游错误进行分类返回。
- Cursor 层
  - handlers.rs 在 Bidi 与 RunSSE 中记录 trace 元数据，标记 accepted/route_outcome/error。
  - proxy.rs 在转发失败时记录日志并返回错误。

```mermaid
flowchart TD
Req(["请求进入"]) --> Validate["参数与鉴权校验"]
Validate --> |失败| Err4xx["返回 4xx 错误"]
Validate --> |成功| Dispatch["路由分发"]
Dispatch --> |协议解析失败| Err400["返回 400"]
Dispatch --> |上游失败| Err5xx["返回 5xx"]
Dispatch --> |成功| Resp["正常响应"]
Err4xx --> End(["结束"])
Err400 --> End
Err5xx --> End
Resp --> End
```

**图表来源**
- [server/src/api/byok/mod.rs:53-55](file://server/src/api/byok/mod.rs#L53-L55)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/cursor/handlers.rs:466-480](file://server/src/api/cursor/handlers.rs#L466-L480)
- [server/src/api/cursor/proxy.rs:106-135](file://server/src/api/cursor/proxy.rs#L106-L135)

**章节来源**
- [server/src/api/byok/mod.rs:53-55](file://server/src/api/byok/mod.rs#L53-L55)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/cursor/handlers.rs:466-480](file://server/src/api/cursor/handlers.rs#L466-L480)
- [server/src/api/cursor/proxy.rs:106-135](file://server/src/api/cursor/proxy.rs#L106-L135)

## 依赖关系分析
- 模块耦合
  - byok/mod.rs 依赖 protocol.rs、models.rs、output.rs、direct.rs，形成“鉴权→解析→模型→输出/直转”的清晰链路。
  - cursor/handlers.rs 依赖 proxy.rs、bidi.rs、run_sse.rs，形成“路由→代理/本地→流式封装”的处理链。
- 外部依赖
  - reqwest 用于上游 HTTP 请求与流式传输。
  - axum/tower-http 提供路由、中间件与解压能力。
  - tracing/tracing-subscriber 用于可观测性。

```mermaid
graph LR
ByokMod["byok/mod.rs"] --> Protocol["protocol.rs"]
ByokMod --> Models["models.rs"]
ByokMod --> Output["output.rs"]
ByokMod --> Direct["direct.rs"]
Handlers["cursor/handlers.rs"] --> Proxy["cursor/proxy.rs"]
Handlers --> Bidi["cursor/bidi.rs"]
Handlers --> RunSSE["cursor/run_sse.rs"]
```

**图表来源**
- [server/src/api/byok/mod.rs:1-6](file://server/src/api/byok/mod.rs#L1-L6)
- [server/src/api/cursor/handlers.rs:1-31](file://server/src/api/cursor/handlers.rs#L1-L31)

**章节来源**
- [server/src/api/byok/mod.rs:1-6](file://server/src/api/byok/mod.rs#L1-L6)
- [server/src/api/cursor/handlers.rs:1-31](file://server/src/api/cursor/handlers.rs#L1-L31)

## 性能考虑
- 流式传输
  - BYOK 输出使用 SSE 与 ProviderStream 组合，减少内存占用并提升首字节延迟。
  - Cursor RunSSE 将本地 Transport 输出包装为 SSE，上游响应直接透传。
- 超时与空闲
  - NativeForwarder 支持请求超时与流空闲超时，避免长连接资源泄漏。
- 头部与压缩
  - Cursor 路由启用 RequestDecompressionLayer，禁用默认 Body Limit，便于大负载场景。
- 上游代理
  - proxy.rs 移除跳站头并控制编码，确保上游兼容性。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 认证失败
  - 检查 external API 开关与 API Key 是否正确（Authorization Bearer 或 x-api-key）。
  - 确认常量时间比较逻辑未被绕过。
- 协议解析错误
  - 核对 messages/input/tools 字段是否符合目标协议规范。
  - 检查图片 data URL 与 base64 编码是否正确。
- 上游转发失败
  - 查看 proxy.rs 日志中的方法、路径、耗时与错误信息。
  - 确认上游 URL 与 Host 头被正确移除与替换。
- 流式中断
  - 检查 NativeForwarder 的空闲超时与上游事件观察器是否捕获错误。
  - 确认 SSE 客户端是否正确处理 error 事件与 [DONE] 终止。

**章节来源**
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:123-176](file://server/src/api/byok/protocol.rs#L123-L176)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)
- [server/src/api/cursor/proxy.rs:106-135](file://server/src/api/cursor/proxy.rs#L106-L135)

## 结论
该 API 层以 Axum 为核心，通过清晰的模块划分实现了 BYOK 与 Cursor 双栈的统一接入。BYOK 提供多协议适配与输出转换，支持原生直转以提升兼容性与性能；Cursor 代理则负责内部端点、Bidi 路由与上游转发，配合 RunSSE 实现流式体验。鉴权、错误传播与可观测性贯穿全链路，建议在部署时补充速率限制与更细粒度的访问控制策略，以增强安全性与稳定性。