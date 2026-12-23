# Cursor 代理 API

<cite>
**本文引用的文件**
- [server/src/api/router.rs](file://server/src/api/router.rs)
- [server/src/api/mod.rs](file://server/src/api/mod.rs)
- [server/src/api/cursor/mod.rs](file://server/src/api/cursor/mod.rs)
- [server/src/api/cursor/handlers.rs](file://server/src/api/cursor/handlers.rs)
- [server/src/api/cursor/bidi.rs](file://server/src/api/cursor/bidi.rs)
- [server/src/api/cursor/proxy.rs](file://server/src/api/cursor/proxy.rs)
- [server/src/api/cursor/run_sse.rs](file://server/src/api/cursor/run_sse.rs)
- [server/src/cursor/protocol/connect.rs](file://server/src/cursor/protocol/connect.rs)
- [server/src/cursor/protocol/events.rs](file://server/src/cursor/protocol/events.rs)
- [server/src/cursor/inference/service.rs](file://server/src/cursor/inference/service.rs)
- [server/src/cursor/inference/project.rs](file://server/src/cursor/inference/project.rs)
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
本文档面向 Cursor 代理 API，系统性说明基于 Axum 的 HTTP 服务器实现、路由注册、请求处理中间件与响应格式化；协议适配层（OpenAI/Anthropic）的工作原理、消息格式映射与流式响应处理；以及双向通信机制（bidi）的实现细节，包括 WebSocket/HTTP 长连接管理、事件分发与状态同步。文档同时给出关键 API 端点定义、请求/响应示例要点和错误处理策略，并讨论性能优化、连接池管理与超时控制机制。

## 项目结构
Cursor 代理 API 位于 server 模块的 api 子树中，顶层路由由 router 组装，具体 Cursor 相关路由在 api/cursor 下按职责拆分：handlers 负责路由与请求处理，proxy 负责上游转发，bidi 负责解码与追加命令，run_sse 负责 SSE 流式输出与追踪。

```mermaid
graph TB
A["顶层路由器<br/>api/router.rs"] --> B["Cursor API 路由入口<br/>api/cursor/mod.rs"]
B --> C["HTTP 路由与处理器<br/>api/cursor/handlers.rs"]
C --> D["上游代理转发<br/>api/cursor/proxy.rs"]
C --> E["Bidi 解码与追加<br/>api/cursor/bidi.rs"]
C --> F["SSE 流式输出与追踪<br/>api/cursor/run_sse.rs"]
E --> G["Connect 协议帧编解码<br/>cursor/protocol/connect.rs"]
F --> H["运行时事件到 Cursor 消息<br/>cursor/protocol/events.rs"]
C --> I["推理服务集成<br/>cursor/inference/service.rs"]
I --> J["项目上下文与模型参数解析<br/>cursor/inference/project.rs"]
```

**图表来源**
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)
- [server/src/api/cursor/mod.rs:1-9](file://server/src/api/cursor/mod.rs#L1-L9)
- [server/src/api/cursor/handlers.rs:1-175](file://server/src/api/cursor/handlers.rs#L1-L175)
- [server/src/api/cursor/proxy.rs:1-228](file://server/src/api/cursor/proxy.rs#L1-L228)
- [server/src/api/cursor/bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [server/src/api/cursor/run_sse.rs:1-233](file://server/src/api/cursor/run_sse.rs#L1-L233)
- [server/src/cursor/protocol/connect.rs:1-123](file://server/src/cursor/protocol/connect.rs#L1-L123)
- [server/src/cursor/protocol/events.rs:1-175](file://server/src/cursor/protocol/events.rs#L1-L175)
- [server/src/cursor/inference/service.rs:294-327](file://server/src/cursor/inference/service.rs#L294-L327)
- [server/src/cursor/inference/project.rs:163-209](file://server/src/cursor/inference/project.rs#L163-L209)

**章节来源**
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)
- [server/src/api/mod.rs:1-8](file://server/src/api/mod.rs#L1-L8)
- [server/src/api/cursor/mod.rs:1-9](file://server/src/api/cursor/mod.rs#L1-L9)

## 核心组件
- 路由与中间件
  - 顶层路由将 TransportRegistry 与 NetworkClients 注入，并委托给 Cursor 路由构建器。
  - Cursor 路由挂载健康检查、RunSSE、RunInferenceSSE、BidiAppend 等端点，并合并 WebCache 路由。
  - 全局中间件包含禁用默认 Body 大小限制、启用请求解压、扩展注入（代理、知识服务、推理服务等）。
- 上游代理
  - 统一转发至官方上游或可配置的 HTTPS 上游，清理逐跳头，支持流式与缓冲两种模式。
- Bidi 协议适配
  - 解码 BidiAppend 请求，提取 request_id、seqno、AgentClientMessage，维护会话与父调用上下文，投递 Append 命令。
- SSE 流式输出
  - 本地 RunSSE 订阅 TransportHandle 输出，封装为 text/event-stream，记录追踪信息并在结束帧时完成生命周期。
  - 上游 RunSSE 透传上游响应体，包装 UpstreamRunGuard 以完成上游资源释放。
- 协议与事件
  - Connect 协议帧编解码，支持 END_STREAM_FLAG 标记、错误帧编码、多帧解析。
  - 运行时事件转 Cursor 服务端消息（文本增量、思考增量、工具调用、用量统计、心跳等）。

**章节来源**
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/cursor/proxy.rs:61-135](file://server/src/api/cursor/proxy.rs#L61-L135)
- [server/src/api/cursor/bidi.rs:156-219](file://server/src/api/cursor/bidi.rs#L156-L219)
- [server/src/api/cursor/run_sse.rs:20-66](file://server/src/api/cursor/run_sse.rs#L20-L66)
- [server/src/cursor/protocol/connect.rs:63-123](file://server/src/cursor/protocol/connect.rs#L63-L123)
- [server/src/cursor/protocol/events.rs:12-175](file://server/src/cursor/protocol/events.rs#L12-L175)

## 架构总览
整体架构围绕“请求进入 -> 路由匹配 -> 协议适配 -> 本地执行或上游转发 -> 流式响应”展开。BidiAppend 是核心双向通道，RunSSE/RunInferenceSSE 提供流式输出，Proxy 作为安全网关统一转发。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Router as "Axum 路由器"
participant Handlers as "Cursor 处理器"
participant Proxy as "上游代理"
participant Bidi as "Bidi 解码/追加"
participant SSE as "SSE 流式输出"
participant Proto as "Connect 协议"
participant Events as "事件->Cursor消息"
Client->>Router : POST /aiserver.v1.BidiService/BidiAppend
Router->>Handlers : bidi_handler()
Handlers->>Bidi : decode(request)
Bidi-->>Handlers : DecodedAppend
Handlers->>Handlers : 路由决策(本地/上游)
alt 本地
Handlers->>Bidi : append(registry, decoded, parent)
Bidi-->>Handlers : BidiAppendResponse
Handlers-->>Client : application/proto
else 上游
Handlers->>Proxy : forward(request)
Proxy-->>Handlers : Response
Handlers-->>Client : Response
end
Client->>Router : POST /agent.v1.AgentService/RunSSE
Router->>Handlers : run_sse_handler()
Handlers->>SSE : stream()/upstream()
SSE->>Proto : encode/decode frames
SSE->>Events : 转换运行事件
SSE-->>Client : text/event-stream
```

**图表来源**
- [server/src/api/cursor/handlers.rs:198-233](file://server/src/api/cursor/handlers.rs#L198-L233)
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [server/src/api/cursor/bidi.rs:156-219](file://server/src/api/cursor/bidi.rs#L156-L219)
- [server/src/api/cursor/run_sse.rs:20-66](file://server/src/api/cursor/run_sse.rs#L20-L66)
- [server/src/cursor/protocol/connect.rs:63-123](file://server/src/cursor/protocol/connect.rs#L63-L123)
- [server/src/cursor/protocol/events.rs:12-175](file://server/src/cursor/protocol/events.rs#L12-L175)

## 详细组件分析

### 路由与请求处理中间件
- 路由注册
  - 健康检查：GET /__byok-api__/healthz
  - RunSSE：POST /agent.v1.AgentService/RunSSE
  - RunInferenceSSE：POST /aiserver.v1.InferenceService/RunInferenceSSE
  - BidiAppend：POST /aiserver.v1.BidiService/BidiAppend
  - 其他兼容端点：AvailableDocs、GetEffectiveUserPlugins、GetServerConfig、AvailableModels、WriteGitCommitMessage、IsConnected、GetDefaultModel*、AuthService/*、DashboardService/*、KnowledgeBase*、Analytics 等
- 中间件与层
  - DefaultBodyLimit::disable() 解除默认请求体大小限制
  - RequestDecompressionLayer 启用请求解压
  - Extension 注入 CursorProxy、KnowledgeService、FreeEntitlementCache、InferenceService
  - with_state 注入 TransportRegistry
  - fallback 与 method_not_allowed_fallback 统一转发至上游代理
- 请求体缓冲
  - buffered() 将请求体读取为 Bytes，便于后续协议解码与转发

```mermaid
flowchart TD
Start(["请求进入"]) --> Match["路由匹配"]
Match --> |RunSSE| SSEH["run_sse_handler"]
Match --> |RunInferenceSSE| InferenceH["run_inference_sse_handler"]
Match --> |BidiAppend| BidiH["bidi_handler"]
Match --> |其他| Compat["兼容端点"]
Match --> |未匹配| Fallback["fallback -> proxy.forward"]
SSEH --> Buffer["buffered() 读取请求体"]
InferenceH --> Buffer
BidiH --> Buffer
Buffer --> Decode["协议解码/路由决策"]
Decode --> Local{"本地?"}
Local --> |是| Append["bidi.append()"]
Local --> |否| Forward["proxy.forward()"]
Append --> Resp["application/proto 空响应"]
Forward --> Resp
```

**图表来源**
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/cursor/handlers.rs:198-233](file://server/src/api/cursor/handlers.rs#L198-L233)
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)

**章节来源**
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/cursor/handlers.rs:486-492](file://server/src/api/cursor/handlers.rs#L486-L492)

### 上游代理（Proxy）
- 功能
  - 统一转发至官方上游 https://api2.cursor.sh 或自定义 HTTPS 上游（通过 x-server-upstream-url 指定）
  - 清理逐跳头（Connection、Proxy-Authorization、TE、Trailer、Transfer-Encoding、Upgrade、keep-alive 等）
  - 支持流式转发（bytes_stream）与缓冲转发（to_bytes + bytes）
  - 记录方法、路径、状态码、耗时等日志
- 安全校验
  - 自定义上游必须为 HTTPS，且主机在白名单内
- 错误处理
  - 上游发送失败返回 Error，记录错误日志

```mermaid
flowchart TD
PStart(["forward_request"]) --> BuildURL["构造上游 URL"]
BuildURL --> CleanHeaders["移除逐跳头/Host/Upstream URL"]
CleanHeaders --> Send["reqwest 发送请求"]
Send --> Ok{"成功?"}
Ok --> |否| LogErr["记录错误并返回 Error"]
Ok --> |是| StreamResp["流式响应体"]
StreamResp --> CleanRespHeaders["清理响应逐跳头"]
CleanRespHeaders --> Return(["返回 Response"])
```

**图表来源**
- [server/src/api/cursor/proxy.rs:76-135](file://server/src/api/cursor/proxy.rs#L76-L135)
- [server/src/api/cursor/proxy.rs:181-197](file://server/src/api/cursor/proxy.rs#L181-L197)
- [server/src/api/cursor/proxy.rs:199-227](file://server/src/api/cursor/proxy.rs#L199-L227)

**章节来源**
- [server/src/api/cursor/proxy.rs:1-228](file://server/src/api/cursor/proxy.rs#L1-L228)

### Bidi 双向通信（append 流程）
- 解码
  - 从 BidiAppendRequest 中提取 request_id、append_seqno、data/data_binary
  - 支持原始字节或 hex 编码的 AgentClientMessage
- 路由决策
  - 若检测到 RunInference 启动消息且 conversation_id/model_id 有效，则进入推理服务流程
  - 否则根据 model_id 或 registry 状态决定本地或上游
- 追加命令
  - 获取或创建 TransportHandle，设置会话 ID 与父调用上下文
  - 对心跳消息直接发出 heartbeat 事件
  - 投递 Append 命令并返回空响应

```mermaid
sequenceDiagram
participant H as "handlers.bidi_handler"
participant B as "bidi.decode/append"
participant R as "TransportRegistry"
participant T as "TransportHandle"
H->>B : decode(request)
B-->>H : DecodedAppend
H->>R : get_or_create_for_append(request_id, replace_closing)
R-->>H : handle
H->>T : set_conversation_id/set_parent
H->>T : command(Append{seqno,message})
T-->>H : 完成
H-->>Client : application/proto 空响应
```

**图表来源**
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [server/src/api/cursor/bidi.rs:156-219](file://server/src/api/cursor/bidi.rs#L156-L219)

**章节来源**
- [server/src/api/cursor/bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)

### RunSSE 与 RunInferenceSSE 流式处理
- RunSSE
  - 本地：订阅 TransportHandle 输出，封装为 text/event-stream，检测 END_STREAM_FLAG 完成生命周期，记录追踪
  - 上游：透传上游响应体，使用 UpstreamRunGuard 完成上游资源释放
- RunInferenceSSE
  - 根据 InferenceRoute 选择上游转发或本地订阅
  - 本地：从 run.subscribe() 拉取帧，设置 connect-protocol-version=1，CACHE_CONTROL=no-cache
  - 上游：直接转发

```mermaid
sequenceDiagram
participant Client as "客户端"
participant H as "handlers.run_sse_handler"
participant S as "run_sse.stream/upstream"
participant T as "TransportHandle"
participant P as "Proxy"
Client->>H : POST /agent.v1.AgentService/RunSSE
H->>H : buffered()
H->>S : stream()/upstream()
alt 本地
S->>T : subscribe()
T-->>S : 帧流
S-->>Client : text/event-stream
else 上游
H->>P : forward()
P-->>H : Response
H->>S : upstream(registry, request_id, generation, response)
S-->>Client : 透传流
end
```

**图表来源**
- [server/src/api/cursor/handlers.rs:198-233](file://server/src/api/cursor/handlers.rs#L198-L233)
- [server/src/api/cursor/run_sse.rs:20-66](file://server/src/api/cursor/run_sse.rs#L20-L66)
- [server/src/api/cursor/run_sse.rs:127-162](file://server/src/api/cursor/run_sse.rs#L127-L162)

**章节来源**
- [server/src/api/cursor/run_sse.rs:1-233](file://server/src/api/cursor/run_sse.rs#L1-L233)
- [server/src/api/cursor/handlers.rs:198-233](file://server/src/api/cursor/handlers.rs#L198-L233)

### 协议适配层（OpenAI/Anthropic）与消息映射
- 协议识别与解析
  - 支持 Chat、Responses、Messages 三种协议，分别解析 messages/tools/instructions/max_output_tokens 等字段
  - Anthropic Messages 协议解析 system 与 messages，OpenAI Responses 解析 input 与 instructions
- 项目上下文与模型参数
  - 从 requested_model.parameters 解析 context 窗口大小
  - 构建 PromptSpec（instructions、tools），历史消息投影为 ProjectedMessage（含 assistant 文本、thinking、tool_calls、replay_state）
- 推理元数据
  - 根据模型类型（Anthropic/OpenAI）生成 prompt_model_metadata（vendor、prompt_version、is_claude_4x、is_gpt5_family 等）

```mermaid
flowchart TD
A["输入请求体"] --> B{"协议类型"}
B --> |Chat| C["parse_chat_messages + tools + max_completion_tokens"]
B --> |Responses| D["instructions + input + tools + max_output_tokens"]
B --> |Messages| E["system + parse_anthropic_messages + tools"]
C --> F["构建 PromptSpec + History"]
D --> F
E --> F
F --> G["requested_context_window 解析 context"]
G --> H["生成 RunInferenceRunReady 元数据"]
```

**图表来源**
- [server/src/api/byok/protocol.rs:44-70](file://server/src/api/byok/protocol.rs#L44-L70)
- [server/src/cursor/inference/project.rs:163-209](file://server/src/cursor/inference/project.rs#L163-L209)
- [server/src/cursor/inference/service.rs:294-327](file://server/src/cursor/inference/service.rs#L294-L327)

**章节来源**
- [server/src/api/byok/protocol.rs:44-70](file://server/src/api/byok/protocol.rs#L44-L70)
- [server/src/cursor/inference/project.rs:163-209](file://server/src/cursor/inference/project.rs#L163-L209)
- [server/src/cursor/inference/service.rs:294-327](file://server/src/cursor/inference/service.rs#L294-L327)

### 事件到 Cursor 消息的转换
- 文本与思考增量
  - TextDelta、ThinkingDelta 转换为 InteractionUpdate
- 工具调用
  - ToolCallStart/ToolCallArgumentsDelta/ToolCallEnd 映射为 PartialToolCallUpdate 与占位符
- 用量与回合结束
  - TurnEnded 携带输入/输出/缓存/推理 token 计数
  - TokenDelta 上报增量 token
- 心跳与摘要
  - Heartbeat、SummaryStarted/Delta/Completed 等事件
- 上下文注入状态
  - Queued/Rejected/Delivered 状态更新

```mermaid
classDiagram
class ModelEvent {
+TextDelta(text)
+ThinkingDelta(text)
+ToolCallStart(call_id,name)
+ToolCallArgumentsDelta(...)
+ToolCallEnd(...)
+Usage(...)
+Done(...)
}
class Events {
+response_event(event,model_call_id,dynamic_mcp) Option~AgentServerMessage~
+thinking_completed(elapsed) AgentServerMessage
+heartbeat() AgentServerMessage
+turn_ended(usage) AgentServerMessage
+token_delta(tokens) AgentServerMessage
+summary_started() AgentServerMessage
+summary_delta(summary) AgentServerMessage
+summary_completed() AgentServerMessage
+context_injection_queued(id) AgentServerMessage
+context_injection_rejected(id,reason) AgentServerMessage
+context_injection_delivered(id,batch_id,delivered_at_ms) AgentServerMessage
+user_message_appended(user_message) AgentServerMessage
}
ModelEvent --> Events : "转换为 AgentServerMessage"
```

**图表来源**
- [server/src/cursor/protocol/events.rs:12-175](file://server/src/cursor/protocol/events.rs#L12-L175)

**章节来源**
- [server/src/cursor/protocol/events.rs:1-175](file://server/src/cursor/protocol/events.rs#L1-L175)

## 依赖关系分析
- 模块耦合
  - handlers 依赖 proxy、bidi、run_sse、inference_service、transport_registry
  - bidi 依赖 protocol.proto、events、transport
  - run_sse 依赖 protocol.connect、services.observability、transport
  - proxy 依赖 network_clients、local_app.proxy_host_allowed
- 外部依赖
  - reqwest 用于上游 HTTP 请求
  - prost 用于 Protobuf 编解码
  - tokio/tokio_stream 用于异步流处理

```mermaid
graph LR
Handlers["handlers.rs"] --> Proxy["proxy.rs"]
Handlers --> Bidi["bidi.rs"]
Handlers --> RunSSE["run_sse.rs"]
Bidi --> Connect["connect.rs"]
RunSSE --> Connect
RunSSE --> Events["events.rs"]
Handlers --> Inference["service.rs"]
Inference --> Project["project.rs"]
```

**图表来源**
- [server/src/api/cursor/handlers.rs:1-175](file://server/src/api/cursor/handlers.rs#L1-L175)
- [server/src/api/cursor/bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [server/src/api/cursor/run_sse.rs:1-233](file://server/src/api/cursor/run_sse.rs#L1-L233)
- [server/src/cursor/protocol/connect.rs:1-123](file://server/src/cursor/protocol/connect.rs#L1-L123)
- [server/src/cursor/protocol/events.rs:1-175](file://server/src/cursor/protocol/events.rs#L1-L175)
- [server/src/cursor/inference/service.rs:294-327](file://server/src/cursor/inference/service.rs#L294-L327)
- [server/src/cursor/inference/project.rs:163-209](file://server/src/cursor/inference/project.rs#L163-L209)

**章节来源**
- [server/src/api/cursor/handlers.rs:1-175](file://server/src/api/cursor/handlers.rs#L1-L175)
- [server/src/api/cursor/proxy.rs:1-228](file://server/src/api/cursor/proxy.rs#L1-L228)
- [server/src/api/cursor/bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [server/src/api/cursor/run_sse.rs:1-233](file://server/src/api/cursor/run_sse.rs#L1-L233)

## 性能考虑
- 流式传输
  - 上游代理使用 bytes_stream 进行零拷贝流式转发，避免全量缓冲
  - RunSSE/RunInferenceSSE 使用 async_stream 与 mpsc 通道，边生产边消费
- 连接池与客户端复用
  - CursorProxy 通过 NetworkClients 获取 reqwest::Client，建议复用连接池以减少握手开销
- 超时控制
  - 上游请求失败记录 elapsed_ms，建议在 reqwest 配置连接/读写超时
  - SSE 流在 Drop 中完成生命周期，防止资源泄漏
- 头部清理
  - 移除逐跳头与 keep-alive，避免中间代理干扰
- 监控与追踪
  - TraceStreamSink 将分片与结束事件发送到 CursorTraceRecorder，便于观测与排障

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 常见错误
  - BidiAppend 缺少 request_id 或 data/data_binary 冲突：返回 Protocol 错误
  - 上游 URL 非法或非 HTTPS：返回 Protocol 错误
  - 上游请求失败：记录错误日志并返回 Error
  - SSE 流提前丢弃：TraceStreamSink 记录 finish 错误
- 诊断要点
  - 检查 x-parent-agent-tool-call-id 是否合法
  - 确认路由决策是否正确（本地 vs 上游）
  - 查看 CONNECT 协议帧是否完整（END_STREAM_FLAG、长度校验）
  - 观察 TraceStreamSink 的 source 与 error 信息

**章节来源**
- [server/src/api/cursor/handlers.rs:486-492](file://server/src/api/cursor/handlers.rs#L486-L492)
- [server/src/api/cursor/proxy.rs:181-197](file://server/src/api/cursor/proxy.rs#L181-L197)
- [server/src/api/cursor/proxy.rs:106-118](file://server/src/api/cursor/proxy.rs#L106-L118)
- [server/src/api/cursor/run_sse.rs:211-219](file://server/src/api/cursor/run_sse.rs#L211-L219)
- [server/src/cursor/protocol/connect.rs:95-123](file://server/src/cursor/protocol/connect.rs#L95-L123)

## 结论
Cursor 代理 API 通过 Axum 路由与中间件实现了高内聚的请求处理链路，结合 Bidi 协议适配与 SSE 流式输出，提供了稳定可靠的双向通信能力。上游代理在安全与性能之间取得平衡，协议适配层屏蔽了 OpenAI/Anthropic 的差异，事件系统确保运行时状态准确映射到 Cursor 客户端。通过合理的连接池、超时与追踪机制，系统在大规模并发场景下具备良好的可扩展性与可观测性。