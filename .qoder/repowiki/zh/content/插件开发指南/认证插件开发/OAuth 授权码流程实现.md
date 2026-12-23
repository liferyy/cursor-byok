# OAuth 授权码流程实现

<cite>
**本文引用的文件**
- [oauth.ts](file://server/plugins/build-in/antigravity-auth/oauth.ts)
- [google_oauth.ts](file://server/plugins/build-in/antigravity-auth/google_oauth.ts)
- [resources.ts](file://server/plugins/build-in/antigravity-auth/resources.ts)
- [main.ts](file://server/plugins/build-in/antigravity-auth/main.ts)
- [oauth_test.ts](file://server/plugins/build-in/antigravity-auth/oauth_test.ts)
- [resource.ts](file://server/src/plugin/sdk/resource.ts)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：集成示例与最佳实践](#附录：集成示例与最佳实践)

## 简介
本文聚焦于仓库中“OAuth 授权码流程”的实现，重点解析 `antigravityAuthorizationCodeOAuth` 的完整工作流。该流程由宿主 Core 托管浏览器回调、state 和 PKCE challenge，插件侧负责生成授权 URL、完成授权码换取令牌、获取用户信息并产出资源草稿。文档同时覆盖错误处理、状态管理、安全要点、调试技巧与常见问题解决方案，并提供如何扩展至其他第三方认证服务的指导。

## 项目结构
Antigravity 认证相关代码位于内置插件目录中，主要包含以下职责划分：
- `google_oauth.ts`：Google OAuth 客户端配置（Client ID、Secret、Scope、授权与令牌端点）。
- `oauth.ts`：实现 `OAuth2AuthorizationCodeAddMethod`，提供 `begin` 与 `complete`，串联授权码流程。
- `resources.ts`：账号资源模型、凭证导入、额度查询、刷新令牌、展示视图等。
- `main.ts`：注册 Provider 与 Resource，将 OAuth 方法挂载到资源上。
- `oauth_test.ts`：针对授权 URL 与令牌交换的关键断言测试。
- `resource.ts`：SDK 类型定义，包括 `OAuth2AuthorizationCodeAddMethod`、`OAuth2AuthorizationCodeBegin` 等接口契约。

```mermaid
graph TB
subgraph "Antigravity 认证插件"
A["google_oauth.ts<br/>Google 配置"]
B["oauth.ts<br/>授权码流程 begin/complete"]
C["resources.ts<br/>资源模型/额度/刷新/导入"]
D["main.ts<br/>插件注册"]
end
subgraph "SDK 契约"
E["resource.ts<br/>OAuth2AuthorizationCodeAddMethod 等类型"]
end
A --> B
B --> C
D --> B
D --> C
E --> B
```

**图表来源**
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [resource.ts:120-156](file://server/src/plugin/sdk/resource.ts#L120-L156)

**章节来源**
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [resource.ts:120-156](file://server/src/plugin/sdk/resource.ts#L120-L156)

## 核心组件
- `antigravityAuthorizationCodeOAuth`：实现 `OAuth2AuthorizationCodeAddMethod`，对外暴露 `begin` 与 `complete`。
- `begin`：构造 Google 授权 URL，返回会话、授权链接与过期时间。
- `complete`：使用授权码与 PKCE verifier 换取 access_token，拉取用户信息，查询配额，产出资源草稿。
- `resources.ts`：提供账号数据模型、JWT 过期判断、凭证导入、额度查询、刷新令牌、展示视图等能力。
- `google_oauth.ts`：集中维护 Client ID、Secret、Scope、授权与令牌端点。
- `main.ts`：将 OAuth 方法与资源生命周期函数注册为插件资源。

**章节来源**
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)

## 架构总览
下图展示了宿主 Core 与插件在授权码流程中的交互时序。Core 负责浏览器回调、state 与 PKCE challenge；插件仅负责生成授权 URL 并完成令牌交换与资源产出。

```mermaid
sequenceDiagram
participant User as "用户"
participant Core as "宿主 Core"
participant Plugin as "Antigravity 插件"
participant Google as "Google OAuth 服务"
User->>Core : "点击登录"
Core->>Plugin : "调用 begin(redirectUri, state, codeChallenge)"
Plugin-->>Core : "返回 session, authorizationUrl, expiresAtMs"
Core->>User : "打开浏览器访问 authorizationUrl"
User->>Google : "授权并同意"
Google-->>Core : "回调 redirectUri?code=...&state=..."
Core->>Plugin : "调用 complete(session, {code, redirectUri, codeVerifier})"
Plugin->>Google : "POST /token (authorization_code + code_verifier)"
Google-->>Plugin : "access_token, refresh_token, expires_in"
Plugin->>Google : "GET userinfo"
Google-->>Plugin : "email/profile"
Plugin->>Plugin : "查询配额/项目ID"
Plugin-->>Core : "返回 ResourceDraft[]"
```

**图表来源**
- [oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)
- [google_oauth.ts:11-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L11-L21)
- [resources.ts:109-193](file://server/plugins/build-in/antigravity-auth/resources.ts#L109-L193)

## 详细组件分析

### antigravityAuthorizationCodeOAuth 函数与参数
- 类型契约：遵循 SDK 中的 `OAuth2AuthorizationCodeAddMethod`，包含 `type`、`id`、`displayName`、可选 `callback`、`begin`、`complete`。
- `begin(input, context)`：
  - 输入：`redirectUri`、`state`、`codeChallenge`。
  - 行为：拼接 Google 授权 URL，携带 `client_id`、`response_type=code`、`scope`、`state`、`code_challenge`、`code_challenge_method=S256`、`access_type=offline`、`prompt=consent`。
  - 输出：`session`（含创建时间）、`authorizationUrl`、`expiresAtMs`（授权会话有效期）。
- `complete(session, input, context)`：
  - 输入：`session`、`code`、`redirectUri`、`codeVerifier`。
  - 行为：校验会话有效性；向 `/token` 发起 POST，携带 `client_id`、`client_secret`、`code`、`code_verifier`、`grant_type=authorization_code`、`redirect_uri`；解析响应，若失败抛出错误；提取 `access_token`；尝试拉取用户信息以优化显示名；查询配额与项目 ID；组装 `ResourceDraft`。
  - 输出：`ResourceDraft[]`，其中 key 基于账号身份（邮箱或指纹），privateData 包含 accessToken、refreshToken、displayName、projectId、expiresAtMs、quota。

```mermaid
flowchart TD
Start(["进入 complete"]) --> ValidateSession["校验会话是否有效"]
ValidateSession --> |无效| ThrowError["抛出会话无效/过期错误"]
ValidateSession --> |有效| ExchangeToken["POST /token 换取 access_token"]
ExchangeToken --> TokenOK{"HTTP 成功?"}
TokenOK --> |否| ThrowTokenError["抛出令牌交换失败错误"]
TokenOK --> |是| GetUser["GET userinfo 获取 email"]
GetUser --> Quota["查询配额与项目ID"]
Quota --> BuildDraft["构建 ResourceDraft"]
BuildDraft --> End(["返回资源列表"])
```

**图表来源**
- [oauth.ts:70-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L70-L138)
- [resources.ts:109-193](file://server/plugins/build-in/antigravity-auth/resources.ts#L109-L193)

**章节来源**
- [oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)
- [resource.ts:120-156](file://server/src/plugin/sdk/resource.ts#L120-L156)

### 会话管理与安全性
- 会话有效期：`AUTHORIZATION_LIFETIME_MS` 为 5 分钟，`parseSession` 校验 `createdAtMs` 与当前时间差，超时即拒绝。
- PKCE：`begin` 使用 `code_challenge` 与 `S256`；`complete` 使用 Core 传入的 `codeVerifier`，确保授权码不可被中间人替换。
- State：`state` 由 Core 传入并在授权 URL 中透传，防止 CSRF。
- Callback 端口：测试断言 `callback.port === undefined`，表明插件不固定 loopback 端口，交由 Core 分配可用端口，避免冲突。

**章节来源**
- [oauth.ts:16-46](file://server/plugins/build-in/antigravity-auth/oauth.ts#L16-L46)
- [oauth_test.ts:35-59](file://server/plugins/build-in/antigravity-auth/oauth_test.ts#L35-L59)

### 令牌交换与用户信息
- 令牌请求：`POST https://oauth2.googleapis.com/token`，表单字段包含 `client_id`、`client_secret`、`code`、`code_verifier`、`grant_type=authorization_code`、`redirect_uri`。
- 错误处理：非 2xx 时从响应体提取 `error_description` 或 `error`，否则回退 HTTP 状态码，抛出可读错误。
- 用户信息：`GET https://www.googleapis.com/oauth2/v1/userinfo?alt=json`，用于优化显示名；失败不影响主流程。
- 配额与项目：调用 `queryAccountQuota` 获取 `projectId` 与 `quota`；失败则保留默认值，后续可刷新。

**章节来源**
- [oauth.ts:76-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L76-L138)
- [resources.ts:109-193](file://server/plugins/build-in/antigravity-auth/resources.ts#L109-L193)

### 资源草稿与账号身份
- 身份键：`accountIdentity` 优先使用 JWT payload 中的 `email`、`sub`、`name`，再回退到 token 指纹；key 形如 `antigravity:<identity>`。
- 草稿结构：`credentialDraft` 将 `accessToken`、`refreshToken`、`displayName`、`projectId`、`expiresAtMs`、`quota` 写入 `privateData`。
- 过期策略：若存在 `refreshToken`，默认 `expiresAtMs` 为当前时间 + 3500 秒；否则根据 `expires_in` 计算。

**章节来源**
- [resources.ts:205-278](file://server/plugins/build-in/antigravity-auth/resources.ts#L205-L278)

### 配额查询与刷新令牌
- 配额查询：`fetchAccountProjectAndTier` 通过内部端点获取项目与套餐标签；`queryAccountQuota` 遍历端点，解析模型配额，聚合 Claude/Gemini 剩余百分比与重置时间。
- 刷新令牌：`refreshAccount` 使用 `refresh_token` 换取新 `access_token`，更新 `expiresAtMs`，并重新拉取配额；对 `invalid_grant` 或 `unauthorized_client` 标记账号无效，提示重新登录。

**章节来源**
- [resources.ts:69-193](file://server/plugins/build-in/antigravity-auth/resources.ts#L69-L193)
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)

### 插件注册与资源生命周期
- `main.ts` 使用 `defineProviderPlugin` 注册 provider 与 resource。
- resource 配置：`type`、`displayName`、`add`（OAuth 方法）、`import`（凭证导入）、`present`（展示视图）、`refresh`（刷新账号）。

**章节来源**
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)

## 依赖关系分析
- `oauth.ts` 依赖 `google_oauth.ts`（客户端配置）与 `resources.ts`（配额查询与凭证草稿）。
- `resources.ts` 依赖 `models.ts`（端点与 UA 头）与 `google_oauth.ts`（Client ID/Secret）。
- `main.ts` 依赖 `oauth.ts`、`provider.ts`、`resources.ts`，统一注册插件能力。
- SDK 契约 `resource.ts` 定义 `OAuth2AuthorizationCodeAddMethod`，约束插件实现。

```mermaid
graph LR
G["google_oauth.ts"] --> O["oauth.ts"]
R["resources.ts"] --> O
M["main.ts"] --> O
M --> R
S["resource.ts"] --> O
```

**图表来源**
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [resource.ts:120-156](file://server/src/plugin/sdk/resource.ts#L120-L156)

**章节来源**
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [resource.ts:120-156](file://server/src/plugin/sdk/resource.ts#L120-L156)

## 性能考虑
- 网络请求最小化：仅在 `complete` 阶段进行令牌交换与用户信息查询；配额查询失败时保留默认值，避免阻塞主流程。
- 并发与重试：配额查询遍历多个端点，任一成功即返回；刷新令牌失败时对临时错误保持 ready 状态，降低抖动。
- 过期缓冲：JWT 过期判断使用缓冲秒数，减少频繁刷新带来的额外开销。

[本节为通用性能建议，不直接分析具体文件]

## 故障排查指南
- 授权会话过期：`parseSession` 检查 `createdAtMs` 与当前时间差，超过 5 分钟会抛出“授权已过期”。请缩短授权页面停留时间或引导用户重新登录。
- 令牌交换失败：当 `/token` 返回非 2xx，错误信息优先取自 `error_description` 或 `error`，否则回退 HTTP 状态码。常见原因包括 `code` 已被使用、`redirect_uri` 不一致、`client_secret` 错误。
- 用户信息拉取失败：不影响主流程，仅影响显示名；可忽略或记录日志。
- 配额查询失败：保留默认项目 ID 与空配额，后续可通过 `refreshAccount` 刷新。
- 刷新令牌失败：若返回 `invalid_grant` 或 `unauthorized_client`，账号状态标记为 invalid，提示用户重新登录。

**章节来源**
- [oauth.ts:38-46](file://server/plugins/build-in/antigravity-auth/oauth.ts#L38-L46)
- [oauth.ts:91-99](file://server/plugins/build-in/antigravity-auth/oauth.ts#L91-L99)
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)

## 结论
`antigravityAuthorizationCodeOAuth` 严格遵循 OAuth 2.0 授权码流程与 PKCE 规范，将浏览器回调、state 与 challenge 的管理交给宿主 Core，插件专注授权 URL 生成、令牌交换、用户信息与配额获取，最终产出标准化的资源草稿。该设计具备良好的安全性、可扩展性与容错性，适合集成多种第三方认证服务。

[本节为总结性内容，不直接分析具体文件]

## 附录：集成示例与最佳实践

### 集成 Google OAuth（本仓库实现）
- 配置项：`CLIENT_ID`、`CLIENT_SECRET`、`SCOPES`、`GOOGLE_AUTHORIZATION_URL`、`GOOGLE_TOKEN_URL`。
- 流程：`begin` 生成授权 URL；`complete` 换取令牌、拉取用户信息、查询配额、产出资源。
- 参考路径：
  - [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
  - [oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)
  - [resources.ts:109-193](file://server/plugins/build-in/antigravity-auth/resources.ts#L109-L193)

### 集成 GitHub OAuth（概念性示例）
- 步骤概览：
  - 在 GitHub 开发者设置中创建 OAuth App，获取 `client_id` 与 `client_secret`。
  - 在插件中新增 `begin`：构造 GitHub 授权 URL，携带 `scope`、`state`、`code_challenge`（如需 PKCE）。
  - 在插件中新增 `complete`：使用授权码换取 access_token，拉取用户信息，产出资源草稿。
  - 错误处理：对非 2xx 响应提取 `error` 或 `error_description`，抛出可读错误。
  - 安全要点：使用 PKCE、校验 state、限制 redirect_uri、最小权限 scope。
- 注意：本仓库未提供 GitHub 的具体实现，以上为通用集成思路，可参照 Google 的流程结构进行扩展。

### 调试技巧
- 单元测试：`oauth_test.ts` 验证授权 URL 参数与令牌交换请求体，便于快速定位问题。
- 日志与断点：在 `complete` 中打印请求 URL、body 与响应 status/body，确认参数是否正确。
- 本地回调：确保 `redirect_uri` 与授权 URL 一致，且端口由 Core 分配，避免冲突。

**章节来源**
- [oauth_test.ts:35-84](file://server/plugins/build-in/antigravity-auth/oauth_test.ts#L35-L84)

### 最佳实践
- 始终使用 PKCE 与 state，防止 CSRF 与授权码替换攻击。
- 最小权限原则：仅申请必要 scope。
- 优雅降级：用户信息与配额查询失败时，仍应产出资源草稿，保证主流程可用。
- 过期管理：合理设置 `expiresAtMs` 与刷新策略，减少重复授权。

[本节为通用最佳实践，不直接分析具体文件]