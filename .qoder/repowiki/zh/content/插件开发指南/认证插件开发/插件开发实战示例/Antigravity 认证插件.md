# Antigravity 认证插件

<cite>
**本文引用的文件**   
- [main.ts](file://server/plugins/build-in/antigravity-auth/main.ts)
- [oauth.ts](file://server/plugins/build-in/antigravity-auth/oauth.ts)
- [provider.ts](file://server/plugins/build-in/antigravity-auth/provider.ts)
- [resources.ts](file://server/plugins/build-in/antigravity-auth/resources.ts)
- [google_oauth.ts](file://server/plugins/build-in/antigravity-auth/google_oauth.ts)
- [models.ts](file://server/plugins/build-in/antigravity-auth/models.ts)
- [plugin.json](file://server/plugins/build-in/antigravity-auth/plugin.json)
</cite>

## 目录

1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与可用性考虑](#性能与可用性考虑)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：配置与集成示例](#附录配置与集成示例)

## 简介

Antigravity 认证插件为 Cursor ByOK 提供基于 Google OAuth 的账号接入能力，并通过统一的 Provider 抽象调用 Google Antigravity / Gemini 模型。该插件实现了完整的授权码流程、资源管理、账号导入导出、配额查询与自动刷新等关键功能，同时支持混合推理、工具调用和流式输出。

本文件面向开发者，帮助理解插件的模块化设计、OAuth 实现细节、Provider 调用链路、资源数据结构以及扩展方式。

## 项目结构

插件位于内置插件目录中，采用 TypeScript 模块组织，入口文件通过 `defineProviderPlugin` 注册 Provider 与资源类型。

```mermaid
graph TB
A["plugin.json<br/>插件清单"] --> B["main.ts<br/>插件入口"]
B --> C["provider.ts<br/>Provider 实现"]
B --> D["resources.ts<br/>资源管理与导入导出"]
B --> E["oauth.ts<br/>Google OAuth 授权码流程"]
E --> F["google_oauth.ts<br/>客户端配置与常量"]
C --> G["models.ts<br/>模型定义与动态发现"]
D --> G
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

- **插件入口 main.ts**：使用 `defineProviderPlugin` 注册 Provider 与资源类型，并绑定 OAuth 添加方法、导入、展示与刷新逻辑。
- **OAuth 实现 oauth.ts**：实现 Google OAuth2 授权码流程，包括开始授权、完成令牌交换、用户信息查询、账户凭证草稿生成。
- **Provider provider.ts**：实现模型映射、消息转换、流式调用、错误处理、配额检测与自动刷新。
- **资源管理 resources.ts**：定义账户数据结构、JWT 过期判断、身份指纹、配额查询、导入解析、凭证草稿与展示视图。
- **模型定义 models.ts**：静态模型列表、动态模型发现、模型能力与推理强度配置。
- **Google 配置 google_oauth.ts**：客户端 ID、客户端密钥、授权范围与授权/令牌端点。
- **插件清单 plugin.json**：插件元数据、权限与网络域名白名单。

**章节来源**
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [plugin.json:1-20](file://server/plugins/build-in/antigravity-auth/plugin.json#L1-L20)

## 架构总览

插件通过 Provider 抽象统一对外暴露模型调用能力，内部由 OAuth 负责账号获取与刷新，资源层负责凭证存储、导入导出与配额状态，模型层负责模型枚举与能力描述。

```mermaid
graph TB
subgraph "插件层"
M["main.ts<br/>插件入口"]
P["provider.ts<br/>Provider 实现"]
R["resources.ts<br/>资源管理"]
O["oauth.ts<br/>OAuth 授权码"]
G["google_oauth.ts<br/>Google 配置"]
MD["models.ts<br/>模型定义"]
end
subgraph "外部服务"
GA["Google OAuth 授权端点"]
GT["Google 令牌端点"]
AC["Google 用户信息接口"]
AQ["Antigravity 配额与模型接口"]
end
M --> P
M --> R
M --> O
O --> G
P --> MD
R --> G
P --> AQ
O --> GA
O --> GT
O --> AC
```

**图表来源**
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)

## 详细组件分析

### 插件入口 main.ts

`main.ts` 是插件的注册中心，将 Provider、资源类型与 OAuth 方法组合起来，供插件运行时加载。它定义了资源的显示名称、添加方法（OAuth）、导入、展示与刷新回调。

关键点：
- 使用 `defineProviderPlugin` 声明插件能力。
- 注册 `antigravityProvider`。
- 注册资源类型 `RESOURCE_TYPE`，并绑定 `add`、`import`、`present`、`refresh`。

**章节来源**
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)

### OAuth 授权码流程 oauth.ts

`oauth.ts` 实现 Google OAuth2 授权码流程，包含以下阶段：

- **begin**：构造授权 URL，携带客户端 ID、响应类型、重定向 URI、作用域、state、PKCE code challenge 与离线访问参数。返回会话对象与授权链接。
- **complete**：使用临时授权码换取访问令牌，校验 HTTP 状态与响应体，提取 access token，可选获取用户邮箱作为显示名，查询配额并生成凭证草稿。

错误处理：
- 授权会话过期或无效时抛出错误。
- 令牌交换失败时根据响应体生成可读错误信息。
- 用户信息查询失败时回退到令牌指纹。

```mermaid
sequenceDiagram
participant U as "用户"
participant O as "oauth.ts"
participant GA as "Google 授权端点"
participant GT as "Google 令牌端点"
participant AC as "Google 用户信息接口"
participant Q as "配额查询"
participant R as "resources.ts"
U->>O : "开始授权 begin()"
O-->>U : "返回授权URL与会话"
U->>GA : "浏览器跳转授权"
GA-->>O : "回调携带code"
O->>GT : "用code换取access_token"
GT-->>O : "返回令牌响应"
O->>AC : "可选获取用户邮箱"
AC-->>O : "返回用户信息"
O->>Q : "查询配额与项目ID"
Q-->>O : "返回配额结果"
O->>R : "生成凭证草稿"
R-->>O : "返回ResourceDraft"
```

**图表来源**
- [oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)
- [resources.ts:266-278](file://server/plugins/build-in/antigravity-auth/resources.ts#L266-L278)

**章节来源**
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)

### Provider 实现 provider.ts

`provider.ts` 是模型调用的核心，负责：

- **模型映射**：将常见模型别名映射到 Antigravity 实际模型 ID，如 Claude Sonnet、Gemini Flash、GPT 系列等。
- **消息转换**：将通用 LLM 消息转换为 CloudCode 内容格式，合并相邻同角色消息，确保 user/model 交替。
- **流式调用**：通过 `context.network.stream` 发起 SSE 流，解析 thinking、text、tool call、usage 与 done 事件。
- **错误处理**：识别配额超限、HTTP 429、401/403 等错误，必要时自动刷新令牌并重试。
- **请求头与 Beta 特性**：对 Claude 模型附加 Anthropic beta 头，设置最大输出 token 数。

```mermaid
flowchart TD
Start(["invoke()"]) --> CheckResource{"是否存在资源?"}
CheckResource --> |否| RequestError["返回请求错误"]
CheckResource --> |是| ParseData["解析账户数据"]
ParseData --> RefreshCheck{"令牌是否即将过期?"}
RefreshCheck --> |是| RefreshToken["刷新令牌"]
RefreshCheck --> |否| StreamCall["流式调用Antigravity"]
RefreshToken --> StreamCall
StreamCall --> ParseSSE["解析SSE事件"]
ParseSSE --> EmitEvents["发出thinking/text/tool/usage/done"]
EmitEvents --> Done{"完成?"}
Done --> |否| ParseSSE
Done --> |是| ReturnResult["返回完成结果"]
```

**图表来源**
- [provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)
- [provider.ts:309-605](file://server/plugins/build-in/antigravity-auth/provider.ts#L309-L605)

**章节来源**
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)

### 资源管理 resources.ts

`resources.ts` 负责账户凭证的生命周期管理，包括：

- **数据结构**：`AccountData`、`AccountQuota`、`CredentialCandidate` 等类型定义。
- **JWT 过期判断**：解析 JWT payload，结合缓冲时间判断是否过期。
- **身份指纹**：对令牌进行 SHA-256 摘要，生成唯一 key 与显示名。
- **配额查询**：调用 Antigravity 接口获取可用模型与剩余配额，计算 Claude 与 Gemini 的百分比。
- **导入解析**：支持 JSON、TXT、ENV 与原始 API Key/JWT 字符串，递归收集凭证候选。
- **展示视图**：将配额指标渲染为 UI 指标，包括计划标签与重置时间。
- **刷新逻辑**：使用 refresh token 换取新 access token，更新项目 ID 与配额。

```mermaid
classDiagram
class AccountData {
+accessToken
+refreshToken
+displayName
+projectId
+expiresAtMs
+quota
}
class AccountQuota {
+planLabel
+limitReached
+coolingUntilMs
+updatedAtMs
+claude
+gemini
}
class CredentialCandidate {
+accessToken
+refreshToken
+displayName
+projectId
+expiresAtMs
+quota
}
AccountData --> AccountQuota : "包含"
CredentialCandidate --> AccountQuota : "可选包含"
```

**图表来源**
- [resources.ts:37-67](file://server/plugins/build-in/antigravity-auth/resources.ts#L37-L67)
- [resources.ts:280-292](file://server/plugins/build-in/antigravity-auth/resources.ts#L280-L292)
- [resources.ts:303-344](file://server/plugins/build-in/antigravity-auth/resources.ts#L303-L344)

**章节来源**
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)

### 模型定义 models.ts

`models.ts` 提供静态模型列表与动态模型发现：

- **静态模型**：覆盖 Gemini 3.x/2.x、Claude Sonnet/Opus、GPT 系列等，标注图像能力与最大输出 token。
- **动态发现**：通过 `/v1internal:fetchAvailableModels` 拉取服务端模型，过滤黑名单并合并静态模型。
- **推理强度**：根据 `supportsThinking` 字段决定 `reasoningEfforts`。

**章节来源**
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)

### Google 配置 google_oauth.ts

`google_oauth.ts` 集中管理 Google OAuth 客户端配置：

- **CLIENT_ID**：由三段拼接而成，避免硬编码敏感值。
- **CLIENT_SECRET**：同样分段拼接。
- **SCOPES**：云平台、用户信息、日志与实验配置等权限。
- **端点**：授权端点与令牌端点。

**章节来源**
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

### 插件清单 plugin.json

`plugin.json` 声明插件元数据、图标、入口文件与网络权限域名白名单。

**章节来源**
- [plugin.json:1-20](file://server/plugins/build-in/antigravity-auth/plugin.json#L1-L20)

## 依赖关系分析

插件内部模块之间存在清晰的依赖方向：

- `main.ts` 依赖 `provider.ts`、`resources.ts`、`oauth.ts`。
- `oauth.ts` 依赖 `google_oauth.ts` 与 `resources.ts`。
- `provider.ts` 依赖 `models.ts` 与 `resources.ts`。
- `resources.ts` 依赖 `google_oauth.ts` 与 `models.ts`。

```mermaid
graph LR
MAIN["main.ts"] --> PROVIDER["provider.ts"]
MAIN --> RESOURCES["resources.ts"]
MAIN --> OAUTH["oauth.ts"]
OAUTH --> GOOGLE["google_oauth.ts"]
OAUTH --> RESOURCES
PROVIDER --> MODELS["models.ts"]
PROVIDER --> RESOURCES
RESOURCES --> GOOGLE
RESOURCES --> MODELS
```

**图表来源**
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)

**章节来源**
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)
- [oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [provider.ts:1-711](file://server/plugins/build-in/antigravity-auth/provider.ts#L1-L711)
- [resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)
- [models.ts:1-377](file://server/plugins/build-in/antigravity-auth/models.ts#L1-L377)

## 性能与可用性考虑

- **流式输出**：Provider 使用 SSE 流式解析，减少首字节延迟，提升交互体验。
- **多端点重试**：调用 Antigravity 时遍历多个端点，提高可用性。
- **令牌自动刷新**：在令牌即将过期或收到 401/403 时自动刷新，降低中断概率。
- **配额冷却**：当检测到配额超限时，进入冷却状态并提示重试时间，避免频繁失败。
- **模型动态发现**：优先从服务端获取模型列表，保证最新模型可用。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南

常见问题与定位建议：

- **授权会话无效**：检查 `oauth.ts` 中的会话生命周期与 `createdAtMs` 校验。
- **令牌交换失败**：查看 HTTP 状态与响应体中的 `error_description` 或 `error`。
- **配额超限**：Provider 会识别配额错误并返回 `resource-error`，同时写入冷却时间。
- **令牌失效**：刷新失败且返回 `invalid_grant` 或 `unauthorized_client` 时，标记资源为无效。
- **导入失败**：检查导入文件的 JSON 结构或环境变量键名是否符合解析规则。

**章节来源**
- [oauth.ts:38-46](file://server/plugins/build-in/antigravity-auth/oauth.ts#L38-L46)
- [oauth.ts:91-99](file://server/plugins/build-in/antigravity-auth/oauth.ts#L91-L99)
- [provider.ts:27-50](file://server/plugins/build-in/antigravity-auth/provider.ts#L27-L50)
- [provider.ts:651-693](file://server/plugins/build-in/antigravity-auth/provider.ts#L651-L693)
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)
- [resources.ts:502-588](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L588)

## 结论

Antigravity 认证插件以清晰的模块化设计实现了 Google OAuth 授权、资源管理、模型调用与配额控制。通过 Provider 抽象，插件能够无缝接入 Cursor ByOK 的模型生态；通过资源层，插件提供了灵活的账号导入导出与状态展示；通过模型层，插件兼顾静态与动态模型发现。整体实现健壮、可扩展，适合用于构建类似的第三方服务认证插件。

[本节为总结性内容，不直接分析具体文件]

## 附录：配置与集成示例

### 插件清单配置

在 `plugin.json` 中声明插件 ID、版本、图标、入口文件与网络权限域名。

参考路径：
- [plugin.json:1-20](file://server/plugins/build-in/antigravity-auth/plugin.json#L1-L20)

### Google OAuth 客户端配置

在 `google_oauth.ts` 中维护 CLIENT_ID、CLIENT_SECRET、SCOPES 与端点。

参考路径：
- [google_oauth.ts:1-21](file://server/plugins/build-in/antigravity-auth/google_oauth.ts#L1-L21)

### 插件入口注册

在 `main.ts` 中使用 `defineProviderPlugin` 注册 Provider 与资源类型。

参考路径：
- [main.ts:1-20](file://server/plugins/build-in/antigravity-auth/main.ts#L1-L20)

### OAuth 授权码流程

在 `oauth.ts` 中实现 `begin` 与 `complete`，完成授权与令牌交换。

参考路径：
- [oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)

### Provider 调用与错误处理

在 `provider.ts` 中实现模型映射、消息转换、流式调用与错误处理。

参考路径：
- [provider.ts:66-126](file://server/plugins/build-in/antigravity-auth/provider.ts#L66-L126)
- [provider.ts:309-605](file://server/plugins/build-in/antigravity-auth/provider.ts#L309-L605)
- [provider.ts:607-694](file://server/plugins/build-in/antigravity-auth/provider.ts#L607-L694)

### 资源管理与导入导出

在 `resources.ts` 中实现凭证草稿、导入解析、配额查询与展示视图。

参考路径：
- [resources.ts:266-278](file://server/plugins/build-in/antigravity-auth/resources.ts#L266-L278)
- [resources.ts:303-344](file://server/plugins/build-in/antigravity-auth/resources.ts#L303-L344)
- [resources.ts:346-372](file://server/plugins/build-in/antigravity-auth/resources.ts#L346-L372)
- [resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)
- [resources.ts:502-588](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L588)

### 模型定义与动态发现

在 `models.ts` 中维护静态模型与动态发现逻辑。

参考路径：
- [models.ts:23-268](file://server/plugins/build-in/antigravity-auth/models.ts#L23-L268)
- [models.ts:280-324](file://server/plugins/build-in/antigravity-auth/models.ts#L280-L324)
- [models.ts:332-377](file://server/plugins/build-in/antigravity-auth/models.ts#L332-L377)