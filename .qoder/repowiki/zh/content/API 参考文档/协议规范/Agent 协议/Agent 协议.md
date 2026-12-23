# Agent 协议

<cite>
**本文档引用的文件**   
- [agent_v1.proto](file://protocols/cursor/agent_v1.proto)
- [bidi.rs](file://server/src/api/cursor/bidi.rs)
- [runtime.rs](file://server/src/cursor/conversation/runtime.rs)
- [events.rs](file://server/src/cursor/protocol/events.rs)
- [server_config.rs](file://server/src/cursor/services/server_config.rs)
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
10. [附录](#附录)

## 简介
本规范基于 agent_v1.proto 中的 Protocol Buffers 定义，详细说明 Agent 客户端与服务端之间的通信协议。文档覆盖：
- 核心消息类型与字段语义（AgentClientMessage、AgentServerMessage、AgentRunRequest 等）
- 会话管理、对话轮次、工具调用、交互查询的协议实现
- 协议版本兼容性、消息序列化与错误处理机制
- 请求响应示例与集成要点

## 项目结构
- 协议定义位于 protocols/cursor/agent_v1.proto，包含服务定义、消息类型与枚举
- 服务端在 server/src 中实现双向流式 API 解码、路由与事件构造
- 关键路径：
  - 双向追加入口：server/src/api/cursor/bidi.rs
  - 运行时调度与消息分发：server/src/cursor/conversation/runtime.rs
  - 服务器侧事件构造：server/src/cursor/protocol/events.rs
  - 服务端配置与 HTTP2 行为：server/src/cursor/services/server_config.rs

```mermaid
graph TB
A["客户端"] --> B["BidiAppend 解码<br/>server/src/api/cursor/bidi.rs"]
B --> C["TransportRegistry 获取句柄"]
C --> D["Conversation Runtime<br/>server/src/cursor/conversation/runtime.rs"]
D --> E["Protocol Events 构造<br/>server/src/cursor/protocol/events.rs"]
E --> F["AgentService.Run 流式返回<br/>agent_v1.proto"]
G["ServerConfig<br/>server/src/cursor/services/server_config.rs"] -.-> B
```

**图表来源** 
- [agent_v1.proto:8734-8752](file://protocols/cursor/agent_v1.proto#L8734-L8752)
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [runtime.rs:195-239](file://server/src/cursor/conversation/runtime.rs#L195-L239)
- [events.rs:157-174](file://server/src/cursor/protocol/events.rs#L157-L174)
- [server_config.rs:22-39](file://server/src/cursor/services/server_config.rs#L22-L39)

**章节来源**
- [agent_v1.proto:8734-8752](file://protocols/cursor/agent_v1.proto#L8734-L8752)
- [bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [runtime.rs:195-239](file://server/src/cursor/conversation/runtime.rs#L195-L239)
- [events.rs:100-174](file://server/src/cursor/protocol/events.rs#L100-L174)
- [server_config.rs:1-51](file://server/src/cursor/services/server_config.rs#L1-L51)

## 核心组件
- AgentService：提供 Run、RunSSE、RunPoll 等流式接口
- AgentHostService：会话生命周期、动作发送、交互响应、后台任务管理等
- ExecService：执行流式输出
- PtyHostService/TmuxSessionService：终端会话控制
- ControlService：工作区、文件、MCP、插件等控制能力

其中，AgentService.Run 是主通道：
- 输入：stream AgentClientMessage
- 输出：stream AgentServerMessage

**章节来源**
- [agent_v1.proto:8734-8752](file://protocols/cursor/agent_v1.proto#L8734-L8752)
- [agent_v1.proto:8715-8732](file://protocols/cursor/agent_v1.proto#L8715-L8732)
- [agent_v1.proto:8782-8823](file://protocols/cursor/agent_v1.proto#L8782-L8823)

## 架构总览
下图展示从客户端到服务端的端到端流程，包括解码、路由、运行时调度与事件回传。

```mermaid
sequenceDiagram
participant Client as "客户端"
participant Bidi as "BidiAppend 解码<br/>bidi.rs"
participant Reg as "TransportRegistry"
participant RT as "Conversation Runtime<br/>runtime.rs"
participant EV as "Events 构造<br/>events.rs"
participant Proto as "AgentService.Run<br/>agent_v1.proto"
Client->>Bidi : BidiAppend(request_id, data/data_binary)
Bidi->>Bidi : 解析并解码 AgentClientMessage
Bidi->>Reg : get_or_create_for_append(request_id)
Reg-->>Bidi : handle
Bidi->>RT : command(Append{seqno,message})
RT->>RT : 分配消息ID/状态机推进
RT->>EV : 构造 InteractionUpdate/CheckpointUpdate 等
EV-->>Proto : AgentServerMessage 流式返回
Proto-->>Client : 流式推送事件
```

**图表来源** 
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [runtime.rs:195-239](file://server/src/cursor/conversation/runtime.rs#L195-L239)
- [events.rs:157-174](file://server/src/cursor/protocol/events.rs#L157-L174)
- [agent_v1.proto:8734-8752](file://protocols/cursor/agent_v1.proto#L8734-L8752)

## 详细组件分析

### 消息类型与字段语义
- AgentClientMessage：客户端上行消息联合体，包含运行请求、执行控制、KV 操作、对话动作、交互响应、心跳、预热等
- AgentServerMessage：服务端下行消息联合体，包含交互更新、执行消息、检查点更新、KV 消息、交互查询等
- AgentRunRequest：一次 Agent 运行的完整上下文，包含对话状态、动作、模型详情、MCP 工具、会话 ID、技能选项、子代理模型等

关键字段说明（节选）：
- AgentClientMessage.message：oneof 选择具体消息类型
- AgentServerMessage.message：oneof 选择具体消息类型
- AgentRunRequest.conversation_state：当前对话状态结构
- AgentRunRequest.action：对话动作（用户消息、计划、摘要、Shell 命令、异步问答完成、取消子代理、后台任务完成等）
- AgentRunRequest.model_details/requested_model：模型选择与参数
- AgentRunRequest.mcp_tools/mcp_file_system_options：MCP 工具与文件系统选项
- AgentRunRequest.skill_options/custom_system_prompt：技能与系统提示定制
- AgentRunRequest.subagent_type_name/subagent_model_overrides：子代理类型与模型覆盖
- AgentRunRequest.pre_fetched_blobs：预取二进制数据
- AgentRunRequest.run_id/agent_session_id：运行与会话标识

**章节来源**
- [agent_v1.proto:81-93](file://protocols/cursor/agent_v1.proto#L81-L93)
- [agent_v1.proto:342-353](file://protocols/cursor/agent_v1.proto#L342-L353)
- [agent_v1.proto:311-340](file://protocols/cursor/agent_v1.proto#L311-L340)

### 会话管理与对话轮次
- 会话由 AgentHostService 管理，支持创建、分叉、列出、监听、发送消息/动作、删除、中断、取消排队、交互响应、监听交互与后台任务、中止后台任务、附加会话等
- 会话状态与事件：
  - AgentHostSessionStatus：空闲、运行中、等待输入
  - AgentHostTurnStarted/TurnAwaitingInput/TurnSettled：轮次开始、等待输入、落定
  - AgentHostPendingInteraction：待处理的交互查询
  - AgentHostInteractionResolved：交互结果（接受、已解决、未找到）

```mermaid
stateDiagram-v2
[*] --> Idle
Idle --> Running : "CreateSession/SendAction"
Running --> AwaitingInput : "TurnAwaitingInput"
AwaitingInput --> Running : "RespondToInteraction"
Running --> Settled : "TurnSettled"
Settled --> Idle : "DeleteSession/CancelQueuedTurn"
```

**图表来源** 
- [agent_v1.proto:233-239](file://protocols/cursor/agent_v1.proto#L233-L239)
- [agent_v1.proto:259-296](file://protocols/cursor/agent_v1.proto#L259-L296)
- [agent_v1.proto:165-170](file://protocols/cursor/agent_v1.proto#L165-L170)
- [agent_v1.proto:157-163](file://protocols/cursor/agent_v1.proto#L157-L163)

**章节来源**
- [agent_v1.proto:8715-8732](file://protocols/cursor/agent_v1.proto#L8715-L8732)
- [agent_v1.proto:233-239](file://protocols/cursor/agent_v1.proto#L233-L239)
- [agent_v1.proto:259-296](file://protocols/cursor/agent_v1.proto#L259-L296)
- [agent_v1.proto:165-170](file://protocols/cursor/agent_v1.proto#L165-L170)
- [agent_v1.proto:157-163](file://protocols/cursor/agent_v1.proto#L157-L163)

### 工具调用与交互查询
- 工具调用通过 ConversationAction 的动作分支驱动，例如 ShellCommandAction、ExecutePlanAction、SummarizeAction、AsyncAskQuestionCompletionAction、BackgroundTaskCompletionAction 等
- 交互查询通过 InteractionQuery 下发，客户端以 InteractionResponse 或取消/失败响应
- 服务端通过 AgentServerMessage 的 InteractionUpdate 推送交互状态变更

```mermaid
flowchart TD
Start(["收到 AgentRunRequest"]) --> Action{"动作类型?"}
Action --> |用户消息| UserMsg["UserMessageAction"]
Action --> |计划执行| PlanExec["ExecutePlanAction"]
Action --> |摘要| Summarize["SummarizeAction"]
Action --> |Shell命令| Shell["ShellCommandAction"]
Action --> |异步问答完成| AsyncQ["AsyncAskQuestionCompletionAction"]
Action --> |后台任务完成| BG["BackgroundTaskCompletionAction"]
UserMsg --> Emit["构造 InteractionUpdate/UserMessageAppended"]
PlanExec --> Emit
Summarize --> Emit
Shell --> Emit
AsyncQ --> Emit
BG --> Emit
Emit --> Stream["流式返回 AgentServerMessage"]
```

**图表来源** 
- [agent_v1.proto:1443-1465](file://protocols/cursor/agent_v1.proto#L1443-L1465)
- [events.rs:157-174](file://server/src/cursor/protocol/events.rs#L157-L174)

**章节来源**
- [agent_v1.proto:1443-1465](file://protocols/cursor/agent_v1.proto#L1443-L1465)
- [events.rs:157-174](file://server/src/cursor/protocol/events.rs#L157-L174)

### 请求响应示例与集成要点
- 客户端通过 BidiAppend 将 AgentClientMessage 以原始字节或十六进制字符串发送
- 服务端解码后进入 TransportRegistry，按 request_id 路由到对应会话句柄
- 运行时为每条消息分配唯一 ID，并根据动作推进状态机，构造事件并通过 AgentService.Run 流式返回
- 心跳消息会触发服务端 heartbeat 事件

集成要点：
- 确保 BidiAppend 携带非空的 request_id
- 优先使用 data_binary；若使用 data，需为合法 hex
- 避免同时设置 data 与 data_binary
- 心跳可用于保活与追踪

**章节来源**
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)
- [runtime.rs:195-239](file://server/src/cursor/conversation/runtime.rs#L195-L239)

## 依赖关系分析
- bidi.rs 依赖 prost::Message 进行 Protobuf 解码
- runtime.rs 依赖 events.rs 构造标准事件
- server_config.rs 暴露服务端配置（如 HTTP2 行为），影响底层传输层

```mermaid
graph LR
Bidi["bidi.rs"] --> Prost["prost::Message"]
Bidi --> Runtime["runtime.rs"]
Runtime --> Events["events.rs"]
ServerCfg["server_config.rs"] -.HTTP2 配置.-> Bidi
```

**图表来源** 
- [bidi.rs:1-14](file://server/src/api/cursor/bidi.rs#L1-L14)
- [runtime.rs:195-239](file://server/src/cursor/conversation/runtime.rs#L195-L239)
- [events.rs:157-174](file://server/src/cursor/protocol/events.rs#L157-L174)
- [server_config.rs:22-39](file://server/src/cursor/services/server_config.rs#L22-L39)

**章节来源**
- [bidi.rs:1-219](file://server/src/api/cursor/bidi.rs#L1-L219)
- [runtime.rs:195-239](file://server/src/cursor/conversation/runtime.rs#L195-L239)
- [events.rs:100-174](file://server/src/cursor/protocol/events.rs#L100-L174)
- [server_config.rs:1-51](file://server/src/cursor/services/server_config.rs#L1-L51)

## 性能考虑
- 流式传输：Run/RunSSE/RunPoll 均为流式接口，适合长时对话与增量更新
- 心跳保活：ClientHeartbeat 可维持连接活跃，减少超时重连
- 预取二进制：pre_fetched_blobs 可减少后续往返
- 模型选择：requested_model/model_details 明确指定模型与参数，有助于缓存命中与资源规划

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
常见错误与定位：
- BidiAppend 缺少 request_id：解码阶段报错
- data 与 data_binary 同时存在或缺失：解码阶段报错
- hex 格式非法：解码阶段报错
- 心跳未触发：确认是否发送 ClientHeartbeat

建议步骤：
- 校验 BidiAppend 字段完整性
- 检查 data 是否为合法 hex
- 观察服务端日志中的 Protocol 错误信息
- 确认心跳与事件流是否正常

**章节来源**
- [bidi.rs:156-218](file://server/src/api/cursor/bidi.rs#L156-L218)

## 结论
本规范基于 agent_v1.proto 定义了 Agent 客户端与服务端的通信协议，涵盖核心消息类型、会话与轮次管理、工具调用与交互查询、以及流式传输与错误处理。结合服务端实现，提供了从解码、路由到事件构造的完整链路说明，便于集成与排障。

[本节为总结，不直接分析具体文件]

## 附录

### 协议版本与兼容性
- 服务端配置中包含 config_version 与 http2_config，用于指示客户端行为与传输层策略
- 建议在客户端根据服务端配置调整 HTTP2 与沙箱默认行为

**章节来源**
- [server_config.rs:22-39](file://server/src/cursor/services/server_config.rs#L22-L39)

### 关键服务一览
- AgentService：Run、RunSSE、RunPoll、NameAgent、UpdateConversationMetadata、GetUsableModels 等
- AgentHostService：会话管理、动作发送、交互响应、后台任务管理
- ExecService：执行流式输出
- PtyHostService/TmuxSessionService：终端会话控制
- ControlService：工作区、文件、MCP、插件等控制能力

**章节来源**
- [agent_v1.proto:8734-8752](file://protocols/cursor/agent_v1.proto#L8734-L8752)
- [agent_v1.proto:8715-8732](file://protocols/cursor/agent_v1.proto#L8715-L8732)
- [agent_v1.proto:8782-8823](file://protocols/cursor/agent_v1.proto#L8782-L8823)