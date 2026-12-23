# API 参考文档

<cite>
**本文引用的文件**
- [server/src/api/mod.rs](file://server/src/api/mod.rs)
- [server/src/api/router.rs](file://server/src/api/router.rs)
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/api/cursor/handlers.rs](file://server/src/api/cursor/handlers.rs)
- [server/src/api/cursor/bidi.rs](file://server/src/api/cursor/bidi.rs)
- [server/src/api/cursor/proxy.rs](file://server/src/api/cursor/proxy.rs)
- [server/src/bin/cursor-server.rs](file://server/src/bin/cursor-server.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细接口说明](#详细接口说明)
6. [依赖关系分析](#依赖关系分析)
7. [性能与限流](#性能与限流)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：客户端集成与调试](#附录客户端集成与调试)

## 简介
本参考文档面向 cursor-byok 的对外 API，覆盖三类公共接口：
- Cursor 代理 API：以 gRPC/HTTP 形式转发 Cursor 官方协议（RunSSE、BidiAppend、Inference SSE 等），并在本地 BYOK 模型与上游之间进行路由。
- BYOK 管理 API：OpenAI/Anthropic 兼容的聊天补全接口，用于将外部模型接入 Cursor Agent 能力。
- 控制 API：健康检查、账号信息、可用模型、知识库等辅助接口。

文档包含 HTTP 方法、URL 模式、请求/响应格式、认证方式、错误处理、协议转换逻辑、消息格式定义、WebSocket/SSE 连接处理、版本兼容性、限流策略与安全考虑，并提供客户端集成指南和调试方法。

## 项目结构
服务入口与路由装配位于 server 模块中：
- 进程入口负责初始化日志与启动应用。
- API 层按功能划分为 byok、cursor 两个子模块，并通过顶层 router 组装。
- Cursor 代理层提供 RunSSE、BidiAppend、Inference SSE 等端点，并支持向上游 Cursor 服务的透明转发。
- BYOK 层提供 OpenAI Chat Completions、Responses 以及 Anthropic Messages 兼容接口，完成协议解析、鉴权、流式输出与工具调用映射。

```mermaid
graph TB
A["进程入口<br/>cursor-server.rs"] --> B["API 路由装配<br/>api/router.rs"]
B --> C["Cursor 代理路由<br/>api/cursor/handlers.rs"]
B --> D["BYOK 兼容路由<br/>api/byok/mod.rs"]
C --> E["BidiAppend 解码与路由<br/>api/cursor/bidi.rs"]
C --> F["上游转发器<br/>api/cursor/proxy.rs"]
D --> G["协议解析<br/>api/byok/protocol.rs"]
D --> H["输出适配<br/>api/byok/output.rs"]
```

**图示来源**
- [server/src/bin/cursor-server.rs:1-16](file://server/src/bin/cursor-server.rs#L1-L16)
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)
- [server/src/api/cursor/handlers.rs:1-175](file://server/src/api/cursor/handlers.rs#L1-L175)
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)
- [server/src/api/byok/protocol.rs:1-88](file://server/src/api/byok/protocol.rs#L1-L88)
- [server/src/api/byok/output.rs:1-254](file://server/src/api/byok/output.rs#L1-L254)
- [server/src/api/cursor/bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [server/src/api/cursor/proxy.rs:1-228](file://server/src/api/cursor/proxy.rs#L1-L228)

**章节来源**
- [server/src/bin/cursor-server.rs:1-16](file://server/src/bin/cursor-server.rs#L1-L16)
- [server/src/api/mod.rs:1-8](file://server/src/api/mod.rs#L1-L8)
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)

## 核心组件
- 路由装配：顶层 router 组合 Cursor 代理路由；BYOK 路由在 byok 模块内独立注册。
- Cursor 代理：
  - RunSSE：根据请求 ID 选择本地或上游，返回事件流。
  - BidiAppend：解析有序追加消息，维护会话上下文，决定本地 BYOK 或上游转发。
  - Inference SSE：推理流式接口，支持本地执行或透传上游。
- BYOK 兼容接口：
  - 鉴权：支持 Authorization: Bearer 或 x-api-key，校验外部 API 开关与密钥。
  - 协议解析：Chat Completions、Responses、Messages 三种协议统一转换为内部 ModelRequest。
  - 输出适配：将内部 ProviderStream 事件转换为各协议的 JSON/SSE 片段。

**章节来源**
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

## 架构总览
下图展示从客户端到 BYOK 模型的上游调用的整体流程，包括协议转换、鉴权、流式输出与错误处理。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Router as "API 路由"
participant Byok as "BYOK 处理器"
participant Proto as "协议解析"
participant Prov as "Provider 流"
participant Out as "输出适配"
participant Up as "上游模型 API"
Client->>Router : POST /byok/v1/chat/completions
Router->>Byok : 分发请求
Byok->>Byok : 鉴权(密钥/开关)
Byok->>Proto : 解析请求体(model, messages/tools/stream)
Proto-->>Byok : 内部 ModelRequest + stream 标志
Byok->>Prov : stream(invocation, cancel)
alt 非流式
Prov-->>Out : 聚合事件
Out-->>Client : 完整 JSON 响应
else 流式
Prov-->>Out : 事件流
Out-->>Client : SSE 片段(JSON)
end
Note over Up : 若启用原生直转且 provider 类型匹配，则直接转发上游
```

**图示来源**
- [server/src/api/byok/mod.rs:104-201](file://server/src/api/byok/mod.rs#L104-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

## 详细接口说明

### Cursor 代理 API
- 健康检查
  - 方法/路径：GET /__byok-api__/healthz
  - 响应：204 No Content
  - 用途：服务存活探针
- RunSSE
  - 方法/路径：POST /agent.v1.AgentService/RunSSE
  - 内容类型：application/proto
  - 请求体：BidiRequestId（protobuf）
  - 行为：根据 request_id 选择本地 BYOK 或上游 Cursor；本地返回事件流，上游透传
  - 关键头：无特殊要求
  - 错误：协议解析失败、路由缺失时返回错误
- Inference SSE
  - 方法/路径：POST /aiserver.v1.InferenceService/RunInferenceSSE
  - 内容类型：text/event-stream
  - 请求体：BidiRequestId（protobuf）
  - 行为：推理流式接口，本地执行或透传上游
  - 关键头：connect-protocol-version=1
- BidiAppend
  - 方法/路径：POST /aiserver.v1.BidiService/BidiAppend
  - 内容类型：application/proto
  - 请求体：BidiAppendRequest（protobuf），data 或 data_binary 二选一
  - 行为：解析追加消息，维护会话顺序；首次消息携带 model_id 决定本地 BYOK 或上游；心跳消息触发心跳事件
  - 关键头：x-parent-agent-tool-call-id（可选，用于父级工具调用关联）
  - 错误：缺少 request_id、hex 无效、同时存在 data 与 data_binary、首次未选择模型等
- 其他 Cursor 兼容端点
  - AvailableDocs、EffectiveUserPlugins、UserPrivacyMode、UpdateConversationMetadata、GetServerConfig、AvailableModels、UsableModels、WriteGitCommitMessage、IsConnected、DefaultModelForCli、DefaultModel、DefaultModelNudgeData、AuthService 系列、DashboardService 系列、KnowledgeBase*、Analytics Bootstrap、Stripe Profile、Tab 路由等
  - 这些端点由 handlers 路由注册，部分走本地服务实现，部分通过 proxy 转发至上游

**章节来源**
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/cursor/handlers.rs:177-196](file://server/src/api/cursor/handlers.rs#L177-L196)
- [server/src/api/cursor/handlers.rs:198-278](file://server/src/api/cursor/handlers.rs#L198-L278)
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [server/src/api/cursor/bidi.rs:156-219](file://server/src/api/cursor/bidi.rs#L156-L219)

### BYOK 管理 API
- 列出模型
  - 方法/路径：GET /byok/v1/models
  - 认证：Authorization: Bearer <key> 或 x-api-key: <key>；需开启 external API
  - 响应：{"object":"list","data":[{"id":"group/model_id","object":"model","created":0,"owned_by":"cursor-byok","name":"显示名"},...]}
  - 错误：外部 API 禁用返回 403；读取配置冲突返回 409
- 聊天补全（OpenAI Chat Completions）
  - 方法/路径：POST /byok/v1/chat/completions
  - 认证：同上
  - 请求体关键字段：model（必填）、messages（数组）、tools（可选）、max_tokens/max_completion_tokens（可选）、stream（可选）
  - 响应：非流式返回 chat.completion；流式返回 SSE 片段（message、usage、[DONE]）
  - 错误：缺少 model 返回 400；模型不存在返回 404；上游错误返回 502；协议解析错误返回 400
- 响应接口（OpenAI Responses）
  - 方法/路径：POST /byok/v1/responses
  - 认证：同上
  - 请求体关键字段：model（必填）、input（文本或数组）、instructions（可选）、tools（可选）、max_output_tokens（可选）、stream（可选）
  - 响应：非流式返回 response；流式返回 SSE 事件（response.created/in_progress、output_text.delta、function_call_arguments.*、response.completed）
  - 错误：input 必填校验失败返回 400；其他错误同聊天补全
- 消息接口（Anthropic Messages）
  - 方法/路径：POST /byok/v1/messages
  - 认证：同上
  - 请求体关键字段：model（必填）、system（可选）、messages（数组）、tools（可选）、max_tokens（可选）、stream（可选）
  - 响应：非流式返回 message；流式返回 SSE 事件（content_block_start/delta/stop、message_delta/message_stop）
  - 错误：content 必填校验失败返回 400；其他错误同聊天补全

#### 认证与鉴权
- 外部 API 开关：若 settings.enabled=false，所有 BYOK 接口返回 403
- 密钥校验：优先 Authorization: Bearer，其次 x-api-key；使用常量时间比较防止时序攻击
- 错误码：
  - 401：invalid API key
  - 403：external API is disabled
  - 400：参数校验失败（如 model 为空、协议字段缺失）
  - 404：model not found
  - 502：上游转发失败或 Provider 错误

#### 协议转换与消息格式
- 协议枚举：Chat、Responses、Messages
- 解析要点：
  - Chat：messages 数组，role 支持 system/developer/user/assistant/tool；tool_calls 映射为内部 ToolCallContent
  - Responses：input 可为字符串或数组；function_call/function_call_output 映射为 assistant/tool 消息
  - Messages：system 支持字符串或 parts；blocks 支持 text/image/tool_use/tool_result
  - tools：name、description、parameters/input_schema 统一为 ToolDefinition
- 输出适配：
  - Chat：choices[].message.tool_calls、usage.prompt_tokens/completion_tokens/total_tokens
  - Responses：output 数组（message、function_call）、usage.input_tokens/output_tokens/total_tokens
  - Messages：content 数组（text、tool_use）、stop_reason、usage.input_tokens/output_tokens/cache_*

```mermaid
flowchart TD
Start(["进入 generate"]) --> Auth["鉴权(开关+密钥)"]
Auth --> |失败| ErrAuth["返回 401/403"]
Auth --> |成功| ParseModel["提取 model 并查找内部模型"]
ParseModel --> |未找到| Err404["返回 404"]
ParseModel --> NativeCheck{"是否启用原生直转且 provider 类型匹配?"}
NativeCheck --> |是| NativeForward["直接转发上游"]
NativeCheck --> |否| ParseBody["解析协议(Chat/Responses/Messages)"]
ParseBody --> |失败| Err400["返回 400"]
ParseBody --> BuildReq["构建 ModelRequest + call/run/conversation id"]
BuildReq --> Stream{"stream 标志?"}
Stream --> |否| Complete["聚合 ProviderStream 事件"]
Complete --> RespComplete["输出完整 JSON"]
Stream --> |是| Streamed["SSE 事件流"]
Streamed --> RespStream["逐条推送 JSON 片段"]
```

**图示来源**
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

**章节来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:53-102](file://server/src/api/byok/mod.rs#L53-L102)
- [server/src/api/byok/mod.rs:104-201](file://server/src/api/byok/mod.rs#L104-L201)
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/protocol.rs:178-472](file://server/src/api/byok/protocol.rs#L178-L472)
- [server/src/api/byok/output.rs:71-162](file://server/src/api/byok/output.rs#L71-L162)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

### 控制 API
- 健康检查：GET /__byok-api__/healthz → 204
- 账号相关：AuthService/GetEmail、GetUserMeta、DashboardService/GetMe、GetTeams、GetUserProfile、GetCurrentPeriodUsage、GetUsageLimitStatusAndActiveGrants
- 服务器配置：AiService/GetServerConfig、ServerConfigService/GetServerConfig
- 模型目录：AiService/AvailableModels、AgentService/GetUsableModels、AiService/GetDefaultModel、GetDefaultModelForCli、GetDefaultModelNudgeData
- 知识库：AiService/KnowledgeBaseAdd/List/Update/Remove
- 分析：Bootstrap Statsig
- Stripe 资料：/auth/full_stripe_profile、/auth/stripe_profile
- Tab 路由：合并 tab::router()
- 注意：以上端点由 handlers 路由注册，部分走本地服务实现，部分通过 proxy 转发至上游

**章节来源**
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)

## 依赖关系分析
- 路由装配依赖 TransportRegistry 与 NetworkClients，分别用于本地传输管理与上游网络客户端。
- BYOK 模块依赖 Store、PluginRegistry、Provider 抽象，完成模型列表、插件模型、Provider 流式调用。
- Cursor 代理模块依赖 knowledge、analytics、account、model_catalog、server_config、tab 等服务，以及 proxy 转发器。
- BidiAppend 解码依赖 protobuf 定义，解析 AgentClientMessage 并提取 model_id、conversation_id、trace 元数据。

```mermaid
graph LR
Router["api/router.rs"] --> CursorHandlers["api/cursor/handlers.rs"]
Router --> ByokMod["api/byok/mod.rs"]
ByokMod --> ByokProtocol["api/byok/protocol.rs"]
ByokMod --> ByokOutput["api/byok/output.rs"]
CursorHandlers --> Bidi["api/cursor/bidi.rs"]
CursorHandlers --> Proxy["api/cursor/proxy.rs"]
```

**图示来源**
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)
- [server/src/api/cursor/handlers.rs:1-175](file://server/src/api/cursor/handlers.rs#L1-L175)
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)
- [server/src/api/byok/protocol.rs:1-88](file://server/src/api/byok/protocol.rs#L1-L88)
- [server/src/api/byok/output.rs:1-254](file://server/src/api/byok/output.rs#L1-L254)
- [server/src/api/cursor/bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [server/src/api/cursor/proxy.rs:1-228](file://server/src/api/cursor/proxy.rs#L1-L228)

**章节来源**
- [server/src/api/router.rs:1-8](file://server/src/api/router.rs#L1-L8)
- [server/src/api/cursor/handlers.rs:32-175](file://server/src/api/cursor/handlers.rs#L32-L175)
- [server/src/api/byok/mod.rs:26-51](file://server/src/api/byok/mod.rs#L26-L51)

## 性能与限流
- 流式处理：BYOK 输出使用 SSE 流式推送，避免大对象内存占用；ProviderStream 事件逐步消费。
- 上游转发：proxy 使用 reqwest 流式 body，减少缓冲开销；移除 hop-by-hop 头部，确保中间代理正确转发。
- 限流策略：当前代码未实现显式限流；建议在生产环境结合网关或中间件实现速率限制与配额控制。
- 压缩与解码：handlers 启用 RequestDecompressionLayer，支持客户端发送压缩请求体。

**章节来源**
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)
- [server/src/api/cursor/proxy.rs:76-135](file://server/src/api/cursor/proxy.rs#L76-L135)
- [server/src/api/cursor/handlers.rs:164-175](file://server/src/api/cursor/handlers.rs#L164-L175)

## 故障排查指南
- 常见错误码与原因：
  - 400：参数缺失或格式错误（如 model 为空、messages 非数组、content 缺失、hex 无效）
  - 401：API Key 无效或未提供
  - 403：外部 API 未启用
  - 404：模型未找到
  - 502：上游转发失败或 Provider 错误
- 诊断步骤：
  - 检查 Authorization 或 x-api-key 是否正确
  - 确认 external API 已启用
  - 验证 model 是否存在于 /byok/v1/models
  - 查看上游转发日志（proxy 记录 method/path/status/elapsed_ms）
  - 对于 BidiAppend，确认 request_id 与 data/data_binary 二选一，首次消息携带 model_id

**章节来源**
- [server/src/api/byok/mod.rs:53-102](file://server/src/api/byok/mod.rs#L53-L102)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [server/src/api/cursor/proxy.rs:76-135](file://server/src/api/cursor/proxy.rs#L76-L135)

## 结论
cursor-byok 提供了完整的 Cursor 代理与 BYOK 兼容接口，支持 OpenAI Chat Completions、Responses 与 Anthropic Messages 协议，具备鉴权、协议转换、流式输出与上游转发能力。生产部署建议补充限流、审计与监控，并结合客户端 SDK 进行稳定集成。

## 附录：客户端集成与调试
- 客户端集成要点：
  - 设置 Authorization: Bearer 或 x-api-key
  - 使用 /byok/v1/models 获取可用模型列表
  - 根据协议选择 /byok/v1/chat/completions、/byok/v1/responses、/byok/v1/messages
  - 流式场景监听 SSE 事件，处理 usage 与 finish_reason
- 调试工具：
  - curl 示例（非流式）：
    - GET /byok/v1/models
    - POST /byok/v1/chat/completions（JSON 体）
  - 流式调试：
    - 使用支持 SSE 的客户端或浏览器开发者工具观察事件流
  - 上游转发日志：
    - 查看 proxy 日志中的 method/path/status/elapsed_ms
  - 协议校验：
    - 对 BidiAppend，确保 data 或 data_binary 二选一，request_id 非空

**章节来源**
- [server/src/api/byok/mod.rs:104-201](file://server/src/api/byok/mod.rs#L104-L201)
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/cursor/handlers.rs:288-464](file://server/src/api/cursor/handlers.rs#L288-L464)
- [server/src/api/cursor/proxy.rs:76-135](file://server/src/api/cursor/proxy.rs#L76-L135)