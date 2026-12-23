# 响应 API

<cite>
**本文引用的文件**
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/api/byok/direct.rs](file://server/src/api/byok/direct.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与流式传输](#性能与流式传输)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：请求与响应规范、集成示例与迁移指南](#附录请求与响应规范集成示例与迁移指南)

## 简介
本接口文档聚焦于 BYOK（Bring Your Own Key）外部兼容 API 中的 POST /byok/v1/responses 端点，该端点实现 Anthropic 兼容协议的消息处理、上下文管理与会话状态维护，并支持非流式与流式两种数据传输模式。同时，文档也说明其与 Chat Completions API 的差异及迁移建议，帮助开发者快速从 Chat Completions 迁移至 Responses 协议。

## 项目结构
BYOK 外部 API 路由集中在 byok 模块中，提供三个主要端点：
- /byok/v1/chat/completions：OpenAI Chat Completions 兼容
- /byok/v1/responses：OpenAI Responses 兼容（内部映射到 Anthropic 协议）
- /byok/v1/messages：Anthropic Messages 兼容

其中 /byok/v1/responses 通过统一的 generate 流程进行鉴权、模型解析、协议转换、调用 Provider 流式输出，并最终按目标协议格式返回结果。

```mermaid
graph TB
A["客户端"] --> B["路由: /byok/v1/responses"]
B --> C["鉴权: authorized()"]
C --> D["模型解析: models::list()"]
D --> E{"是否原生转发?"}
E -- "是" --> F["NativeForwarder.forward()"]
E -- "否" --> G["protocol::parse() 转换为 ModelRequest"]
G --> H["Provider.stream() 流式调用"]
H --> I{"stream=true?"}
I -- "是" --> J["output::streamed() SSE 事件"]
I -- "否" --> K["output::complete() 聚合为完整响应"]
```

**图表来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:122-201](file://server/src/api/byok/mod.rs#L122-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)

**章节来源**
- [server/src/api/byok/mod.rs:1-202](file://server/src/api/byok/mod.rs#L1-L202)

## 核心组件
- 路由与鉴权：router() 注册 /byok/v1/responses；authorized() 校验外部 API 开关与密钥（Authorization/Bearer 或 x-api-key）。
- 协议解析：protocol::parse() 将不同协议的请求体解析为内部 ModelRequest，包含 instructions、tools、history、model 等。
- 输出格式化：output::complete()/streamed() 将 Provider 的 ModelEvent 序列化为目标协议（Chat/Responses/Messages）的 JSON 或 SSE 事件。
- 原生转发：direct::NativeForwarder.forward() 在匹配条件下直接透传上游 HTTP 请求，保留上游协议与头部。

**章节来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)

## 架构总览
POST /byok/v1/responses 的处理流程如下：
1. 鉴权：检查 external API 设置与 API Key。
2. 模型解析：根据 public model id 查找 internal model，必要时使用 NativeForwarder 直连上游。
3. 协议转换：将 Responses 请求体转换为内部 ModelRequest（含 instructions、tools、history）。
4. Provider 调用：通过 Provider.stream() 获取 ModelEvent 流。
5. 输出：根据 stream 标志选择 complete 或 streamed 输出。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Router as "路由 /byok/v1/responses"
participant Auth as "鉴权"
participant Models as "模型列表"
participant Proto as "协议解析"
participant Prov as "Provider.stream()"
participant Out as "输出格式化"
Client->>Router : POST /byok/v1/responses {body}
Router->>Auth : authorized(headers)
Auth-->>Router : OK
Router->>Models : list(store, plugins)
Models-->>Router : models[]
Router->>Proto : parse(Protocol : : Responses, body)
Proto-->>Router : ParsedRequest
Router->>Prov : stream(invocation, cancellation)
Prov-->>Out : ModelEvent 流
Out-->>Client : 完整JSON 或 SSE 事件
```

**图表来源**
- [server/src/api/byok/mod.rs:122-201](file://server/src/api/byok/mod.rs#L122-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

## 详细组件分析

### 端点：POST /byok/v1/responses
- 路由定义：由 router() 注册，调用 responses() 处理器。
- 鉴权：authorized() 读取外部 API 设置，校验 Authorization 或 x-api-key。
- 生成流程：responses() 调用 generate()，传入 Protocol::Responses。
- 模型解析：generate() 从 body.model 获取 public_model_id，查询 models::list()，若命中 native 配置则走 direct::forward()，否则继续 protocol::parse()。
- 调用 Provider：构造 ModelInvocation，调用 provider.stream()。
- 输出：根据 parsed.stream 选择 output::streamed() 或 output::complete()。

```mermaid
flowchart TD
Start(["进入 responses()"]) --> Auth["authorized(headers)"]
Auth --> |失败| ErrResp["返回错误响应"]
Auth --> |成功| Gen["generate(state, headers, body, Protocol::Responses)"]
Gen --> ParseModel["解析 public_model_id 并查询 models"]
ParseModel --> NativeCheck{"native 可用且类型匹配?"}
NativeCheck --> |是| Forward["direct::forward() 透传上游"]
NativeCheck --> |否| ParseProto["protocol::parse() 转为 ModelRequest"]
ParseProto --> StreamCall["provider.stream() 获取事件流"]
StreamCall --> StreamFlag{"stream=true?"}
StreamFlag --> |是| SSE["output::streamed() 发送SSE"]
StreamFlag --> |否| Complete["output::complete() 聚合响应"]
SSE --> End(["结束"])
Complete --> End
ErrResp --> End
```

**图表来源**
- [server/src/api/byok/mod.rs:122-201](file://server/src/api/byok/mod.rs#L122-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)

**章节来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:122-201](file://server/src/api/byok/mod.rs#L122-L201)

### 协议解析：Responses 输入与工具
- 指令字段：instructions 来自 body.instructions。
- 输入处理：input 可为字符串或数组；数组项支持 user/assistant 消息、function_call、function_call_output。
- 工具定义：tools 数组，name/description/parameters 或 input_schema。
- 最大输出：max_output_tokens 映射到内部 model.max_output_tokens。
- 历史消息：解析为 ProjectedMessage 列表，包含文本、图片、工具调用与工具结果。

```mermaid
classDiagram
class ParsedRequest {
+public_model_id : String
+request : ModelRequest
+stream : bool
}
class PromptSpec {
+instructions : String
+tools : Vec~ToolDefinition~
}
class ModelSpec {
+model_id : String
+max_output_tokens : u64
}
class ProjectedMessage {
+message_id : String
+role : Role
+content : ProjectedContent
}
class ToolDefinition {
+name : String
+description : String
+parameters : Value
}
ParsedRequest --> PromptSpec : "包含"
ParsedRequest --> ModelSpec : "包含"
ParsedRequest --> ProjectedMessage : "history[]"
PromptSpec --> ToolDefinition : "tools[]"
```

**图表来源**
- [server/src/api/byok/protocol.rs:29-88](file://server/src/api/byok/protocol.rs#L29-L88)
- [server/src/api/byok/protocol.rs:274-324](file://server/src/api/byok/protocol.rs#L274-L324)
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

**章节来源**
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/protocol.rs:274-324](file://server/src/api/byok/protocol.rs#L274-L324)
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

### 输出格式化：Responses 完整与流式
- 完整响应：output::complete() 聚合所有 ModelEvent，构建 response 对象，包含 output 数组（message、function_call）、usage 统计。
- 流式事件：output::streamed() 发送 SSE 事件，包括 response.created、response.in_progress、response.output_item.added、response.content_part.added、response.output_text.delta、response.function_call_arguments.delta、response.completed 等。
- 工具调用：ToolCallStart/ArgumentsDelta/End 分别对应 function_call 的开始、参数增量与完成。
- 使用量：usage_json() 按协议差异输出 input/output/total 及缓存、推理 token 细节。

```mermaid
sequenceDiagram
participant Out as "output : : streamed()"
participant Prov as "ProviderStream"
participant Client as "客户端"
Out->>Client : event="response.created"
Out->>Client : event="response.in_progress"
loop 每个 ModelEvent
Prov-->>Out : TextStart/TextDelta/ToolCallStart/...
Out->>Client : event="response.output_item.added"
Out->>Client : event="response.content_part.added"
Out->>Client : event="response.output_text.delta"
Out->>Client : event="response.function_call_arguments.delta"
end
Out->>Client : event="response.completed"
```

**图表来源**
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)
- [server/src/api/byok/output.rs:315-379](file://server/src/api/byok/output.rs#L315-L379)

**章节来源**
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/output.rs:315-379](file://server/src/api/byok/output.rs#L315-L379)

### 原生转发：Anthropic Messages 直连
- 条件：当 native forwarder 存在且协议类型与模型配置一致时，直接透传上游 HTTP 请求。
- 头部处理：注入 x-api-key 与 anthropic-version（默认 2023-06-01），过滤敏感头。
- 流式：对上游 SSE 流进行透传，记录 usage 与 finish reason。

```mermaid
flowchart TD
Start(["direct::forward()"]) --> BuildHeaders["构建上游头部<br/>x-api-key / anthropic-version"]
BuildHeaders --> SendReq["HTTP POST 上游 URL"]
SendReq --> IsStream{"stream=true?"}
IsStream --> |是| StreamResp["透传上游字节流<br/>记录usage/finish"]
IsStream --> |否| BytesResp["读取完整响应<br/>解析usage/finish"]
StreamResp --> End(["返回响应"])
BytesResp --> End
```

**图表来源**
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)

**章节来源**
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)

## 依赖关系分析
- 路由层：mod.rs 负责路由注册、鉴权、模型解析、调用 Provider 与输出格式化。
- 协议层：protocol.rs 负责不同协议（Chat/Responses/Messages）的请求解析与内部模型映射。
- 输出层：output.rs 负责将 Provider 事件转换为目标协议输出（完整 JSON 或 SSE 事件）。
- 转发层：direct.rs 负责原生协议透传，保持上游头部与流式行为。
- 模型层：models.rs 负责列出可用模型（配置与插件模型），生成公开 ID 与显示名称。

```mermaid
graph LR
Mod["mod.rs"] --> Proto["protocol.rs"]
Mod --> Out["output.rs"]
Mod --> Direct["direct.rs"]
Mod --> Models["models.rs"]
Proto --> Output["output.rs"]
Direct --> Store["Store"]
Direct --> Network["NetworkClients"]
```

**图表来源**
- [server/src/api/byok/mod.rs:1-202](file://server/src/api/byok/mod.rs#L1-L202)
- [server/src/api/byok/protocol.rs:1-472](file://server/src/api/byok/protocol.rs#L1-L472)
- [server/src/api/byok/output.rs:1-445](file://server/src/api/byok/output.rs#L1-L445)
- [server/src/api/byok/direct.rs:1-380](file://server/src/api/byok/direct.rs#L1-L380)
- [server/src/api/byok/models.rs:1-67](file://server/src/api/byok/models.rs#L1-L67)

**章节来源**
- [server/src/api/byok/mod.rs:1-202](file://server/src/api/byok/mod.rs#L1-L202)
- [server/src/api/byok/protocol.rs:1-472](file://server/src/api/byok/protocol.rs#L1-L472)
- [server/src/api/byok/output.rs:1-445](file://server/src/api/byok/output.rs#L1-L445)
- [server/src/api/byok/direct.rs:1-380](file://server/src/api/byok/direct.rs#L1-L380)
- [server/src/api/byok/models.rs:1-67](file://server/src/api/byok/models.rs#L1-L67)

## 性能与流式传输
- 流式优化：output::streamed() 使用 SSE 事件逐步推送文本与工具调用增量，减少首字节延迟。
- 取消令牌：CancellationToken 用于在连接关闭或错误时及时中断 Provider 流。
- 空闲超时：direct::stream_response() 对上游流设置 idle timeout，避免长时间无数据占用资源。
- 使用量统计：usage_json() 按协议差异输出缓存与推理 token，便于计费与监控。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 鉴权失败：检查 external API 是否启用以及 Authorization/Bearer 或 x-api-key 是否正确。
- 模型未找到：确认 body.model 的 public_model_id 是否在 models::list() 返回中。
- 协议解析错误：确保 input 与 messages 符合 Responses 协议要求，至少一条输入消息。
- 上游错误：direct::forward() 会记录 upstream error 事件，检查上游返回状态码与错误信息。
- 流式中断：检查 CancellationToken 与 SSE 事件是否正常结束（response.completed 或 [DONE]）。

**章节来源**
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/mod.rs:147-179](file://server/src/api/byok/mod.rs#L147-L179)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/direct.rs:147-200](file://server/src/api/byok/direct.rs#L147-L200)

## 结论
POST /byok/v1/responses 提供了 Anthropic 兼容的 Responses 协议实现，支持完整的消息处理、上下文管理与会话状态维护，并通过流式 SSE 提升实时性。相比 Chat Completions，Responses 更强调结构化输出与工具调用的显式表示，适合需要精细控制输出结构与工具交互的场景。迁移时应关注 input/instructions/tools 字段差异与输出 item 类型变化。

[本节为总结，不直接分析具体文件]

## 附录：请求与响应规范、集成示例与迁移指南

### 请求格式（POST /byok/v1/responses）
- 必需字段
  - model：公开模型 ID（public_model_id），需存在于 models::list() 返回。
  - input：字符串或数组；数组项支持 user/assistant 消息、function_call、function_call_output。
  - tools：可选，工具定义数组，包含 name/description/parameters 或 input_schema。
  - max_output_tokens：可选，最大输出 token 数。
  - stream：可选，布尔值，决定是否使用 SSE 流式输出。
- 鉴权
  - Authorization: Bearer <API_KEY> 或 x-api-key: <API_KEY>。
  - 外部 API 需在设置中启用。

**章节来源**
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:53-66](file://server/src/api/byok/protocol.rs#L53-L66)
- [server/src/api/byok/protocol.rs:274-324](file://server/src/api/byok/protocol.rs#L274-L324)

### 响应结构（非流式）
- 顶层字段
  - id：响应 ID。
  - object："response"。
  - created_at：时间戳（当前实现为 0）。
  - status："completed"。
  - model：模型 ID。
  - output：数组，包含 message 与 function_call 项。
  - output_text：文本输出。
  - usage：使用量统计（input/output/total 及缓存、推理 token 细节）。
- output 项
  - message：type="message"，status="completed"，role="assistant"，content 包含 output_text。
  - function_call：type="function_call"，包含 call_id/name/arguments/status。

**章节来源**
- [server/src/api/byok/output.rs:84-95](file://server/src/api/byok/output.rs#L84-L95)
- [server/src/api/byok/output.rs:112-161](file://server/src/api/byok/output.rs#L112-L161)

### 流式数据传输（SSE）
- 事件类型
  - response.created：响应创建。
  - response.in_progress：响应进行中。
  - response.output_item.added：新增输出项（message/function_call）。
  - response.content_part.added：内容部分开始。
  - response.output_text.delta：文本增量。
  - response.function_call_arguments.delta：工具参数增量。
  - response.completed：响应完成，携带完整 output 与 usage。
- 结束标记：Chat 协议使用 "[DONE]"，Responses 协议以 response.completed 结束。

**章节来源**
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)
- [server/src/api/byok/output.rs:315-379](file://server/src/api/byok/output.rs#L315-L379)

### 集成示例
- 文本生成
  - 请求：{model, input: "你好", stream: true}
  - 响应：SSE 事件流，包含文本增量与最终 response.completed。
- 文件处理（图片）
  - 请求：input 数组中包含 image_url 或 base64 图片数据，注意仅支持 data URL 与 base64。
  - 响应：output 项包含 text 与可能的工具调用结果。
- 工具调用
  - 请求：tools 数组定义函数 schema，input 可包含 function_call 或 function_call_output。
  - 响应：output 项包含 function_call 与 arguments，流式中以 delta 形式推送参数。

[本节为概念性说明，不直接分析具体文件]

### 与 Chat Completions API 的差异与迁移指南
- 字段差异
  - Chat：messages 数组，system/user/assistant/tool 角色。
  - Responses：instructions 作为系统提示，input 数组支持 user/assistant/function_call/function_call_output。
- 输出差异
  - Chat：choices[].message.content 与 tool_calls。
  - Responses：output 数组包含 message 与 function_call 项，output_text 为文本汇总。
- 迁移建议
  - 将 system 提示移至 instructions。
  - 将 messages 数组转换为 input 数组，保持 role 与 content 结构。
  - 工具调用从 tool_calls 迁移至 function_call/function_call_output。
  - 输出解析从 choices 迁移至 output 数组。

**章节来源**
- [server/src/api/byok/protocol.rs:45-72](file://server/src/api/byok/protocol.rs#L45-L72)
- [server/src/api/byok/output.rs:78-110](file://server/src/api/byok/output.rs#L78-L110)