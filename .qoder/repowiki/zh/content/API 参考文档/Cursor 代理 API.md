# Cursor 代理 API

<cite>
**本文引用的文件**   
- [handlers.rs](file://server/src/api/cursor/handlers.rs)
- [proxy.rs](file://server/src/api/cursor/proxy.rs)
- [bidi.rs](file://server/src/api/cursor/bidi.rs)
- [run_sse.rs](file://server/src/api/cursor/run_sse.rs)
- [mod.rs](file://server/src/api/cursor/mod.rs)
- [agent_v1.proto](file://protocols/cursor/agent_v1.proto)
- [run_inference.proto](file://protocols/cursor/run_inference.proto)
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
10. [附录](#附录)

## 简介
本文件为 Cursor 代理 API 的完整接口文档，覆盖 HTTP 与 WebSocket（Bidi）连接处理、协议转换逻辑、消息格式定义、请求生命周期、错误处理与连接关闭。同时提供实际请求示例与响应格式说明，包含 JSON Schema 定义，并给出与 Cursor 客户端的兼容性要求、版本支持与迁移建议，以及调试工具使用方法和常见问题排查。

## 项目结构
Cursor 代理相关代码位于 server 模块的 api/cursor 子模块中，主要职责如下：
- handlers.rs：注册路由、统一入口、SSE 与 Bidi 处理器、健康检查、上游转发等。
- proxy.rs：上游 Cursor 官方服务转发、请求头清理、URL 选择与安全校验。
- bidi.rs：解析 BidiAppend 请求、提取模型/会话元数据、编排本地传输命令。
- run_sse.rs：RunSSE 流式输出封装、上游 SSE 透传、追踪记录。
- mod.rs：模块装配与导出。

```mermaid
graph TB
A["HTTP 客户端"] --> B["handlers.rs<br/>路由与处理器"]
B --> C["proxy.rs<br/>上游转发"]
B --> D["bidi.rs<br/>BidiAppend 解码与路由"]
B --> E["run_sse.rs<br/>RunSSE 流式封装"]
D --> F["TransportRegistry<br/>本地会话管理"]
E --> F
C --> G["Cursor 官方上游<br/>https://api2.cursor.sh"]
```

**图示来源**
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [proxy.rs:12-135](file://server/src/api/cursor/proxy.rs#L12-L135)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)

**章节来源**
- [mod.rs:1-9](file://server/src/api/cursor/mod.rs#L1-L9)
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)

## 核心组件
- 路由与处理器（handlers.rs）
  - 注册 /__byok-api__/healthz、/agent.v1.AgentService/RunSSE、/aiserver.v1.InferenceService/RunInferenceSSE、/aiserver.v1.BidiService/BidiAppend 等端点。
  - 对 RunSSE 和 RunInferenceSSE 进行缓冲、解码、路由到本地或上游。
  - 对 BidiAppend 进行解码、模型选择、本地/上游分流、父调用链传递。
- 上游代理（proxy.rs）
  - 构建上游 URL、清理跳站头、安全校验 HTTPS 与主机白名单。
  - 支持流式与缓冲两种转发模式。
- Bidi 解码与编排（bidi.rs）
  - 解析 BidiAppendRequest，支持 raw bytes 与 hex 两种 payload。
  - 提取 model_id、conversation_id、trace 元数据。
  - 将消息转换为 TransportCommand::Append 并投递到本地会话。
- RunSSE 流式封装（run_sse.rs）
  - 本地流：订阅 TransportHandle 输出，标记结束帧，记录追踪。
  - 上游流：透传上游 SSE，记录追踪，完成时清理注册表。

**章节来源**
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)
- [handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)
- [proxy.rs:137-179](file://server/src/api/cursor/proxy.rs#L137-L179)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)
- [run_sse.rs:127-162](file://server/src/api/cursor/run_sse.rs#L127-L162)

## 架构总览
下图展示从 Cursor 客户端发起的请求如何进入代理层，并根据模型与上下文决定本地 BYOK 处理或转发至 Cursor 官方上游。

```mermaid
sequenceDiagram
participant Client as "Cursor 客户端"
participant Router as "handlers.rs 路由"
participant Proxy as "proxy.rs 上游代理"
participant Bidi as "bidi.rs Bidi 解码"
participant SSE as "run_sse.rs RunSSE"
participant Upstream as "Cursor 官方上游"
Client->>Router : POST /aiserver.v1.BidiService/BidiAppend
Router->>Bidi : decode(BidiAppendRequest)
alt 本地 BYOK 模型
Bidi-->>Router : DecodedAppend(含 request_id, seqno, message)
Router->>Router : 路由到本地 TransportRegistry
Router-->>Client : 200 OK (application/proto)
else 上游 Cursor 官方
Router->>Proxy : forward(request)
Proxy->>Upstream : 转发请求
Upstream-->>Proxy : 响应流
Proxy-->>Router : 响应流
Router-->>Client : 响应流
end
Client->>Router : POST /agent.v1.AgentService/RunSSE
Router->>SSE : stream(registry, request_id)
SSE-->>Client : text/event-stream (本地或上游)
```

**图示来源**
- [handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)
- [proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)

## 详细组件分析

### HTTP 端点与路由
- 健康检查
  - GET /__byok-api__/healthz → 返回 204 No Content。
- 连通性探测
  - POST /aiserver.v1.NetworkService/IsConnected → 返回空的 IsConnectedResponse，避免误判网络断开。
- RunSSE
  - POST /agent.v1.AgentService/RunSSE → 缓冲请求体，解码 BidiRequestId，根据路由选择本地流或上游透传。
- RunInferenceSSE
  - POST /aiserver.v1.InferenceService/RunInferenceSSE → 缓冲请求体，解码 BidiRequestId，按 InferenceRoute 选择本地或上游。
- BidiAppend
  - POST /aiserver.v1.BidiService/BidiAppend → 解码 BidiAppendRequest，提取 request_id、payload，判断是否启动 Inference；若本地则投递 Append 命令，若上游则直接转发。
- 兼容性与配置
  - AvailableDocs、GetEffectiveUserPlugins、GetUserPrivacyMode、UpdateConversationMetadata、GetServerConfig、AvailableModels、GetUsableModels、WriteGitCommitMessage、GetDefaultModelForCli、GetDefaultModel、GetDefaultModelNudgeData、AuthService/*、DashboardService/*、KnowledgeBase*、Analytics Bootstrap 等端点均在此注册。

```mermaid
flowchart TD
Start(["请求进入"]) --> Route{"匹配路由?"}
Route --> |是| Handler["对应处理器"]
Route --> |否| Fallback["fallback(proxy::forward)"]
Handler --> Local{"本地 BYOK?"}
Local --> |是| LocalProc["本地处理/流式输出"]
Local --> |否| Upstream["proxy::forward 转发"]
LocalProc --> End(["响应"])
Upstream --> End
Fallback --> End
```

**图示来源**
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [handlers.rs:177-196](file://server/src/api/cursor/handlers.rs#L177-L196)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)
- [handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)

**章节来源**
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [handlers.rs:177-196](file://server/src/api/cursor/handlers.rs#L177-L196)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)
- [handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)

### BidiAppend 协议与消息格式
- 请求体
  - aiserver.v1.BidiAppendRequest
    - request_id: 可选，非空时用于路由与追踪。
    - append_seqno: 序列号，保证有序追加。
    - data: hex 编码的 AgentClientMessage（二选一）。
    - data_binary: 原始字节（二选一）。
- 解码规则
  - 仅允许 data 或 data_binary 之一存在；两者同时为空或同时存在均报错。
  - 解码失败或字段缺失返回 Protocol 错误。
- 元数据提取
  - model_id：优先 requested_model.model_id，其次 model_details.model_id。
  - conversation_id：来自 RunRequest.conversation_id。
  - trace_metadata：包含 append_seqno、message_type、action_type、history 统计等。
- 本地处理
  - 通过 TransportRegistry.get_or_create_for_append 获取或创建句柄。
  - 设置 conversation_id 与 parent（x-parent-agent-tool-call-id）。
  - 心跳消息直接 emit heartbeat 事件。
  - 最终投递 TransportCommand::Append(seqno, message)。

```mermaid
classDiagram
class BidiAppendRequest {
+string request_id
+int64 append_seqno
+string data
+bytes data_binary
}
class DecodedAppend {
+string request_id
+int64 seqno
+AgentClientMessage message
+model_id() string?
+conversation_id() string?
+trace_metadata() json
}
BidiAppendRequest --> DecodedAppend : "decode()"
```

**图示来源**
- [bidi.rs:16-115](file://server/src/api/cursor/bidi.rs#L16-L115)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)

**章节来源**
- [bidi.rs:16-115](file://server/src/api/cursor/bidi.rs#L16-L115)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)

### RunSSE 与 RunInferenceSSE 流式处理
- RunSSE
  - 缓冲请求体，解码 BidiRequestId。
  - 本地：订阅 TransportHandle 输出，标记 END_STREAM_FLAG，记录追踪，完成后释放资源。
  - 上游：透传上游 SSE 响应流，记录追踪，完成后清理注册表。
- RunInferenceSSE
  - 缓冲请求体，解码 BidiRequestId。
  - 本地：订阅 InferenceService 的 receiver，逐帧发送，检测 complete 标志后结束。
  - 上游：直接转发上游响应。

```mermaid
sequenceDiagram
participant Client as "Cursor 客户端"
participant SSE as "run_sse.rs"
participant Registry as "TransportRegistry"
participant Upstream as "Cursor 官方上游"
Client->>SSE : POST /agent.v1.AgentService/RunSSE
SSE->>Registry : get_or_create(request_id)
alt 本地
Registry-->>SSE : receiver
SSE-->>Client : text/event-stream (本地帧)
else 上游
SSE->>Upstream : 转发请求
Upstream-->>SSE : SSE 流
SSE-->>Client : text/event-stream (上游帧)
end
```

**图示来源**
- [run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)
- [run_sse.rs:127-162](file://server/src/api/cursor/run_sse.rs#L127-L162)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)

**章节来源**
- [run_sse.rs:20-41](file://server/src/api/cursor/run_sse.rs#L20-L41)
- [run_sse.rs:127-162](file://server/src/api/cursor/run_sse.rs#L127-L162)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)

### 上游代理与请求转发
- URL 选择
  - 默认 https://api2.cursor.sh，可通过 x-server-upstream-url 覆盖（需 HTTPS 且主机在白名单）。
- 请求头清理
  - 移除 Connection、Proxy-Authenticate、Proxy-Authorization、TE、Trailer、Transfer-Encoding、Upgrade、keep-alive 等跳站头。
- 转发模式
  - 流式：Body::from_stream(upstream.bytes_stream())，适合大响应。
  - 缓冲：to_bytes 全量读取，适用于需要修改响应体的场景。

```mermaid
flowchart TD
Req["入站请求"] --> BuildURL["构建上游 URL"]
BuildURL --> CleanHeaders["清理跳站头"]
CleanHeaders --> SendReq["reqwest 发送"]
SendReq --> RespStream{"响应类型"}
RespStream --> |流式| StreamResp["Body::from_stream"]
RespStream --> |缓冲| BufferResp["to_bytes 全量"]
StreamResp --> Return["返回响应"]
BufferResp --> Return
```

**图示来源**
- [proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)
- [proxy.rs:137-179](file://server/src/api/cursor/proxy.rs#L137-L179)
- [proxy.rs:181-197](file://server/src/api/cursor/proxy.rs#L181-L197)
- [proxy.rs:199-227](file://server/src/api/cursor/proxy.rs#L199-L227)

**章节来源**
- [proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)
- [proxy.rs:137-179](file://server/src/api/cursor/proxy.rs#L137-L179)
- [proxy.rs:181-197](file://server/src/api/cursor/proxy.rs#L181-L197)
- [proxy.rs:199-227](file://server/src/api/cursor/proxy.rs#L199-L227)

### 协议转换与消息定义
- Agent 协议（agent_v1.proto）
  - AgentClientMessage：包含 RunRequest、ExecClientMessage、KvClientMessage、ConversationAction、InteractionResponse、ClientHeartbeat、PrewarmRequest 等。
  - AgentServerMessage：包含 InteractionUpdate、ExecServerMessage、ConversationStateStructure、KvServerMessage、InteractionQuery 等。
  - AgentRunRequest：携带 ConversationStateStructure、ConversationAction、ModelDetails、RequestedModel、McpTools、SkillOptions 等。
- Inference 协议（run_inference.proto）
  - InferenceStreamRequest：messages、tools、provider_defined_tools、model_config、requested_model、conversation_id 等。
  - InferenceStreamResponse：text_part、tool_call_part、usage、response_info、extended_usage、provider_metadata、invocation_id、error、thinking_part、image_descriptions、lineage_tags 等。
  - InferenceCoreMessage：role、content（text/parts/tool_content）、tool_calls、reasoning_parts 等。

```mermaid
erDiagram
AGENT_CLIENT_MESSAGE {
oneof message
}
RUN_REQUEST {
string conversation_id
ConversationAction action
ModelDetails model_details
RequestedModel requested_model
}
INFERENCE_STREAM_REQUEST {
repeated InferenceCoreMessage messages
repeated InferenceAgentTool tools
InferenceModelConfig model_config
string model_id
InferenceRequestedModel requested_model
}
INFERENCE_STREAM_RESPONSE {
oneof response
InferenceFirstOutputTiming first_output_timing
}
AGENT_CLIENT_MESSAGE ||--o{ RUN_REQUEST : "contains"
INFERENCE_STREAM_REQUEST ||--o{ INFERENCE_CORE_MESSAGE : "has"
INFERENCE_STREAM_REQUEST ||--o{ INFERENCE_AGENT_TOOL : "declares"
INFERENCE_STREAM_RESPONSE ||--o{ INFERENCE_TEXT_STREAM_PART : "emits"
INFERENCE_STREAM_RESPONSE ||--o{ INFERENCE_TOOL_CALL_STREAM_PART : "emits"
```

**图示来源**
- [agent_v1.proto:81-93](file://protocols/cursor/agent_v1.proto#L81-L93)
- [agent_v1.proto:311-340](file://protocols/cursor/agent_v1.proto#L311-L340)
- [run_inference.proto:363-412](file://protocols/cursor/run_inference.proto#L363-L412)
- [run_inference.proto:153-177](file://protocols/cursor/run_inference.proto#L153-L177)

**章节来源**
- [agent_v1.proto:81-93](file://protocols/cursor/agent_v1.proto#L81-L93)
- [agent_v1.proto:311-340](file://protocols/cursor/agent_v1.proto#L311-L340)
- [run_inference.proto:363-412](file://protocols/cursor/run_inference.proto#L363-L412)
- [run_inference.proto:153-177](file://protocols/cursor/run_inference.proto#L153-L177)

### 请求生命周期与错误处理
- 连接建立
  - RunSSE/RunInferenceSSE：缓冲请求体，解码 BidiRequestId，选择本地或上游。
  - BidiAppend：解码 BidiAppendRequest，提取 request_id 与 payload，确定路由。
- 消息转发
  - 本地：投递 TransportCommand::Append，心跳直接 emit。
  - 上游：proxy::forward 流式或缓冲转发。
- 错误处理
  - 解码失败、缺少 request_id、data/data_binary 冲突等返回 Protocol 错误。
  - 上游请求失败记录日志并返回错误。
  - SSE 流结束帧解析错误信息并记录追踪。
- 连接关闭
  - 本地：LocalRunGuard 在 Drop 时触发 disconnect。
  - 上游：UpstreamRunGuard 在 Drop 时 finish_upstream。

```mermaid
stateDiagram-v2
[*] --> 已建立
已建立 --> 已路由 : "解码成功"
已路由 --> 本地处理 : "BYOK 模型"
已路由 --> 上游转发 : "Cursor 官方"
本地处理 --> 流式输出 : "Append/Heartbeat"
上游转发 --> 流式输出 : "透传响应"
流式输出 --> 已关闭 : "END_STREAM_FLAG/完成"
已关闭 --> [*]
```

**图示来源**
- [handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [run_sse.rs:43-66](file://server/src/api/cursor/run_sse.rs#L43-L66)
- [run_sse.rs:127-162](file://server/src/api/cursor/run_sse.rs#L127-L162)
- [proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)

**章节来源**
- [handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [run_sse.rs:43-66](file://server/src/api/cursor/run_sse.rs#L43-L66)
- [run_sse.rs:127-162](file://server/src/api/cursor/run_sse.rs#L127-L162)
- [proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)

## 依赖关系分析
- handlers.rs 依赖：
  - proxy.rs（上游转发）
  - bidi.rs（BidiAppend 解码）
  - run_sse.rs（RunSSE 流式封装）
  - transport、protocol、services 等内部模块
- proxy.rs 依赖：
  - network::NetworkClients（reqwest 客户端）
  - local_app::proxy_host_allowed（主机白名单）
- bidi.rs 依赖：
  - protocol::proto（agent/aiserver 消息）
  - transport::TransportRegistry（会话管理）
- run_sse.rs 依赖：
  - transport::TransportRegistry/TransportHandle
  - services::observability::CursorTraceRecorder

```mermaid
graph LR
H["handlers.rs"] --> P["proxy.rs"]
H --> B["bidi.rs"]
H --> S["run_sse.rs"]
B --> T["transport::TransportRegistry"]
S --> T
P --> N["network::NetworkClients"]
P --> L["local_app::proxy_host_allowed"]
```

**图示来源**
- [handlers.rs:1-31](file://server/src/api/cursor/handlers.rs#L1-L31)
- [proxy.rs:1-19](file://server/src/api/cursor/proxy.rs#L1-L19)
- [bidi.rs:1-14](file://server/src/api/cursor/bidi.rs#L1-L14)
- [run_sse.rs:1-18](file://server/src/api/cursor/run_sse.rs#L1-L18)

**章节来源**
- [handlers.rs:1-31](file://server/src/api/cursor/handlers.rs#L1-L31)
- [proxy.rs:1-19](file://server/src/api/cursor/proxy.rs#L1-L19)
- [bidi.rs:1-14](file://server/src/api/cursor/bidi.rs#L1-L14)
- [run_sse.rs:1-18](file://server/src/api/cursor/run_sse.rs#L1-L18)

## 性能考量
- 流式转发优先：上游响应使用 Body::from_stream 减少内存占用。
- 缓冲模式适用：当需要修改响应体或统一 Content-Length 时使用 forward_buffered。
- 头部清理：移除跳站头避免中间代理干扰。
- 追踪记录：SSE 流分片记录，便于定位延迟与错误。
- 连接复用：NetworkClients 复用底层连接，降低握手开销。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 常见错误
  - BidiAppend 缺少 request_id 或 data/data_binary 冲突 → Protocol 错误。
  - 上游 URL 非法或非 HTTPS → Protocol 错误。
  - 上游请求失败 → 记录 method/path/elapsed_ms/error。
- 调试方法
  - 启用追踪：handlers 中 trace.request/trace.begin/trace.finish 记录请求结果。
  - 检查头部：确认 x-parent-agent-tool-call-id 正确传递父子调用链。
  - 验证模型选择：插件模型 ID 或本地模型优先本地处理。
- 快速定位
  - 查看日志中的 route_outcome（local/upstream/command_rejected/missing_transport）。
  - 检查 END_STREAM_FLAG 是否正确标记，确保流结束。

**章节来源**
- [handlers.rs:466-480](file://server/src/api/cursor/handlers.rs#L466-L480)
- [proxy.rs:106-117](file://server/src/api/cursor/proxy.rs#L106-L117)
- [bidi.rs:156-187](file://server/src/api/cursor/bidi.rs#L156-L187)
- [run_sse.rs:68-96](file://server/src/api/cursor/run_sse.rs#L68-L96)

## 结论
本代理实现了 Cursor 客户端的 HTTP 与 Bidi 协议适配，支持本地 BYOK 模型与 Cursor 官方上游的双向路由。通过严格的解码、头部清理与安全校验，保证了请求的生命周期可控、错误可追踪、流式输出稳定。结合 RunSSE 与 RunInferenceSSE 的封装，提供了完整的对话与推理能力。

[本节为总结，不直接分析具体文件]

## 附录

### 接口清单与示例
- 健康检查
  - GET /__byok-api__/healthz → 204 No Content
- 连通性探测
  - POST /aiserver.v1.NetworkService/IsConnected → application/proto，空 IsConnectedResponse
- RunSSE
  - POST /agent.v1.AgentService/RunSSE → text/event-stream
  - 请求体：Buffered BidiRequestId（protobuf）
  - 响应：SSE 流，包含本地或上游帧
- RunInferenceSSE
  - POST /aiserver.v1.InferenceService/RunInferenceSSE → text/event-stream
  - 请求体：Buffered BidiRequestId（protobuf）
  - 响应：SSE 流，包含 InferenceStreamResponse 帧
- BidiAppend
  - POST /aiserver.v1.BidiService/BidiAppend → application/proto
  - 请求体：BidiAppendRequest（protobuf），data 或 data_binary 二选一
  - 响应：BidiAppendResponse（空）

**章节来源**
- [handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [handlers.rs:177-196](file://server/src/api/cursor/handlers.rs#L177-L196)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)
- [handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)

### JSON Schema 定义（摘要）
- BidiAppendRequest
  - request_id: string（可选）
  - append_seqno: integer（必填）
  - data: string（hex，可选）
  - data_binary: bytes（可选）
- BidiAppendResponse
  - {}（空对象）
- RunSSE 请求体
  - BidiRequestId: { request_id: string }
- RunInferenceSSE 请求体
  - BidiRequestId: { request_id: string }

**章节来源**
- [bidi.rs:156-187](file://server/src/api/cursor/bidi.rs#L156-L187)
- [handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)

### 兼容性要求与迁移指南
- 客户端兼容性
  - 支持 AgentClientMessage 与 InferenceStreamRequest/Response 的字段扩展，未知字段由客户端负责。
- 版本支持
  - agent.v1 与 aiserver.v1 协议版本随 Cursor 工作区更新而演进，服务端保持向后兼容。
- 迁移建议
  - 优先使用 data_binary 传输二进制负载，避免 hex 解码开销。
  - 确保 x-parent-agent-tool-call-id 正确传递以维持父子调用链。
  - 对于插件模型 ID，始终走本地 BYOK 路径，不转发至上游。

**章节来源**
- [run_inference.proto:10-12](file://protocols/cursor/run_inference.proto#L10-L12)
- [handlers.rs:359-377](file://server/src/api/cursor/handlers.rs#L359-L377)