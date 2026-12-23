# Codex 认证插件

<cite>
**本文引用的文件**
- [main.ts](file://server/plugins/build-in/codex-auth/main.ts)
- [provider.ts](file://server/plugins/build-in/codex-auth/provider.ts)
- [oauth.ts](file://server/plugins/build-in/codex-auth/oauth.ts)
- [resources.ts](file://server/plugins/build-in/codex-auth/resources.ts)
- [models.ts](file://server/plugins/build-in/codex-auth/models.ts)
- [plugin.json](file://server/plugins/build-in/codex-auth/plugin.json)
- [codex_test.ts](file://server/plugins/build-in/codex-auth/codex_test.ts)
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
9. [结论](#结论)
10. [附录：配置与使用示例](#附录配置与使用示例)

## 简介
本文件面向开发者，系统性解析 Cursor BYOK 内置的 Codex 认证插件。该插件通过 OpenAI 兼容的设备授权 OAuth 流程获取 ChatGPT 访问令牌，提供账号资源管理、额度查询与冷却状态展示、重置卡操作、以及基于 Codex Responses API 的流式推理调用。文档覆盖插件架构、OAuth 流程、API 密钥与 Provider 配置、错误处理、资源管理模块、测试方法与调试技巧，帮助读者为类似服务开发认证插件。

## 项目结构
Codex 认证插件位于 server/plugins/build-in/codex-auth 目录下，采用按职责划分的模块化组织方式：
- main.ts：插件入口，注册 Provider 与资源类型，挂载添加、导入、展示、刷新、动作等能力。
- provider.ts：OpenAI 兼容 Provider 实现，负责请求头构造、流式调用、配额/鉴权错误分类与资源补丁。
- oauth.ts：设备授权 OAuth 流程，包括 begin/poll/exchangeAuthorizationCode，支持 PKCE 与多种错误态。
- resources.ts：账号资源数据模型、身份解析、额度解析、冷却窗口计算、重置卡动作、凭证导入与展示视图。
- models.ts：模型发现与推理努力级别解析，动态拉取官方模型列表。
- plugin.json：插件元数据与网络权限声明。
- codex_test.ts：Deno 单元测试，覆盖 OAuth、额度、模型、Provider 调用与事件映射。

```mermaid
graph TB
A["插件入口<br/>main.ts"] --> B["Provider 实现<br/>provider.ts"]
A --> C["OAuth 设备授权<br/>oauth.ts"]
A --> D["资源与额度管理<br/>resources.ts"]
A --> E["模型发现<br/>models.ts"]
F["插件清单<br/>plugin.json"] --> A
G["单元测试<br/>codex_test.ts"] --> B
G --> C
G --> D
G --> E
```

**图表来源**
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)
- [oauth.ts:1-211](file://server/plugins/build-in/codex-auth/oauth.ts#L1-L211)
- [resources.ts:1-612](file://server/plugins/build-in/codex-auth/resources.ts#L1-L612)
- [models.ts:1-129](file://server/plugins/build-in/codex-auth/models.ts#L1-L129)
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)
- [codex_test.ts:1-529](file://server/plugins/build-in/codex-auth/codex_test.ts#L1-L529)

**章节来源**
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)

## 核心组件
- 插件入口与资源注册
  - 定义 Provider 列表与资源类型，挂载 add/import/present/actions/refresh 钩子。
  - 资源类型为 chatgpt-account，显示名称支持多语言。
- Provider 实现
  - 将输入请求转换为 Codex Responses API 的请求体，注入 Authorization、ChatGPT-Account-Id、缓存亲和头等。
  - 识别 401 与额度耗尽错误，返回 invalid 或 cooling 状态并附带补丁。
- OAuth 设备授权
  - 通过 device code 端点获取 user_code 与验证 URL，轮询 token 端点完成授权。
  - 支持 authorization_code + PKCE 交换，处理 pending/slow-down/expired/denied 等状态。
- 资源与额度管理
  - 解析 JWT 提取账号标识与显示名，维护 privateData 中的 accessToken/refreshToken/accountId/quota。
  - 拉取 usage 接口，解析 weekly/five-hour 额度窗口与 reset credits，计算冷却时间。
  - 提供查看与消耗重置卡的动作，并在成功后刷新额度。
- 模型发现
  - 拉取官方模型列表，过滤隐藏与不支持的模型，解析 supported_reasoning_levels 作为 effort 选项。
  - 默认模型优先排序，便于宿主自动选中。

**章节来源**
- [main.ts:13-24](file://server/plugins/build-in/codex-auth/main.ts#L13-L24)
- [provider.ts:55-145](file://server/plugins/build-in/codex-auth/provider.ts#L55-L145)
- [oauth.ts:71-211](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L211)
- [resources.ts:42-612](file://server/plugins/build-in/codex-auth/resources.ts#L42-L612)
- [models.ts:51-129](file://server/plugins/build-in/codex-auth/models.ts#L51-L129)

## 架构总览
插件以“Provider + Resource”为核心抽象：
- Provider 负责将上游 OpenAI/Codex 协议规范化为内部事件流，统一错误分类与资源状态补丁。
- Resource 负责账号生命周期（添加、导入、展示、刷新）与额度/重置卡等业务能力。
- OAuth 作为资源添加方法，通过设备授权完成令牌获取，支持 PKCE 与多种错误态。
- 模型发现独立于 Provider 调用，按需拉取官方模型并缓存 effort 能力。

```mermaid
sequenceDiagram
participant UI as "用户界面"
participant Plugin as "插件入口<br/>main.ts"
participant OAuth as "设备授权<br/>oauth.ts"
participant Res as "资源管理<br/>resources.ts"
participant Prov as "Provider 实现<br/>provider.ts"
participant Net as "网络层"
participant Codex as "Codex Responses API"
UI->>Plugin : 选择 Provider 与资源
Plugin->>OAuth : begin() 获取 user_code 与验证URL
OAuth->>Net : POST /deviceauth/usercode
Net-->>OAuth : {device_auth_id, user_code, expires_in, interval}
UI->>OAuth : poll() 轮询授权结果
OAuth->>Net : POST /deviceauth/token
Net-->>OAuth : pending/authorization_code+code_verifier/access_token
OAuth->>Net : POST /oauth/token (grant_type=authorization_code, PKCE)
Net-->>OAuth : access_token/refresh_token
OAuth-->>Plugin : completed -> 生成资源草稿
Plugin->>Res : credentialDraft() 持久化 privateData
UI->>Prov : invoke(request)
Prov->>Net : stream OpenAI Responses 到 Codex
Net-->>Prov : SSE 事件流
Prov-->>UI : 标准化文本/工具调用/用量事件
Prov->>Res : quotaExhaustedPatch() 当额度耗尽
Res-->>Prov : 返回冷却状态补丁
```

**图表来源**
- [main.ts:13-24](file://server/plugins/build-in/codex-auth/main.ts#L13-L24)
- [oauth.ts:71-211](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L211)
- [resources.ts:131-141](file://server/plugins/build-in/codex-auth/resources.ts#L131-L141)
- [provider.ts:72-145](file://server/plugins/build-in/codex-auth/provider.ts#L72-L145)

## 详细组件分析

### Provider 组件分析
- 请求头与缓存亲和
  - 注入 Authorization、originator、可选 ChatGPT-Account-Id。
  - 若 request.cacheKey 存在，则设置 session-id、thread-id、x-client-request-id，保证后端分片亲和。
- 推理努力级别
  - 从模型快照的 privateData.reasoningEfforts 中筛选有效 effort，透传到 reasoning.effort。
- 流式调用与错误分类
  - 使用 streamOpenAiResponses 转发 SSE 事件，将 maxOutputTokens 置空，service_tier 设置为 priority。
  - 401 标记 invalid；额度相关错误（HTTP 或流内文本）触发 quotaExhaustedPatch，进入 cooling 状态。
  - 其他错误返回 request-error。

```mermaid
flowchart TD
Start(["invoke 入口"]) --> CheckResource{"是否存在资源?"}
CheckResource --> |否| ReqErr["返回 request-error"]
CheckResource --> |是| ParseData["解析 AccountData"]
ParseData --> BuildHeaders["构造请求头与缓存亲和"]
BuildHeaders --> StreamCall["streamOpenAiResponses 调用 Codex"]
StreamCall --> Success{"成功?"}
Success --> |是| Done(["返回 completed"])
Success --> |否| Classify["分类错误"]
Classify --> Is401{"是否 401?"}
Is401 --> |是| Invalid["返回 invalid 状态"]
Is401 --> |否| IsQuota{"是否额度耗尽?"}
IsQuota --> |是| Patch["quotaExhaustedPatch -> cooling"]
IsQuota --> |否| ReqErr2["返回 request-error"]
```

**图表来源**
- [provider.ts:55-145](file://server/plugins/build-in/codex-auth/provider.ts#L55-L145)

**章节来源**
- [provider.ts:55-145](file://server/plugins/build-in/codex-auth/provider.ts#L55-L145)

### OAuth 设备授权组件分析
- begin
  - 向 device code 端点发起 POST，返回 device_auth_id、user_code、expires_in、interval。
  - 返回会话、用户代码、验证 URL、过期时间与轮询间隔。
- poll
  - 轮询 device token 端点，处理 403/404 表示未完成。
  - 识别 authorization_pending/pending/waiting/in_progress/device_authorization_pending 等状态。
  - slow_down 返回慢速重试；expired/expired_token 失败；access_denied/denied 拒绝。
  - 直接 access_token 完成；否则尝试 authorization_code + code_verifier 交换。
- exchangeAuthorizationCode
  - 使用 grant_type=authorization_code 与 PKCE code_verifier 换取 access_token/refresh_token。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Device as "Device Code 端点"
participant Token as "Device Token 端点"
participant Auth as "OAuth Token 端点"
Client->>Device : POST {client_id}
Device-->>Client : {device_auth_id, user_code, expires_in, interval}
loop 轮询
Client->>Token : POST {device_auth_id, user_code}
alt 未完成
Token-->>Client : 403/404 或 pending 状态
else 完成
Token-->>Client : access_token 或 authorization_code+code_verifier
Client->>Auth : POST grant_type=authorization_code&code_verifier
Auth-->>Client : access_token/refresh_token
end
end
```

**图表来源**
- [oauth.ts:71-211](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L211)

**章节来源**
- [oauth.ts:71-211](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L211)

### 资源与额度管理组件分析
- 账号身份与草稿
  - 从 JWT payload 中提取 chatgpt_account_id、email、preferred_username、name。
  - 生成 key 为 codex:<identity>，privateData 包含 accessToken/refreshToken/accountId/displayName/quota。
- 额度解析与冷却
  - parseCodexUsage 解析 primary_window/secondary_window 与 rate_limit_reset_credits。
  - quotaState 根据剩余百分比与 resetAtMs 计算冷却时间；若全部为零则进入 cooling。
  - quotaExhaustedPatch 在额度耗尽时写入五小时窗口与重置时间。
- 重置卡动作
  - listResetCardsAction 列出可用重置卡及其元数据。
  - consumeResetCardAction 校验卡片可用性后消费，随后刷新额度并返回最新卡片列表。
- 导入与展示
  - credentialImport 支持多 JSON 文件导入，解析 tokens/accounts/credentials/items 等结构。
  - presentAccount 输出周额度、五小时窗口、重置卡数量等指标。

```mermaid
classDiagram
class AccountData {
+accessToken : string
+refreshToken : string | null
+accountId : string | null
+displayName : string
+quota : AccountQuota | null
}
class AccountQuota {
+planLabel : string | null
+weekly : QuotaWindow | null
+fiveHour : QuotaWindow | null
+resetCreditsAvailable : number | null
+limitReached : boolean
+updatedAtMs : number
}
class QuotaWindow {
+usedPercent : number | null
+remainingPercent : number | null
+resetAtMs : number | null
}
AccountData --> AccountQuota : "包含"
AccountQuota --> QuotaWindow : "weekly/fiveHour"
```

**图表来源**
- [resources.ts:27-56](file://server/plugins/build-in/codex-auth/resources.ts#L27-L56)
- [resources.ts:214-240](file://server/plugins/build-in/codex-auth/resources.ts#L214-L240)
- [resources.ts:257-303](file://server/plugins/build-in/codex-auth/resources.ts#L257-L303)

**章节来源**
- [resources.ts:42-612](file://server/plugins/build-in/codex-auth/resources.ts#L42-L612)

### 模型发现组件分析
- 拉取官方模型列表，过滤 visibility=hidden 与 supported_in_api=false。
- 解析 supported_reasoning_levels/reasoning_levels/reasoning_efforts 等字段，得到 effort 列表。
- 默认模型优先排序，确保宿主自动选中。

**章节来源**
- [models.ts:51-129](file://server/plugins/build-in/codex-auth/models.ts#L51-L129)

## 依赖关系分析
- 插件入口依赖 Provider、OAuth、资源与模型模块。
- Provider 依赖资源模块的 accountData、accountHeaders、quotaExhaustedPatch 与模型模块的 reasoningEfforts。
- OAuth 依赖资源模块的 credentialDraft。
- 资源模块依赖网络层进行 usage 与重置卡查询。
- 模型发现依赖网络层拉取官方模型。

```mermaid
graph LR
Main["main.ts"] --> Prov["provider.ts"]
Main --> OAuth["oauth.ts"]
Main --> Res["resources.ts"]
Main --> Models["models.ts"]
Prov --> Res
Prov --> Models
OAuth --> Res
Res --> Net["网络层"]
Models --> Net
```

**图表来源**
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)
- [oauth.ts:1-211](file://server/plugins/build-in/codex-auth/oauth.ts#L1-L211)
- [resources.ts:1-612](file://server/plugins/build-in/codex-auth/resources.ts#L1-L612)
- [models.ts:1-129](file://server/plugins/build-in/codex-auth/models.ts#L1-L129)

**章节来源**
- [main.ts:1-25](file://server/plugins/build-in/codex-auth/main.ts#L1-L25)
- [provider.ts:1-145](file://server/plugins/build-in/codex-auth/provider.ts#L1-L145)
- [oauth.ts:1-211](file://server/plugins/build-in/codex-auth/oauth.ts#L1-L211)
- [resources.ts:1-612](file://server/plugins/build-in/codex-auth/resources.ts#L1-L612)
- [models.ts:1-129](file://server/plugins/build-in/codex-auth/models.ts#L1-L129)

## 性能与可靠性
- 流式响应
  - 使用 SSE 流式传输减少首字节延迟，提升交互体验。
- 缓存亲和
  - 通过 session-id/thread-id/x-client-request-id 同源键降低后端分片抖动，提高命中率。
- 额度冷却
  - 基于 resetAtMs 与五小时窗口计算冷却时间，避免频繁无效请求。
- 错误分类
  - HTTP 429 与流内文本均被识别为额度耗尽，快速回退至冷却状态，减少重试风暴。
- 模型发现
  - 过滤隐藏与不支持模型，避免无效调用；默认模型优先排序，减少用户选择成本。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 鉴权失败
  - 401 会标记资源为 invalid，提示重新登录。检查 Authorization 头与 ChatGPT-Account-Id 是否正确。
- 额度耗尽
  - 识别 isQuotaError 与 isQuotaHttpError，返回 resource-error 并进入 cooling。查看 quotaState 与 retryAtMs。
- OAuth 轮询异常
  - pending/slow-down/expired/denied 状态需分别处理。确认 device_auth_id 与 user_code 未过期。
- 模型发现失败
  - 检查网络权限与响应体结构，确保 models/data 数组存在且包含 supported_in_api=true 的条目。
- 重置卡操作失败
  - 校验 creditId/cardId 与卡片状态为 available；消费后刷新额度并确认 available_count。

**章节来源**
- [provider.ts:20-45](file://server/plugins/build-in/codex-auth/provider.ts#L20-L45)
- [provider.ts:112-130](file://server/plugins/build-in/codex-auth/provider.ts#L112-L130)
- [oauth.ts:143-195](file://server/plugins/build-in/codex-auth/oauth.ts#L143-L195)
- [models.ts:105-129](file://server/plugins/build-in/codex-auth/models.ts#L105-L129)
- [resources.ts:305-449](file://server/plugins/build-in/codex-auth/resources.ts#L305-L449)

## 结论
Codex 认证插件通过设备授权 OAuth 与 OpenAI 兼容 Provider，实现了账号添加、额度管理与流式推理调用的完整闭环。其错误分类与冷却机制提升了鲁棒性，模型发现与重置卡操作增强了用户体验。开发者可参考此实现为类似服务构建认证插件。

[本节为总结，不直接分析具体文件]

## 附录：配置与使用示例
- 插件清单
  - id/name/version/author/minAppVersion/icon/entry 已定义。
  - permissions.network 允许 auth.openai.com 与 chatgpt.com。
- 添加账号
  - 使用 add 方法启动设备授权流程，完成后自动生成资源草稿并持久化 privateData。
- 导入凭证
  - 支持多个 JSON 文件，解析 tokens/accounts/credentials/items 等结构，提取 access_token/refresh_token/id_token。
- 展示与刷新
  - presentAccount 输出周额度、五小时窗口、重置卡数量；refreshAccount 拉取 usage 并更新 state。
- 重置卡
  - listResetCardsAction 列出可用卡片；consumeResetCardAction 消费卡片并刷新额度。
- 调用 Provider
  - 传入 model.id、resource.privateData、request.reasoning.enabled/effort、request.cacheKey。
  - 返回标准化事件：text-start/text-delta/tool-call-* /usage/done。

**章节来源**
- [plugin.json:1-17](file://server/plugins/build-in/codex-auth/plugin.json#L1-L17)
- [main.ts:13-24](file://server/plugins/build-in/codex-auth/main.ts#L13-L24)
- [resources.ts:590-612](file://server/plugins/build-in/codex-auth/resources.ts#L590-L612)
- [resources.ts:451-519](file://server/plugins/build-in/codex-auth/resources.ts#L451-L519)
- [provider.ts:72-145](file://server/plugins/build-in/codex-auth/provider.ts#L72-L145)

## 测试方法与调试技巧
- 运行测试
  - 使用 Deno.test 执行单元测试，覆盖 OAuth、额度、模型、Provider 调用与事件映射。
- Mock 网络
  - 通过 context({ fetch/stream }) 模拟网络响应，断言 URL、请求体与事件序列。
- 关键断言
  - 账号身份优先级、JWT 显示名、资源视图不泄露令牌。
  - 额度窗口映射、冷却状态、重置卡元数据与消费流程。
  - 模型发现过滤隐藏与不支持项、默认模型优先。
  - Provider 流式事件标准化与推理回放。

**章节来源**
- [codex_test.ts:89-529](file://server/plugins/build-in/codex-auth/codex_test.ts#L89-L529)