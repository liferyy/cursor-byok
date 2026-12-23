# BYOK 管理 API

<cite>
**本文引用的文件**   
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/api/byok/direct.rs](file://server/src/api/byok/direct.rs)
- [server/src/control/models.rs](file://server/src/control/models.rs)
- [server/src/control/settings.rs](file://server/src/control/settings.rs)
- [server/src/store/settings.rs](file://server/src/store/settings.rs)
- [server/src/model/configuration.rs](file://server/src/model/configuration.rs)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [接口规范](#接口规范)
6. [依赖关系分析](#依赖关系分析)
7. [性能与流式处理](#性能与流式处理)
8. [故障排查](#故障排查)
9. [结论](#结论)
10. [附录：JSON Schema 与最佳实践](#附录json-schema-与最佳实践)

## 简介

BYOK 管理 API 提供两类能力：

- **外部兼容调用接口**：以 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages 协议对外暴露，用于将 Cursor 的 Agent 请求转发到用户配置的模型。
- **本地控制接口**：用于模型配置管理、连接测试、外部 API 开关与密钥管理等运维操作。

外部调用接口通过统一的鉴权机制保护；模型配置由本地控制接口维护，并在外部调用时进行公开标识解析、协议转换、流式事件映射和用量统计。

## 项目结构

BYOK 相关代码主要分布在以下模块：

- `server/src/api/byok`：外部兼容 API 的路由、鉴权、协议解析、输出映射和原生直转。
- `server/src/control`：本地控制面板路由，包含模型配置、设置、插件等管理端点。
- `server/src/store/settings.rs`：外部 API 开关与密钥的持久化存储。
- `server/src/model/configuration.rs`：模型配置输入、校验、哈希计算、请求 URL 解析与敏感头过滤。

```mermaid
graph TB
subgraph "外部兼容 API"
BYOK_MOD["byok/mod.rs<br/>路由与鉴权"]
BYOK_PROTO["byok/protocol.rs<br/>协议解析"]
BYOK_OUTPUT["byok/output.rs<br/>响应与流式映射"]
BYOK_DIRECT["byok/direct.rs<br/>原生直转"]
BYOK_MODELS["byok/models.rs<br/>模型列表"]
end
subgraph "本地控制 API"
CTRL_MODELS["control/models.rs<br/>模型 CRUD 与测试"]
CTRL_SETTINGS["control/settings.rs<br/>外部 API 设置"]
STORE_SETTINGS["store/settings.rs<br/>设置持久化"]
end
subgraph "模型配置"
MODEL_CONF["model/configuration.rs<br/>配置校验与哈希"]
end
BYOK_MOD --> BYOK_MODELS
BYOK_MOD --> BYOK_PROTO
BYOK_MOD --> BYOK_OUTPUT
BYOK_MOD --> BYOK_DIRECT
BYOK_DIRECT --> MODEL_CONF
CTRL_MODELS --> MODEL_CONF
CTRL_SETTINGS --> STORE_SETTINGS
BYOK_MOD --> STORE_SETTINGS
```

**图表来源**  
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/protocol.rs:12-27](file://server/src/api/byok/protocol.rs#L12-L27)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/control/models.rs:29-99](file://server/src/control/models.rs#L29-L99)
- [server/src/control/settings.rs:39-50](file://server/src/control/settings.rs#L39-L50)
- [server/src/store/settings.rs:201-233](file://server/src/store/settings.rs#L201-L233)
- [server/src/model/configuration.rs:142-213](file://server/src/model/configuration.rs#L142-L213)

**章节来源**  
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)
- [server/src/control/models.rs:1-99](file://server/src/control/models.rs#L1-L99)
- [server/src/control/settings.rs:1-50](file://server/src/control/settings.rs#L1-L50)
- [server/src/store/settings.rs:201-233](file://server/src/store/settings.rs#L201-L233)
- [server/src/model/configuration.rs:142-213](file://server/src/model/configuration.rs#L142-L213)

## 核心组件

### 外部兼容 API 路由与鉴权

外部兼容 API 提供三个生成端点和一个模型列表端点：

| HTTP 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/byok/v1/models` | 列出当前可用的公开模型 ID |
| POST | `/byok/v1/chat/completions` | OpenAI Chat Completions 协议 |
| POST | `/byok/v1/responses` | OpenAI Responses 协议 |
| POST | `/byok/v1/messages` | Anthropic Messages 协议 |

所有写类或生成类请求都会经过统一鉴权流程：

1. 读取外部 API 设置。
2. 若未启用，返回 `403 Forbidden`。
3. 从 `Authorization: Bearer <key>` 或 `x-api-key` 提取密钥。
4. 使用常量时间比较验证密钥。
5. 密钥无效返回 `401 Unauthorized`。

错误响应统一为：

```json
{
  "error": {
    "message": "具体错误信息",
    "type": "invalid_request_error 或 server_error"
  }
}
```

**章节来源**  
- [server/src/api/byok/mod.rs:34-55](file://server/src/api/byok/mod.rs#L34-L55)
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/api/byok/mod.rs:104-136](file://server/src/api/byok/mod.rs#L104-L136)

### 模型列表与公开标识

`GET /byok/v1/models` 返回当前已配置的内置模型和插件模型。每个模型的公开标识格式为：

- 内置模型：`<分组>/<模型ID>`
- 插件模型：`plugin:<插件ID>:<提供商ID>/<模型ID>`

响应结构遵循 OpenAI 模型列表风格：

```json
{
  "object": "list",
  "data": [
    {
      "id": "公开模型ID",
      "object": "model",
      "created": 0,
      "owned_by": "cursor-byok",
      "name": "显示名称"
    }
  ]
}
```

**章节来源**  
- [server/src/api/byok/models.rs:7-67](file://server/src/api/byok/models.rs#L7-L67)

### 协议解析与消息映射

外部请求会被解析为内部 `ModelRequest`，支持三种协议：

| 协议 | 提供商类型 | 关键字段 |
|---|---|---|
| OpenAI Chat | `openai-chat` | `messages`、`tools`、`max_completion_tokens` 或 `max_tokens` |
| OpenAI Responses | `openai-responses` | `instructions`、`input`、`tools`、`max_output_tokens` |
| Anthropic Messages | `anthropic` | `system`、`messages`、`tools`、`max_tokens` |

解析阶段会执行以下校验：

- `model` 必填且非空。
- 至少需要一个输入消息。
- 工具定义必须包含 `name`。
- 图片内容仅支持 base64 data URL。
- 不支持的角色或内容类型会返回协议错误。

**章节来源**  
- [server/src/api/byok/protocol.rs:12-88](file://server/src/api/byok/protocol.rs#L12-L88)
- [server/src/api/byok/protocol.rs:123-176](file://server/src/api/byok/protocol.rs#L123-L176)
- [server/src/api/byok/protocol.rs:178-272](file://server/src/api/byok/protocol.rs#L178-L272)
- [server/src/api/byok/protocol.rs:274-324](file://server/src/api/byok/protocol.rs#L274-L324)
- [server/src/api/byok/protocol.rs:326-428](file://server/src/api/byok/protocol.rs#L326-L428)
- [server/src/api/byok/protocol.rs:430-458](file://server/src/api/byok/protocol.rs#L430-L458)

### 原生直转

当请求的模型属于原生提供商类型时，系统可选择不做内部事件投影，直接转发原始 HTTP 请求并透传上游响应。该模式适用于希望保留上游完整行为或自定义响应的场景。

直转过程会：

- 替换 `model` 字段为内部模型 ID。
- 注入上游所需的 `Authorization` 或 `x-api-key`。
- 记录请求头、请求体、响应状态、响应头和流式分片。
- 解析用量、完成原因和失败信息。

**章节来源**  
- [server/src/api/byok/direct.rs:26-47](file://server/src/api/byok/direct.rs#L26-L47)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/api/byok/direct.rs:202-265](file://server/src/api/byok/direct.rs#L202-L265)
- [server/src/api/byok/direct.rs:267-380](file://server/src/api/byok/direct.rs#L267-L380)

### 输出映射与流式事件

非直转模式下，内部 Provider 事件会被转换为各协议的 JSON 或 SSE 事件：

- **Chat**：`chat.completion` 或 `chat.completion.chunk`。
- **Responses**：`response.created`、`response.output_text.delta`、`response.completed` 等。
- **Messages**：`content_block_start`、`content_block_delta`、`message_delta`、`message_stop`。

流式响应会在客户端断开或上游结束时自动取消。

**章节来源**  
- [server/src/api/byok/output.rs:25-162](file://server/src/api/byok/output.rs#L25-L162)
- [server/src/api/byok/output.rs:164-180](file://server/src/api/byok/output.rs#L164-L180)
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)
- [server/src/api/byok/output.rs:261-445](file://server/src/api/byok/output.rs#L261-L445)

## 架构总览

```mermaid
sequenceDiagram
participant Client as "调用方"
participant Router as "byok 路由"
participant Auth as "鉴权中间逻辑"
participant Models as "模型列表"
participant Protocol as "协议解析"
participant Output as "输出映射"
participant Direct as "原生直转"
participant Store as "设置存储"
Client->>Router : "POST /byok/v1/chat/completions"
Router->>Auth : "检查外部 API 是否启用"
Auth->>Store : "读取 external_api 设置"
Store-->>Auth : "enabled 与 api_key"
Auth->>Auth : "验证 Authorization 或 x-api-key"
Auth-->>Router : "通过或未通过"
Router->>Models : "获取公开模型"
Models-->>Router : "模型列表"
Router->>Protocol : "解析请求体"
Protocol-->>Router : "内部 ModelRequest"
alt "匹配原生提供商"
Router->>Direct : "转发原始请求"
Direct-->>Client : "上游响应或错误"
else "内部流式处理"
Router->>Output : "消费 Provider 事件"
Output-->>Client : "JSON 或 SSE 事件"
end
```

**图表来源**  
- [server/src/api/byok/mod.rs:104-201](file://server/src/api/byok/mod.rs#L104-L201)
- [server/src/api/byok/models.rs:14-67](file://server/src/api/byok/models.rs#L14-L67)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-254](file://server/src/api/byok/output.rs#L164-L254)
- [server/src/api/byok/direct.rs:49-200](file://server/src/api/byok/direct.rs#L49-L200)
- [server/src/store/settings.rs:201-233](file://server/src/store/settings.rs#L201-L233)

## 接口规范

### 外部兼容 API

#### 列出模型

- **方法**：`GET`
- **路径**：`/byok/v1/models`
- **认证**：需要有效的 `Authorization: Bearer <key>` 或 `x-api-key`
- **成功响应**：`200 OK`，返回模型列表
- **失败响应**：
  - `401 Unauthorized`：密钥无效
  - `403 Forbidden`：外部 API 未启用
  - `500 Internal Server Error`：读取设置失败

**章节来源**  
- [server/src/api/byok/mod.rs:104-112](file://server/src/api/byok/mod.rs#L104-L112)
- [server/src/api/byok/models.rs:61-67](file://server/src/api/byok/models.rs#L61-L67)

#### 聊天补全

- **方法**：`POST`
- **路径**：`/byok/v1/chat/completions`
- **认证**：需要有效的 `Authorization: Bearer <key>` 或 `x-api-key`
- **请求体关键字段**：
  - `model`：必填，公开模型 ID
  - `messages`：必填，消息数组
  - `tools`：可选，工具定义
  - `stream`：可选，布尔值
  - `max_completion_tokens` 或 `max_tokens`：可选，最大输出 token
- **成功响应**：`200 OK`，返回 `chat.completion` 或流式 `chat.completion.chunk`
- **失败响应**：
  - `400 Bad Request`：缺少 `model`、消息为空、协议解析失败
  - `401 Unauthorized`：密钥无效
  - `403 Forbidden`：外部 API 未启用
  - `404 Not Found`：模型不存在
  - `502 Bad Gateway`：上游错误或内部流结束未完成

**章节来源**  
- [server/src/api/byok/mod.rs:114-120](file://server/src/api/byok/mod.rs#L114-L120)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/protocol.rs:44-52](file://server/src/api/byok/protocol.rs#L44-L52)
- [server/src/api/byok/output.rs:71-110](file://server/src/api/byok/output.rs#L71-L110)

#### 响应协议

- **方法**：`POST`
- **路径**：`/byok/v1/responses`
- **认证**：需要有效的 `Authorization: Bearer <key>` 或 `x-api-key`
- **请求体关键字段**：
  - `model`：必填，公开模型 ID
  - `instructions`：可选，系统指令
  - `input`：必填，文本或输入项数组
  - `tools`：可选，工具定义
  - `max_output_tokens`：可选，最大输出 token
  - `stream`：可选，布尔值
- **成功响应**：`200 OK`，返回 `response` 或流式 `response.*` 事件
- **失败响应**：
  - `400 Bad Request`：`input` 缺失或格式错误
  - `401 Unauthorized`：密钥无效
  - `403 Forbidden`：外部 API 未启用
  - `404 Not Found`：模型不存在
  - `502 Bad Gateway`：上游错误或内部流结束未完成

**章节来源**  
- [server/src/api/byok/mod.rs:122-128](file://server/src/api/byok/mod.rs#L122-L128)
- [server/src/api/byok/protocol.rs:53-66](file://server/src/api/byok/protocol.rs#L53-L66)
- [server/src/api/byok/output.rs:84-95](file://server/src/api/byok/output.rs#L84-L95)

#### Anthropic 消息协议

- **方法**：`POST`
- **路径**：`/byok/v1/messages`
- **认证**：需要有效的 `Authorization: Bearer <key>` 或 `x-api-key`
- **请求体关键字段**：
  - `model`：必填，公开模型 ID
  - `system`：可选，系统提示
  - `messages`：必填，消息数组
  - `tools`：可选，工具定义
  - `max_tokens`：可选，最大输出 token
  - `stream`：可选，布尔值
- **成功响应**：`200 OK`，返回 `message` 或流式 `content_block_*`、`message_delta`、`message_stop`
- **失败响应**：
  - `400 Bad Request`：`messages` 缺失或内容格式错误
  - `401 Unauthorized`：密钥无效
  - `403 Forbidden`：外部 API 未启用
  - `404 Not Found`：模型不存在
  - `502 Bad Gateway`：上游错误或内部流结束未完成

**章节来源**  
- [server/src/api/byok/mod.rs:130-136](file://server/src/api/byok/mod.rs#L130-L136)
- [server/src/api/byok/protocol.rs:67-72](file://server/src/api/byok/protocol.rs#L67-L72)
- [server/src/api/byok/protocol.rs:326-428](file://server/src/api/byok/protocol.rs#L326-L428)
- [server/src/api/byok/output.rs:96-109](file://server/src/api/byok/output.rs#L96-L109)

### 本地控制 API

#### 外部 API 设置

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/__byok-api__/api/settings/external-api` | 查询外部 API 开关与密钥 |
| PUT | `/__byok-api__/api/settings/external-api` | 更新外部 API 开关与密钥 |

请求体：

```json
{
  "enabled": true,
  "api_key": "your-external-api-key"
}
```

规则：

- 启用时必须提供非空 `api_key`。
- 保存时会去除密钥首尾空白。
- 密钥通过常量时间比较进行鉴权。

**章节来源**  
- [server/src/control/settings.rs:39-50](file://server/src/control/settings.rs#L39-L50)
- [server/src/store/settings.rs:201-233](file://server/src/store/settings.rs#L201-L233)

#### 模型配置管理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/__byok-api__/api/models` | 列出所有模型配置 |
| POST | `/__byok-api__/api/models` | 批量创建模型配置 |
| PUT | `/__byok-api__/api/models/order` | 按哈希重排模型顺序 |
| PUT | `/__byok-api__/api/models/{model_hash}` | 更新单个模型配置 |
| DELETE | `/__byok-api__/api/models/{model_hash}` | 删除模型配置 |
| POST | `/__byok-api__/api/models/{model_hash}/test/{test_id}` | 测试模型连接 |
| DELETE | `/__byok-api__/api/models/{model_hash}/test/{test_id}` | 取消连接测试 |
| POST | `/__byok-api__/api/models/discover` | 发现可用模型 |
| GET | `/__byok-api__/api/models/import-v0049` | 预览旧版本导入 |
| POST | `/__byok-api__/api/models/import-v0049` | 执行旧版本导入 |

批量创建请求体：

```json
{
  "models": [
    {
      "display_name": "示例模型",
      "type": "openai",
      "base_url": "https://example.com",
      "api_key": "sk-example",
      "tooltip_data": "备注",
      "model_id": "gpt-4o",
      "openai_endpoint": "/v1/chat/completions"
    }
  ]
}
```

**章节来源**  
- [server/src/control/models.rs:19-99](file://server/src/control/models.rs#L19-L99)
- [server/src/model/configuration.rs:142-213](file://server/src/model/configuration.rs#L142-L213)

### 数据验证规则

模型配置输入在保存前会执行以下校验：

- `display_name`、`base_url`、`api_key`、`tooltip_data`、`model_id` 必填且非空。
- `base_url` 必须是合法的 HTTP(S) URL，且不能包含 fragment。
- `openai_endpoint` 仅允许 `/v1/chat/completions` 或 `/v1/responses`。
- `openai_extra_params` 和 `anthropic_extra_params` 必须是 JSON 对象。
- `custom_headers` 必须是键名非空、值为字符串的对象。
- `context_window_tokens`、`max_completion_tokens`、`anthropic_max_tokens`、`thinking_budget_tokens` 若存在必须大于零。
- 定价字段若启用则必须为非负有限数值，且不超过每百万 token 上限。

**章节来源**  
- [server/src/model/configuration.rs:269-345](file://server/src/model/configuration.rs#L269-L345)
- [server/src/model/configuration.rs:368-413](file://server/src/model/configuration.rs#L368-L413)
- [server/src/model/configuration.rs:424-453](file://server/src/model/configuration.rs#L424-L453)
- [server/src/model/configuration.rs:455-513](file://server/src/model/configuration.rs#L455-L513)

## 依赖关系分析

```mermaid
graph LR
BYOK_MOD["byok/mod.rs"] --> STORE_SETTINGS["store/settings.rs"]
BYOK_MOD --> MODELS_RS["byok/models.rs"]
BYOK_MOD --> PROTOCOL_RS["byok/protocol.rs"]
BYOK_MOD --> OUTPUT_RS["byok/output.rs"]
BYOK_MOD --> DIRECT_RS["byok/direct.rs"]
DIRECT_RS --> MODEL_CONF["model/configuration.rs"]
CTRL_MODELS["control/models.rs"] --> MODEL_CONF
CTRL_SETTINGS["control/settings.rs"] --> STORE_SETTINGS
```

**图表来源**  
- [server/src/api/byok/mod.rs:19-32](file://server/src/api/byok/mod.rs#L19-L32)
- [server/src/api/byok/direct.rs:16-22](file://server/src/api/byok/direct.rs#L16-L22)
- [server/src/control/models.rs:9-17](file://server/src/control/models.rs#L9-L17)
- [server/src/control/settings.rs:10-15](file://server/src/control/settings.rs#L10-L15)

**章节来源**  
- [server/src/api/byok/mod.rs:19-32](file://server/src/api/byok/mod.rs#L19-L32)
- [server/src/api/byok/direct.rs:16-22](file://server/src/api/byok/direct.rs#L16-L22)
- [server/src/control/models.rs:9-17](file://server/src/control/models.rs#L9-L17)
- [server/src/control/settings.rs:10-15](file://server/src/control/settings.rs#L10-L15)

## 性能与流式处理

外部兼容 API 支持两种响应模式：

- **完整响应**：等待 Provider 流结束，合并文本、工具调用和用量后一次性返回。
- **流式响应**：使用 SSE 逐块推送事件，适合长对话、工具调用和实时输出。

流式处理的关键特性：

- 客户端断开或上游结束时自动取消。
- Chat 协议在结束时发送 `[DONE]`。
- Responses 协议发送 `response.completed`。
- Messages 协议发送 `message_stop`。
- 原生直转模式会透传上游状态码和响应头，并记录流式分片。

**章节来源**  
- [server/src/api/byok/output.rs:164-180](file://server/src/api/byok/output.rs#L164-L180)
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)
- [server/src/api/byok/output.rs:261-445](file://server/src/api/byok/output.rs#L261-L445)
- [server/src/api/byok/direct.rs:202-265](file://server/src/api/byok/direct.rs#L202-L265)

## 故障排查

常见错误及含义：

| 状态码 | 含义 | 可能原因 |
|---|---|---|
| `400 Bad Request` | 请求参数或协议错误 | 缺少 `model`、消息为空、图片格式不支持、工具定义不完整 |
| `401 Unauthorized` | 密钥无效 | `Authorization` 或 `x-api-key` 与设置不匹配 |
| `403 Forbidden` | 外部 API 未启用 | 未开启 `external_api.enabled` |
| `404 Not Found` | 模型不存在 | `model` 不在当前公开模型列表中 |
| `502 Bad Gateway` | 上游或内部流错误 | 上游返回错误、Provider 流结束未完成 |
| `500 Internal Server Error` | 服务器内部错误 | 读取设置失败、数据库写入失败 |

排查建议：

1. 先确认外部 API 已启用且密钥正确。
2. 使用 `GET /byok/v1/models` 确认 `model` 字段使用的是公开模型 ID。
3. 检查消息角色、内容和工具定义是否符合协议要求。
4. 若使用原生直转，确认上游返回的状态码和事件结构。
5. 查看本地控制接口的模型测试响应，确认连接是否正常。

**章节来源**  
- [server/src/api/byok/mod.rs:53-89](file://server/src/api/byok/mod.rs#L53-L89)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/direct.rs:147-199](file://server/src/api/byok/direct.rs#L147-L199)

## 结论

BYOK 管理 API 将模型配置管理与外部兼容调用解耦：

- 本地控制接口负责模型配置、排序、测试和外部 API 设置。
- 外部兼容接口负责鉴权、协议解析、流式映射和用量统计。
- 原生直转模式为高级用户提供上游透传能力。
- 严格的输入校验和错误分类有助于快速定位问题。

集成时应优先使用公开模型 ID，确保密钥安全，并根据业务需求选择完整响应或流式响应。

## 附录：JSON Schema 与最佳实践

### 外部 API 设置 Schema

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "enabled": { "type": "boolean" },
    "api_key": { "type": "string" }
  },
  "required": ["enabled", "api_key"],
  "additionalProperties": false
}
```

### 模型配置输入 Schema

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "sort_order": { "type": "integer", "minimum": 0 },
    "display_name": { "type": "string", "minLength": 1 },
    "group_name": { "type": "string" },
    "type": { "enum": ["openai", "anthropic"] },
    "base_url": { "type": "string", "format": "uri", "pattern": "^https?://" },
    "use_full_url": { "type": "boolean" },
    "api_key": { "type": "string", "minLength": 1 },
    "tooltip_data": { "type": "string", "minLength": 1 },
    "model_id": { "type": "string", "minLength": 1 },
    "pricing": { "type": "object" },
    "reasoning_effort": { "type": "string", "enum": ["low", "medium", "high", "xhigh", "max"] },
    "openai_endpoint": { "enum": ["/v1/chat/completions", "/v1/responses"] },
    "openai_extra_params_enabled": { "type": "boolean" },
    "openai_extra_params": { "type": "object" },
    "custom_headers_enabled": { "type": "boolean" },
    "custom_headers": { "type": "object" },
    "anthropic_extra_params_enabled": { "type": "boolean" },
    "anthropic_extra_params": { "type": "object" },
    "context_window_tokens": { "type": "integer", "exclusiveMinimum": 0 },
    "max_completion_tokens": { "type": "integer", "exclusiveMinimum": 0 },
    "anthropic_max_tokens": { "type": "integer", "exclusiveMinimum": 0 },
    "anthropic_thinking_effort": { "type": "string", "enum": ["low", "medium", "high", "xhigh", "max"] },
    "thinking_budget_tokens": { "type": "integer", "exclusiveMinimum": 0 }
  },
  "required": ["display_name", "type", "base_url", "api_key", "tooltip_data", "model_id"],
  "additionalProperties": false
}
```

### 安全与权限最佳实践

- 始终通过 `Authorization: Bearer <key>` 或 `x-api-key` 调用外部兼容 API。
- 不要将密钥硬编码到前端或不可信环境。
- 仅在受信任网络中暴露本地控制接口。
- 定期轮换外部 API 密钥。
- 使用最小权限原则配置模型访问范围。
- 对敏感请求头进行脱敏后再记录。
- 在生产环境中启用 HTTPS 并限制跨域访问。

**章节来源**  
- [server/src/api/byok/mod.rs:57-102](file://server/src/api/byok/mod.rs#L57-L102)
- [server/src/model/configuration.rs:424-429](file://server/src/model/configuration.rs#L424-L429)
- [server/src/store/settings.rs:214-233](file://server/src/store/settings.rs#L214-L233)