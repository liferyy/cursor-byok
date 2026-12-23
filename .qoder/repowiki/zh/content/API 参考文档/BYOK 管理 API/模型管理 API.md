# 模型管理 API

<cite>
**本文引用的文件**   
- [server/src/api/byok/mod.rs](file://server/src/api/byok/mod.rs)
- [server/src/api/byok/models.rs](file://server/src/api/byok/models.rs)
- [server/src/api/byok/protocol.rs](file://server/src/api/byok/protocol.rs)
- [server/src/api/byok/output.rs](file://server/src/api/byok/output.rs)
- [server/src/model/configuration.rs](file://server/src/model/configuration.rs)
- [server/src/store/models.rs](file://server/src/store/models.rs)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [接口详解](#接口详解)
6. [依赖关系分析](#依赖关系分析)
7. [性能与扩展性](#性能与扩展性)
8. [故障排查](#故障排查)
9. [结论](#结论)

## 简介

本文档面向使用“自带密钥”外部模型能力的开发者，聚焦模型管理 API 的公开能力。重点包括：

- 模型列表查询端点 `GET /byok/v1/models` 的请求参数、响应格式和状态码。
- 模型配置的 JSON Schema 定义、字段说明和数据验证规则。
- 模型 ID 映射机制、提供商类型识别和配置校验逻辑。
- 实际调用示例与错误处理建议。

该 API 用于列出已配置的 OpenAI 兼容或 Anthropic 兼容模型，并支持通过统一的内部协议将请求转发到对应提供商。

## 项目结构

与模型管理 API 直接相关的后端代码位于 `server/src/api/byok` 及其依赖模块中：

- `mod.rs`：路由注册、鉴权、公共生成流程。
- `models.rs`：模型列表组装与对外响应结构。
- `protocol.rs`：OpenAI Chat、OpenAI Responses、Anthropic Messages 三种协议的解析。
- `output.rs`：流式与非流式输出转换。
- `model/configuration.rs`：模型配置输入、持久化结构、校验与哈希计算。
- `store/models.rs`：模型配置的数据库读写与排序更新。

```mermaid
graph TB
Client["客户端"] --> Router["API 路由<br/>/byok/v1/*"]
Router --> Auth["鉴权中间件"]
Auth --> ListModels["模型列表处理器"]
Auth --> Generate["统一生成处理器"]
ListModels --> ModelList["模型列表服务"]
ModelList --> Store["模型存储层"]
Generate --> ProtocolParser["协议解析器"]
Generate --> ProviderStream["提供商事件流"]
ProviderStream --> OutputFormatter["输出格式化器"]
Store --> Database["SQLite 模型配置表"]
```

**图表来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/models.rs:14-58](file://server/src/api/byok/models.rs#L14-L58)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-180](file://server/src/api/byok/output.rs#L164-L180)
- [server/src/store/models.rs:27-47](file://server/src/store/models.rs#L27-L47)

**章节来源**
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)
- [server/src/api/byok/models.rs:1-67](file://server/src/api/byok/models.rs#L1-L67)
- [server/src/model/configuration.rs:142-213](file://server/src/model/configuration.rs#L142-L213)
- [server/src/store/models.rs:1-47](file://server/src/store/models.rs#L1-L47)

## 核心组件

### 模型列表组件

模型列表由两部分组成：

1. 数据库中已配置的模型。
2. 插件注册的已配置模型。

对外暴露的公开模型 ID 采用以下规则：

- 普通模型：`{group}/{model_id}`。
- 插件模型：`plugin:{plugin_id}:{provider_id}/{model_id}`。

如果未配置分组名，则从 `base_url` 的主机名推导分组；主机名解析失败时回退为原始 `base_url`。

```mermaid
flowchart TD
Start(["开始"]) --> LoadStore["读取数据库中的模型配置"]
LoadStore --> Sort["按排序顺序、显示名称、模型哈希排序"]
Sort --> GroupResolve{"是否配置分组名?"}
GroupResolve --> |是| UseGroup["使用配置分组名"]
GroupResolve --> |否| HostParse["尝试从 base_url 解析主机名"]
HostParse --> PublicId["拼接 public_id"]
UseGroup --> PublicId
PublicId --> Deduplicate["去重"]
Deduplicate --> Plugins["加载插件模型"]
Plugins --> PluginPublicId["拼接 plugin:plugin_id:provider_id/model_id"]
PluginPublicId --> Response["返回 object=list 的数据数组"]
```

**图表来源**
- [server/src/api/byok/models.rs:14-58](file://server/src/api/byok/models.rs#L14-L58)
- [server/src/api/byok/models.rs:61-66](file://server/src/api/byok/models.rs#L61-L66)

**章节来源**
- [server/src/api/byok/models.rs:1-67](file://server/src/api/byok/models.rs#L1-L67)

### 协议解析组件

系统支持三种外部协议：

| 协议 | 提供商类型 | 典型用途 |
|---|---|---|
| OpenAI Chat | `openai-chat` | 标准聊天补全 |
| OpenAI Responses | `openai-responses` | 新版响应协议 |
| Anthropic Messages | `anthropic` | Anthropic 消息协议 |

解析过程会：

- 校验必填字段 `model`。
- 根据协议解析消息、工具定义、最大输出 Token 等。
- 要求至少存在一条输入消息。
- 将不同协议统一转换为内部请求结构。

**章节来源**
- [server/src/api/byok/protocol.rs:12-27](file://server/src/api/byok/protocol.rs#L12-L27)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)

### 输出格式化组件

输出组件负责把提供商事件流转换为三种协议对应的响应格式：

- 非流式：一次性返回完整结果。
- 流式：按协议发送 SSE 事件。
- 工具调用：维护工具调用索引、ID、名称和参数增量。
- 用量统计：按协议映射 `prompt_tokens`、`input_tokens`、`cache_read_input_tokens` 等字段。

**章节来源**
- [server/src/api/byok/output.rs:25-39](file://server/src/api/byok/output.rs#L25-L39)
- [server/src/api/byok/output.rs:71-161](file://server/src/api/byok/output.rs#L71-L161)
- [server/src/api/byok/output.rs:164-180](file://server/src/api/byok/output.rs#L164-L180)
- [server/src/api/byok/output.rs:189-254](file://server/src/api/byok/output.rs#L189-L254)

### 模型配置与校验组件

模型配置分为两类结构：

- `ModelConfigInput`：用户提交的配置输入。
- `ModelConfig`：持久化后的配置结构。

校验逻辑包括：

- 必填字段不能为空。
- `base_url` 必须是合法的 HTTP(S) URL，且包含主机名。
- OpenAI 端点只能是聊天或 Responses 端点。
- 自定义头部必须是对象，键非空，值为字符串。
- 单价必须为非负数且在允许范围内。
- Token 相关数值必须大于零。
- 推理强度只能取 `low`、`medium`、`high`、`xhigh`、`max`。

**章节来源**
- [server/src/model/configuration.rs:142-182](file://server/src/model/configuration.rs#L142-L182)
- [server/src/model/configuration.rs:184-213](file://server/src/model/configuration.rs#L184-L213)
- [server/src/model/configuration.rs:269-345](file://server/src/model/configuration.rs#L269-L345)
- [server/src/model/configuration.rs:368-413](file://server/src/model/configuration.rs#L368-L413)
- [server/src/model/configuration.rs:431-453](file://server/src/model/configuration.rs#L431-L453)
- [server/src/model/configuration.rs:455-513](file://server/src/model/configuration.rs#L455-L513)

## 架构总览

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Router as "API 路由"
participant Auth as "鉴权"
participant Models as "模型列表服务"
participant Store as "模型存储"
participant Parser as "协议解析器"
participant Provider as "提供商事件流"
participant Output as "输出格式化器"
Client->>Router : GET /byok/v1/models
Router->>Auth : 校验 API Key
Auth-->>Router : 通过或未通过
Router->>Models : 获取模型列表
Models->>Store : 读取模型配置
Store-->>Models : 模型配置集合
Models-->>Client : object=list + data[]
Client->>Router : POST /byok/v1/chat/completions
Router->>Auth : 校验 API Key
Auth-->>Router : 通过或未通过
Router->>Parser : 解析协议与消息
Parser-->>Router : 内部请求结构
Router->>Provider : 发起流式或非流式调用
Provider-->>Output : 事件流
Output-->>Client : 协议响应或 SSE 事件
```

**图表来源**
- [server/src/api/byok/mod.rs:34-51](file://server/src/api/byok/mod.rs#L34-L51)
- [server/src/api/byok/mod.rs:104-112](file://server/src/api/byok/mod.rs#L104-L112)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/models.rs:14-58](file://server/src/api/byok/models.rs#L14-L58)
- [server/src/api/byok/protocol.rs:35-88](file://server/src/api/byok/protocol.rs#L35-L88)
- [server/src/api/byok/output.rs:164-180](file://server/src/api/byok/output.rs#L164-L180)

## 接口详解

### 模型列表查询

#### 端点

```text
GET /byok/v1/models
```

#### 鉴权方式

服务端要求外部 API 功能已启用，并通过以下任一方式提供 API Key：

- `Authorization: Bearer <api_key>`
- `x-api-key: <api_key>`

若未启用外部 API，返回禁止访问错误。  
若 API Key 无效，返回未授权错误。

#### 请求参数

| 位置 | 名称 | 类型 | 是否必填 | 说明 |
|---|---|---|---:|---|
| Header | `Authorization` | 字符串 | 否 | 以 `Bearer ` 开头的令牌 |
| Header | `x-api-key` | 字符串 | 否 | 备用 API Key 头 |

#### 响应体

响应根对象固定为 `object: list`，数据位于 `data` 数组中。每个元素代表一个可用模型。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | 字符串 | 公开模型 ID |
| `object` | 字符串 | 固定为 `model` |
| `created` | 数字 | 当前实现固定为 `0` |
| `owned_by` | 字符串 | 固定为 `cursor-byok` |
| `name` | 字符串 | 模型显示名称 |

#### 公开模型 ID 规则

| 来源 | 公开 ID 格式 |
|---|---|
| 数据库模型 | `{group}/{model_id}` |
| 插件模型 | `plugin:{plugin_id}:{provider_id}/{model_id}` |

当模型未配置分组名时，公开 ID 的分组部分来自 `base_url` 的主机名；主机名无法解析时回退为 `base_url`。

#### 状态码

| 状态码 | 含义 |
|---|---|
| `200` | 成功返回模型列表 |
| `401` | API Key 无效 |
| `403` | 外部 API 被禁用 |
| `409` | 读取模型配置时发生冲突或内部错误 |
| `500` | 服务器内部错误 |

#### 使用示例

请求示例：

```http
GET /byok/v1/models
Authorization: Bearer your-api-key
```

成功响应示例：

```json
{
  "object": "list",
  "data": [
    {
      "id": "example-host/gpt-4o",
      "object": "model",
      "created": 0,
      "owned_by": "cursor-byok",
      "name": "GPT-4o"
    }
  ]
}
```

#### 错误处理建议

- 客户端应先检查 `403`，确认外部 API 是否启用。
- 收到 `401` 时应重新获取或刷新 API Key。
- 收到 `409` 时应重试一次；若持续失败，应检查模型配置是否损坏。
- 所有错误响应均包含 `error.message` 和 `error.type`。

**章节来源**
- [server/src/api/byok/mod.rs:53-89](file://server/src/api/byok/mod.rs#L53-L89)
- [server/src/api/byok/mod.rs:104-112](file://server/src/api/byok/mod.rs#L104-L112)
- [server/src/api/byok/models.rs:14-66](file://server/src/api/byok/models.rs#L14-L66)

### 模型配置 JSON Schema 定义

以下为模型配置输入结构的字段定义。该结构对应 `ModelConfigInput`。

| 字段 | 类型 | 是否必填 | 默认值 | 说明 |
|---|---|---:|---|---|
| `sort_order` | 整数 | 否 | `0` | 排序权重，最小为 `0` |
| `display_name` | 字符串 | 是 | 无 | 模型显示名称 |
| `group_name` | 字符串 | 否 | 无 | 供应商分组显示名；首尾空白会被去除，空串归一为 `null` |
| `type` | 枚举 | 是 | 无 | 取值 `openai` 或 `anthropic` |
| `base_url` | 字符串 | 是 | 无 | 模型请求地址，必须是合法 HTTP(S) URL 且含主机名 |
| `use_full_url` | 布尔 | 否 | `false` | 是否直接使用 `base_url` 作为请求地址 |
| `api_key` | 字符串 | 是 | 无 | 模型 API Key |
| `tooltip_data` | 字符串 | 是 | 无 | 模型提示文本 |
| `model_id` | 字符串 | 是 | 无 | 模型标识 |
| `pricing` | 对象 | 否 | 未定价 | 定价配置 |
| `reasoning_effort` | 字符串 | 否 | 无 | OpenAI 推理强度 |
| `openai_endpoint` | 字符串 | 是 | 无 | OpenAI 端点，仅 `openai-chat` 或 `openai-responses` |
| `openai_extra_params_enabled` | 布尔 | 否 | `false` | 是否启用 OpenAI 额外参数 |
| `openai_extra_params` | 对象 | 否 | `{}` | OpenAI 额外参数 |
| `custom_headers_enabled` | 布尔 | 否 | `false` | 是否启用自定义头部 |
| `custom_headers` | 对象 | 否 | `{}` | 自定义头部，键非空，值为字符串 |
| `anthropic_extra_params_enabled` | 布尔 | 否 | `false` | 是否启用 Anthropic 额外参数 |
| `anthropic_extra_params` | 对象 | 否 | `{}` | Anthropic 额外参数 |
| `context_window_tokens` | 整数 | 否 | 无 | 上下文窗口大小，必须大于零 |
| `max_completion_tokens` | 整数 | 否 | 无 | 最大输出 Token，必须大于零 |
| `anthropic_max_tokens` | 整数 | 否 | 无 | Anthropic 最大输出 Token，必须大于零 |
| `anthropic_thinking_effort` | 字符串 | 否 | 无 | Anthropic 思考强度 |
| `thinking_budget_tokens` | 整数 | 否 | 无 | 思考预算 Token，必须大于零 |

#### 定价子对象

| 字段 | 类型 | 是否必填 | 说明 |
|---|---|---:|---|
| `mode` | 枚举 | 否 | 取值 `none`、`fixed`、`deepseek` |
| `input_per_million` | 浮点数 | 已定价时必填 | 每百万输入 Token 价格 |
| `output_per_million` | 浮点数 | 已定价时必填 | 每百万输出 Token 价格 |
| `cache_read_per_million` | 浮点数 | 已定价时必填 | 缓存读入每百万 Token 价格 |
| `cache_write_per_million` | 浮点数 | 已定价时必填 | 缓存写入每百万 Token 价格 |

#### 数据验证规则

| 规则 | 触发条件 | 错误语义 |
|---|---|---|
| 必填字段校验 | `display_name`、`base_url`、`api_key`、`tooltip_data`、`model_id` 为空 | 字段不能为空 |
| URL 校验 | `base_url` 不是合法 HTTP(S) URL 或缺少主机名 | 模型请求 URL 非法 |
| OpenAI 端点校验 | `openai_endpoint` 不是聊天或 Responses 端点 | 不支持的 OpenAI 端点 |
| 自定义头部校验 | `custom_headers` 不是对象，或键为空、值不是字符串 | 自定义头部格式非法 |
| 单价校验 | 已定价但缺少单价，或单价不在允许范围 | 单价缺失或超出范围 |
| Token 校验 | Token 字段为 `0` | 必须大于零 |
| 推理强度校验 | 取值不在允许集合 | 不支持的推理强度 |

**章节来源**
- [server/src/model/configuration.rs:142-182](file://server/src/model/configuration.rs#L142-L182)
- [server/src/model/configuration.rs:100-113](file://server/src/model/configuration.rs#L100-L113)
- [server/src/model/configuration.rs:269-345](file://server/src/model/configuration.rs#L269-L345)
- [server/src/model/configuration.rs:368-413](file://server/src/model/configuration.rs#L368-L413)
- [server/src/model/configuration.rs:431-453](file://server/src/model/configuration.rs#L431-L453)
- [server/src/model/configuration.rs:455-513](file://server/src/model/configuration.rs#L455-L513)

### 模型 ID 映射机制

公开模型 ID 不直接暴露内部模型哈希。系统在调用生成接口时执行以下映射：

1. 从请求体取出 `model` 字段。
2. 在模型列表中查找匹配的公开模型 ID。
3. 找到后使用对应的内部模型哈希。
4. 将内部模型 ID 写入内部请求结构。
5. 若启用原生转发且提供商类型匹配，则直接转发。
6. 否则进入协议解析和提供商事件流处理。

```mermaid
flowchart TD
Request["请求携带 model"] --> Find["在模型列表中查找公开 ID"]
Find --> Found{"是否找到?"}
Found --> |否| NotFound["返回模型不存在"]
Found --> |是| Internal["取得内部模型哈希"]
Internal --> NativeCheck{"是否启用原生转发?"}
NativeCheck --> |是| TypeMatch{"提供商类型是否匹配?"}
TypeMatch --> |是| Forward["直接转发请求"]
TypeMatch --> |否| Parse["进入协议解析"]
NativeCheck --> |否| Parse
Parse -> Stream["调用提供商事件流"]
Stream -> Format["格式化输出"]
```

**图表来源**
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/models.rs:14-58](file://server/src/api/byok/models.rs#L14-L58)

**章节来源**
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/models.rs:14-58](file://server/src/api/byok/models.rs#L14-L58)

### 提供商类型识别

提供商类型由模型类型和 OpenAI 端点共同决定：

| 模型类型 | OpenAI 端点 | 最终提供商类型 |
|---|---|---|
| `anthropic` | 不适用 | `anthropic` |
| `openai` | `/v1/responses` | `openai-responses` |
| `openai` | `/v1/chat/completions` | `openai-chat` |

插件模型的提供商类型为 `plugin`，其协议细节由插件内部处理。

**章节来源**
- [server/src/model/configuration.rs:16-38](file://server/src/model/configuration.rs#L16-L38)
- [server/src/model/configuration.rs:215-224](file://server/src/model/configuration.rs#L215-L224)
- [server/src/api/byok/protocol.rs:12-27](file://server/src/api/byok/protocol.rs#L12-L27)

### 配置校验逻辑

配置校验集中在模型输入规范化函数中。主要步骤如下：

```mermaid
flowchart TD
Input["接收 ModelConfigInput"] --> Required["校验必填字段"]
Required --> Url["校验 base_url"]
Url --> Pricing["校验 pricing"]
Pricing --> Effort["校验推理强度"]
Effort --> Endpoint["校验 OpenAI 端点"]
Endpoint --> ExtraParams["校验额外参数对象"]
ExtraParams --> Headers["校验自定义头部"]
Headers --> Tokens["校验 Token 字段"]
Tokens --> Resolve["解析最终请求 URL"]
Resolve --> Output["返回规范化配置"]
```

**图表来源**
- [server/src/model/configuration.rs:269-345](file://server/src/model/configuration.rs#L269-L345)
- [server/src/model/configuration.rs:368-413](file://server/src/model/configuration.rs#L368-L413)
- [server/src/model/configuration.rs:431-453](file://server/src/model/configuration.rs#L431-L453)
- [server/src/model/configuration.rs:455-513](file://server/src/model/configuration.rs#L455-L513)

**章节来源**
- [server/src/model/configuration.rs:269-345](file://server/src/model/configuration.rs#L269-L345)
- [server/src/model/configuration.rs:368-413](file://server/src/model/configuration.rs#L368-L413)
- [server/src/model/configuration.rs:431-453](file://server/src/model/configuration.rs#L431-L453)
- [server/src/model/configuration.rs:455-513](file://server/src/model/configuration.rs#L455-L513)

## 依赖关系分析

```mermaid
graph LR
ByokMod["byok/mod.rs"] --> ByokModels["byok/models.rs"]
ByokMod --> ByokProtocol["byok/protocol.rs"]
ByokMod --> ByokOutput["byok/output.rs"]
ByokModels --> StoreModels["store/models.rs"]
ByokProtocol --> Configuration["model/configuration.rs"]
ByokOutput --> Configuration
StoreModels --> Configuration
```

**图表来源**
- [server/src/api/byok/mod.rs:1-5](file://server/src/api/byok/mod.rs#L1-L5)
- [server/src/api/byok/models.rs:1-5](file://server/src/api/byok/models.rs#L1-L5)
- [server/src/api/byok/protocol.rs:1-10](file://server/src/api/byok/protocol.rs#L1-L10)
- [server/src/api/byok/output.rs:1-23](file://server/src/api/byok/output.rs#L1-L23)
- [server/src/store/models.rs:1-14](file://server/src/store/models.rs#L1-L14)

**章节来源**
- [server/src/api/byok/mod.rs:1-51](file://server/src/api/byok/mod.rs#L1-L51)
- [server/src/api/byok/models.rs:1-67](file://server/src/api/byok/models.rs#L1-L67)
- [server/src/api/byok/protocol.rs:1-88](file://server/src/api/byok/protocol.rs#L1-L88)
- [server/src/api/byok/output.rs:1-445](file://server/src/api/byok/output.rs#L1-L445)
- [server/src/store/models.rs:1-500](file://server/src/store/models.rs#L1-L500)
- [server/src/model/configuration.rs:1-584](file://server/src/model/configuration.rs#L1-L584)

## 性能与扩展性

- 模型列表查询会先读取全部模型配置，再按排序顺序、显示名称和模型哈希排序。
- 插件模型会在数据库模型之后追加，并使用公开 ID 去重。
- 流式响应使用事件流逐块输出，适合长对话和工具调用场景。
- 非流式响应会等待整个提供商事件流结束后再组装完整结果。
- 若启用原生转发且提供商类型匹配，可绕过协议解析，降低转换开销。

优化建议：

- 对高频调用的模型列表可做短期缓存。
- 对大型工具调用参数流，应避免重复序列化。
- 对上游错误，应在流式场景中尽早关闭连接并释放资源。

[本节为通用指导，不直接分析具体文件]

## 故障排查

### 常见错误

| 错误场景 | 可能原因 | 处理建议 |
|---|---|---|
| `external API is disabled` | 外部 API 未启用 | 检查外部 API 设置 |
| `invalid API key` | API Key 缺失或不匹配 | 检查 `Authorization` 或 `x-api-key` |
| `model is required` | 请求体缺少 `model` | 补充必填字段 |
| `model not found` | 公开模型 ID 不存在 | 先调用模型列表确认 ID |
| `at least one input message is required` | 消息为空 | 至少提供一条用户消息 |
| `unsupported role` | 消息角色非法 | 使用 `user`、`assistant`、`tool` 等受支持角色 |
| `message content must be text or an array` | 内容格式非法 | 使用字符串或内容数组 |
| `only base64 image data URLs are supported` | 图片数据格式非法 | 使用 base64 data URL |
| `unsupported provider type` | 提供商类型非法 | 使用 `openai-chat`、`openai-responses`、`anthropic`、`plugin` |
| `unsupported model type` | 模型类型非法 | 使用 `openai` 或 `anthropic` |
| `model request URL must be an HTTP(S) URL with a host` | `base_url` 非法 | 修正为合法 URL |
| `unsupported OpenAI endpoint` | OpenAI 端点非法 | 使用聊天或 Responses 端点 |
| `custom headers must have non-empty names and string values` | 自定义头部非法 | 确保键非空、值为字符串 |
| `input price is required` | 已定价但缺少单价 | 补齐四项单价 |
| `context window must be greater than zero` | Token 字段为零 | 设置为正整数 |
| `unsupported reasoning effort` | 推理强度非法 | 使用 `low`、`medium`、`high`、`xhigh`、`max` |

### 调试路径

1. 先调用 `GET /byok/v1/models`，确认模型列表和公开 ID。
2. 检查请求头中的 API Key 是否与服务器配置一致。
3. 对于生成类请求，先确认 `model` 字段是否存在。
4. 对于协议错误，检查消息结构、角色和内容类型。
5. 对于模型配置错误，检查 `base_url`、`openai_endpoint`、`pricing` 和 Token 字段。

**章节来源**
- [server/src/api/byok/mod.rs:53-89](file://server/src/api/byok/mod.rs#L53-L89)
- [server/src/api/byok/mod.rs:138-201](file://server/src/api/byok/mod.rs#L138-L201)
- [server/src/api/byok/protocol.rs:90-96](file://server/src/api/byok/protocol.rs#L90-L96)
- [server/src/api/byok/protocol.rs:123-176](file://server/src/api/byok/protocol.rs#L123-L176)
- [server/src/model/configuration.rs:368-413](file://server/src/model/configuration.rs#L368-L413)
- [server/src/model/configuration.rs:431-453](file://server/src/model/configuration.rs#L431-L453)
- [server/src/model/configuration.rs:455-513](file://server/src/model/configuration.rs#L455-L513)

## 结论

模型管理 API 通过统一的公开模型 ID 屏蔽了底层提供商差异。`GET /byok/v1/models` 提供了稳定的模型发现入口，配合严格的配置校验和提供商类型识别，使外部模型接入具备一致性、可预测性和可扩展性。

推荐实践：

- 始终先调用模型列表获取公开模型 ID。
- 使用 `Authorization` 或 `x-api-key` 提供有效 API Key。
- 配置模型时优先保证 `base_url`、`model_id`、`api_key` 正确。
- 使用定价模式时补齐四项单价。
- 遇到协议错误时，对照消息结构、角色和内容类型逐项排查。

[本节为总结，不直接分析具体文件]