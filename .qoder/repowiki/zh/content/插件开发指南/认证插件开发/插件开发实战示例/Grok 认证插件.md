# Grok 认证插件

<cite>
**本文引用的文件**
- [main.ts](file://server/plugins/build-in/grok-auth/main.ts)
- [provider.ts](file://server/plugins/build-in/grok-auth/provider.ts)
- [oauth.ts](file://server/plugins/build-in/grok-auth/oauth.ts)
- [models.ts](file://server/plugins/build-in/grok-auth/models.ts)
- [resources.ts](file://server/plugins/build-in/grok-auth/resources.ts)
- [plugin.json](file://server/plugins/build-in/grok-auth/plugin.json)
- [grok_test.ts](file://server/plugins/build-in/grok-auth/grok_test.ts)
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
9. [开发指南](#开发指南)
10. [结论](#结论)

## 简介
本文件为 Grok 认证插件的技术文档，聚焦 xAI 服务的 OAuth 设备授权流程、Grok Chat Completions 流式调用适配、模型发现与配额管理。文档从插件入口、Provider 实现、OAuth 集成、资源与凭证处理、错误与重试策略到部署配置进行系统化说明，帮助开发者快速理解并扩展该插件。

## 项目结构
插件位于 server/plugins/build-in/grok-auth，采用 Deno/TypeScript 实现，通过插件 SDK 暴露 Provider、资源类型和 OAuth 方法。

```mermaid
graph TB
A["插件入口<br/>main.ts"] --> B["Provider 定义<br/>provider.ts"]
A --> C["OAuth 设备授权<br/>oauth.ts"]
A --> D["资源与凭证<br/>resources.ts"]
B --> E["模型发现<br/>models.ts"]
B --> F["xAI Chat 流式调用<br/>provider.ts"]
D --> G["计费与配额解析<br/>resources.ts"]
H["插件清单<br/>plugin.json"] --> A
```

**图表来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)
- [plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)

**章节来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)

## 核心组件
- 插件入口：注册 Provider、资源类型、OAuth 方法与导入能力。
- Provider：封装 xAI Chat Completions 流式请求、错误分类与额度冷却。
- OAuth：实现 xAI 设备码授权流程，维护会话并产出凭证草稿。
- 资源与凭证：JWT 身份解析、积分配额解析、展示视图、刷新与导入。
- 模型发现：优先使用语言模型接口，回退标准列表，再回退已知模型。

**章节来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)

## 架构总览
插件通过 Provider 将 Cursor 的 LLM 调用路由到 xAI 官方端点，并在本地完成 OAuth 设备授权、令牌管理与配额状态维护。

```mermaid
sequenceDiagram
participant UI as "Cursor 前端"
participant Plugin as "插件入口 main.ts"
participant Prov as "Provider provider.ts"
participant OAuth as "OAuth oauth.ts"
participant Res as "资源 resources.ts"
participant XAI as "xAI 服务"
UI->>Plugin : 选择 Provider 与账号
Plugin->>Prov : invoke(input, output, context)
Prov->>Res : accountData(resource)
Prov->>XAI : POST /v1/chat/completions (Bearer token)
XAI-->>Prov : SSE 事件流
Prov-->>UI : 标准化文本/工具调用/用量事件
Note over Prov,XAI : 429/额度耗尽 -> 冷却资源
UI->>Plugin : 添加账号
Plugin->>OAuth : begin()
OAuth->>XAI : 请求 device code
XAI-->>OAuth : device_code/user_code/verification_uri
UI->>OAuth : poll(session)
OAuth->>XAI : 轮询 token
XAI-->>OAuth : access_token/refresh_token
OAuth->>Res : credentialDraft()
Res-->>Plugin : 资源草稿(含 JWT 身份)
```

**图表来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)
- [oauth.ts:48-133](file://server/plugins/build-in/grok-auth/oauth.ts#L48-L133)
- [resources.ts:100-121](file://server/plugins/build-in/grok-auth/resources.ts#L100-L121)

## 详细组件分析

### 插件入口与资源注册
- 注册 Provider grokProvider。
- 注册资源类型 grok-account，提供添加（OAuth）、导入、展示、刷新能力。
- 权限声明网络访问 auth.x.ai、api.x.ai、cli-chat-proxy.grok.com。

```mermaid
flowchart TD
Start(["插件加载"]) --> RegProv["注册 Provider"]
RegProv --> RegRes["注册资源类型 grok-account"]
RegRes --> AddOAuth["绑定 OAuth 方法 grokDeviceOAuth"]
AddOAuth --> ImportCap["绑定凭证导入 capability"]
ImportCap --> PresentRefresh["绑定 present/refresh"]
PresentRefresh --> End(["就绪"])
```

**图表来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)

**章节来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)

### Provider 实现与 xAI 流式调用
- 端点：https://api.x.ai/v1/chat/completions。
- 请求体：透传 input.request，但强制关闭 reasoning_effort/service_tier，设置 latency=standard。
- 鉴权：Authorization: Bearer {accessToken}。
- 错误分类：
  - 401/403 且非额度问题 -> 标记账号无效，提示重新登录。
  - 429 或包含额度耗尽关键词 -> 返回 resource-error 并触发冷却补丁。
  - 其他错误 -> request-error。
- 流式事件：由 OpenAI Chat 协议适配器统一转换为 Cursor 内部事件。

```mermaid
flowchart TD
Entry(["invoke 入口"]) --> CheckRes{"存在资源?"}
CheckRes --> |否| ErrReq["request-error: 未添加账号"]
CheckRes --> |是| Parse["解析 AccountData"]
Parse --> Call["streamOpenAiChat(xAI Chat)"]
Call --> Ok{"成功?"}
Ok --> |是| Done(["completed"])
Ok --> |否| Classify{"错误分类"}
Classify --> |401/403 非额度| Invalid["invalid 状态 + 提示重登"]
Classify --> |429 或额度耗尽| Quota["resource-error + 冷却补丁"]
Classify --> |其他| ReqErr["request-error"]
```

**图表来源**
- [provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)

**章节来源**
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)

### OAuth 设备授权流程
- 客户端 ID 固定，作用域包含 openid/profile/email/offline_access/grok-cli:access/api:access。
- begin：POST /oauth2/device/code，返回 device_code、user_code、verification_uri、过期时间与轮询间隔。
- poll：POST /oauth2/token，根据 error 字段处理 pending/slow-down/expired/access_denied。
- 成功后生成凭证草稿，写入 accessToken/refreshToken，并通过 JWT 计算账户 key 与显示名。

```mermaid
sequenceDiagram
participant Client as "插件"
participant Auth as "auth.x.ai"
Client->>Auth : POST /oauth2/device/code
Auth-->>Client : device_code,user_code,verification_uri,expires_in,interval
loop 轮询直到完成
Client->>Auth : POST /oauth2/token(grant_type=device_code)
Auth-->>Client : authorization_pending | slow_down | access_token
end
Client->>Client : credentialDraft(accessToken, refreshToken)
```

**图表来源**
- [oauth.ts:48-133](file://server/plugins/build-in/grok-auth/oauth.ts#L48-L133)
- [resources.ts:100-121](file://server/plugins/build-in/grok-auth/resources.ts#L100-L121)

**章节来源**
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)
- [resources.ts:100-121](file://server/plugins/build-in/grok-auth/resources.ts#L100-L121)

### 资源与凭证管理
- 资源类型：grok-account，privateData 包含 accessToken、refreshToken、displayName、quota。
- 身份解析：从 JWT payload 提取 sub/email/preferred_username/name，缺失时回退到 token SHA-256 指纹。
- 配额解析：
  - 支持 creditUsagePercent 或 onDemandUsed/onDemandCap 两种来源。
  - 计算 usedPercent、remainingPercent、resetAtMs、limitReached。
  - 当 limitReached 且周期未结束，进入 cooling 状态并设置 retryAtMs。
- 展示视图：优先从 JWT 获取邮箱作为显示名，可选展示 planLabel 与 credits 指标。
- 刷新：GET /v1/billing?format=credits，携带 Authorization 与 x-xai-token-auth 头；401/403 标记 invalid。
- 导入：解析 JSON 文件中的多种键名，收集多个凭证并批量生成资源草稿。

```mermaid
classDiagram
class AccountData {
+string accessToken
+string refreshToken
+string displayName
+AccountQuota quota
}
class AccountQuota {
+string planLabel
+number usedPercent
+number remainingPercent
+number resetAtMs
+boolean limitReached
+number updatedAtMs
}
class ResourceSnapshot {
+string id
+string type
+string key
+JsonValue privateData
+ResourceState state
}
AccountData --> AccountQuota : "包含"
ResourceSnapshot --> AccountData : "privateData 解析"
```

**图表来源**
- [resources.ts:14-34](file://server/plugins/build-in/grok-auth/resources.ts#L14-L34)
- [resources.ts:111-121](file://server/plugins/build-in/grok-auth/resources.ts#L111-L121)
- [resources.ts:138-166](file://server/plugins/build-in/grok-auth/resources.ts#L138-L166)
- [resources.ts:168-195](file://server/plugins/build-in/grok-auth/resources.ts#L168-L195)
- [resources.ts:213-262](file://server/plugins/build-in/grok-auth/resources.ts#L213-L262)
- [resources.ts:296-343](file://server/plugins/build-in/grok-auth/resources.ts#L296-L343)

**章节来源**
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)

### 模型发现与回退策略
- 优先 GET /v1/language-models，失败则回退 GET /v1/models。
- 兼容两种响应形状：{ models: [...] } 或 { data: [...] }。
- 解析输入模态，推断 images 能力；按 ID 去重并生成可读名称。
- 若接口不可用或返回为空，回退到内置 FALLBACK_MODELS（如 grok-4.6、grok-4.5）。

```mermaid
flowchart TD
Start(["列出模型"]) --> TryLang["GET /v1/language-models"]
TryLang --> LangOk{"成功?"}
LangOk --> |是| ParseLang["解析 models/data 数组"]
LangOk --> |否| TryStd["GET /v1/models"]
TryStd --> StdOk{"成功?"}
StdOk --> |是| ParseStd["解析 models/data 数组"]
StdOk --> |否| Fallback["返回内置 FALLBACK_MODELS"]
ParseLang --> Dedup["去重 + 能力推断"]
ParseStd --> Dedup
Dedup --> Result(["返回模型列表"])
```

**图表来源**
- [models.ts:4-19](file://server/plugins/build-in/grok-auth/models.ts#L4-L19)
- [models.ts:45-97](file://server/plugins/build-in/grok-auth/models.ts#L45-L97)

**章节来源**
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)

## 依赖关系分析
- 插件入口依赖 Provider、OAuth、资源模块。
- Provider 依赖协议层 openai-chat 适配器与模型定义。
- OAuth 依赖网络能力与资源草稿生成。
- 资源模块依赖网络能力与 JWT 解析、配额解析。

```mermaid
graph LR
Main["main.ts"] --> Prov["provider.ts"]
Main --> OAuth["oauth.ts"]
Main --> Res["resources.ts"]
Prov --> Models["models.ts"]
Prov --> Proto["openai-chat 适配器"]
OAuth --> Res
Res --> Net["network.fetch/stream"]
```

**图表来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)

**章节来源**
- [main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)

## 性能与可靠性
- 流式传输：使用 OpenAI Chat 适配器进行 SSE 流式读取，减少首字节延迟。
- 错误分类：对 429 与额度耗尽关键词进行识别，避免重复请求导致雪崩。
- 冷却机制：额度耗尽时将资源置为 cooling，设置 retryAtMs，避免频繁重试。
- 模型发现：多端点回退与内置模型兜底，提升可用性。
- 配额刷新：独立计费接口，带专用头标识客户端来源，降低误判概率。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 401/403 非额度问题：
  - 现象：调用失败并提示授权过期。
  - 处理：将账号状态置为 invalid，引导用户重新登录。
  - 参考：[provider.ts:80-83](file://server/plugins/build-in/grok-auth/provider.ts#L80-L83)
- 429 或额度耗尽：
  - 现象：返回 429 或包含 credits exhausted/spending-limit 等关键词。
  - 处理：返回 resource-error 并应用冷却补丁，设置冷却时间。
  - 参考：[provider.ts:84-96](file://server/plugins/build-in/grok-auth/provider.ts#L84-L96)、[resources.ts:178-195](file://server/plugins/build-in/grok-auth/resources.ts#L178-L195)
- 模型列表不可用：
  - 现象：language-models 返回 403 spending-limit。
  - 处理：回退到标准 models 接口，仍失败则返回内置模型。
  - 参考：[models.ts:79-95](file://server/plugins/build-in/grok-auth/models.ts#L79-L95)
- 配额刷新失败：
  - 现象：billing 接口返回 401/403。
  - 处理：将账号状态置为 invalid，提示重新登录。
  - 参考：[resources.ts:234-262](file://server/plugins/build-in/grok-auth/resources.ts#L234-L262)
- 导入凭证无 Token：
  - 现象：JSON 中找不到 access_token/accessToken/token/key。
  - 处理：记录警告并跳过该文件。
  - 参考：[resources.ts:296-343](file://server/plugins/build-in/grok-auth/resources.ts#L296-L343)

**章节来源**
- [provider.ts:80-96](file://server/plugins/build-in/grok-auth/provider.ts#L80-L96)
- [resources.ts:178-195](file://server/plugins/build-in/grok-auth/resources.ts#L178-L195)
- [models.ts:79-95](file://server/plugins/build-in/grok-auth/models.ts#L79-L95)
- [resources.ts:234-262](file://server/plugins/build-in/grok-auth/resources.ts#L234-L262)
- [resources.ts:296-343](file://server/plugins/build-in/grok-auth/resources.ts#L296-L343)

## 开发指南
- 初始化与运行
  - 确保插件清单 plugin.json 已声明网络权限与入口文件。
  - 在插件入口 main.ts 中注册 Provider 与资源类型。
  - 参考：[plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)、[main.ts:1-17](file://server/plugins/build-in/grok-auth/main.ts#L1-L17)
- 实现 Provider
  - 在 provider.ts 中实现 invoke，使用 streamOpenAiChat 发送请求并处理错误分类。
  - 参考：[provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)
- 实现 OAuth
  - 在 oauth.ts 中实现 begin/poll，处理设备码与令牌轮询。
  - 参考：[oauth.ts:48-133](file://server/plugins/build-in/grok-auth/oauth.ts#L48-L133)
- 资源与配额
  - 在 resources.ts 中实现凭证草稿、身份解析、配额解析与刷新逻辑。
  - 参考：[resources.ts:100-121](file://server/plugins/build-in/grok-auth/resources.ts#L100-L121)、[resources.ts:138-166](file://server/plugins/build-in/grok-auth/resources.ts#L138-L166)、[resources.ts:234-262](file://server/plugins/build-in/grok-auth/resources.ts#L234-L262)
- 模型发现
  - 在 models.ts 中实现 list，优先 language-models，回退标准列表与内置模型。
  - 参考：[models.ts:71-97](file://server/plugins/build-in/grok-auth/models.ts#L71-L97)
- 测试与验证
  - 使用 grok_test.ts 覆盖 OAuth 流程、模型发现、流式事件与配额错误映射。
  - 参考：[grok_test.ts:1-380](file://server/plugins/build-in/grok-auth/grok_test.ts#L1-L380)
- 最佳实践
  - 严格区分授权错误与额度错误，避免误判。
  - 使用冷却机制控制重试频率，保护账号与服务端。
  - 保持请求体最小化，移除不支持的参数（reasoning_effort/service_tier）。
  - 对模型列表与计费接口做健壮性回退与异常处理。

[本节为通用指导，不直接分析具体文件]

## 结论
Grok 认证插件通过标准化的 Provider 与 OAuth 设备授权流程，将 Cursor 的 LLM 调用无缝接入 xAI 官方端点。插件在错误分类、额度冷却、模型发现与配额刷新方面提供了健壮的容错与回退策略，适合在生产环境中稳定运行。遵循本文的开发指南与最佳实践，可快速扩展与维护该插件。