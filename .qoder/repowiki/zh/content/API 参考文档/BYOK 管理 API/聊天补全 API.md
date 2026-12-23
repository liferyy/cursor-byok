# 聊天补全 API

<cite>
**本文引用的文件**   
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
- [server/src/api/byok/direct.rs](file://server/src/api/byok/direct.rs)
- [server/tests/external_api.rs](file://server/tests/external_api.rs)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细接口说明](#详细接口说明)
6. [依赖关系分析](#依赖关系分析)
7. [性能与限流建议](#性能与限流建议)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)

## 简介

本文档面向调用方，完整记录 BYOK 外部 OpenAI 兼容聊天补全接口 `POST /byok/v1/chat/completions`。该端点支持：

- OpenAI 兼容的请求协议与响应格式
- 文本生成、工具调用（function calling）和多轮对话
- 流式与非流式两种响应模式
- 模型列表查询、鉴权校验、请求参数解析与转换
- 使用量统计字段透传与缓存命中信息

服务端在收到请求后，会进行鉴权、模型查找、协议解析、消息与工具定义转换，再调用内部 Provider 或原生转发通道完成推理，并按协议输出最终结果。

## 项目结构

BYOK 外部 API 位于 `server/src/api/byok` 模块中，主要职责如下：

- 路由注册与鉴权
- 请求协议解析与消息转换
- 流式与非流式响应组装
- 模型列表与公共 ID 映射
- 原生 HTTP 直转（可选）

```mermaid
graph TB
Client["客户端"] --> Router["路由与鉴权<br/>mod.rs"]
Router --> Parse["协议解析与消息转换<br/>protocol.rs"]
Router --> Models["模型列表与ID映射<br/>models.rs"]
Router --> Output["响应组装与SSE<br/>output.rs"]
Router --> Direct["原生HTTP直转<br/>direct.rs"]
Parse --> Provider["Provider 流式调用"]
Direct --> Upstream["上游服务"]
```

**图表来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/models.rs:14-66](file://server/src/api/byok/models.rs#L14-L66)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)

**章节来源**  
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)

## 核心组件

- 路由与鉴权：提供 `/byok/v1/chat/completions`、`/byok/v1/responses`、`/byok/v1/messages`、`/byok/v1/models` 等端点，统一鉴权与错误封装。
- 协议解析：将 OpenAI Chat、OpenAI Responses、Anthropic Messages 三种协议统一转换为内部请求结构，包含系统指令、历史消息、工具定义与最大输出令牌数。
- 输出组装：将 Provider 事件流转换为 OpenAI 兼容的 JSON 或 SSE 事件，包括文本增量、工具调用、用量统计与结束原因。
- 模型管理：从存储与插件中聚合模型，生成对外公开 ID，并在请求时映射到内部模型标识。
- 原生转发：当配置匹配时，直接透传请求至上游 HTTP 服务，保持原始协议与头部。

**章节来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/models.rs:14-66](file://server/src/api/byok/models.rs#L14-L66)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)

## 架构总览

下图展示一次 `POST /byok/v1/chat/completions` 请求的端到端流程，包括鉴权、模型查找、协议解析、Provider 调用与响应输出。

```mermaid
sequenceDiagram
participant C as "客户端"
participant R as "路由与鉴权"
participant M as "模型列表"
participant P as "协议解析"
participant S as "Provider 流"
participant O as "输出组装"
C->>R : POST /byok/v1/chat/completions
R->>R : 校验API Key与开关
R->>M : 获取可用模型
M-->>R : 返回模型列表
R->>P : 解析请求体与消息
P-->>R : 返回内部请求
R->>S : 发起流式调用
S-->>O : 事件流(文本/工具/用量/结束)
O-->>C : 非流式JSON或SSE增量
```

**图表来源**  
- [server/src/api/byok/mod.rs:114-201](file://server/src/api/byok/mod.rs#L114-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)

## 详细接口说明

### 端点概览

- 方法：POST
- 路径：`/byok/v1/chat/completions`
- 内容类型：application/json
- 鉴权：Authorization: Bearer <api_key> 或 x-api-key: <api_key>

#### 鉴权与开关

- 若外部 API 未启用，返回 403。
- 若缺少或错误的 API Key，返回 401。
- 鉴权逻辑通过常量时间比较避免时序攻击。

**章节来源**  
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)

#### 请求参数

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| model | string | 是 | 公开模型 ID，格式为 `组名/模型名`，例如 `work/qwen/model` |
| messages | array | 是 | 消息数组，支持 system、user、assistant、tool 角色 |
| tools | array | 否 | 工具定义数组，用于 function calling |
| max_completion_tokens | number | 否 | 最大输出令牌数；如未提供则回退到 max_tokens |
| stream | boolean | 否 | 是否开启流式响应，默认 false |
| temperature | number | 否 | 温度设置，由上游 Provider 决定行为 |
| top_p | number | 否 | Top-p 采样，由上游 Provider 决定行为 |
| stop | string or array | 否 | 停止条件，由上游 Provider 决定行为 |
| presence_penalty | number | 否 | 存在惩罚，由上游 Provider 决定行为 |
| frequency_penalty | number | 否 | 频率惩罚，由上游 Provider 决定行为 |
| response_format | object | 否 | 响应格式控制，由上游 Provider 决定行为 |
| n | integer | 否 | 生成条数，由上游 Provider 决定行为 |

注意：temperature、top_p、stop、presence_penalty、frequency_penalty、response_format、n 等字段在当前解析层不做强制校验，交由上游 Provider 处理。

**章节来源**  
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)

#### 消息格式

- role 支持：system、developer、user、assistant、tool
- content 支持：字符串或对象数组，数组元素支持 text、image_url、input_image、image 等类型
- assistant 消息可携带 tool_calls，包含 id、type、function.name、function.arguments
- tool 消息需包含 tool_call_id，name 可从历史 assistant 的 tool_calls 推断

**章节来源**  
- [server/src/api/byok/protocol.rs:178-272](file://server/src/api/byok/protocol.rs#L178-L272)

#### 工具定义

- type 固定为 function
- function.name 必填
- function.description 可选
- function.parameters 为 JSON Schema 对象，描述参数结构

**章节来源**  
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

#### 非流式响应

成功时返回 OpenAI 兼容的 chat.completion 对象，包含 choices、usage 等字段。

示例（示意）：

```json
{
  "id": "external-api:uuid",
  "object": "chat.completion",
  "created": 0,
  "model": "work/qwen/model",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "你好，有什么可以帮你的？",
        "tool_calls": []
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 100,
    "completion_tokens": 50,
    "total_tokens": 150
  }
}
```

**章节来源**  
- [server/src/api/byok/output.rs:71-110](file://server/src/api/byok/output.rs#L71-L110)

#### 流式响应

开启 stream=true 时，返回 SSE 事件流，每个事件为一个 chat.completion.chunk。结束时发送 finish_reason 与 usage，最后以 `[DONE]` 结尾。

示例（示意）：

```text
data: {"id":"external-api:uuid","object":"chat.completion.chunk","created":0,"model":"work/qwen/model","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]
data: {"id":"external-api:uuid","object":"chat.completion.chunk","created":0,"model":"work/qwen/model","choices":[{"index":0,"delta":{"content":"你好"},"finish_reason":null}]
data: {"id":"external-api:uuid","object":"chat.completion.chunk","created":0,"model":"work/qwen/model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}
data: {"id":"external-api:uuid","object":"chat.completion.chunk","created":0,"model":"work/qwen/model","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":50,"total_tokens":150}}
data: [DONE]
```

**章节来源**  
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)

#### 工具调用场景

当模型返回工具调用时，流式响应会先发出 tool_calls 开始事件，随后逐步推送 arguments 增量，最后关闭工具调用并附带 finish_reason=tool_calls。

示例（示意）：

```text
data: {"id":"external-api:uuid","object":"chat.completion.chunk","created":0,"model":"work/qwen/model","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":""}}]},"finish_reason":null}]
data: {"id":"external-api:uuid","object":"chat.completion.chunk","created":0,"model":"work/qwen/model","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"q\":\"x\"}"}}]},"finish_reason":null}]
data: {"id":"external-api:uuid","object":"chat.completion.chunk","created":0,"model":"work/qwen/model","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}
```

**章节来源**  
- [server/src/api/byok/output.rs:270-313](file://server/src/api/byok/output.rs#L270-L313)

#### 多轮对话场景

多轮对话通过 messages 数组维护上下文。assistant 的 tool_calls 与后续的 tool 结果共同构成一轮交互。服务端会从历史中推断工具名称，确保后续请求正确关联。

**章节来源**  
- [server/src/api/byok/protocol.rs:207-272](file://server/src/api/byok/protocol.rs#L207-L272)

#### 错误处理

常见错误码与含义：

- 400 Bad Request：缺少必填字段、消息格式非法、工具定义缺失等
- 401 Unauthorized：API Key 无效或缺失
- 403 Forbidden：外部 API 未启用
- 404 Not Found：模型不存在
- 502 Bad Gateway：上游服务错误或 Provider 异常
- 500 Internal Server Error：内部错误

错误体统一格式：

```json
{
  "error": {
    "message": "具体错误信息",
    "type": "invalid_request_error" 或 "server_error"
  }
}
```

**章节来源**  
- [server/src/api/byok/mod.rs:53-55](file://server/src/api/byok/mod.rs#L53-L55)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)

#### 使用量与缓存

响应中的 usage 字段包含输入、输出与总量令牌数。对于缓存命中场景，Chat 协议会在 prompt_tokens_details.cached_tokens 中体现；Responses 协议在 input_tokens_details.cached_tokens；Messages 协议在 cache_read_input_tokens 与 cache_creation_input_tokens。

**章节来源**  
- [server/src/api/byok/output.rs:112-161](file://server/src/api/byok/output.rs#L112-L161)

## 依赖关系分析

```mermaid
graph LR
Mod["mod.rs<br/>路由与鉴权"] --> Proto["protocol.rs<br/>协议解析"]
Mod --> Out["output.rs<br/>输出组装"]
Mod --> Mods["models.rs<br/>模型列表"]
Mod --> Dir["direct.rs<br/>原生转发"]
Proto --> ModelReq["ModelRequest<br/>内部请求结构"]
Out --> Events["ModelEvent<br/>Provider事件"]
```

**图表来源**  
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)
- [server/src/api/byok/protocol.rs:1-10](file://server/src/api/byok/protocol.rs#L1-L10)
- [server/src/api/byok/output.rs:1-24](file://server/src/api/byok/output.rs#L1-L24)
- [server/src/api/byok/models.rs:1-12](file://server/src/api/byok/models.rs#L1-L12)
- [server/src/api/byok/direct.rs:1-24](file://server/src/api/byok/direct.rs#L1-L24)

**章节来源**  
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)

## 性能与限流建议

- 合理设置 max_completion_tokens，避免过长输出导致延迟与成本上升。
- 使用流式响应降低首字节延迟，提升用户体验。
- 对高频调用方实施应用层限流，结合上游服务的 rate limit 头进行提示。
- 复用连接与减少重复鉴权开销，建议在客户端侧做连接池与重试策略。
- 关注 usage 中的 cached_tokens，优化 prompt 以减少重复计算。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南

- 确认外部 API 已启用且 API Key 正确。
- 检查 model 是否为有效的公开模型 ID。
- 校验 messages 的 role 与 content 是否符合规范。
- 若出现 upstream error，查看日志中的错误类型与上游状态码。
- 流式响应未结束，检查 finish_reason 与 usage 事件是否到达。

**章节来源**  
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/output.rs:241-244](file://server/src/api/byok/output.rs#L241-L244)

## 结论

`POST /byok/v1/chat/completions` 提供了稳定、兼容 OpenAI 协议的聊天补全能力，支持文本生成、工具调用与多轮对话，并提供流式与非流式两种响应模式。通过统一的鉴权、模型映射与协议转换，调用方可快速集成并享受缓存与用量统计带来的收益。在生产环境中，建议结合限流、超时与监控策略，确保高可用与可控成本。