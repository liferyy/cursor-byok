# Antigravity 认证插件

<cite>
**本文引用的文件**   
- [plugin.json](file://server/plugins/build-in/antigravity-auth/plugin.json)
- [main.ts](file://server/plugins/build-in/antigravity-auth/main.ts)
- [provider.ts](file://server/plugins/build-in/antigravity-auth/provider.ts)
- [oauth.ts](file://server/plugins/build-in/antigravity-auth/oauth.ts)
- [google_oauth.ts](file://server/plugins/build-in/antigravity-auth/google_oauth.ts)
- [resources.ts](file://server/plugins/build-in/antigravity-auth/resources.ts)
- [models.ts](file://server/plugins/build-in/antigravity-auth/models.ts)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与缓存建议](#性能与缓存建议)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)
10. [附录：配置示例与最佳实践](#附录配置示例与最佳实践)

## 简介

Antigravity 认证插件为 Cursor 提供基于 Google OAuth 的账号接入能力，并通过统一的资源管理接口暴露凭证导入、账户展示和令牌刷新功能。该插件将 Google OAuth 授权码流程、访问令牌刷新、配额查询、模型列表获取以及流式推理调用整合在一起，支持 Gemini 与 Claude 系列模型，同时兼容 API Key 直接导入。

插件的核心目标包括：

- 使用 Google OAuth 授权码流程完成账号授权，并安全存储访问令牌与刷新令牌。
- 提供 `credentialImport`、`presentAccount`、`refreshAccount` 等标准资源方法，用于批量导入凭证、展示账户状态和刷新令牌。
- 通过流式接口调用 Antigravity / Cloud Code 后端，实现文本、工具调用、思考过程和用量统计的统一输出。
- 提供配额检测、限流降级、自动重试与错误分类，提升调用稳定性。
- 提供清晰的配置项、权限范围、环境变量约定和安全注意事项，便于部署与维护。

## 项目结构

插件位于内置插件目录中，采用 TypeScript 模块组织，入口由 `plugin.json` 声明，主逻辑由 `main.ts` 注册 Provider 与资源，OAuth 流程在 `oauth.ts` 中实现，账号数据与配额逻辑集中在 `resources.ts`，模型定义与端点信息集中在 `models.ts`，Google 客户端配置集中在 `google_oauth.ts`。

```mermaid
graph TB
A["plugin.json<br/>插件清单"] --> B["main.ts<br/>插件入口"]
B --> C["provider.ts<br/>Provider 实现"]
B --> D["resources.ts<br/>资源与配额"]
B --> E["oauth.ts<br/>OAuth 授权码流程"]
E --> F["google_oauth.ts<br/>Google 客户端配置"]
C --> G["models.ts<br/>模型与端点"]
D --> G
D --> F
```

**图表来源**  
- [plugin.json:1-20](file://server/plugins/build-in/antigravity-auth/plugin.json#L1-L20)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)

**章节来源**  
- [plugin.json:1-20](file://server/plugins/build-in/antigravity-auth/plugin.json#L1-L20)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)

## 核心组件

### 插件清单与入口

`plugin.json` 声明插件 ID、名称、版本、图标、入口文件和网络权限。插件允许访问 Google OAuth、Cloud Code 相关域名，确保授权码交换、用户信息查询和模型调用能够正常进行。

`main.ts` 使用 `defineProviderPlugin` 注册 Provider、资源类型和资源方法。资源类型为 `antigravity-account`，显示名称支持中英文，添加方法为 Google OAuth 授权码流程，导入方法为 `credentialImport`，展示方法为 `presentAccount`，刷新方法为 `refreshAccount`。

**章节来源**  
- [plugin.json:1-20](file://server/plugins/build-in/antigravity-auth/plugin.json#L1-L20)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)

### Provider 实现

`provider.ts` 实现 `antigravityProvider`，负责：

- 校验输入资源是否存在。
- 解析账号数据，并在令牌即将过期时自动刷新。
- 将通用消息格式转换为 Antigravity Cloud Code 请求体。
- 通过流式接口发送请求，解析思考过程、文本增量、工具调用和结束事件。
- 识别配额错误、限流错误和临时服务错误，返回合适的结果状态。
- 在 401 或 403 且存在刷新令牌时尝试刷新并重试一次。

**章节来源**  
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)

### OAuth 授权码流程

`oauth.ts` 实现 `antigravityAuthorizationCodeOAuth`，包含 `begin` 和 `complete` 两个阶段：

- `begin` 生成 Google 授权 URL，携带客户端 ID、回调地址、作用域、PKCE challenge 和会话时间戳。
- `complete` 使用授权码换取访问令牌，可选获取用户邮箱作为显示名，查询账户配额和项目 ID，最终生成资源草稿。

**章节来源**  
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)

### Google 客户端配置

`google_oauth.ts` 集中存放客户端 ID、客户端密钥、作用域、授权地址和令牌地址。作用域包含云平台、用户邮箱、用户资料、日志和实验配置权限，满足 Antigravity 账号绑定、配额查询和模型调用的需求。

**章节来源**  
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

### 资源与配额管理

`resources.ts` 是账号数据、凭证导入、令牌刷新和配额查询的核心模块，主要职责包括：

- 定义 `AccountData`、`AccountQuota`、`CredentialCandidate` 等数据结构。
- 解析 JWT 载荷，判断令牌是否过期。
- 根据访问令牌获取项目 ID 和计划标签。
- 查询可用模型并计算 Claude 与 Gemini 的剩余配额百分比。
- 生成资源草稿、账号身份键、账号视图和配额状态。
- 刷新令牌并更新配额。
- 解析多种格式的凭证文件，支持 JSON、TXT、KEY、ENV 和原始 API Key。

**章节来源**  
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)

### 模型与端点

`models.ts` 定义 Antigravity 生产、每日和沙箱端点，静态模型列表，动态模型解析逻辑，以及模型列表获取策略。它还提供 `reasoningEfforts` 辅助函数，用于从模型快照中提取推理努力级别。

**章节来源**  
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)

## 架构总览

下图展示了插件的整体交互流程：前端或系统触发 OAuth 登录，插件发起 Google 授权；授权完成后换取令牌并创建资源；调用 Provider 时先检查令牌有效期，必要时刷新；随后将消息转换为 Cloud Code 请求，通过流式接口接收响应；最后根据错误类型返回资源错误或请求错误。

```mermaid
sequenceDiagram
participant User as "用户"
participant Plugin as "Antigravity 插件"
participant Google as "Google OAuth"
participant Backend as "Antigravity / Cloud Code"
participant Store as "资源存储"
User->>Plugin : 选择“使用 Google 登录”
Plugin->>Google : begin() 生成授权 URL
Google-->>User : 授权页面
User->>Google : 同意授权
Google-->>Plugin : complete() 返回授权码
Plugin->>Google : 用授权码换取访问令牌
Plugin->>Backend : 查询配额与项目
Backend-->>Plugin : 返回配额与项目信息
Plugin->>Store : 保存资源草稿
Store-->>Plugin : 资源已持久化
User->>Plugin : 发起推理调用
Plugin->>Store : 读取账号数据
alt 令牌即将过期
Plugin->>Store : refreshAccount()
Store-->>Plugin : 新令牌与配额
end
Plugin->>Backend : 流式发送请求
Backend-->>Plugin : 文本、思考、工具调用、用量
Plugin-->>User : 流式输出结果
```

**图表来源**  
- [oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)
- [provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [models.ts:332-376](file://server/plugins/build-in/antigravity-auth/models.ts#L332-L376)

## 详细组件分析

### OAuth 授权码流程

OAuth 流程分为开始与完成两个阶段。开始阶段构造授权参数，包括客户端 ID、回调地址、作用域、state、PKCE challenge 和离线访问模式。完成阶段使用授权码换取访问令牌，可选获取用户邮箱，查询配额和项目 ID，最终生成资源草稿。

```mermaid
flowchart TD
Start(["开始"]) --> Begin["构造授权参数<br/>client_id、redirect_uri、scope、state、code_challenge"]
Begin --> AuthUrl["返回授权 URL 与会话"]
AuthUrl --> UserConsent["用户在 Google 页面授权"]
UserConsent --> Complete["使用授权码换取令牌"]
Complete --> TokenOk{"令牌获取成功？"}
TokenOk --> |否| Error["抛出令牌交换失败错误"]
TokenOk --> |是| UserInfo["可选获取用户邮箱"]
UserInfo --> Quota["查询配额与项目 ID"]
Quota --> Draft["生成资源草稿"]
Draft --> End(["完成"])
Error --> End
```

**图表来源**  
- [oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

**章节来源**  
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

### 凭证导入 credentialImport

`credentialImport` 支持 `.json`、`.txt`、`.key`、`.env` 多文件导入。解析逻辑会优先识别原始 API Key 或 JWT 字符串，其次尝试 JSON 解析，再尝试环境变量格式，最后回退到正则匹配 API Key。对于包含刷新令牌的候选凭证，插件会尝试刷新以获取有效访问令牌。

```mermaid
flowchart TD
ImportStart(["导入凭证"]) --> ReadFiles["读取文件内容"]
ReadFiles --> IsRawKey{"是否为原始 API Key 或 JWT？"}
IsRawKey --> |是| AddRaw["加入候选列表"]
IsRawKey --> |否| TryJson["尝试 JSON 解析"]
TryJson --> JsonOk{"JSON 有效？"}
JsonOk --> |否| TryEnv["尝试环境变量格式"]
TryEnv --> EnvOk{"找到环境变量？"}
EnvOk --> |是| AddEnv["加入候选列表"]
EnvOk --> |否| Warn["记录警告"]
JsonOk --> |是| Collect["递归收集 accounts / credentials / items / keys"]
Collect --> HasToken{"是否有 access 或 refresh？"}
HasToken --> |否| Warn
HasToken --> |是| RefreshIfNeeded{"只有 refresh_token？"}
RefreshIfNeeded --> |是| Refresh["刷新令牌"]
RefreshIfNeeded --> |否| Keep["保留原值"]
Refresh --> BuildDraft["构建资源草稿"]
Keep --> BuildDraft
AddRaw --> BuildDraft
AddEnv --> BuildDraft
Warn --> BuildDraft
BuildDraft --> ImportEnd(["返回资源与警告"])
```

**图表来源**  
- [resources.ts:502-630](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L630)

**章节来源**  
- [resources.ts:502-630](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L630)

### 账户展示 presentAccount

`presentAccount` 从资源快照中解析账号数据，并根据配额信息生成展示视图。如果存在 Claude 或 Gemini 配额指标，则返回剩余百分比与重置时间；如果存在计划标签，则附加描述信息。

**章节来源**  
- [resources.ts:346-372](file://server/plugins/build-in/antigravity-auth/resources.ts#L346-L372)

### 令牌刷新 refreshAccount

`refreshAccount` 在存在刷新令牌时调用 Google 令牌刷新接口，更新访问令牌、刷新令牌和过期时间。若刷新失败且错误为无效授权或客户端无效，则将资源状态标记为无效；否则保持就绪状态。刷新成功后重新查询配额与项目 ID，并返回更新后的资源数据。

```mermaid
flowchart TD
RefreshStart(["刷新令牌"]) --> HasRefresh{"是否存在刷新令牌？"}
HasRefresh --> |否| Skip["跳过刷新"]
HasRefresh --> |是| CallRefresh["调用 Google 刷新接口"]
CallRefresh --> RefreshOk{"刷新成功？"}
RefreshOk --> |否| CheckInvalid{"错误是否表示授权失效？"}
CheckInvalid --> |是| SetInvalid["设置状态为 invalid"]
CheckInvalid --> |否| KeepReady["保持 ready"]
RefreshOk --> |是| UpdateTokens["更新访问令牌与过期时间"]
UpdateTokens --> QueryQuota["查询配额与项目"]
QueryQuota --> ReturnPatch["返回更新后的资源补丁"]
Skip --> ReturnPatch
SetInvalid --> ReturnPatch
KeepReady --> ReturnPatch
```

**图表来源**  
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)

**章节来源**  
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)

### 流式推理调用

Provider 的 `invoke` 方法首先校验资源，解析账号数据，并在令牌即将过期时自动刷新。随后将消息转换为 Cloud Code 请求体，依次尝试多个端点，逐行解析 SSE 流，输出思考开始、思考增量、文本开始、文本增量、工具调用开始、工具调用参数增量、工具调用结束、结束事件和用量统计。遇到 401 或 403 且非配额错误时，尝试刷新令牌并重试一次。

```mermaid
sequenceDiagram
participant Caller as "调用方"
participant Provider as "Provider.invoke"
participant Account as "resources.accountData"
participant Refresher as "resources.refreshAccount"
participant Stream as "streamCloudCode"
participant Backend as "Antigravity 端点"
Caller->>Provider : invoke(input, output, context)
Provider->>Account : 解析账号数据
alt 令牌即将过期
Provider->>Refresher : refreshAccount(resource, context)
Refresher-->>Provider : 新令牌与配额
end
Provider->>Stream : 转换消息并发送请求
Stream->>Backend : POST v1internal : streamGenerateContent
Backend-->>Stream : SSE 流
Stream-->>Provider : thinking/text/tool-call/usage/done
Provider-->>Caller : completed 或 resource-error
```

**图表来源**  
- [provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [provider.ts:309-605](file://server/plugins/build-in/antigravity-auth/provider.ts#L309-L605)
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)

**章节来源**  
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)

### 模型列表与端点策略

`models.ts` 提供静态模型列表和动态模型解析逻辑。当资源存在时，插件会向多个端点请求可用模型，并合并静态模型中未返回的条目。模型解析会过滤黑名单、去重、推断图像能力、最大输出 token 数和推理努力级别。

**章节来源**  
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)

## 依赖关系分析

插件内部模块之间存在清晰的分层依赖：

- `main.ts` 依赖 `provider.ts`、`oauth.ts`、`resources.ts`。
- `oauth.ts` 依赖 `google_oauth.ts` 和 `resources.ts`。
- `provider.ts` 依赖 `models.ts` 和 `resources.ts`。
- `resources.ts` 依赖 `models.ts` 和 `google_oauth.ts`。
- `models.ts` 依赖 `resources.ts` 中的账号数据解析函数。

```mermaid
graph LR
Main["main.ts"] --> Provider["provider.ts"]
Main --> OAuth["oauth.ts"]
Main --> Resources["resources.ts"]
OAuth --> GoogleConfig["google_oauth.ts"]
OAuth --> Resources
Provider --> Models["models.ts"]
Provider --> Resources
Resources --> Models
Resources --> GoogleConfig
Models --> Resources
```

**图表来源**  
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

**章节来源**  
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

## 性能与缓存建议

- **令牌刷新频率控制**：插件在调用前检查令牌是否即将过期，避免频繁刷新。建议在业务层缓存账号数据，仅在刷新后更新本地缓存。
- **配额查询缓存**：配额查询会在令牌刷新和凭证导入时执行。建议在应用层对配额结果做短期缓存，减少重复网络请求。
- **端点重试策略**：Provider 会按顺序尝试多个端点，并对 502、503、504、404 进行容错。建议在上层增加指数退避重试，避免瞬时抖动导致失败。
- **流式输出优化**：流式响应会逐行解析并输出事件。建议在 UI 层合并短时间内的增量文本，降低渲染压力。
- **模型列表缓存**：动态模型列表在网络不可用时回退到静态模型。建议缓存最近一次成功的模型列表，避免每次调用都发起网络请求。
- **安全考虑**：访问令牌和刷新令牌应仅存储在受保护的私有数据中，不在日志中打印完整令牌。API Key 导入时应提示用户清理敏感文件。

[本节为通用指导，不直接分析具体文件]

## 故障排除指南

### OAuth 回调错误

常见问题包括授权码过期、回调地址不匹配、作用域不足或客户端配置错误。插件在 `complete` 阶段会检查 HTTP 状态和错误描述，若令牌交换失败会抛出明确错误。排查步骤如下：

- 确认 `plugin.json` 中允许的网络域名包含 `oauth2.googleapis.com` 与 `www.googleapis.com`。
- 确认 `google_oauth.ts` 中的客户端 ID 与客户端密钥正确。
- 确认回调地址与授权请求中的 `redirect_uri` 一致。
- 确认作用域包含 `cloud-platform`、`userinfo.email`、`userinfo.profile`、`cclog`、`experimentsandconfigs`。

**章节来源**  
- [plugin.json:10-18](file://server/plugins/build-in/antigravity-auth/plugin.json#L10-L18)
- [oauth.ts:70-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L70-L138)
- [google_oauth.ts:11-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L11-L21)

### 令牌刷新失败

刷新失败可能由刷新令牌失效、客户端无效或网络异常引起。插件在刷新失败时会区分无效授权与临时错误：

- 若错误包含 `invalid_grant` 或 `unauthorized_client`，资源状态会被标记为 `invalid`，提示用户重新登录。
- 其他错误保持 `ready` 状态，允许后续重试。
- 调用过程中若收到 401 或 403 且非配额错误，插件会尝试刷新并重试一次。

排查步骤如下：

- 检查账号资源中的刷新令牌是否仍有效。
- 检查 Google 控制台中的客户端密钥是否被撤销或修改。
- 查看错误信息中是否包含限流或配额相关关键字。
- 若持续失败，删除旧资源并重新走 OAuth 流程。

**章节来源**  
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)
- [provider.ts:651-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L651-L694)

### 配额耗尽与限流

插件会识别配额耗尽和限流错误，并返回 `resource-error` 状态，附带冷却时间与提示信息。错误信息中的 `retry_after` 会被解析为重试间隔。排查步骤如下：

- 查看 `presentAccount` 返回的配额指标，确认 Claude 或 Gemini 剩余百分比。
- 检查错误消息是否包含 `quota_exceeded`、`rate_limit_exceeded`、`too many requests` 等关键字。
- 等待冷却时间后重试，或更换账号与项目。

**章节来源**  
- [provider.ts:27-50](file://server/plugins/build-in/antigravity-auth/provider.ts#L27-L50)
- [resources.ts:316-344](file://server/plugins/build-in/antigravity-auth/resources.ts#L316-L344)

### 凭证导入失败

导入失败通常由于文件格式不正确、缺少必要字段或令牌无效。插件会记录警告并返回部分成功结果。排查步骤如下：

- 确认文件扩展名为 `.json`、`.txt`、`.key` 或 `.env`。
- 确认 JSON 中包含 `accounts`、`credentials`、`items` 或 `keys` 之一。
- 确认字段名包含 `access_token`、`accessToken`、`token`、`apiKey`、`api_key`、`key`、`GEMINI_API_KEY`、`GOOGLE_API_KEY` 或 `ANTIGRAVITY_API_KEY`。
- 若只有刷新令牌，插件会尝试刷新；刷新失败则保留占位符。

**章节来源**  
- [resources.ts:502-630](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L630)

## 结论

Antigravity 认证插件通过标准化的 Provider 与资源接口，将 Google OAuth 授权、令牌刷新、配额查询、模型列表和流式推理调用整合为一个可复用的认证方案。插件具备较强的容错能力，能够处理令牌过期、配额耗尽、网络抖动和端点切换等场景。配合合理的缓存策略与安全配置，可以在生产环境中稳定运行。

## 附录：配置示例与最佳实践

### 环境变量与权限范围

插件清单中声明了网络权限，包括 Google OAuth、Cloud Code 和生产端点。部署时应确保这些域名未被防火墙拦截。作用域包含云平台、用户邮箱、用户资料、日志和实验配置权限，适合 Antigravity 账号绑定与模型调用。

**章节来源**  
- [plugin.json:10-18](file://server/plugins/build-in/antigravity-auth/plugin.json#L10-L18)
- [google_oauth.ts:11-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L11-L21)

### OAuth 客户端配置

客户端 ID 与客户端密钥集中在 `google_oauth.ts`。授权地址与令牌地址也在此文件中定义。开发环境建议使用独立的测试客户端，避免影响生产账号。

**章节来源**  
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

### 权限范围设置

推荐的作用域包括：

- `https://www.googleapis.com/auth/cloud-platform`
- `https://www.googleapis.com/auth/userinfo.email`
- `https://www.googleapis.com/auth/userinfo.profile`
- `https://www.googleapis.com/auth/cclog`
- `https://www.googleapis.com/auth/experimentsandconfigs`

这些作用域覆盖账号绑定、用户信息显示、日志记录和实验配置查询。

**章节来源**  
- [google_oauth.ts:11-17](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L11-L17)

### 账户管理与凭证导入

- 使用 `credentialImport` 导入 JSON、TXT、KEY、ENV 或原始 API Key。
- 使用 `presentAccount` 查看账户显示名、计划标签和配额指标。
- 使用 `refreshAccount` 刷新令牌并更新配额。
- 在调用前检查令牌是否即将过期，必要时自动刷新。

**章节来源**  
- [resources.ts:266-278](file://server/plugins/build-in/antigravity-auth/resources.ts#L266-L278)
- [resources.ts:346-372](file://server/plugins/build-in/antigravity-auth/resources.ts#L346-L372)
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)
- [resources.ts:502-630](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L630)

### 最佳实践

- 在生产环境中启用令牌刷新，避免手动重新登录。
- 对配额结果做短期缓存，减少重复网络请求。
- 对模型列表做缓存，避免每次调用都发起网络请求。
- 在 UI 层合并流式增量，降低渲染压力。
- 不在日志中打印完整令牌或 API Key。
- 定期轮换客户端密钥，并监控配额使用情况。

[本节为通用指导，不直接分析具体文件]