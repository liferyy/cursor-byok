# Anthropic 协议支持

<cite>
**本文引用的文件**   
- [anthropic.ts](file://server/src/plugin/sdk/protocol/anthropic.ts)
- [anthropic_test.ts](file://server/src/plugin/sdk/protocol/anthropic_test.ts)
- [anthropic.rs](file://server/src/provider/anthropic.rs)
- [direct.rs](file://server/src/api/byok/direct.rs)
- [service.rs](file://server/src/control/service.rs)
- [project.rs](file://server/src/cursor/inference/project.rs)
- [output.rs](file://server/src/api/byok/output.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与成本优化](#性能与成本优化)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：请求与响应速查](#附录请求与响应速查)

## 简介
本指南面向需要在 Cursor 服务中接入 Claude API 的开发者，系统性说明 Anthropic 协议在插件 SDK 与 Rust Provider 中的实现方式，覆盖以下主题：
- Claude Messages API 的请求格式与流式响应结构
- 消息历史、系统提示、用户消息、助手回复的格式转换
- 工具调用的支持与参数传递机制
- 流式事件映射、思考块与签名回放、用量统计
- Anthropic 提供商插件的完整实现示例与配置方法

## 项目结构
本项目同时提供两类 Anthropic 适配实现：
- TypeScript 插件 SDK 协议层：负责将统一 LLM 请求转换为 Anthropic Messages 请求体，并解析 SSE 流为统一模型事件。
- Rust Provider 层：在服务端以原生 Rust 实现相同语义，用于内置调用路径和 BYOK 直连场景。

```mermaid
graph TB
subgraph "插件 SDK"
TS["anthropic.ts<br/>构建请求体 + 解析SSE"]
TEST["anthropic_test.ts<br/>单元测试"]
end
subgraph "服务端 Provider"
RS["anthropic.rs<br/>Rust Provider 实现"]
OUT["output.rs<br/>输出协议适配"]
end
subgraph "外部集成"
DIR["direct.rs<br/>BYOK 直连路由"]
SVC["service.rs<br/>模型发现"]
PROJ["project.rs<br/>推理上下文投影"]
end
TS --> OUT
RS --> OUT
DIR --> RS
SVC --> DIR
PROJ --> RS
```

**图表来源** 
- [anthropic.ts:135-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L135-L163)
- [anthropic.rs:44-277](file://server/src/provider/anthropic.rs#L44-L277)
- [direct.rs:109-131](file://server/src/api/byok/direct.rs#L109-L131)
- [service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [project.rs:163-191](file://server/src/cursor/inference/project.rs#L163-L191)
- [output.rs:200-216](file://server/src/api/byok/output.rs#L200-L216)

**章节来源**
- [anthropic.ts:1-424](file://server/src/plugin/sdk/protocol/anthropic.ts#L1-L424)
- [anthropic.rs:1-553](file://server/src/provider/anthropic.rs#L1-L553)
- [direct.rs:82-147](file://server/src/api/byok/direct.rs#L82-L147)
- [service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [project.rs:163-191](file://server/src/cursor/inference/project.rs#L163-L191)
- [output.rs:200-216](file://server/src/api/byok/output.rs#L200-L216)

## 核心组件
- 插件 SDK 协议适配器（TypeScript）
  - 构建 Anthropic Messages 请求体
  - 解析 SSE 流，映射为标准模型事件
  - 处理思考块、签名、工具调用增量、用量统计
- Rust Provider 适配器
  - 与服务端模型调用框架对接
  - 复用相同的消息构造、缓存断点、工具定义、思考与用量逻辑
- BYOK 直连路由
  - 根据协议选择 x-api-key 或 Bearer 鉴权头
  - 注入 anthropic-version 等必要头部
- 模型发现
  - 通过分页接口拉取可用模型列表
- 推理上下文投影
  - 将内部消息投影为 Anthropic 可消费的 blocks 与 replay state

**章节来源**
- [anthropic.ts:135-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L135-L163)
- [anthropic.rs:44-277](file://server/src/provider/anthropic.rs#L44-L277)
- [direct.rs:109-131](file://server/src/api/byok/direct.rs#L109-L131)
- [service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [project.rs:163-191](file://server/src/cursor/inference/project.rs#L163-L191)

## 架构总览
下图展示从上层调用到下游 Anthropic 服务的端到端流程，包括请求构建、SSE 流解析、事件标准化与回放状态管理。

```mermaid
sequenceDiagram
participant Caller as "调用方"
participant Plugin as "插件SDK(anthropic.ts)"
participant Provider as "Rust Provider(anthropic.rs)"
participant Router as "BYOK路由(direct.rs)"
participant Anthropic as "Claude API"
Caller->>Plugin : 发起 LLM 调用
Plugin->>Plugin : buildMessagesBody()
Plugin->>Anthropic : POST /v1/messages (SSE)
Anthropic-->>Plugin : message_start/content_block_*/message_delta/message_stop
Plugin-->>Caller : text-start/text-delta/thinking-*/tool-call-*/usage/done
Caller->>Provider : 服务端调用
Provider->>Anthropic : POST /v1/messages (SSE)
Anthropic-->>Provider : 同上
Provider-->>Caller : 统一 ModelEvent 流
```

**图表来源** 
- [anthropic.ts:261-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L423)
- [anthropic.rs:44-277](file://server/src/provider/anthropic.rs#L44-L277)
- [direct.rs:109-131](file://server/src/api/byok/direct.rs#L109-L131)

## 详细组件分析

### 请求体构建与消息历史转换
- 系统提示
  - 当存在 instructions 时，作为 system 字段传入；为空时使用空字符串。
- 消息历史
  - 系统/用户消息合并为 user 角色内容数组
  - 助手消息包含文本、thinking/redacted thinking 回放块以及 tool_use 调用
  - 工具结果以 user 角色的 tool_result 形式回传
- 图片
  - 仅允许在 user 消息中包含 base64 图片
- 缓存断点
  - 对最近一条 user 消息的最后一个有效 block 标记 cache_control=ephemeral
- 工具定义
  - 将 tools 映射为 name/description/input_schema，并在最后一个工具上标记 cache_control
- 思考与推理
  - 启用 reasoning 时添加 thinking 配置；effort 非空时写入 output_config.effort

```mermaid
flowchart TD
Start(["开始"]) --> BuildSystem["构建 system 字段"]
BuildSystem --> BuildMessages["遍历消息历史<br/>system/user/tool/assistant"]
BuildMessages --> Images{"是否包含图片?"}
Images --> |是且role=user| EncodeImage["编码为 base64 image"]
Images --> |否| SkipImage["跳过"]
EncodeImage --> CacheBreakpoint["标记最近 user 消息的最后一个 block 为 cache_control"]
SkipImage --> CacheBreakpoint
CacheBreakpoint --> Tools{"是否存在工具?"}
Tools --> |是| MapTools["映射 tools 并标记最后一个工具的 cache_control"]
Tools --> |否| Reasoning{"是否启用推理?"}
MapTools --> Reasoning
Reasoning --> |是| AddThinking["添加 thinking 与 output_config"]
Reasoning --> |否| End(["结束"])
AddThinking --> End
```

**图表来源** 
- [anthropic.ts:89-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L89-L163)
- [anthropic.rs:347-463](file://server/src/provider/anthropic.rs#L347-L463)

**章节来源**
- [anthropic.ts:89-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L89-L163)
- [anthropic.rs:347-463](file://server/src/provider/anthropic.rs#L347-L463)

### 流式响应解析与事件映射
- 支持的 SSE 事件
  - message_start：初始用量
  - content_block_start：文本/思考/红思考/工具调用开始
  - content_block_delta：文本增量、思考增量、签名增量、工具参数增量
  - content_block_stop：块结束
  - message_delta：用量增量、停止原因
  - message_stop：流结束
- 事件映射
  - text-start/text-delta/text-end
  - thinking-start/thinking-delta/thinking-end
  - tool-call-start/tool-call-arguments-delta/tool-call-end
  - usage：聚合 input/output/cache/reasoning tokens
  - done：stop/length/tool-use
- 回放状态
  - 将 thinking 与 redacted_thinking 块收集为 providerKind="anthropic" 的回放状态，供下一轮原样提交

```mermaid
flowchart TD
S(["进入流循环"]) --> Parse["解析 data: JSON"]
Parse --> ErrorCheck{"是否错误事件?"}
ErrorCheck --> |是| ThrowErr["抛出错误"]
ErrorCheck --> |否| Dispatch{"按 type 分发"}
Dispatch --> |message_start| UsageStart["累计用量"]
Dispatch --> |content_block_start| BlockStart["记录块类型/索引"]
Dispatch --> |content_block_delta| Delta["增量文本/思考/签名/工具参数"]
Dispatch --> |content_block_stop| BlockStop["关闭块/生成结束事件"]
Dispatch --> |message_delta| MsgDelta["累计用量/更新停止原因"]
Dispatch --> |message_stop| Finish["收尾: 关闭剩余块/回放/用量/DONE"]
BlockStart --> Next["继续读取"]
Delta --> Next
BlockStop --> Next
MsgDelta --> Next
Finish --> End(["结束"])
Next --> S
```

**图表来源** 
- [anthropic.ts:310-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L310-L423)
- [anthropic.rs:125-277](file://server/src/provider/anthropic.rs#L125-L277)

**章节来源**
- [anthropic.ts:310-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L310-L423)
- [anthropic.rs:125-277](file://server/src/provider/anthropic.rs#L125-L277)

### 工具调用支持与参数传递
- 请求侧
  - 将工具描述与输入 schema 映射为 Anthropic tools 字段
  - 最后一个工具附加 cache_control 以提升缓存命中
- 响应侧
  - 收到 tool_use 开始事件后，持续接收 input_json_delta 增量
  - 结束时触发 tool-call-end，携带 index
- 历史回传
  - 助手消息中的 tool_use 会随历史回传，确保多轮对话一致性

```mermaid
sequenceDiagram
participant Client as "调用方"
participant Adapter as "适配器"
participant Upstream as "Claude API"
Client->>Adapter : 发送带 tools 的请求
Adapter->>Upstream : POST messages(tools, stream=true)
Upstream-->>Adapter : content_block_start(tool_use)
Upstream-->>Adapter : content_block_delta(input_json_delta)*
Upstream-->>Adapter : content_block_stop
Adapter-->>Client : tool-call-start -> tool-call-arguments-delta* -> tool-call-end
```

**图表来源** 
- [anthropic.ts:145-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L145-L163)
- [anthropic.ts:346-390](file://server/src/plugin/sdk/protocol/anthropic.ts#L346-L390)
- [anthropic.rs:72-83](file://server/src/provider/anthropic.rs#L72-L83)
- [anthropic.rs:159-200](file://server/src/provider/anthropic.rs#L159-L200)

**章节来源**
- [anthropic.ts:145-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L145-L163)
- [anthropic.ts:346-390](file://server/src/plugin/sdk/protocol/anthropic.ts#L346-L390)
- [anthropic.rs:72-83](file://server/src/provider/anthropic.rs#L72-L83)
- [anthropic.rs:159-200](file://server/src/provider/anthropic.rs#L159-L200)

### 思考块与签名回放
- 思考块
  - 收到 thinking 或 signature_delta 时，维护 thinking 文本与签名
  - 结束时若签名非空，则加入回放 blocks
- 红思考
  - redacted_thinking 直接收集进回放 blocks
- 回放
  - 将 blocks 以 providerKind="anthropic" 的形式返回，供下一轮原样提交

```mermaid
flowchart TD
A["收到 thinking-start"] --> B["累积 thinking 文本"]
C["收到 signature_delta"] --> D["累积签名"]
E["收到 redacted_thinking"] --> F["加入回放 blocks"]
G["收到 thinking-end"] --> H{"签名是否为空?"}
H --> |否| I["追加 thinking(block) 到回放"]
H --> |是| J["不追加"]
I --> K["结束"]
J --> K
F --> K
```

**图表来源** 
- [anthropic.ts:338-346](file://server/src/plugin/sdk/protocol/anthropic.ts#L338-L346)
- [anthropic.ts:373-383](file://server/src/plugin/sdk/protocol/anthropic.ts#L373-L383)
- [anthropic.rs:150-158](file://server/src/provider/anthropic.rs#L150-L158)
- [anthropic.rs:191-197](file://server/src/provider/anthropic.rs#L191-L197)

**章节来源**
- [anthropic.ts:338-346](file://server/src/plugin/sdk/protocol/anthropic.ts#L338-L346)
- [anthropic.ts:373-383](file://server/src/plugin/sdk/protocol/anthropic.ts#L373-L383)
- [anthropic.rs:150-158](file://server/src/provider/anthropic.rs#L150-L158)
- [anthropic.rs:191-197](file://server/src/provider/anthropic.rs#L191-L197)

### 用量统计与总 Token 计算
- 增量合并
  - 分别累计 input_tokens、output_tokens、cache_read_input_tokens、cache_creation_input_tokens
  - context_input_tokens = input_tokens + cache_read + cache_write
  - total_tokens = context_input_tokens + output_tokens
- 停止原因映射
  - tool_use → tool-use
  - max_tokens / model_context_window_exceeded → length
  - end_turn / stop_sequence / pause_turn / refusal → stop
  - 未显式停止但出现工具调用 → tool-use

```mermaid
flowchart TD
U0["初始化用量"] --> U1["message_start/usage 增量"]
U1 --> U2["message_delta.usage 增量"]
U2 --> U3["计算 context_input_tokens"]
U3 --> U4["total_tokens = context + output"]
U4 --> U5["根据 stop_reason 映射 finish"]
U5 --> U6["输出 usage 与 done(reason)"]
```

**图表来源** 
- [anthropic.ts:187-227](file://server/src/plugin/sdk/protocol/anthropic.ts#L187-L227)
- [anthropic.rs:324-345](file://server/src/provider/anthropic.rs#L324-L345)
- [anthropic.rs:488-508](file://server/src/provider/anthropic.rs#L488-L508)

**章节来源**
- [anthropic.ts:187-227](file://server/src/plugin/sdk/protocol/anthropic.ts#L187-L227)
- [anthropic.rs:324-345](file://server/src/provider/anthropic.rs#L324-L345)
- [anthropic.rs:488-508](file://server/src/provider/anthropic.rs#L488-L508)

### BYOK 直连与鉴权头
- 协议选择
  - Messages 协议使用 x-api-key 与 anthropic-version
  - Chat/Responses 协议使用 Bearer token
- 自定义头部
  - 支持透传自定义头部，敏感头自动过滤
- 日志记录
  - 记录请求头与请求体，便于审计与排障

**章节来源**
- [direct.rs:109-131](file://server/src/api/byok/direct.rs#L109-L131)
- [direct.rs:132-147](file://server/src/api/byok/direct.rs#L132-L147)

### 模型发现
- 分页拉取
  - 通过 limit 与 after_id 分页获取模型列表
- 兼容结构
  - 支持数据项为字符串或对象（含 id/name）

**章节来源**
- [service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)

### 推理上下文投影
- 将内部消息投影为 Anthropic 可消费的结构
- 保留 thinking 与 replay_state，以便下一轮原样提交

**章节来源**
- [project.rs:163-191](file://server/src/cursor/inference/project.rs#L163-L191)

## 依赖关系分析
- 插件 SDK 与 Provider 共享同一套语义：消息构造、缓存断点、工具定义、思考与用量、事件映射
- BYOK 路由决定鉴权方式与版本头
- 模型发现服务于 UI 与配置
- 输出适配层将 Provider 事件转为上层协议（Chat/Responses/Messages）

```mermaid
graph LR
TS["anthropic.ts"] --> OUT["output.rs"]
RS["anthropic.rs"] --> OUT
DIR["direct.rs"] --> RS
SVC["service.rs"] --> DIR
PROJ["project.rs"] --> RS
```

**图表来源** 
- [anthropic.ts:261-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L261-L423)
- [anthropic.rs:44-277](file://server/src/provider/anthropic.rs#L44-L277)
- [direct.rs:109-131](file://server/src/api/byok/direct.rs#L109-L131)
- [service.rs:1018-1078](file://server/src/control/service.rs#L1018-L1078)
- [project.rs:163-191](file://server/src/cursor/inference/project.rs#L163-L191)
- [output.rs:200-216](file://server/src/api/byok/output.rs#L200-L216)

## 性能与成本优化
- 缓存断点
  - 对最近 user 消息的最后一个 block 设置 cache_control=ephemeral，提升缓存命中率
- 工具定义缓存
  - 最后一个工具附加 cache_control，减少重复传输
- 默认最大输出
  - 未指定时采用默认值，避免过大输出导致延迟与成本上升
- 用量聚合
  - 增量合并 input/output/cache，保证 total_tokens 准确

[本节为通用指导，无需具体文件引用]

## 故障排查指南
- HTTP 非 2xx
  - 插件 SDK 抛出 HttpError，携带 status 与 body，便于分类授权与配额问题
- 流内错误
  - 遇到 error 事件立即抛出错误，避免后续无效事件
- 缺少关键字段
  - 如 index/type/id/name/data 缺失，抛出明确错误信息
- 流提前结束
  - 若未收到 message_stop 但已确定停止原因，仍会收尾并输出 done
- 鉴权头错误
  - BYOK 路由校验 x-api-key 或 Bearer 头，失败时返回配置错误

**章节来源**
- [anthropic.ts:10-15](file://server/src/plugin/sdk/protocol/anthropic.ts#L10-L15)
- [anthropic.ts:310-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L310-L423)
- [anthropic.rs:125-277](file://server/src/provider/anthropic.rs#L125-L277)
- [direct.rs:109-131](file://server/src/api/byok/direct.rs#L109-L131)

## 结论
本实现提供了完整的 Anthropic 协议支持：
- 统一的请求构建与消息历史转换
- 完善的工具调用与参数增量解析
- 稳定的流式事件映射与回放状态管理
- 准确的用量统计与停止原因映射
- 灵活的 BYOK 鉴权与模型发现

通过插件 SDK 与 Rust Provider 的双实现，可在不同调用路径下保持一致的行为与体验。

[本节为总结性内容，无需具体文件引用]

## 附录：请求与响应速查
- 请求关键字段
  - model、system、messages、max_tokens、stream、tools、thinking、output_config
- 响应事件
  - message_start、content_block_start、content_block_delta、content_block_stop、message_delta、message_stop
- 标准模型事件
  - text-start/text-delta/text-end
  - thinking-start/thinking-delta/thinking-end
  - tool-call-start/tool-call-arguments-delta/tool-call-end
  - usage、done(reason)

**章节来源**
- [anthropic.ts:135-163](file://server/src/plugin/sdk/protocol/anthropic.ts#L135-L163)
- [anthropic.ts:310-423](file://server/src/plugin/sdk/protocol/anthropic.ts#L310-L423)
- [anthropic.rs:44-277](file://server/src/provider/anthropic.rs#L44-L277)