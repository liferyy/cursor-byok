# 消息 API

<cite>
**本文引用的文件**
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/api/byok/direct.rs](file://server/src/api/byok/direct.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
- [server/src/model/message.rs](file://server/src/model/message.rs)
- [server/src/provider/mod.rs](file://server/src/provider/mod.rs)
- [server/src/store/messages.rs](file://server/src/store/messages.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与监控](#性能与监控)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)

## 简介
本接口文档聚焦于 POST /byok/v1/messages 端点的通用消息处理协议。该端点用于接收外部兼容 Anthropic Messages 格式的消息请求，完成鉴权、路由、协议解析、模型选择、流式或非流式响应输出，并支持将匹配的原生上游请求直接转发至上游服务。同时，系统提供 OpenAI Chat 和 Responses 协议的统一入口，便于多协议自动识别与适配。

## 项目结构
API 层位于 byok 模块中，负责：
- 路由注册与鉴权
- 协议解析与校验
- 模型列表查询与选择
- 原生直转（可选）
- 调用 Provider 流式接口
- 输出格式化（SSE 或完整 JSON）

```mermaid
graph TB
Client["客户端"] --> Router["路由: /byok/v1/*"]
Router --> Auth["鉴权: Bearer/x-api-key"]
Auth --> Parse["协议解析: Protocol::Messages"]
Parse --> ModelList["模型列表与选择"]
ModelList --> Native{"是否原生直转?"}
Native -- "是" --> Direct["NativeForwarder.forward()"]
Native -- "否" --> Stream["Provider.stream()"]
Stream --> Output["输出格式化: complete/streamed"]
Direct --> Response["HTTP 响应"]
Output --> Response
```

图表来源
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:130-201](file://server/src/api/byok/mod.rs#L130-L201)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

章节来源
- [server/src/api/byok/mod.rs:1-202](file://server/src/api/byok/mod.rs#L1-L202)

## 核心组件
- 路由与鉴权
  - 路由注册包含 /byok/v1/chat/completions、/byok/v1/responses、/byok/v1/messages 等端点。
  - 鉴权通过 Authorization: Bearer 或 x-api-key 头进行，使用常量时间比较防止时序攻击。
- 协议解析
  - Protocol::Messages 对应 Anthropic Messages 协议；Protocol::Chat 对应 OpenAI Chat；Protocol::Responses 对应 OpenAI Responses。
  - 解析器负责校验必填字段、转换消息内容（文本/图片）、工具定义与调用、工具结果等。
- 模型管理
  - 列出可用模型，生成 public_id（组名+模型ID），内部映射到 internal_id（模型哈希）。
- 原生直转
  - 当配置了 NativeForwarder 且协议与模型 provider_type 一致时，直接将请求转发给上游，保留上游 SSE 流。
- 输出格式化
  - 非流式：聚合事件后返回完整 JSON。
  - 流式：按协议生成 SSE 事件（OpenAI Chat chunk、OpenAI Responses events、Anthropic message delta 等）。

章节来源
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/byok/direct.rs:26-47](file://server/src/api/byok/direct.rs#L26-L47)
- [server/src/api/byok/output.rs:25-162](file://server/src/api/byok/output.rs#L25-L162)

## 架构总览
下图展示了从 HTTP 请求到上游调用的整体流程，包括鉴权、协议解析、模型选择、原生直转分支、Provider 流式调用与输出格式化。

```mermaid
sequenceDiagram
participant C as "客户端"
participant R as "路由/鉴权"
participant P as "协议解析"
participant M as "模型列表/选择"
participant N as "NativeForwarder"
participant S as "Provider.stream()"
participant O as "输出格式化"
C->>R : POST /byok/v1/messages
R->>R : authorized(headers)
R->>P : parse(Protocol : : Messages, body)
P-->>R : ParsedRequest(public_model_id, request, stream)
R->>M : list() + find(public_model_id)
M-->>R : model(internal_id)
alt 配置了原生直转且 provider_type 匹配
R->>N : forward(protocol, headers, body, config)
N-->>C : 上游响应(可能为SSE)
else 走内部 Provider
R->>S : stream(invocation, cancellation)
S-->>O : ModelEvent 流
O-->>C : 完整JSON 或 SSE 事件
end
```

图表来源
- [server/src/api/byok/mod.rs:130-201](file://server/src/api/byok/mod.rs#L130-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

## 详细组件分析

### 端点与路由
- 路径与方法
  - POST /byok/v1/messages
- 鉴权
  - 支持 Authorization: Bearer <key> 或 x-api-key: <key>
  - 若 external API 未启用则返回 403
  - 密钥不匹配返回 401
- 请求体
  - 必须包含 model 字段（public_id）
  - 支持 stream 布尔值控制流式输出
- 响应
  - 非流式：完整 JSON
  - 流式：SSE 事件（不同协议的事件类型不同）

章节来源
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/mod.rs:130-201](file://server/src/api/byok/mod.rs#L130-L201)

### 协议解析与校验（POST /byok/v1/messages）
- 协议映射
  - Protocol::Messages -> ProviderType::Anthropic
- 必填字段
  - model: 字符串，非空
  - messages: 数组，至少一条输入消息
- 消息内容
  - 支持 text、image_url、input_image、image 等类型
  - 图片数据需为 data URL 或 base64，否则报错
- 工具定义
  - tools 数组，name、description、parameters/input_schema 等
- 工具调用与结果
  - tool_use 与 tool_result 块在 user/assistant 消息中的位置与角色约束
- 错误处理
  - 缺失必填字段、不支持的 role/content type、base64 解码失败等都会返回协议错误

```mermaid
flowchart TD
Start(["进入 parse(Protocol::Messages)"]) --> CheckModel["校验 model 字段"]
CheckModel --> |缺失| ErrModel["返回协议错误"]
CheckModel --> ReadStream["读取 stream 标志"]
ReadStream --> ReadSystem["读取 system 指令"]
ReadSystem --> ReadMessages["解析 messages 数组"]
ReadMessages --> ValidateContent["校验每条消息内容与类型"]
ValidateContent --> Tools["解析 tools 定义"]
Tools --> BuildHistory["构建 history 与 prompt.instructions"]
BuildHistory --> EmptyCheck{"history 是否为空?"}
EmptyCheck --> |是| ErrHistory["返回协议错误"]
EmptyCheck --> |否| Return["返回 ParsedRequest"]
```

图表来源
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/protocol.rs:123-176](file://server/src/api/byok/protocol.rs#L123-L176)
- [server/src/api/byok/protocol.rs:326-428](file://server/src/api/byok/protocol.rs#L326-L428)
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

章节来源
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/protocol.rs:123-176](file://server/src/api/byok/protocol.rs#L123-L176)
- [server/src/api/byok/protocol.rs:326-428](file://server/src/api/byok/protocol.rs#L326-L428)
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

### 模型列表与选择
- 模型列表
  - 从 Store 与插件加载模型，生成 public_id（group/model_id）
  - 排序规则：sort_order、display_name、model_hash
- 选择逻辑
  - 根据请求中的 model（public_id）查找 internal_id
  - 若未找到返回 404

章节来源
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/byok/mod.rs:154-163](file://server/src/api/byok/mod.rs#L154-L163)

### 原生直转（NativeForwarder）
- 触发条件
  - 配置了 NativeForwarder 且 protocol.provider_type() 与模型 provider_type 一致
- 行为
  - 替换 body.model 为模型 ID
  - 注入上游鉴权头（Anthropic 使用 x-api-key，OpenAI 使用 Authorization: Bearer）
  - 记录调用元信息（call_id、provider_url、message/tool 计数等）
  - 支持流式与非流式响应，透传上游状态码与头部
  - 解析上游 usage 与 finish reason，写入调用记录

```mermaid
sequenceDiagram
participant API as "API 层"
participant NF as "NativeForwarder"
participant UP as "上游服务"
API->>NF : forward(protocol, headers, body, config)
NF->>UP : POST request_url (headers + body)
alt 流式
UP-->>NF : bytes_stream(SSE)
NF-->>API : 透传流式响应
else 非流式
UP-->>NF : 完整响应
NF-->>API : 透传响应
end
```

图表来源
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)

章节来源
- [server/src/api/byok/direct.rs:26-47](file://server/src/api/byok/direct.rs#L26-L47)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/direct.rs:202-250](file://server/src/api/byok/direct.rs#L202-L250)

### Provider 流式调用与输出格式化
- 调用方式
  - 构造 ModelInvocation（call_id/run_id/conversation_id/provider_call_index/request）
  - 调用 Provider.stream(invocation, cancellation)
- 输出模式
  - 非流式：complete(protocol, stream, id, model) 聚合事件后返回 JSON
  - 流式：streamed(protocol, stream, cancellation, id, model) 生成 SSE 事件
- 事件到协议映射
  - OpenAI Chat：chunk 事件，tool_calls 增量，usage 汇总
  - OpenAI Responses：response.created/in_progress/output_text.delta/function_call_arguments.delta/response.completed
  - Anthropic Messages：content_block_start/delta/stop、message_delta/message_stop、usage

```mermaid
classDiagram
class Output {
+text : String
+thinking : String
+tools : BTreeMap<usize, ToolOutput>
+usage : Option<Usage>
+finish : Option<FinishReason>
+update(event)
+json(protocol, id, model) Value
+usage_json(protocol) Value
}
class ToolOutput {
+id : String
+name : String
+arguments : String
}
Output --> ToolOutput : "聚合工具调用"
```

图表来源
- [server/src/api/byok/output.rs:25-162](file://server/src/api/byok/output.rs#L25-L162)

章节来源
- [server/src/api/byok/mod.rs:180-201](file://server/src/api/byok/mod.rs#L180-L201)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/output.rs:261-445](file://server/src/api/byok/output.rs#L261-L445)

### 多协议支持与自动识别
- 协议枚举
  - Protocol::Chat -> OpenAI Chat
  - Protocol::Responses -> OpenAI Responses
  - Protocol::Messages -> Anthropic Messages
- 自动识别
  - 路由分别绑定 /chat/completions、/responses、/messages
  - 解析器根据协议分支处理消息结构与工具定义
- 示例场景
  - 发送 OpenAI Chat 格式到 /byok/v1/chat/completions
  - 发送 OpenAI Responses 格式到 /byok/v1/responses
  - 发送 Anthropic Messages 格式到 /byok/v1/messages

章节来源
- [server/src/api/byok/protocol.rs:12-27](file://server/src/api/byok/protocol.rs#L12-L27)
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)

## 依赖关系分析
- API 层依赖
  - Store：获取外部 API 设置、模型列表、消息持久化
  - PluginRegistry：插件模型列表
  - Provider：抽象流式调用接口
  - NativeForwarder：原生直转能力
- 模型与消息
  - CanonicalMessage、Role、Origin、ContentPart 等定义消息结构
- Provider 层
  - Provider trait 与事件模型（ModelEvent、FinishReason）
  - 原生 usage 归一化（native_usage）

```mermaid
graph LR
API["API 层 (byok)"] --> Store["Store"]
API --> Plugins["PluginRegistry"]
API --> Provider["Provider (trait)"]
API --> Native["NativeForwarder"]
Provider --> Events["ModelEvent / FinishReason"]
Store --> Messages["CanonicalMessage / Role / Origin"]
```

图表来源
- [server/src/api/byok/mod.rs:26-32](file://server/src/api/byok/mod.rs#L26-L32)
- [server/src/provider/mod.rs:41-49](file://server/src/provider/mod.rs#L41-L49)
- [server/src/model/message.rs:7-91](file://server/src/model/message.rs#L7-L91)

章节来源
- [server/src/api/byok/mod.rs:26-32](file://server/src/api/byok/mod.rs#L26-L32)
- [server/src/provider/mod.rs:41-49](file://server/src/provider/mod.rs#L41-L49)
- [server/src/model/message.rs:7-91](file://server/src/model/message.rs#L7-L91)

## 性能与监控
- 流式传输
  - 使用 SSE 实现低延迟增量输出
  - 支持取消令牌 CancellationToken，客户端断开可及时释放资源
- 超时与空闲
  - 原生直转支持请求超时与流空闲超时，避免长连接挂起
- 调用记录
  - CallRecorder 记录请求头、响应头、分片、usage、完成/失败原因
- 指标与用量
  - Usage 字段在不同协议下映射为 prompt_tokens/input_tokens、output_tokens、total_tokens、cache_read/write_tokens、reasoning_tokens 等

章节来源
- [server/src/api/byok/direct.rs:34-47](file://server/src/api/byok/direct.rs#L34-L47)
- [server/src/api/byok/direct.rs:142-200](file://server/src/api/byok/direct.rs#L142-L200)
- [server/src/api/byok/output.rs:112-162](file://server/src/api/byok/output.rs#L112-L162)
- [server/src/provider/mod.rs:26-38](file://server/src/provider/mod.rs#L26-L38)

## 故障排查指南
- 鉴权失败
  - 检查 Authorization 或 x-api-key 是否正确
  - 确认 external API 已启用
- 模型不存在
  - 确认请求中的 model 为有效的 public_id
- 协议解析错误
  - 检查 messages 是否为数组且至少包含一条输入消息
  - 检查 content 类型与 image data URL 格式
  - 检查 tools 定义与 tool_use/tool_result 的位置与角色约束
- 上游错误
  - 原生直转会透传上游状态码与错误事件
  - Provider 层会提取 error 事件中的 message 并包装为 Provider 错误
- 流式中断
  - 检查网络与上游 SSE 事件格式
  - 关注空闲超时与取消令牌

章节来源
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/protocol.rs:90-96](file://server/src/api/byok/protocol.rs#L90-L96)
- [server/src/api/byok/protocol.rs:123-176](file://server/src/api/byok/protocol.rs#L123-L176)
- [server/src/api/byok/protocol.rs:326-428](file://server/src/api/byok/protocol.rs#L326-L428)
- [server/src/provider/mod.rs:51-95](file://server/src/provider/mod.rs#L51-L95)

## 结论
POST /byok/v1/messages 端点提供了统一的 Anthropic Messages 协议接入能力，结合 OpenAI Chat/Responses 的统一入口，实现了多协议自动识别与适配。系统通过严格的协议解析与校验、灵活的模型选择与原生直转、以及完善的流式输出与监控机制，确保高可用与高性能的消息处理能力。对于集成方，建议遵循消息格式规范与鉴权要求，合理设置流式参数与超时策略，以获得最佳体验。