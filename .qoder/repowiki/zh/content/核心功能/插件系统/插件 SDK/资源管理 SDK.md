# 资源管理 SDK

<cite>
**本文引用的文件**
- [server/src/plugin/sdk/resource.ts](file://server/src/plugin/sdk/resource.ts)
- [server/src/plugin/sdk/worker.ts](file://server/src/plugin/sdk/worker.ts)
- [server/plugins/build-in/antigravity-auth/oauth.ts](file://server/plugins/build-in/antigravity-auth/oauth.ts)
- [server/plugins/build-in/antigravity-auth/resources.ts](file://server/plugins/build-in/antigravity-auth/resources.ts)
- [server/plugins/build-in/codex-auth/oauth.ts](file://server/plugins/build-in/codex-auth/oauth.ts)
- [server/plugins/build-in/codex-auth/resources.ts](file://server/plugins/build-in/codex-auth/resources.ts)
- [server/src/control/plugins.rs](file://server/src/control/plugins.rs)
- [server/src/control/service.rs](file://server/src/control/service.rs)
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
10. [附录：完整示例流程](#附录完整示例流程)

## 简介
本文件为资源管理 SDK 的技术文档，聚焦于 ResourceSupport 接口的设计与实现模式，说明表单资源、OAuth2 资源与导入资源的处理方法，并系统化梳理资源生命周期（添加、删除、更新、同步）以及 OAuth2 授权码和设备码流程的回调处理、状态管理与安全要点。文末提供端到端示例路径和最佳实践建议，帮助开发者在插件中安全、可靠地管理上游账号类资源。

## 项目结构
资源管理 SDK 由三部分组成：
- SDK 类型定义：集中描述资源状态、草稿、快照、补丁、视图、动作、导入、OAuth 方法等类型契约。
- Worker 调度层：负责宿主与插件之间的消息分发、网络代理、OAuth 流程编排、资源操作路由。
- 内置插件实现：Antigravity（Google 授权码）与 Codex（OpenAI 设备码）两种典型资源类型的完整实现，包括凭证解析、额度查询、刷新、导入导出、动作等。

```mermaid
graph TB
subgraph "SDK 类型"
R["resource.ts<br/>ResourceSupport 及子类型"]
end
subgraph "运行时调度"
W["worker.ts<br/>消息分发/OAuth/资源路由"]
end
subgraph "内置插件"
A["antigravity-auth/oauth.ts<br/>Google 授权码流程"]
AR["antigravity-auth/resources.ts<br/>凭证/配额/导入/刷新"]
C["codex-auth/oauth.ts<br/>OpenAI 设备码流程"]
CR["codex-auth/resources.ts<br/>凭证/配额/动作/导入"]
end
subgraph "控制面"
P["plugins.rs<br/>HTTP 控制器"]
S["service.rs<br/>服务门面"]
end
R --> W
W --> A
W --> C
W --> AR
W --> CR
P --> S
S --> W
```

**图表来源**
- [server/src/plugin/sdk/resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [server/src/plugin/sdk/worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)
- [server/plugins/build-in/antigravity-auth/oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)
- [server/plugins/build-in/antigravity-auth/resources.ts:1-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L1-L631)
- [server/plugins/build-in/codex-auth/oauth.ts:1-211](file://server/plugins/build-in/codex-auth/oauth.ts#L1-L211)
- [server/plugins/build-in/codex-auth/resources.ts:1-612](file://server/plugins/build-in/codex-auth/resources.ts#L1-L612)
- [server/src/control/plugins.rs:1-174](file://server/src/control/plugins.rs#L1-L174)
- [server/src/control/service.rs:218-267](file://server/src/control/service.rs#L218-L267)

**章节来源**
- [server/src/plugin/sdk/resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)
- [server/src/plugin/sdk/worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)
- [server/src/control/plugins.rs:1-174](file://server/src/control/plugins.rs#L1-L174)
- [server/src/control/service.rs:218-267](file://server/src/control/service.rs#L218-L267)

## 核心组件
- ResourceSupport 接口：声明资源类型、添加方式、导入支持、投影展示、动作、刷新与删除能力。
- ResourceDraft / ResourceSnapshot / ResourcePatch：分别表示新增草稿、持久化快照、原子部分更新。
- ResourceView / ResourceMetric：面向用户的可见字段与指标，禁止泄露凭证。
- ResourceAction / ResourceActionResult / ResourceActionCard：资源级或卡片级可执行动作及其结果。
- OAuth2AddMethod / OAuth2AuthorizationCodeAddMethod：设备码与授权码两种添加流程。
- FormAddMethod：表单式添加流程，宿主绘制并提交，插件仅校验并返回草稿。
- ResourceImportSupport / ResourceImportResult：批量导入文件解析与警告机制。

这些类型共同构成“宿主负责持久化与选择，插件负责创建、投影与解释”的职责边界。

**章节来源**
- [server/src/plugin/sdk/resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)

## 架构总览
资源管理采用“宿主 + 插件”的双层架构：
- 宿主侧（Rust 控制面 + TS Worker）负责 HTTP 路由、会话管理、OAuth 轮询循环、资源持久化、模型同步与错误恢复。
- 插件侧（TypeScript）实现具体资源类型的业务逻辑，包括凭证解析、额度查询、刷新、导入导出、动作等。

```mermaid
sequenceDiagram
participant UI as "前端/控制台"
participant API as "控制面 API (plugins.rs)"
participant SVC as "服务门面 (service.rs)"
participant WK as "插件 Worker (worker.ts)"
participant PL as "插件实现 (oauth/resources.ts)"
UI->>API : 发起添加/刷新/动作/删除/导入
API->>SVC : 调用对应服务方法
SVC->>WK : 通过 host_call 派发请求
WK->>PL : 调用 ResourceSupport 对应方法
PL-->>WK : 返回草稿/视图/补丁/结果
WK-->>SVC : 序列化结果
SVC-->>API : 响应
API-->>UI : 返回最终结果
```

**图表来源**
- [server/src/control/plugins.rs:30-128](file://server/src/control/plugins.rs#L30-L128)
- [server/src/control/service.rs:218-267](file://server/src/control/service.rs#L218-L267)
- [server/src/plugin/sdk/worker.ts:84-194](file://server/src/plugin/sdk/worker.ts#L84-L194)

## 详细组件分析

### ResourceSupport 接口设计与实现模式
- 职责分离：宿主负责 id、type、key、privateData、state 的持久化与列表；插件只负责 present、refresh、remove、actions、add/import。
- 幂等与去重：ResourceDraft.key 作为去重键，宿主按（type, key）执行 upsert。
- 安全边界：privateData 永不展示给用户；ResourceView 不得包含凭证。
- 可扩展性：通过 add/import/actions/refresh/remove 扩展不同资源类型的生命周期行为。

```mermaid
classDiagram
class ResourceSupport {
+string type
+LocalizedText displayName
+add? : ResourceAddMethod[]
+import? : ResourceImportSupport
+present(resource) : ResourceView
+actions? : ResourceAction[]
+refresh?(resource, context) : Promise~ResourcePatch~
+remove?(resource, context) : Promise~void~
}
class ResourceDraft {
+string key
+JsonValue privateData
+ResourceState state?
}
class ResourceSnapshot {
+string id
+string type
+string key
+JsonValue privateData
+ResourceState state
}
class ResourcePatch {
+JsonValue privateData?
+ResourceState state?
}
class ResourceView {
+string displayName
+LocalizedText description?
+ResourceMetric[] metrics?
}
class ResourceAction {
+string id
+LocalizedText displayName
+LocalizedText description?
+ResourceActionTarget target?
+boolean destructive?
+run(resource, input, context) : Promise~ResourceActionResult~
}
class ResourceAddMethod {
<<union>>
}
class OAuth2AddMethod {
+string type = "oauth2.0"
+string id
+LocalizedText displayName
+begin(context) : Promise~OAuth2Begin~
+poll(session, context) : Promise~OAuth2Poll~
}
class OAuth2AuthorizationCodeAddMethod {
+string type = "oauth2.authorization-code"
+string id
+LocalizedText displayName
+callback? : { port?, path? }
+begin(input, context) : Promise~OAuth2AuthorizationCodeBegin~
+complete(session, input, context) : Promise~ResourceDraft[]~
}
class FormAddMethod {
+string type = "form"
+string id
+LocalizedText displayName
+FormAddField[] fields
+submit(values, context) : Promise~ResourceDraft[]~
}
ResourceSupport --> ResourceDraft : "产出"
ResourceSupport --> ResourceSnapshot : "消费"
ResourceSupport --> ResourcePatch : "返回"
ResourceSupport --> ResourceView : "投影"
ResourceSupport --> ResourceAction : "可选"
ResourceAddMethod <|-- OAuth2AddMethod
ResourceAddMethod <|-- OAuth2AuthorizationCodeAddMethod
ResourceAddMethod <|-- FormAddMethod
```

**图表来源**
- [server/src/plugin/sdk/resource.ts:47-213](file://server/src/plugin/sdk/resource.ts#L47-L213)

**章节来源**
- [server/src/plugin/sdk/resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)

### 资源生命周期管理：添加、删除、更新与同步
- 添加
  - 表单添加：宿主绘制字段并提交，插件校验并返回 ResourceDraft[]。
  - OAuth2 设备码：begin 返回 session、用户码、验证链接、过期时间与轮询间隔；poll 返回 pending/slow-down/completed/denied/failed。
  - OAuth2 授权码：begin 返回授权 URL、session 与过期时间；complete 使用 code 与 PKCE verifier 换取令牌并返回 ResourceDraft[]。
- 更新
  - refresh：用户主动触发，重新读取上游状态（额度、凭证有效性），返回 ResourcePatch。
  - actions：资源级或卡片级动作，可能返回 ResourcePatch 以原子更新私有数据与状态。
- 删除
  - remove：可选的上游撤销；宿主随后删除本地记录。
- 同步
  - 模型同步：控制面暴露 sync_models 接口，驱动 Provider 拉取模型目录。
  - 导入导出：import.parse 解析多文件并返回 ResourceDraft[] 与 warnings；export_resources 输出 JSON 附件供下载。

```mermaid
flowchart TD
Start(["开始"]) --> AddChoice{"添加方式?"}
AddChoice --> |表单| FormSubmit["宿主提交表单值"]
AddChoice --> |OAuth2 设备码| DeviceBegin["begin 获取 userCode/interval"]
AddChoice --> |OAuth2 授权码| AuthBegin["begin 生成授权URL"]
FormSubmit --> FormDraft["插件校验并返回 ResourceDraft[]"]
DeviceBegin --> PollLoop{"poll 状态"}
PollLoop --> |pending| PollLoop
PollLoop --> |slow-down| PollLoop
PollLoop --> |completed| Persist["宿主 upsert 资源"]
PollLoop --> |denied/failed| ErrorPath["提示失败原因"]
AuthBegin --> Callback["浏览器回调到 Core"]
Callback --> Complete["complete 交换令牌并返回 ResourceDraft[]"]
Complete --> Persist
Persist --> Refresh{"需要刷新?"}
Refresh --> |是| DoRefresh["refresh 返回 ResourcePatch"]
Refresh --> |否| Actions{"需要动作?"}
DoRefresh --> Actions
Actions --> |是| RunAction["运行 action 可能返回 patch"]
Actions --> |否| End(["结束"])
RunAction --> End
ErrorPath --> End
```

**图表来源**
- [server/src/plugin/sdk/worker.ts:142-184](file://server/src/plugin/sdk/worker.ts#L142-L184)
- [server/plugins/build-in/antigravity-auth/oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)
- [server/plugins/build-in/codex-auth/oauth.ts:71-195](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L195)

**章节来源**
- [server/src/plugin/sdk/worker.ts:84-194](file://server/src/plugin/sdk/worker.ts#L84-L194)
- [server/src/control/plugins.rs:30-128](file://server/src/control/plugins.rs#L30-L128)
- [server/src/control/service.rs:218-267](file://server/src/control/service.rs#L218-L267)

### OAuth2 授权码流程（Core 托管回调、state 与 PKCE）
- 安全要点
  - state 由 Core 持有并在回调时回传，防止 CSRF。
  - PKCE 使用 S256，code_challenge 由 Core 生成，code_verifier 在 complete 时提交。
  - 授权会话设置过期时间，避免长时间未完成的授权被滥用。
- 回调处理
  - begin 返回 authorizationUrl、session 与 expiresAtMs。
  - complete 接收 code、redirectUri、codeVerifier，换取 access_token 与 refresh_token，并构造 ResourceDraft。
- 示例实现
  - Antigravity 插件展示了完整的 Google 授权码流程，包括 userinfo 与配额查询。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Core as "Core 控制面"
participant Plugin as "插件 (antigravity oauth.ts)"
participant Google as "Google OAuth"
Client->>Core : 请求 begin
Core->>Plugin : 调用 begin(redirectUri,state,codeChallenge)
Plugin-->>Core : 返回 authorizationUrl/session/expiresAtMs
Core-->>Client : 跳转至授权页面
Note over Client,Google : 用户在 Google 完成授权
Google-->>Core : 回调 redirect_uri?code&state
Core->>Plugin : 调用 complete(session,{code,redirectUri,codeVerifier})
Plugin->>Google : 交换令牌(code+verifier)
Google-->>Plugin : 返回 access_token/refresh_token
Plugin-->>Core : 返回 ResourceDraft[]
Core-->>Client : 完成添加
```

**图表来源**
- [server/plugins/build-in/antigravity-auth/oauth.ts:48-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L48-L138)

**章节来源**
- [server/plugins/build-in/antigravity-auth/oauth.ts:1-154](file://server/plugins/build-in/antigravity-auth/oauth.ts#L1-L154)

### OAuth2 设备码流程（轮询、慢降退避与超时）
- 流程要点
  - begin 请求 device_code/user_code/verification_url/interval。
  - poll 根据服务端返回的错误码与消息映射为 pending/slow-down/completed/denied/failed。
  - 支持直接返回 access_token 或通过 authorization_code + code_verifier 二次交换。
- 示例实现
  - Codex 插件实现了 OpenAI 设备码流程，包含 slow-down 与多种错误分支处理。

```mermaid
flowchart TD
Begin["begin 获取 device_auth_id/user_code/interval"] --> Poll["poll 轮询设备令牌"]
Poll --> Status{"状态判断"}
Status --> |403/404 或 pending 消息| Pending["返回 pending"]
Status --> |slow_down| SlowDown["返回 slow-down"]
Status --> |expired| FailedExpired["返回 failed"]
Status --> |access_denied| Denied["返回 denied"]
Status --> |access_token| CompletedDirect["直接 completed"]
Status --> |authorization_code+code_verifier| Exchange["二次交换令牌后 completed"]
CompletedDirect --> Done(["完成"])
Exchange --> Done
Pending --> Poll
SlowDown --> Poll
FailedExpired --> Done
Denied --> Done
```

**图表来源**
- [server/plugins/build-in/codex-auth/oauth.ts:71-195](file://server/plugins/build-in/codex-auth/oauth.ts#L71-L195)

**章节来源**
- [server/plugins/build-in/codex-auth/oauth.ts:1-211](file://server/plugins/build-in/codex-auth/oauth.ts#L1-L211)

### 表单资源与导入资源
- 表单资源
  - FormAddMethod.fields 定义字段类型（url/secret/text）、必填与占位符。
  - submit 仅做校验并返回 ResourceDraft[]，不访问网络；连通性由后续 models.list 报告。
- 导入资源
  - ResourceImportSupport.accept 指定允许的文件扩展名，multiple 允许多选。
  - parse 解析多个文件，返回 ResourceDraft[] 与 warnings；warnings 用于提示但不阻断整体导入。
  - 内置插件提供了对 JSON/TXT/ENV/API Key/JWT 的兼容解析策略。

**章节来源**
- [server/src/plugin/sdk/resource.ts:158-199](file://server/src/plugin/sdk/resource.ts#L158-L199)
- [server/plugins/build-in/antigravity-auth/resources.ts:502-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L631)
- [server/plugins/build-in/codex-auth/resources.ts:565-612](file://server/plugins/build-in/codex-auth/resources.ts#L565-L612)

### 资源安全性、权限控制与错误恢复
- 安全性
  - privateData 永不展示；ResourceView 仅包含显示名称、描述与指标。
  - OAuth2 使用 state 与 PKCE S256；会话设置过期时间。
  - 令牌指纹与 JWT 解析用于身份标识，避免明文展示敏感信息。
- 权限控制
  - 动作可标记 destructive，目标可为 resource 或 card，便于界面差异化展示。
- 错误恢复
  - refresh 对 invalid_grant/unauthorized_client 标记 invalid 状态，引导重新登录。
  - quotaExhaustedPatch 将冷却时间写入 state，结合 retryAtMs 指导重试。
  - 导入流程通过 warnings 提示非致命问题，保证主流程稳定。

**章节来源**
- [server/src/plugin/sdk/resource.ts:12-45](file://server/src/plugin/sdk/resource.ts#L12-L45)
- [server/plugins/build-in/antigravity-auth/resources.ts:303-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L303-L439)
- [server/plugins/build-in/codex-auth/resources.ts:257-303](file://server/plugins/build-in/codex-auth/resources.ts#L257-L303)

## 依赖关系分析
- worker.ts 通过 __getRegisteredPlugin 获取已注册的 Provider 与 Resources，并按 method 分派到对应实现。
- 控制面 plugins.rs 暴露 HTTP 接口，service.rs 作为门面转发到插件运行时。
- 内置插件 antigravity-auth 与 codex-auth 各自实现 OAuth 流程与资源逻辑，并通过 ResourceSupport 暴露给宿主。

```mermaid
graph LR
PluginsRS["plugins.rs"] --> ServiceRS["service.rs"]
ServiceRS --> WorkerTS["worker.ts"]
WorkerTS --> ResourceTS["resource.ts"]
WorkerTS --> AntigravityOauth["antigravity-auth/oauth.ts"]
WorkerTS --> AntigravityRes["antigravity-auth/resources.ts"]
WorkerTS --> CodexOauth["codex-auth/oauth.ts"]
WorkerTS --> CodexRes["codex-auth/resources.ts"]
```

**图表来源**
- [server/src/control/plugins.rs:1-174](file://server/src/control/plugins.rs#L1-L174)
- [server/src/control/service.rs:218-267](file://server/src/control/service.rs#L218-L267)
- [server/src/plugin/sdk/worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)
- [server/src/plugin/sdk/resource.ts:1-213](file://server/src/plugin/sdk/resource.ts#L1-L213)

**章节来源**
- [server/src/control/plugins.rs:1-174](file://server/src/control/plugins.rs#L1-L174)
- [server/src/control/service.rs:218-267](file://server/src/control/service.rs#L218-L267)
- [server/src/plugin/sdk/worker.ts:1-223](file://server/src/plugin/sdk/worker.ts#L1-L223)

## 性能与可用性考虑
- 轮询与退避
  - 设备码流程遵循 interval 与 slow-down 语义，宿主应实现指数退避与超时判定。
- 刷新与缓存
  - refresh 仅在用户主动触发或必要场景调用，避免频繁上游请求。
  - 配额与项目信息可在首次添加时尽量获取，减少后续开销。
- 并发与队列
  - worker.ts 使用串行写队列保证事件与结果顺序，避免竞态。
- 错误分类
  - 区分临时错误（网络抖动、服务端限流）与永久错误（凭证失效），前者保持 ready，后者标记 invalid。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- OAuth2 授权码失败
  - 检查 state 是否一致、PKCE verifier 是否正确、redirect_uri 是否匹配。
  - 参考 Antigravity 插件的 complete 分支与错误信息提取逻辑。
- 设备码轮询卡住
  - 确认 interval 与 slow-down 处理；注意 403/404 表示未完成。
  - 检查 expired_token/access_denied 分支并提示用户。
- 刷新失败
  - invalid_grant/unauthorized_client 应标记 invalid 并引导重新登录。
  - 网络错误保持 ready，避免误判。
- 导入解析失败
  - 查看 warnings 定位无效文件或字段缺失；确保 accept 扩展名与实际文件匹配。

**章节来源**
- [server/plugins/build-in/antigravity-auth/oauth.ts:70-138](file://server/plugins/build-in/antigravity-auth/oauth.ts#L70-L138)
- [server/plugins/build-in/codex-auth/oauth.ts:132-195](file://server/plugins/build-in/codex-auth/oauth.ts#L132-L195)
- [server/plugins/build-in/antigravity-auth/resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)
- [server/plugins/build-in/codex-auth/resources.ts:491-519](file://server/plugins/build-in/codex-auth/resources.ts#L491-L519)

## 结论
ResourceSupport 接口通过清晰的类型契约与职责划分，使宿主与插件各司其职：宿主负责持久化、列表、选择与生命周期编排；插件专注资源创建、投影、刷新、动作与导入导出。OAuth2 授权码与设备码流程在 Worker 的统一调度下，具备完善的回调处理、状态管理与安全机制。配合表单与导入能力，资源管理 SDK 能够覆盖从凭证接入到额度可视化的完整闭环。

[本节为总结，不直接分析具体文件]

## 附录：完整示例流程
- 表单验证与数据持久化
  - 宿主渲染 FormAddMethod.fields，收集 values 后调用 form.submit。
  - 插件校验并返回 ResourceDraft[]，宿主执行 upsert。
  - 参考路径：[server/src/plugin/sdk/resource.ts:158-178](file://server/src/plugin/sdk/resource.ts#L158-L178)、[server/src/plugin/sdk/worker.ts:168-177](file://server/src/plugin/sdk/worker.ts#L168-L177)。
- 文件上传与导入
  - 宿主选择文件并调用 import.parse，插件解析并返回 ResourceDraft[] 与 warnings。
  - 参考路径：[server/src/plugin/sdk/resource.ts:180-199](file://server/src/plugin/sdk/resource.ts#L180-L199)、[server/plugins/build-in/antigravity-auth/resources.ts:502-631](file://server/plugins/build-in/antigravity-auth/resources.ts#L502-L631)。
- 数据持久化与刷新
  - 调用 refresh 获取最新额度与凭证有效期，返回 ResourcePatch 进行原子更新。
  - 参考路径：[server/plugins/build-in/antigravity-auth/resources.ts:374-439](file://server/plugins/build-in/antigravity-auth/resources.ts#L374-L439)、[server/plugins/build-in/codex-auth/resources.ts:491-519](file://server/plugins/build-in/codex-auth/resources.ts#L491-L519)。
- 动作与卡片
  - 列出重置卡并消耗一张，返回 ResourceActionResult 与 patch。
  - 参考路径：[server/plugins/build-in/codex-auth/resources.ts:376-449](file://server/plugins/build-in/codex-auth/resources.ts#L376-L449)。

[本节为示例指引，不直接分析具体文件]