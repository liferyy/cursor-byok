# 内部 API 协议

<cite>
**本文引用的文件**
- [internapi_v1.proto](file://protocols/cursor/internapi_v1.proto)
- [agent_v1.proto](file://protocols/cursor/agent_v1.proto)
- [run_inference.proto](file://protocols/cursor/run_inference.proto)
- [handlers.rs](file://server/src/api/cursor/handlers.rs)
- [bidi.rs](file://server/src/api/cursor/bidi.rs)
- [blob_sync.rs](file://server/src/cursor/services/blob_sync.rs)
- [build.rs](file://server/build.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与可靠性](#性能与可靠性)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：开发集成与调试](#附录开发集成与调试)

## 简介
本规范基于仓库中的 Protocol Buffers 定义与服务器实现，系统化描述内部 API 协议。重点覆盖：
- 数据块（Blob）结构与类型
- 双向追加流（BidiAppend）与 SSE 推理流
- 用户认证、会话管理、模型目录、配置等 HTTP 端点
- 数据同步、状态更新、事件通知机制
- 权限控制、错误处理、版本兼容策略
- 面向内部服务集成的开发与调试建议

该文档以“协议定义 + 服务端路由 + 消息解码/转发”为主线，帮助读者快速理解 Cursor BYOK 内部通信契约与扩展方式。

## 项目结构
- 协议定义位于 protocols/cursor 下，包含 agent、inference、internapi 等命名空间
- 服务端 HTTP 路由与双向流处理位于 server/src/api/cursor
- Blob 同步逻辑位于 server/src/cursor/services/blob_sync.rs
- Protobuf 编译与校验在 server/build.rs 中完成

```mermaid
graph TB
subgraph "协议定义"
A["agent_v1.proto"]
B["run_inference.proto"]
C["internapi_v1.proto"]
end
subgraph "服务端 API"
H["handlers.rs<br/>HTTP 路由与代理"]
D["bidi.rs<br/>BidiAppend 解码与追加"]
E["blob_sync.rs<br/>Blob 同步"]
end
subgraph "构建期"
G["build.rs<br/>protoc 编译与校验"]
end
A --> H
B --> H
C --> H
H --> D
H --> E
G --> A
G --> B
```

**图表来源**
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [blob_sync.rs:1-249](file://server/src/cursor/services/blob_sync.rs#L1-L249)
- [build.rs:1-40](file://server/build.rs#L1-L40)

**章节来源**
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [build.rs:1-40](file://server/build.rs#L1-L40)

## 核心组件
- 协议层
  - internapi_v1.proto：定义 BlobData、BlobType、ImageBlobData 等内部数据块结构
  - agent_v1.proto：Agent 会话、工具调用、交互、背景任务等消息
  - run_inference.proto：推理请求/响应、流式增量、错误与用量信息
- 传输层
  - handlers.rs：HTTP 路由、SSE 流、BidiAppend 入口、上游代理
  - bidi.rs：BidiAppend 解码、按 request_id 路由、心跳与元数据追踪
- 存储与同步
  - blob_sync.rs：内容寻址 Blob 持久化、KV 通道与 Cursor 客户端同步、超时与取消

**章节来源**
- [internapi_v1.proto:1-41](file://protocols/cursor/internapi_v1.proto#L1-L41)
- [agent_v1.proto:1-800](file://protocols/cursor/agent_v1.proto#L1-L800)
- [run_inference.proto:1-800](file://protocols/cursor/run_inference.proto#L1-L800)
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [blob_sync.rs:1-249](file://server/src/cursor/services/blob_sync.rs#L1-L249)

## 架构总览
系统通过 HTTP 暴露 gRPC/Proto 风格端点，将 Cursor 客户端的 BidiAppend 与 RunInferenceSSE 接入本地 BYOK 或上游代理。关键流程：
- BidiAppend：解析请求 ID 与二进制负载，选择本地 BYOK 或上游，进入 TransportRegistry 进行会话级编排
- RunInferenceSSE：根据 InferenceService 路由到本地运行或上游代理，返回 SSE 帧
- Blob 同步：通过 KV 通道与 Cursor 客户端协作，确保内容寻址 Blob 的一致性

```mermaid
sequenceDiagram
participant Client as "Cursor 客户端"
participant API as "handlers.rs"
participant Bidi as "bidi.rs"
participant Reg as "TransportRegistry"
participant Up as "上游代理"
participant Blob as "blob_sync.rs"
Client->>API : POST /aiserver.v1.BidiService/BidiAppend
API->>API : 解码 BidiAppendRequest
API->>Reg : 获取/创建会话句柄
alt 本地 BYOK
API->>Bidi : decode() + append()
Bidi->>Reg : command(TransportCommand : : Append)
Reg-->>Client : 空响应(application/proto)
else 上游代理
API->>Up : forward(request)
Up-->>Client : 上游响应
end
Note over Blob,Client : Blob 同步通过 KV 通道与 Cursor 客户端协作
```

**图表来源**
- [handlers.rs:288-463](file://server/src/api/cursor/handlers.rs#L288-L463)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [blob_sync.rs:75-249](file://server/src/cursor/services/blob_sync.rs#L75-L249)

## 详细组件分析

### 内部数据块协议（internapi_v1.proto）
- BlobData：携带 blob_type、blob_id、index 及 type_specific_data（当前支持 image_data）
- BlobType：枚举涵盖图像、文本、富文本、PDF、视频、PR diff 等上下文
- ImageBlobData：仅含 mime_type，用于标识图片类型

用途：作为跨组件传递的二进制内容载体，配合 KV 通道与内容寻址存储，实现高效复用与一致性校验。

```mermaid
classDiagram
class BlobData {
+BlobType blob_type
+bytes blob_id
+int32 index
+ImageBlobData image_data
}
class BlobType {
<<enum>>
+BLOB_TYPE_UNSPECIFIED
+BLOB_TYPE_IMAGE
+BLOB_TYPE_TEXT
+BLOB_TYPE_RICH_TEXT
+BLOB_TYPE_EXTERNAL_LINK_PDF
+BLOB_TYPE_DOCUMENT
+BLOB_TYPE_VIDEO
+BLOB_TYPE_INVOCATION_CONTEXT
+BLOB_TYPE_EXTRA_CONTEXT
+BLOB_TYPE_GIT_PR_DIFF_SELECTION
+BLOB_TYPE_SELECTED_PULL_REQUEST
}
class ImageBlobData {
+string mime_type
}
BlobData --> BlobType : "使用"
BlobData --> ImageBlobData : "可选"
```

**图表来源**
- [internapi_v1.proto:7-40](file://protocols/cursor/internapi_v1.proto#L7-L40)

**章节来源**
- [internapi_v1.proto:1-41](file://protocols/cursor/internapi_v1.proto#L1-L41)

### 双向追加流（BidiAppend）
- 入口：/aiserver.v1.BidiService/BidiAppend
- 解码：支持 data 十六进制或 data_binary 原始字节；必须提供 request_id
- 路由：优先判断是否为 RunInference 启动消息；否则按 model_id 决定本地 BYOK 或上游
- 本地路径：bidi.decode -> registry.get_or_create_for_append -> handle.command(TransportCommand::Append)
- 上游路径：直接 proxy.forward

```mermaid
flowchart TD
Start(["收到 BidiAppend"]) --> Decode["解码请求ID与负载"]
Decode --> CheckRun{"是否 RunInference 启动?"}
CheckRun --> |是| RouteInference["InferenceService.begin/append"]
CheckRun --> |否| Decide{"model_id 存在?"}
Decide --> |是| LocalCheck{"插件前缀或本地模型?"}
LocalCheck --> |是| Local["本地 BYOK 路由"]
LocalCheck --> |否| Upstream["上游代理"]
Decide --> |否| TraceMissing["记录缺失 transport 并报错"]
Local --> Append["bidi.append -> TransportCommand::Append"]
Upstream --> Forward["proxy.forward"]
Append --> Done(["返回 application/proto"])
Forward --> Done
TraceMissing --> Err(["Protocol 错误"])
```

**图表来源**
- [handlers.rs:288-463](file://server/src/api/cursor/handlers.rs#L288-L463)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)

**章节来源**
- [handlers.rs:288-463](file://server/src/api/cursor/handlers.rs#L288-L463)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)

### 推理流（RunInferenceSSE）
- 入口：/aiserver.v1.InferenceService/RunInferenceSSE
- 路由：InferenceService.wait_route 决定本地运行或上游代理
- 本地：订阅 run.subscribe()，按 END_STREAM_FLAG 结束
- 上游：直接代理请求体并透传响应

```mermaid
sequenceDiagram
participant Client as "Cursor 客户端"
participant API as "handlers.rs"
participant Inf as "InferenceService"
participant Up as "上游代理"
Client->>API : POST RunInferenceSSE
API->>Inf : wait_route(request_id)
alt 本地
Inf-->>API : Local(run)
API->>Inf : subscribe()
Inf-->>API : frames...
API-->>Client : text/event-stream
else 上游
Inf-->>API : Upstream
API->>Up : forward(request)
Up-->>Client : 上游响应
end
```

**图表来源**
- [handlers.rs:235-278](file://server/src/api/cursor/handlers.rs#L235-L278)

**章节来源**
- [handlers.rs:235-278](file://server/src/api/cursor/handlers.rs#L235-L278)

### 用户认证与会话管理
- 认证相关端点：
  - /aiserver.v1.AuthService/GetEmail
  - /aiserver.v1.AuthService/GetUserMeta
  - /aiserver.v1.DashboardService/GetMe
  - /aiserver.v1.DashboardService/GetTeams
  - /aiserver.v1.DashboardService/GetUserProfile
  - /aiserver.v1.DashboardService/GetCurrentPeriodUsage
  - /aiserver.v1.DashboardService/GetUsageLimitStatusAndActiveGrants
  - /auth/full_stripe_profile
  - /auth/stripe_profile
- 会话管理：
  - BidiAppend 通过 request_id 建立会话句柄，维护 conversation_id、parent tool call id
  - RunSSE 通过 BidiRequestId 等待路由，支持上游代理与本地流

```mermaid
flowchart TD
AuthReq["认证请求"] --> Router["handlers.rs 路由"]
Router --> Account["account 服务"]
Account --> Resp["返回用户/团队/配额信息"]
SessionReq["会话请求"] --> Bidi["BidiAppend 解码"]
Bidi --> Registry["TransportRegistry 会话管理"]
Registry --> Stream["RunSSE 或本地命令"]
```

**图表来源**
- [handlers.rs:117-175](file://server/src/api/cursor/handlers.rs#L117-L175)
- [handlers.rs:198-233](file://server/src/api/cursor/handlers.rs#L198-L233)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)

**章节来源**
- [handlers.rs:117-175](file://server/src/api/cursor/handlers.rs#L117-L175)
- [handlers.rs:198-233](file://server/src/api/cursor/handlers.rs#L198-L233)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)

### 文件操作与 Blob 同步
- Blob 同步器负责：
  - 持久化 Blob 到本地 Store，并通过 KV 通道通知 Cursor 客户端 SetBlobResult
  - 从 Cursor 客户端拉取 GetBlobArgs，若本地不存在则发起请求并等待结果
  - 校验接收到的 Blob 哈希，保证内容一致性与完整性
- 超时与取消：
  - SET/GET 均设置超时，连接断开时取消等待

```mermaid
flowchart TD
Persist["persist(data, edges)"] --> PutLocal["Store.put_blob"]
PutLocal --> EnsureSet["ensure_set(blob_id, data)"]
EnsureSet --> SendSet["发送 SetBlobArgs"]
SendSet --> WaitAck["等待 SetBlobResult 或超时"]
WaitAck --> Result{"成功?"}
Result --> |是| Done["完成"]
Result --> |否| Error["记录错误并清理"]
Get["get(blob_id)"] --> LocalHit{"本地命中?"}
LocalHit --> |是| ReturnLocal["返回本地数据"]
LocalHit --> |否| SendGet["发送 GetBlobArgs"]
SendGet --> WaitGet["等待 GetBlobResult 或超时"]
WaitGet --> CacheReceived["cache_received 校验哈希并缓存"]
CacheReceived --> ReturnRemote["返回远程数据"]
```

**图表来源**
- [blob_sync.rs:75-249](file://server/src/cursor/services/blob_sync.rs#L75-L249)

**章节来源**
- [blob_sync.rs:75-249](file://server/src/cursor/services/blob_sync.rs#L75-L249)

### 配置管理与模型目录
- 配置：
  - /aiserver.v1.AiService/GetServerConfig
  - /aiserver.v1.ServerConfigService/GetServerConfig
- 模型目录：
  - /aiserver.v1.AiService/AvailableModels
  - /agent.v1.AgentService/GetUsableModels
  - /aiserver.v1.AiService/GetUsableModels
  - /agent.v1.AgentService/GetDefaultModelForCli
  - /aiserver.v1.AiService/GetDefaultModelForCli
  - /aiserver.v1.AiService/GetDefaultModel
  - /aiserver.v1.AiService/GetDefaultModelNudgeData

这些端点由 model_catalog 与 server_config 服务实现，为客户端提供可用模型、默认模型与提示信息等。

**章节来源**
- [handlers.rs:74-116](file://server/src/api/cursor/handlers.rs#L74-L116)

### 实时通信机制
- 心跳：
  - BidiAppend 中检测到 ClientHeartbeat 时，触发 events::heartbeat()
- 事件通知：
  - TransportCommand::Append 将消息推入会话队列，下游消费后产生事件
- 状态更新：
  - RunSSE 与 RunInferenceSSE 分别维护本地流或上游代理流，按帧推进状态

**章节来源**
- [bidi.rs:198-218](file://server/src/api/cursor/bidi.rs#L198-L218)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)

### 权限控制与错误处理
- 权限控制：
  - 认证端点返回用户、团队、配额等信息，供上层决策
  - 插件模型 ID 前缀判定强制本地路由，避免误发上游
- 错误处理：
  - BidiAppend 缺少 request_id、data/data_binary 冲突、无效 hex 等返回 Protocol 错误
  - RunInference 流错误通过 InferenceStreamError 上报
  - Blob 同步失败记录错误并清理待处理请求

**章节来源**
- [handlers.rs:288-463](file://server/src/api/cursor/handlers.rs#L288-L463)
- [run_inference.proto:354-361](file://protocols/cursor/run_inference.proto#L354-L361)
- [blob_sync.rs:232-249](file://server/src/cursor/services/blob_sync.rs#L232-L249)

### 版本兼容
- build.rs 对 aiserver_v1.proto 的关键字段进行存在性校验，确保新增字段不被破坏
- 协议注释保留“Copied from”来源，便于追溯变更历史

**章节来源**
- [build.rs:1-40](file://server/build.rs#L1-L40)

## 依赖关系分析
- handlers.rs 依赖：
  - protocol/connect、protocol/proto（agent、aiserver、inference）
  - services/account、analytics、commit_message、compatibility、knowledge、model_catalog、server_config、tab
  - transport.TransportRegistry、TransportParent
- bidi.rs 依赖：
  - protocol/events、transport.TransportRegistry
- blob_sync.rs 依赖：
  - store.Store、cursor::protocol::proto::agent::v1、transport.TransportHandle

```mermaid
graph LR
H["handlers.rs"] --> P["protocol/*"]
H --> S["services/*"]
H --> T["transport/*"]
D["bidi.rs"] --> P
D --> T
B["blob_sync.rs"] --> ST["store.Store"]
B --> P
B --> T
```

**图表来源**
- [handlers.rs:1-30](file://server/src/api/cursor/handlers.rs#L1-L30)
- [bidi.rs:1-14](file://server/src/api/cursor/bidi.rs#L1-L14)
- [blob_sync.rs:1-19](file://server/src/cursor/services/blob_sync.rs#L1-L19)

**章节来源**
- [handlers.rs:1-30](file://server/src/api/cursor/handlers.rs#L1-L30)
- [bidi.rs:1-14](file://server/src/api/cursor/bidi.rs#L1-L14)
- [blob_sync.rs:1-19](file://server/src/cursor/services/blob_sync.rs#L1-L19)

## 性能与可靠性
- 大请求体：禁用默认 Body 限制，启用 RequestDecompressionLayer
- 流式传输：SSE 与 BidiAppend 均按帧推进，避免阻塞
- 超时与取消：Blob SET/GET 设置超时，连接断开自动取消
- 追踪与可观测性：trace.request、trace.linked_blob、events::heartbeat 等埋点

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- BidiAppend 常见错误
  - 缺少 request_id：检查请求头与负载
  - data 与 data_binary 同时存在：只允许其一
  - hex 解码失败：确认 data 为合法十六进制
- RunInferenceSSE 常见问题
  - 未找到路由：确认 InferenceService 已 begin
  - 上游代理失败：检查网络与上游可用性
- Blob 同步问题
  - 哈希不匹配：检查内容与 BlobId 一致性
  - 超时：检查 KV 通道与 Cursor 客户端状态

**章节来源**
- [handlers.rs:288-463](file://server/src/api/cursor/handlers.rs#L288-L463)
- [blob_sync.rs:232-249](file://server/src/cursor/services/blob_sync.rs#L232-L249)

## 结论
本规范梳理了 Cursor BYOK 的内部 API 协议与实现要点：
- 以 proto 定义为核心，结合 HTTP 路由与双向流，形成稳定的内部通信契约
- 通过 Blob 同步与 KV 通道保障数据一致性与完整性
- 提供完善的错误处理、追踪与可观测性能力
- 面向内部服务的集成与调试提供了清晰的切入点

[本节为总结，不直接分析具体文件]

## 附录：开发集成与调试
- 集成步骤
  - 生成绑定：确保 protoc 可用，build.rs 会编译 agent_v1.proto 与 run_inference.proto
  - 注册路由：参考 handlers.rs 的 router_with_proxy 添加新端点
  - 实现服务：在 services/* 下新增模块，并在路由中挂载
- 调试方法
  - 日志与追踪：利用 trace.request、trace.linked_blob 输出关键路径
  - 断点位置：handlers.rs 的 bidi_handler、run_sse_handler、run_inference_sse_handler
  - 协议校验：关注 build.rs 对 aiserver_v1.proto 的字段校验

**章节来源**
- [build.rs:1-40](file://server/build.rs#L1-L40)
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)