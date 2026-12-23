# Codex 认证插件

<cite>
**本文档引用的文件**
- [plugin.json](file://server/plugins/build-in/codex-auth/plugin.json)
- [main.ts](file://server/plugins/build-in/codex-auth/main.ts)
- [provider.ts](file://server/plugins/build-in/codex-auth/provider.ts)
- [resources.ts](file://server/plugins/build-in/codex-auth/resources.ts)
- [oauth.ts](file://server/plugins/build-in/codex-auth/oauth.ts)
- [models.ts](file://server/plugins/build-in/codex-auth/models.ts)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)
10. [附录：配置与最佳实践](#附录配置与最佳实践)

## 简介
本插件为 Cursor 提供对 OpenAI Codex（ChatGPT）服务的 OAuth 设备授权登录、模型发现与推理请求转发能力。它通过设备码流程完成用户授权，获取访问令牌后，以 ChatGPT 订阅身份调用官方 Codex Responses 端点，实现流式响应；同时提供账户资源管理、额度查询与重置卡使用等能力。

## 项目结构
插件位于内置插件目录中，采用 Deno 脚本组织，入口为 main.ts，按职责拆分为 provider、resources、oauth、models 等模块。

```mermaid
graph TB
A["main.ts<br/>插件入口"] --> B["provider.ts<br/>模型路由与请求转发"]
A --> C["resources.ts<br/>账户资源与额度/重置卡"]
A --> D["oauth.ts<br/>设备码 OAuth 流程"]
A --> E["models.ts<br/>模型发现与推理努力级别"]
F["plugin.json<br/>插件清单与网络权限"] --> A
```

**图表来源**
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)

**章节来源**
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)

## 核心组件
- 插件入口与注册：定义 Provider、Resource、OAuth 方法集合，对外暴露插件能力。
- Provider：将上游模型列表与推理请求转发到 Codex Responses 端点，处理鉴权失败与配额耗尽状态。
- Resources：账户凭证解析、JWT 身份提取、额度窗口计算、冷却状态、重置卡查询与消耗。
- OAuth：OpenAI 设备码授权流程，轮询并交换令牌，生成账号资源。
- Models：从官方接口拉取可用模型，解析推理努力级别，作为 Provider 的模型源。

**章节来源**
- [main.ts:13-24](file://server/plugins/build-in/codex-auth/main.ts#L13-L24)
- [provider.ts:133-145](file://server/plugins/build-in/codex-auth/provider.ts#L133-L145)
- [resources.ts:17-57](file://server/plugins/build-in/codex-auth/resources.ts#L17-L57)
- [oauth.ts:197-211](file://server/plugins/build-in/codex-auth/oauth.ts#L197-L211)
- [models.ts:105-129](file://server/plugins/build-in/codex-auth/models.ts#L105-L129)

## 架构总览
插件通过宿主提供的 PluginContext 进行网络访问，遵循统一的 Provider/Resource/OAuth 协议。整体交互如下：

```mermaid
sequenceDiagram
participant UI as "Cursor 界面"
participant Host as "插件宿主"
participant Entry as "main.ts"
participant Prov as "provider.ts"
participant Res as "resources.ts"
participant Oauth as "oauth.ts"
participant Upstream as "Codex/OpenAI 服务"
UI->>Host : 添加账号(选择“使用 ChatGPT 登录”)
Host->>Entry : 调用 add(codexDeviceOAuth)
Entry->>Oauth : begin()
Oauth->>Upstream : 请求设备码
Upstream-->>Oauth : device_auth_id, user_code
Oauth-->>UI : 展示验证URL与用户码
UI->>Upstream : 在浏览器完成授权
loop 轮询
Host->>Oauth : poll(session)
Oauth->>Upstream : 查询授权结果
Upstream-->>Oauth : pending / token / code
Oauth-->>Host : pending / completed / failed
end
Oauth-->>Res : credentialDraft(accessToken,...)
Res-->>Host : 创建 chatgpt-account 资源
UI->>Host : 发起推理请求
Host->>Prov : invoke(model,request,resource)
Prov->>Res : accountData(resource)
Prov->>Upstream : streamOpenAiResponses(Codex Responses)
Upstream-->>Prov : 流式响应或错误
Prov-->>Host : completed / resource-error / request-error
```

**图表来源**
- [main.ts:13-24](file://server/plugins/build-in/codex-auth/main.ts#L13-L24)
- [oauth.ts:71-97](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L97)
- [oauth.ts:132-195](file://server/plugins/build-in/codex-auth/oauth.ts#L132-L195)
- [resources.ts:131-141](file://server/plugins/build-in/codex-auth/resources.ts#L131-L141)
- [provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)

## 详细组件分析

### 插件入口与资源注册
- 插件清单声明了 ID、名称、版本、图标、入口以及允许的网络域名。
- 入口导出 Provider 与 Resource 定义，绑定 OAuth 添加方法、导入、展示、刷新与动作。

```mermaid
flowchart TD
Start(["插件加载"]) --> Define["defineProviderPlugin(...)"]
Define --> Providers["providers: [codexProvider]"]
Define --> Resources["resources: [{ type, displayName, add, import, present, actions, refresh }]"]
Resources --> Add["add: codexDeviceOAuth"]
Resources --> Import["import: credentialImport"]
Resources --> Present["present: presentAccount"]
Resources --> Actions["actions: listResetCardsAction, consumeResetCardAction"]
Resources --> Refresh["refresh: refreshAccount"]
```

**图表来源**
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)
- [main.ts:13-24](file://server/plugins/build-in/codex-auth/main.ts#L13-L24)

**章节来源**
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)

### OAuth 设备码授权流程
- 客户端 ID、设备码与令牌端点、重定向 URI 与验证 URL 在模块内集中定义。
- begin 请求设备码，返回用户码、验证 URL、过期时间与轮询间隔。
- poll 轮询设备令牌端点，处理 pending、slow-down、expired、denied 等状态，支持直接返回 access_token 或通过 authorization_code + code_verifier 交换令牌。
- 成功后通过 credentialDraft 生成账号资源。

```mermaid
sequenceDiagram
participant Client as "插件宿主"
participant OAuth as "oauth.ts"
participant Up as "OpenAI 认证服务"
Client->>OAuth : begin()
OAuth->>Up : POST /deviceauth/usercode
Up-->>OAuth : device_auth_id, user_code, expires_in, interval
OAuth-->>Client : {userCode, verificationUrl, expiresAtMs, pollIntervalMs}
loop 轮询
Client->>OAuth : poll(session)
OAuth->>Up : POST /deviceauth/token
Up-->>OAuth : pending / slow_down / expired / denied / token / code
alt pending
OAuth-->>Client : {status : "pending"}
else slow_down
OAuth-->>Client : {status : "slow-down"}
else expired
OAuth-->>Client : {status : "failed", message}
else denied
OAuth-->>Client : {status : "denied", message}
else token
OAuth-->>Client : {status : "completed", resources : [...]}
else code+verifier
OAuth->>Up : exchangeAuthorizationCode(...)
Up-->>OAuth : access_token, refresh_token
OAuth-->>Client : {status : "completed", resources : [...]}
end
end
```

**图表来源**
- [oauth.ts:71-97](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L97)
- [oauth.ts:99-126](file://server/plugins/build-in/codex-auth/oauth.ts#L99-L126)
- [oauth.ts:132-195](file://server/plugins/build-in/codex-auth/oauth.ts#L132-L195)

**章节来源**
- [oauth.ts:1-211](file://server/plugins/build-in/codex-auth/oauth.ts#L1-L211)

### 模型发现与推理努力级别
- 模型列表来自官方 Codex 模型接口，过滤隐藏与不支持的模型，去重并按默认模型排序。
- 推理努力级别从模型元数据中提取，供 Provider 在请求时透传。

```mermaid
flowchart TD
MStart(["列出模型"]) --> Fetch["GET /backend-api/codex/models"]
Fetch --> Parse["parseOfficialModels(body)"]
Parse --> Filter["过滤 hidden / unsupported"]
Filter --> Dedup["按 id 去重"]
Dedup --> Efforts["解析 reasoningEfforts"]
Efforts --> Sort["默认模型置顶"]
Sort --> MEnd(["返回 ModelDefinition[]"])
```

**图表来源**
- [models.ts:51-97](file://server/plugins/build-in/codex-auth/models.ts#L51-L97)
- [models.ts:99-103](file://server/plugins/build-in/codex-auth/models.ts#L99-L103)
- [models.ts:105-129](file://server/plugins/build-in/codex-auth/models.ts#L105-L129)

**章节来源**
- [models.ts:1-129](file://server/plugins/build-in/codex-auth/models.ts#L1-L129)

### Provider 路由与请求转发
- 校验资源是否存在，解析 AccountData，根据模型与 reasoning.effort 构造请求头与请求体。
- 通过 streamOpenAiResponses 转发到 Codex Responses 端点，携带 Authorization、Originator、ChatGPT-Account-Id 及缓存亲和头。
- 错误分类：401 标记资源无效；配额相关错误转换为资源级冷却状态；其他错误返回请求错误。

```mermaid
flowchart TD
PStart(["invoke(input,output,context)"]) --> CheckRes{"resource 存在?"}
CheckRes --> |否| ReqErr["request-error: 请先添加账号"]
CheckRes --> |是| Parse["accountData(resource)"]
Parse --> Build["headers(data, cacheKey)<br/>reasoning.effort 校验"]
Build --> Stream["streamOpenAiResponses(RESPONSES_URL)"]
Stream --> Ok["completed"]
Stream --> |HttpError 401| Invalid["invalid: 授权过期"]
Stream --> |配额错误| Quota["resource-error: 额度耗尽(冷却)"]
Stream --> |其他错误| ReqErr2["request-error"]
```

**图表来源**
- [provider.ts:55-70](file://server/plugins/build-in/codex-auth/provider.ts#L55-L70)
- [provider.ts:72-131](file://server/plugins/build-in/codex-auth/provider.ts#L72-L131)

**章节来源**
- [provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)

### 账户管理与凭证处理
- 资源类型与数据结构：chatgpt-account，包含 accessToken、refreshToken、accountId、displayName、quota。
- JWT 解析：从访问令牌中提取邮箱、用户名、账号 ID 等身份信息，用于显示与唯一键生成。
- 额度解析：统一解析 weekly 与 five-hour 窗口，计算剩余百分比与重置时间，生成冷却状态。
- 重置卡：查询可用卡片、消耗卡片并刷新额度与状态。
- 导入：支持多 JSON 文件批量导入，兼容多种字段命名风格。

```mermaid
classDiagram
class AccountData {
+string accessToken
+string refreshToken
+string accountId
+string displayName
+AccountQuota quota
}
class AccountQuota {
+string planLabel
+QuotaWindow weekly
+QuotaWindow fiveHour
+number resetCreditsAvailable
+boolean limitReached
+number updatedAtMs
}
class QuotaWindow {
+number usedPercent
+number remainingPercent
+number resetAtMs
}
class ResourceView {
+string displayName
+string description
+ResourceMetric[] metrics
}
AccountData --> AccountQuota : "包含"
AccountQuota --> QuotaWindow : "weekly/fiveHour"
ResourceView --> AccountData : "展示"
```

**图表来源**
- [resources.ts:27-49](file://server/plugins/build-in/codex-auth/resources.ts#L27-L49)
- [resources.ts:214-240](file://server/plugins/build-in/codex-auth/resources.ts#L214-L240)
- [resources.ts:257-263](file://server/plugins/build-in/codex-auth/resources.ts#L257-L263)
- [resources.ts:451-489](file://server/plugins/build-in/codex-auth/resources.ts#L451-L489)

**章节来源**
- [resources.ts:1-612](file://server/plugins/build-in/codex-auth/resources.ts#L1-L612)

## 依赖关系分析
- 插件清单声明网络权限，仅允许访问 auth.openai.com 与 chatgpt.com。
- 模块间依赖清晰：main.ts 聚合 provider、resources、oauth、models；provider 依赖 resources 的账户数据与头部构造；models 依赖 resources 的账户头部；oauth 依赖 resources 的凭证草稿。

```mermaid
graph LR
Plugin["plugin.json"] --> Main["main.ts"]
Main --> Prov["provider.ts"]
Main --> Res["resources.ts"]
Main --> Oauth["oauth.ts"]
Main --> Models["models.ts"]
Prov --> Res
Models --> Res
Oauth --> Res
```

**图表来源**
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [provider.ts:1-17](file://server/plugins/build-in/codex-auth/provider.ts#L1-L17)
- [models.ts:1-4](file://server/plugins/build-in/codex-auth/models.ts#L1-L4)
- [oauth.ts:1-4](file://server/plugins/build-in/codex-auth/oauth.ts#L1-L4)

**章节来源**
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)

## 性能考虑
- 流式响应：Provider 使用流式转发，避免完整响应体驻留内存，降低延迟。
- 缓存亲和头：session-id、thread-id、x-client-request-id 同源传递，提升后端分片亲和性与缓存命中率。
- 额度冷却：当检测到额度耗尽时，设置冷却时间与重试时间，避免频繁请求导致限流。
- 模型去重与默认排序：减少无效模型项，提高选择效率。

[本节为通用指导，不直接分析具体文件]

## 故障排除指南
- 认证失败
  - 现象：401 或未收到 access_token。
  - 排查：检查设备码是否过期、浏览器授权是否完成、重定向 URI 是否正确；查看 poll 返回的错误码与消息。
  - 参考：[oauth.ts:71-97](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L97)、[oauth.ts:132-195](file://server/plugins/build-in/codex-auth/oauth.ts#L132-L195)
- 令牌过期
  - 现象：调用时报 401，资源状态变为 invalid。
  - 处理：提示重新登录，刷新账号资源。
  - 参考：[provider.ts:112-115](file://server/plugins/build-in/codex-auth/provider.ts#L112-L115)、[resources.ts:491-519](file://server/plugins/build-in/codex-auth/resources.ts#L491-L519)
- 额度耗尽
  - 现象：返回配额相关错误或 429。
  - 处理：进入冷却状态，等待重置时间或使用重置卡。
  - 参考：[provider.ts:34-45](file://server/plugins/build-in/codex-auth/provider.ts#L34-L45)、[provider.ts:116-128](file://server/plugins/build-in/codex-auth/provider.ts#L116-L128)、[resources.ts:281-303](file://server/plugins/build-in/codex-auth/resources.ts#L281-L303)
- 网络连接问题
  - 现象：HTTP 非 2xx 或 JSON 解析失败。
  - 处理：检查网络权限与代理设置，确认域名可达；查看错误信息中的 HTTP 状态与响应体。
  - 参考：[models.ts:105-129](file://server/plugins/build-in/codex-auth/models.ts#L105-L129)、[resources.ts:305-357](file://server/plugins/build-in/codex-auth/resources.ts#L305-L357)

**章节来源**
- [provider.ts:34-45](file://server/plugins/build-in/codex-auth/provider.ts#L34-L45)
- [provider.ts:112-131](file://server/plugins/build-in/codex-auth/provider.ts#L112-L131)
- [resources.ts:281-303](file://server/plugins/build-in/codex-auth/resources.ts#L281-L303)
- [resources.ts:491-519](file://server/plugins/build-in/codex-auth/resources.ts#L491-L519)
- [oauth.ts:71-97](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L97)
- [oauth.ts:132-195](file://server/plugins/build-in/codex-auth/oauth.ts#L132-L195)
- [models.ts:105-129](file://server/plugins/build-in/codex-auth/models.ts#L105-L129)

## 结论
该插件以清晰的模块化设计实现了 Codex 的设备码授权、模型发现与推理转发，并通过账户资源管理提供额度监控与重置卡能力。结合流式响应与缓存亲和头，兼顾用户体验与后端性能。建议在生产环境中严格管理客户端密钥与重定向地址，配合冷却策略与错误分类，确保稳定运行。

[本节为总结性内容，不直接分析具体文件]

## 附录：配置与最佳实践
- 配置项说明
  - 客户端 ID：在 OAuth 模块内定义，用于设备码与令牌交换。
  - 重定向 URI：设备授权回调地址，需与服务端一致。
  - 网络权限：插件清单中声明允许的域名，确保网络可达。
  - 参考：[oauth.ts:5-10](file://server/plugins/build-in/codex-auth/oauth.ts#L5-L10)、[plugin.json:10-15](file://server/plugins/build-in/codex-auth/plugin.json#L10-L15)
- 安全最佳实践
  - 最小权限原则：仅开放必要的网络域名。
  - 令牌保护：避免在日志中输出完整令牌，必要时使用指纹或摘要。
  - 错误信息脱敏：对外错误消息不包含敏感字段。
  - 参考：[resources.ts:100-106](file://server/plugins/build-in/codex-auth/resources.ts#L100-L106)、[provider.ts:55-70](file://server/plugins/build-in/codex-auth/provider.ts#L55-L70)
- 性能优化建议
  - 复用会话与缓存亲和头，提升后端命中。
  - 合理设置轮询间隔与冷却时间，避免限流。
  - 模型列表去重与默认排序，减少无效选择。
  - 参考：[provider.ts:62-68](file://server/plugins/build-in/codex-auth/provider.ts#L62-L68)、[models.ts:57-96](file://server/plugins/build-in/codex-auth/models.ts#L57-L96)

**章节来源**
- [oauth.ts:5-10](file://server/plugins/build-in/codex-auth/oauth.ts#L5-L10)
- [plugin.json:10-15](file://server/plugins/build-in/codex-auth/plugin.json#L10-L15)
- [resources.ts:100-106](file://server/plugins/build-in/codex-auth/resources.ts#L100-L106)
- [provider.ts:55-70](file://server/plugins/build-in/codex-auth/provider.ts#L55-L70)
- [models.ts:57-96](file://server/plugins/build-in/codex-auth/models.ts#L57-L96)