# BYOK API

<cite>
**本文引用的文件**   
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/direct.rs](file://server/src/api/byok/direct.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/control/settings.rs](file://server/src/control/settings.rs)
- [server/src/error.rs](file://server/src/error.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与流式处理](#性能与流式处理)
8. [API 规范](#api-规范)
9. [安全性与合规](#安全性与合规)
10. [故障排查](#故障排查)
11. [结论](#结论)

## 简介
BYOK（Bring Your Own Key）外部 API 提供 OpenAI 与 Anthropic 兼容的 RESTful 接口，用于在 Cursor 中调用用户自管的模型。该模块负责：
- 统一认证与鉴权
- 协议解析与适配（OpenAI Chat、OpenAI Responses、Anthropic Messages）
- 直接转发模式（direct）与内部 Provider 流式调用
- 模型列表查询与公开标识映射
- 错误码与响应格式标准化

## 项目结构
BYOK 相关代码集中在 server 层的 api/byok 子模块，包含路由注册、认证、协议解析、输出转换和直连转发等职责。控制面设置通过 settings 暴露外部 API 开关与密钥。

```mermaid
graph TB
subgraph "外部 API"
R["路由 /byok/v1/*"] --> A["认证 authorized()"]
A --> L["列出模型 GET /byok/v1/models"]
A --> G["生成 POST /byok/v1/chat/completions"]
A --> H["生成 POST /byok/v1/responses"]
A --> I["生成 POST /byok/v1/messages"]
G --> P["协议解析 protocol::parse()"]
H --> P
I --> P
P --> D{"是否启用 direct 且匹配"}
D -- 是 --> F["NativeForwarder.forward()"]
D -- 否 --> S["Provider.stream() + output 转换"]
end
```

**图表来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:104-201](file://server/src/api/byok/mod.rs#L104-L201)
- [server/src/api/byok/protocol.rs:12-27](file://server/src/api/byok/protocol.rs#L12-L27)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)

**章节来源**
- [server/src/api/byok/mod.rs:1-202](file://server/src/api/byok/mod.rs#L1-L202)

## 核心组件
- 路由与状态：定义 /byok/v1 下的端点，注入 Store、PluginRegistry、Provider 与可选 NativeForwarder。
- 认证中间逻辑：校验外部 API 开关与 Bearer/x-api-key 密钥，使用常量时间比较避免时序攻击。
- 协议解析器：将 OpenAI Chat、OpenAI Responses、Anthropic Messages 请求解析为内部 ModelRequest。
- 输出转换器：将内部 ProviderStream 事件转换为各协议的 JSON/SSE 输出。
- 直连转发器：对匹配的模型直接转发上游 HTTP，记录调用并解析用量与结束原因。

**章节来源**
- [server/src/api/byok/mod.rs:26-51](file://server/src/api/byok/mod.rs#L26-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:29-88](file://server/src/api/byok/protocol.rs#L29-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:26-47](file://server/src/api/byok/direct.rs#L26-L47)

## 架构总览
BYOK 对外暴露三类协议入口，内部统一为 ModelInvocation 后交由 Provider 或直连转发。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Router as "byok 路由"
participant Auth as "authorized()"
participant Proto as "protocol : : parse()"
participant Direct as "NativeForwarder"
participant Prov as "Provider.stream()"
participant Out as "output 转换"
Client->>Router : POST /byok/v1/{chat|responses|messages}
Router->>Auth : 校验开关与密钥
Auth-->>Router : 通过/拒绝
Router->>Proto : 解析 body 与 model
alt 启用 direct 且 provider_type 匹配
Router->>Direct : forward(protocol, headers, body, config)
Direct-->>Client : 上游响应(支持 SSE)
else 走内部 Provider
Router->>Prov : stream(invocation, cancel)
Prov-->>Out : ModelEvent 流
Out-->>Client : JSON 或 SSE 输出
end
```

**图表来源**
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

## 详细组件分析

### 路由与认证
- 路由挂载于 /byok/v1，包含模型列表与三个生成端点。
- 认证流程：
  - 读取外部 API 设置，若未启用则返回 403。
  - 从 Authorization: Bearer 或 x-api-key 头提取密钥。
  - 使用常量时间比较防止时序侧信道。
- 错误封装：统一的 api_error 返回 { error: { message, type } }。

```mermaid
flowchart TD
Start(["进入 handler"]) --> CheckEnabled["检查 external API 是否启用"]
CheckEnabled --> |禁用| Forbidden["403 外部 API 已禁用"]
CheckEnabled --> |启用| ExtractKey["提取 Bearer 或 x-api-key"]
ExtractKey --> ValidKey{"密钥有效?"}
ValidKey --> |否| Unauthorized["401 invalid API key"]
ValidKey --> |是| Proceed["继续业务处理"]
```

**图表来源**
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/mod.rs:53-55](file://server/src/api/byok/mod.rs#L53-L55)

**章节来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)

### 协议定义与解析
- Protocol 枚举映射到 ProviderType：Chat→OpenAiChat，Responses→OpenAiResponses，Messages→Anthropic。
- parse() 完成：
  - 必填字段校验（如 model、input/messages）。
  - 工具定义解析（name/description/parameters 或 input_schema）。
  - 消息内容解析（文本、图片 base64 data URL、tool_call/tool_result）。
  - 构建内部 PromptSpec、History、ModelSpec。

```mermaid
classDiagram
class Protocol {
+provider_type() ProviderType
}
class ParsedRequest {
+public_model_id String
+request ModelRequest
+stream bool
}
class ModelRequest {
+prompt PromptSpec
+model ModelSpec
+history ProjectedMessage[]
}
Protocol --> ProviderType : "映射"
ParsedRequest --> ModelRequest : "包含"
```

**图表来源**
- [server/src/api/byok/protocol.rs:12-27](file://server/src/api/byok/protocol.rs#L12-L27)
- [server/src/api/byok/protocol.rs:29-88](file://server/src/api/byok/protocol.rs#L29-L88)

**章节来源**
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/protocol.rs:123-176](file://server/src/api/byok/protocol.rs#L123-L176)
- [server/src/api/byok/protocol.rs:178-272](file://server/src/api/byok/protocol.rs#L178-L272)
- [server/src/api/byok/protocol.rs:274-324](file://server/src/api/byok/protocol.rs#L274-L324)
- [server/src/api/byok/protocol.rs:326-428](file://server/src/api/byok/protocol.rs#L326-L428)
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

### 输出转换与流式响应
- Output 聚合文本、思考、工具调用与用量，按协议生成最终 JSON。
- complete() 消费 ProviderStream 直到 Done，组装完整响应。
- streamed() 基于 SSE 发送增量事件：
  - Chat：message chunk、usage、[DONE]
  - Responses：response.created/in_progress、content delta、function_call delta、completed
  - Messages：content_block_start/delta/stop、message_delta/message_stop

```mermaid
flowchart TD
In(["ProviderStream 事件"]) --> Update["Output.update(event)"]
Update --> StreamCheck{"是否流式?"}
StreamCheck --> |否| Complete["complete() 组装 JSON"]
StreamCheck --> |是| SSE["SSE 逐块发送"]
SSE --> End{"Done 事件?"}
End --> |是| Usage["附加 usage"]
End --> |否| More["等待更多事件"]
```

**图表来源**
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/output.rs:261-444](file://server/src/api/byok/output.rs#L261-L444)

**章节来源**
- [server/src/api/byok/output.rs:25-162](file://server/src/api/byok/output.rs#L25-L162)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/output.rs:261-444](file://server/src/api/byok/output.rs#L261-L444)

### 直接调用模式（direct）实现原理
- 触发条件：配置了 NativeForwarder 且模型 provider_type 与协议一致。
- 认证与签名：
  - 根据协议插入上游认证头：
    - Messages：x-api-key 与 anthropic-version
    - Chat/Responses：Authorization: Bearer
  - 透传非敏感请求头，过滤 host、connection、cookie 等。
- 请求记录：
  - 构造 NewLlmCall，记录 request/response headers、body、status、usage、finish reason。
- 流式处理：
  - 使用 bytes_stream 与 eventsource 解析上游 SSE，统计 usage 与 finish reason。
  - 空闲超时保护，失败时记录并返回错误。

```mermaid
sequenceDiagram
participant Router as "byok generate()"
participant Forward as "NativeForwarder.forward()"
participant Up as "上游模型 API"
participant Rec as "CallRecorder"
Router->>Forward : forward(protocol, headers, body, config)
Forward->>Rec : start(NewLlmCall)
Forward->>Up : POST request_url (带认证头)
Up-->>Forward : response (可能为 SSE)
loop 流式分片
Forward->>Rec : response_chunk(chunk)
Forward-->>Router : yield chunk
end
Forward->>Rec : completed/failed + usage
Forward-->>Router : Response(status, headers, body)
```

**图表来源**
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)
- [server/src/api/byok/direct.rs:267-379](file://server/src/api/byok/direct.rs#L267-L379)

**章节来源**
- [server/src/api/byok/direct.rs:26-47](file://server/src/api/byok/direct.rs#L26-L47)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)
- [server/src/api/byok/direct.rs:267-379](file://server/src/api/byok/direct.rs#L267-L379)

### 模型管理接口（RESTful 设计）
- 列表接口：GET /byok/v1/models
  - 返回 object=list，data 数组包含 id、object、created、owned_by、name。
  - public_id 由 group/modelId 或 plugin/provider/modelId 组成。
- 数据验证与业务规则：
  - 去重：同一 public_id 仅保留首次出现。
  - 排序：sort_order → display_name → model_hash。
  - 分组推导：优先 group_name，否则从 base_url host 推导。

```mermaid
flowchart TD
Load["加载 store.models()"] --> Sort["按 sort_order/display_name/hash 排序"]
Sort --> Group["计算 group 名称"]
Group --> PublicId["拼接 public_id = group/modelId"]
PublicId --> Dedup{"是否重复?"}
Dedup --> |是| Skip["跳过"]
Dedup --> |否| Push["加入结果集"]
Push --> Plugins["合并插件模型"]
Plugins --> Resp["返回 list 响应"]
```

**图表来源**
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)

**章节来源**
- [server/src/api/byok/models.rs:1-67](file://server/src/api/byok/models.rs#L1-L67)

## 依赖关系分析
- byok/mod.rs 依赖：
  - protocol.rs：协议解析与 ProviderType 映射
  - models.rs：模型列表与公开 ID 生成
  - output.rs：输出转换与 SSE
  - direct.rs：直连转发
- control/settings.rs：外部 API 开关与密钥的配置读写
- error.rs：全局错误类型与 IntoResponse 映射

```mermaid
graph LR
Mod["byok/mod.rs"] --> Proto["protocol.rs"]
Mod --> Models["models.rs"]
Mod --> Output["output.rs"]
Mod --> Direct["direct.rs"]
Settings["control/settings.rs"] --> Mod
Error["error.rs"] --> Mod
```

**图表来源**
- [server/src/api/byok/mod.rs:1-24](file://server/src/api/byok/mod.rs#L1-L24)
- [server/src/control/settings.rs:39-50](file://server/src/control/settings.rs#L39-L50)
- [server/src/error.rs:44-75](file://server/src/error.rs#L44-L75)

**章节来源**
- [server/src/api/byok/mod.rs:1-24](file://server/src/api/byok/mod.rs#L1-L24)
- [server/src/control/settings.rs:39-50](file://server/src/control/settings.rs#L39-L50)
- [server/src/error.rs:44-75](file://server/src/error.rs#L44-L75)

## 性能与流式处理
- 流式传输：
  - Chat：SSE message chunk，结束时发送 [DONE] 与 usage。
  - Responses：SSE 事件序列，包含 created/in_progress/content delta/function_call delta/completed。
  - Messages：SSE content_block_* 与 message_delta/message_stop。
- 直连模式：
  - 使用 bytes_stream 与 eventsource 解析上游 SSE，空闲超时保护。
  - 记录每个 chunk，统计 usage 与 finish reason。
- 取消令牌：
  - 生成阶段创建 CancellationToken，SSE 生命周期内自动取消。

**章节来源**
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)
- [server/src/api/byok/output.rs:261-444](file://server/src/api/byok/output.rs#L261-L444)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)

## API 规范

### 通用说明
- 基础路径：/byok/v1
- 认证：
  - Authorization: Bearer <api_key>
  - 或 x-api-key: <api_key>
- 成功响应：JSON 或 SSE（取决于端点与参数）
- 错误响应：{ error: { message, type } }，type 为 invalid_request_error 或 server_error

**章节来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/mod.rs:53-55](file://server/src/api/byok/mod.rs#L53-L55)

### 列出模型
- 方法：GET
- 路径：/byok/v1/models
- 请求头：Authorization 或 x-api-key
- 响应体：
  - object: "list"
  - data: Array<Model>
    - id: string（public_id）
    - object: "model"
    - created: number
    - owned_by: "cursor-byok"
    - name: string（display_name）

**章节来源**
- [server/src/api/byok/mod.rs:104-112](file://server/src/api/byok/mod.rs#L104-L112)
- [server/src/api/byok/models.rs:61-67](file://server/src/api/byok/models.rs#L61-L67)

### 聊天补全（OpenAI Chat 兼容）
- 方法：POST
- 路径：/byok/v1/chat/completions
- 请求体关键字段：
  - model: string（必填，public_id）
  - messages: array（必填）
  - tools: array（可选）
  - max_completion_tokens 或 max_tokens: number（可选）
  - stream: boolean（可选，默认 false）
- 响应：
  - 非流式：JSON chat.completion
  - 流式：SSE message chunk，结尾 [DONE]

**章节来源**
- [server/src/api/byok/mod.rs:114-120](file://server/src/api/byok/mod.rs#L114-L120)
- [server/src/api/byok/protocol.rs:45-52](file://server/src/api/byok/protocol.rs#L45-L52)
- [server/src/api/byok/output.rs:71-110](file://server/src/api/byok/output.rs#L71-L110)
- [server/src/api/byok/output.rs:256-314](file://server/src/api/byok/output.rs#L256-L314)

### 响应（OpenAI Responses 兼容）
- 方法：POST
- 路径：/byok/v1/responses
- 请求体关键字段：
  - model: string（必填）
  - input: string 或 array（必填）
  - instructions: string（可选）
  - tools: array（可选）
  - max_output_tokens: number（可选）
  - stream: boolean（可选，默认 false）
- 响应：
  - 非流式：JSON response
  - 流式：SSE response.* 事件序列

**章节来源**
- [server/src/api/byok/mod.rs:122-128](file://server/src/api/byok/mod.rs#L122-L128)
- [server/src/api/byok/protocol.rs:53-66](file://server/src/api/byok/protocol.rs#L53-L66)
- [server/src/api/byok/output.rs:84-95](file://server/src/api/byok/output.rs#L84-L95)
- [server/src/api/byok/output.rs:315-379](file://server/src/api/byok/output.rs#L315-L379)

### 消息（Anthropic Messages 兼容）
- 方法：POST
- 路径：/byok/v1/messages
- 请求体关键字段：
  - model: string（必填）
  - system: string 或 array（可选）
  - messages: array（必填）
  - tools: array（可选）
  - max_tokens: number（可选）
  - stream: boolean（可选，默认 false）
- 响应：
  - 非流式：JSON message
  - 流式：SSE content_block_* 与 message_delta/message_stop

**章节来源**
- [server/src/api/byok/mod.rs:130-136](file://server/src/api/byok/mod.rs#L130-L136)
- [server/src/api/byok/protocol.rs:67-72](file://server/src/api/byok/protocol.rs#L67-L72)
- [server/src/api/byok/output.rs:96-109](file://server/src/api/byok/output.rs#L96-L109)
- [server/src/api/byok/output.rs:380-444](file://server/src/api/byok/output.rs#L380-L444)

### 错误码与语义
- 400 BAD_REQUEST：协议解析失败、缺少必填字段
- 401 UNAUTHORIZED：无效或缺失 API key
- 403 FORBIDDEN：外部 API 未启用
- 404 NOT_FOUND：model 不存在
- 502 BAD_GATEWAY：上游错误或 Provider 错误
- 500 INTERNAL_SERVER_ERROR：存储/数据库/IO 错误

**章节来源**
- [server/src/api/byok/mod.rs:53-55](file://server/src/api/byok/mod.rs#L53-L55)
- [server/src/api/byok/mod.rs:104-201](file://server/src/api/byok/mod.rs#L104-L201)
- [server/src/error.rs:44-75](file://server/src/error.rs#L44-L75)

## 安全性与合规
- 密钥认证：
  - 支持 Authorization: Bearer 与 x-api-key 两种头部。
  - 使用常量时间比较防止时序攻击。
- 上游请求头过滤：
  - 过滤 host、connection、cookie、proxy-*、te、trailer、upgrade 等敏感或无关头。
  - 根据协议插入必要的认证头（Bearer 或 x-api-key），并为 Anthropic 补充 anthropic-version。
- 日志脱敏：
  - 记录请求头时过滤敏感头，避免泄露密钥。
- 访问控制：
  - 外部 API 可独立开关；未启用时所有请求返回 403。
- 审计与追踪：
  - 直连模式下记录 NewLlmCall，包括 request/response headers、body、status、usage、finish reason。
  - 错误统一落日志，便于排障与审计。

**章节来源**
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/direct.rs:84-146](file://server/src/api/byok/direct.rs#L84-L146)
- [server/src/api/byok/direct.rs:132-146](file://server/src/api/byok/direct.rs#L132-L146)
- [server/src/error.rs:44-75](file://server/src/error.rs#L44-L75)

## 故障排查
- 常见问题定位：
  - 401：检查 Authorization 或 x-api-key 是否与设置一致。
  - 403：确认外部 API 已启用。
  - 400：检查 model、messages/input、tools 结构与必填字段。
  - 502：查看上游返回状态与错误信息，确认网络与认证头。
- 日志与追踪：
  - 错误统一以 tracing 记录，包含 status 与 error 详情。
  - 直连模式记录 CallRecorder 的请求/响应与用量。

**章节来源**
- [server/src/error.rs:44-75](file://server/src/error.rs#L44-L75)
- [server/src/api/byok/direct.rs:143-199](file://server/src/api/byok/direct.rs#L143-L199)

## 结论
BYOK 外部 API 通过统一的认证、协议解析与输出转换，为 Cursor 提供 OpenAI 与 Anthropic 兼容的模型调用能力。直连转发模式简化了对原生上游的适配，同时保持完整的调用记录与用量统计。建议在生产环境中严格配置 API key、启用最小权限策略，并结合审计日志进行安全监控。