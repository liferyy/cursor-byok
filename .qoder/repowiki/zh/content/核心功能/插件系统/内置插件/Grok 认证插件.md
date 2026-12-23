# Grok 认证插件

<cite>
**本文引用的文件**   
- [main.ts](file://server/plugins/build-in/grok-auth/main.ts)
- [oauth.ts](file://server/plugins/build-in/grok-auth/oauth.ts)
- [provider.ts](file://server/plugins/build-in/grok-auth/provider.ts)
- [resources.ts](file://server/plugins/build-in/grok-auth/resources.ts)
- [models.ts](file://server/plugins/build-in/grok-auth/models.ts)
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
7. [性能与调优](#性能与调优)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)
10. [附录：配置清单](#附录配置清单)

## 简介

Grok 认证插件为 Cursor 的 BYOK 模型体系提供 xAI Grok 的 OAuth 设备授权、账号资源管理、模型发现以及流式推理调用能力。插件通过设备授权流程获取访问令牌，将令牌以私有数据形式保存为 Grok 账号资源；在推理时，插件把请求转发到 xAI 官方 Chat Completions 接口，并统一处理鉴权失败、额度耗尽和冷却状态。

该插件适合使用 SuperGrok 订阅并通过官方 Grok CLI 端点调用模型的用户。插件不直接暴露 API 密钥给前端，所有敏感凭据均保存在资源私有数据中，并在展示视图时避免泄露。

## 项目结构

插件位于内置插件目录 `server/plugins/build-in/grok-auth`，采用按职责拆分的模块化组织方式：

- `main.ts`：插件入口，注册提供商和资源。
- `oauth.ts`：实现 xAI 设备授权流程。
- `provider.ts`：实现 Grok 模型提供商和推理调用。
- `resources.ts`：账号资源定义、导入、展示、刷新和配额解析。
- `models.ts`：模型列表发现和回退策略。
- `plugin.json`：插件元数据和网络权限白名单。
- `grok_test.ts`：覆盖 OAuth、模型发现、凭证导入、配额冷却和流式事件等关键路径。

```mermaid
graph TB
A["插件入口<br/>main.ts"] --> B["OAuth 设备授权<br/>oauth.ts"]
A --> C["模型提供商<br/>provider.ts"]
A --> D["账号资源管理<br/>resources.ts"]
C --> E["模型发现<br/>models.ts"]
C --> F["xAI Chat Completions<br/>api.x.ai"]
D --> G["计费查询<br/>cli-chat-proxy.grok.com"]
B --> H["xAI 认证服务<br/>auth.x.ai"]
```

**图示来源**
- [main.ts:1-16](file://server/plugins/build-in/grok-auth/main.ts#L1-L16)
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)
- [plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)

**章节来源**
- [main.ts:1-16](file://server/plugins/build-in/grok-auth/main.ts#L1-L16)
- [plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)

## 核心组件

| 组件 | 职责 | 关键行为 |
|---|---|---|
| 插件入口 | 注册 Grok 提供商和账号资源 | 绑定设备授权、凭证导入、账号展示和刷新 |
| OAuth 设备授权 | 完成 xAI 设备码授权并生成账号草稿 | 请求设备码、轮询令牌、返回资源草稿 |
| 模型提供商 | 调用 xAI Chat Completions 并标准化事件 | 注入访问令牌、过滤不支持字段、识别额度错误 |
| 资源管理 | 维护 Grok 账号的私有数据、展示和配额 | 解析 JWT 身份、导入 JSON 凭证、刷新积分额度 |
| 模型发现 | 拉取可用模型并回退已知模型 | 优先语言模型接口，失败回退标准列表或内置模型 |

**章节来源**
- [main.ts:1-16](file://server/plugins/build-in/grok-auth/main.ts#L1-L16)
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)

## 架构总览

插件整体遵循“资源驱动”的设计：账号作为资源存在，提供商消费资源中的访问令牌发起请求，模型列表由账号权限决定，配额状态影响资源可用性。

```mermaid
sequenceDiagram
participant UI as "Cursor 界面"
participant Plugin as "Grok 插件"
participant OAuth as "xAI 设备授权"
participant Provider as "Grok 提供商"
participant API as "xAI Chat Completions"
participant Billing as "Grok 计费接口"
UI->>Plugin : "添加 Grok 账号"
Plugin->>OAuth : "begin 获取设备码"
OAuth-->>UI : "显示用户代码和验证链接"
UI->>OAuth : "在浏览器完成授权"
Plugin->>OAuth : "poll 轮询令牌"
OAuth-->>Plugin : "返回访问令牌和刷新令牌"
Plugin-->>UI : "创建 Grok 账号资源"
UI->>Provider : "选择模型并发送对话"
Provider->>API : "携带 Bearer 令牌发起流式请求"
API-->>Provider : "返回增量文本、工具调用和用量"
Provider-->>UI : "标准化事件"
UI->>Plugin : "刷新账号"
Plugin->>Billing : "查询积分额度"
Billing-->>Plugin : "返回计划、已用比例和重置时间"
Plugin-->>UI : "更新账号状态和剩余积分"
```

**图示来源**
- [oauth.ts:48-133](file://server/plugins/build-in/grok-auth/oauth.ts#L48-L133)
- [provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)
- [resources.ts:234-262](file://server/plugins/build-in/grok-auth/resources.ts#L234-L262)

## 详细组件分析

### 插件入口 main.ts

`main.ts` 是插件的注册中心。它导出一个默认对象，通过 `defineProviderPlugin` 声明：

- 提供商数组，包含 `grokProvider`。
- 资源数组，类型为 `grok-account`，并提供以下能力：
  - `add`：使用 `grokDeviceOAuth` 启动设备授权。
  - `import`：使用 `credentialImport` 导入 JSON 凭证。
  - `present`：使用 `presentAccount` 渲染账号视图。
  - `refresh`：使用 `refreshAccount` 刷新积分额度。

这种设计使插件对外只暴露统一的资源类型，内部职责清晰分离。

**章节来源**
- [main.ts:1-16](file://server/plugins/build-in/grok-auth/main.ts#L1-L16)

### OAuth 设备授权 oauth.ts

OAuth 模块实现了 xAI 的设备授权流程，核心包括：

- `CLIENT_ID`、`DEVICE_CODE_URL`、`TOKEN_URL` 和 `SCOPE` 常量。
- `begin`：向设备码接口提交客户端 ID 和所需作用域，返回用户代码、验证链接、过期时间和轮询间隔。
- `poll`：轮询令牌接口，根据响应状态区分待授权、慢速限制、过期、拒绝和成功。
- 成功时调用 `credentialDraft` 生成账号资源草稿，包含访问令牌和可选刷新令牌。

错误处理覆盖了常见 OAuth 错误码，并将 `authorization_pending`、`slow_down`、`expired_token`、`access_denied` 映射为平台可理解的轮询状态。

```mermaid
flowchart TD
Start(["开始设备授权"]) --> Begin["请求设备码"]
Begin --> BeginOk{"设备码请求成功?"}
BeginOk --> |否| BeginError["抛出设备码请求错误"]
BeginOk --> |是| ShowCode["展示用户代码和验证链接"]
ShowCode --> Poll["轮询令牌接口"]
Poll --> PollOk{"令牌接口成功?"}
PollOk --> |否| ErrorCode{"错误类型"}
ErrorCode --> |待授权| Pending["返回待授权状态"]
ErrorCode --> |慢速| SlowDown["返回慢速状态"]
ErrorCode --> |过期| FailedExpired["返回失败并提示过期"]
ErrorCode --> |拒绝| Denied["返回拒绝状态"]
ErrorCode --> |其他| FailedOther["返回失败并携带消息"]
PollOk --> |是| HasToken{"是否包含 access_token?"}
HasToken --> |否| FailedMissing["返回失败并提示缺少令牌"]
HasToken --> |是| Draft["生成账号资源草稿"]
Draft --> Complete(["授权完成"])
Pending --> Poll
SlowDown --> Poll
```

**图示来源**
- [oauth.ts:48-133](file://server/plugins/build-in/grok-auth/oauth.ts#L48-L133)

**章节来源**
- [oauth.ts:1-149](file://server/plugins/build-in/grok-auth/oauth.ts#L1-L149)

### 模型提供商 provider.ts

`provider.ts` 负责模型调用和错误分类：

- `invoke` 从输入资源解析 `AccountData`，校验访问令牌是否存在。
- 调用 `streamOpenAiChat` 向 `https://api.x.ai/v1/chat/completions` 发起流式请求。
- 对 xAI 不接受的请求字段进行清理，例如关闭 `reasoning_effort` 并设置 `latency`。
- 捕获 `HttpError` 和非结构化错误，分别判断是否为鉴权失败或额度耗尽。
- 鉴权失败时标记资源为无效；额度耗尽时生成冷却补丁，进入冷却状态。

```mermaid
flowchart TD
Entry(["调用 grokProvider.invoke"]) --> HasResource{"是否存在 Grok 账号资源?"}
HasResource --> |否| RequestError["返回请求错误"]
HasResource --> |是| ParseData["解析账号数据"]
ParseData --> Stream["调用 OpenAI 兼容流式接口"]
Stream --> Success{"调用成功?"}
Success --> |是| Completed(["返回完成状态"])
Success --> |否| IsHttpError{"是否为 HTTP 错误?"}
IsHttpError --> |是| CheckStatus{"状态码或正文是否表示额度耗尽?"}
CheckStatus --> |是| QuotaPatch["生成额度耗尽补丁"]
CheckStatus --> |否| AuthOrRequest{"是否为鉴权失败?"}
AuthOrRequest --> |是| Invalid["标记账号无效"]
AuthOrRequest --> |否| RequestError
IsHttpError --> |否| CheckMessage{"错误消息是否表示额度耗尽?"}
CheckMessage --> |是| QuotaPatch
CheckMessage --> |否| RequestError
```

**图示来源**
- [provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)

**章节来源**
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)

### 资源管理 resources.ts

`resources.ts` 是插件的数据层，承担账号身份、凭证导入、展示视图、配额解析和刷新逻辑：

- `RESOURCE_TYPE` 定义为 `grok-account`。
- `accountIdentity` 从 JWT 载荷中提取 `sub`、`email`、`preferred_username` 或 `name`，并生成稳定资源键。
- `credentialDraft` 将访问令牌和刷新令牌封装为资源草稿。
- `accountData` 从资源快照中读取并校验必要字段。
- `parseGrokUsage` 解析 Grok 计费接口返回的积分使用情况，支持多种字段名和周期格式。
- `quotaState` 根据剩余百分比和重置时间计算资源状态，耗尽时进入冷却。
- `quotaExhaustedPatch` 生成额度耗尽补丁，保持原有计划标签并设置冷却重试时间。
- `presentAccount` 生成面向用户的展示视图，避免暴露访问令牌。
- `refreshAccount` 调用计费接口刷新积分信息，并在 401/403 时标记账号无效。
- `credentialImport` 支持多文件导入，递归查找 `accounts`、`credentials`、`items` 和 `tokens`，兼容多种字段命名。

```mermaid
classDiagram
class AccountQuota {
+string planLabel
+number usedPercent
+number remainingPercent
+number resetAtMs
+boolean limitReached
+number updatedAtMs
}
class AccountData {
+string accessToken
+string refreshToken
+string displayName
+AccountQuota quota
}
class CredentialCandidate {
+string accessToken
+string refreshToken
+string displayName
}
class ResourceView {
+string displayName
+string description
+ResourceMetric[] metrics
}
AccountData --> AccountQuota : "包含"
CredentialCandidate --> AccountData : "转换为"
ResourceView --> AccountData : "展示"
```

**图示来源**
- [resources.ts:19-34](file://server/plugins/build-in/grok-auth/resources.ts#L19-L34)
- [resources.ts:111-121](file://server/plugins/build-in/grok-auth/resources.ts#L111-L121)
- [resources.ts:213-232](file://server/plugins/build-in/grok-auth/resources.ts#L213-L232)

**章节来源**
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)

### 模型发现 models.ts

`models.ts` 负责模型列表发现：

- 优先调用 `/v1/language-models`，因为它包含模态和上下文元数据。
- 若不可用，回退到 `/v1/models`。
- 若仍不可用，返回 `FALLBACK_MODELS`，保证用户至少能看到常用模型。
- `parseGrokModels` 兼容两种响应结构，去重并生成可读显示名称。
- 免费账号可能因 `spending-limit` 被拒绝，此时插件不会中断体验，而是回退到已知模型。

```mermaid
flowchart TD
ListStart(["列出模型"]) --> HasResource{"是否存在账号资源?"}
HasResource --> |否| Error["抛出缺少账号错误"]
HasResource --> |是| LanguageModels["请求语言模型接口"]
LanguageModels --> LanguageOk{"语言模型接口成功?"}
LanguageOk --> |是| ParseRich["解析富模型列表"]
LanguageOk --> |否| StandardModels["请求标准模型接口"]
StandardModels --> StandardOk{"标准模型接口成功?"}
StandardOk --> |是| ParsePlain["解析标准模型列表"]
StandardOk --> |否| Fallback["返回内置回退模型"]
ParseRich --> Done(["返回模型列表"])
ParsePlain --> Done
Fallback --> Done
```

**图示来源**
- [models.ts:71-96](file://server/plugins/build-in/grok-auth/models.ts#L71-L96)

**章节来源**
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)

### 插件元数据 plugin.json

`plugin.json` 声明插件版本、图标、入口文件和网络权限。插件仅允许访问以下域名：

- `auth.x.ai`：OAuth 设备授权和令牌交换。
- `api.x.ai`：Chat Completions 和模型列表。
- `cli-chat-proxy.grok.com`：计费与积分查询。

这体现了最小权限原则，避免插件访问无关网络地址。

**章节来源**
- [plugin.json:1-18](file://server/plugins/build-in/grok-auth/plugin.json#L1-L18)

## 依赖关系分析

插件内部依赖关系如下：

- `main.ts` 依赖 `oauth.ts`、`provider.ts` 和 `resources.ts`。
- `provider.ts` 依赖 `models.ts` 和 `resources.ts`。
- `models.ts` 依赖 `resources.ts`。
- `oauth.ts` 依赖 `resources.ts`。
- 测试文件 `grok_test.ts` 覆盖 OAuth、模型发现、凭证导入、配额冷却和流式事件。

```mermaid
graph LR
Main["main.ts"] --> OAuth["oauth.ts"]
Main --> Provider["provider.ts"]
Main --> Resources["resources.ts"]
Provider --> Models["models.ts"]
Provider --> Resources
Models --> Resources
OAuth --> Resources
Test["grok_test.ts"] --> OAuth
Test --> Provider
Test --> Resources
Test --> Models
```

**图示来源**
- [main.ts:1-16](file://server/plugins/build-in/grok-auth/main.ts#L1-L16)
- [provider.ts:1-113](file://server/plugins/build-in/grok-auth/provider.ts#L1-L113)
- [models.ts:1-97](file://server/plugins/build-in/grok-auth/models.ts#L1-L97)
- [resources.ts:1-343](file://server/plugins/build-in/grok-auth/resources.ts#L1-L343)
- [grok_test.ts:1-380](file://server/plugins/build-in/grok-auth/grok_test.ts#L1-L380)

**章节来源**
- [grok_test.ts:1-380](file://server/plugins/build-in/grok-auth/grok_test.ts#L1-L380)

## 性能与调优

- **流式响应**：插件使用流式接口传输增量内容，减少首字节延迟，提升交互体验。
- **模型列表缓存**：模型发现仅在需要时调用远端接口，失败时立即回退到内置模型，避免阻塞界面。
- **配额冷却**：额度耗尽时插件将资源置为冷却状态，并依据计费接口的重置时间或一小时回退值控制重试频率，避免频繁请求。
- **请求字段裁剪**：插件主动移除 xAI 不接受的字段，降低服务端拒绝概率。
- **网络权限最小化**：插件仅声明必要的域名，减少攻击面和网络异常范围。
- **错误快速分类**：HTTP 错误和文本错误分别处理，避免重复解析和误判。

建议：

- 在高并发场景下，确保上游代理或网络层具备合理的超时和重试策略。
- 对计费接口增加本地缓存，避免每次刷新都触发远程请求。
- 监控 429、401、403 和 `spending-limit` 错误，及时提示用户升级订阅或等待周期重置。

[本节为通用性能建议，不直接分析具体文件]

## 故障排除指南

### 认证错误

- **现象**：调用返回 401 或 403，且不是额度耗尽。
- **原因**：访问令牌失效或权限不足。
- **处理**：插件会将账号标记为无效，提示重新登录。请重新执行设备授权流程。

相关逻辑位置：

- [provider.ts:80-83](file://server/plugins/build-in/grok-auth/provider.ts#L80-L83)
- [resources.ts:243-249](file://server/plugins/build-in/grok-auth/resources.ts#L243-L249)

### 额度耗尽

- **现象**：返回 429 或错误消息包含 `credits exhausted`、`out of credits`、`quota_exceeded`、`spending-limit`。
- **原因**：账户积分用尽或达到消费上限。
- **处理**：插件生成冷却补丁，资源进入冷却状态，并在重置时间后自动恢复。

相关逻辑位置：

- [provider.ts:26-37](file://server/plugins/build-in/grok-auth/provider.ts#L26-L37)
- [provider.ts:84-96](file://server/plugins/build-in/grok-auth/provider.ts#L84-L96)
- [resources.ts:178-195](file://server/plugins/build-in/grok-auth/resources.ts#L178-L195)

### 网络超时或接口不可用

- **现象**：设备码请求、令牌轮询、模型列表或计费查询失败。
- **原因**：网络不稳定、域名未放行或服务端限流。
- **处理**：检查插件权限是否包含对应域名；确认代理或防火墙未拦截；重试设备授权或刷新账号。

相关逻辑位置：

- [oauth.ts:48-79](file://server/plugins/build-in/grok-auth/oauth.ts#L48-L79)
- [models.ts:79-86](file://server/plugins/build-in/grok-auth/models.ts#L79-L86)
- [resources.ts:239-250](file://server/plugins/build-in/grok-auth/resources.ts#L239-L250)
- [plugin.json:10-16](file://server/plugins/build-in/grok-auth/plugin.json#L10-L16)

### 凭证导入失败

- **现象**：导入 JSON 文件后没有账号，或出现警告。
- **原因**：JSON 格式非法、缺少 `access_token`、字段名不匹配或账号被禁用。
- **处理**：检查文件内容是否符合插件支持的字段集合；确保未禁用账号；查看导入警告信息。

相关逻辑位置：

- [resources.ts:296-342](file://server/plugins/build-in/grok-auth/resources.ts#L296-L342)

### 模型列表为空

- **现象**：无法列出 Grok 模型。
- **原因**：账号无权调用模型接口，或返回非预期结构。
- **处理**：插件会回退到内置模型；如需完整列表，请使用有权限的账号。

相关逻辑位置：

- [models.ts:7-19](file://server/plugins/build-in/grok-auth/models.ts#L7-L19)
- [models.ts:81-95](file://server/plugins/build-in/grok-auth/models.ts#L81-L95)

**章节来源**
- [provider.ts:26-99](file://server/plugins/build-in/grok-auth/provider.ts#L26-L99)
- [resources.ts:178-342](file://server/plugins/build-in/grok-auth/resources.ts#L178-L342)
- [models.ts:7-95](file://server/plugins/build-in/grok-auth/models.ts#L7-L95)
- [plugin.json:10-16](file://server/plugins/build-in/grok-auth/plugin.json#L10-L16)

## 结论

Grok 认证插件以资源为中心，将 OAuth 设备授权、账号管理、模型发现和流式推理整合为统一体验。插件正确处理鉴权失败、额度耗尽和冷却状态，并在模型列表不可用时提供回退策略。通过最小网络权限和私有凭据存储，插件在安全性和可用性之间取得平衡。

对于使用者，推荐优先通过设备授权添加账号；如需批量迁移，可使用 JSON 凭证导入；遇到额度耗尽时，等待计费周期重置或升级订阅。

[本节为总结性内容，不直接分析具体文件]

## 附录：配置清单

### Grok API 与 OAuth 配置要点

- 设备授权客户端 ID 已在插件中定义。
- 设备码接口用于获取 `device_code`、`user_code` 和验证链接。
- 令牌接口用于轮询 `access_token` 和 `refresh_token`。
- 作用域包含 `openid`、`profile`、`email`、`offline_access`、`grok-cli:access` 和 `api:access`。
- 插件权限必须放行 `auth.x.ai`、`api.x.ai` 和 `cli-chat-proxy.grok.com`。

### 账号添加流程

1. 点击“添加 Grok 账号”。
2. 插件请求设备码并展示用户代码和验证链接。
3. 在浏览器完成 xAI 授权。
4. 插件轮询令牌并生成账号资源。
5. 账号可用于选择模型和发起对话。

### 账号验证与刷新

- 调用模型时若返回 401/403 且非额度耗尽，账号会被标记为无效。
- 刷新账号会调用计费接口，更新计划标签、剩余积分和重置时间。
- 额度耗尽时资源进入冷却状态，并在重置时间后自动恢复。

### 模型路由与请求处理

- 模型列表优先来自语言模型接口，失败时回退标准列表或内置模型。
- 推理请求发送到 xAI Chat Completions 接口。
- 插件移除不支持字段，注入访问令牌，并将流式事件标准化。
- 错误按 HTTP 状态、正文和文本消息分类，区分鉴权失败和额度耗尽。

**章节来源**
- [oauth.ts:5-9](file://server/plugins/build-in/grok-auth/oauth.ts#L5-L9)
- [oauth.ts:48-133](file://server/plugins/build-in/grok-auth/oauth.ts#L48-L133)
- [resources.ts:234-262](file://server/plugins/build-in/grok-auth/resources.ts#L234-L262)
- [models.ts:71-96](file://server/plugins/build-in/grok-auth/models.ts#L71-L96)
- [provider.ts:47-99](file://server/plugins/build-in/grok-auth/provider.ts#L47-L99)
- [plugin.json:10-16](file://server/plugins/build-in/grok-auth/plugin.json#L10-L16)