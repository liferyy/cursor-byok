# MCP 工具结果处理

<cite>
**本文引用的文件**
- [mcp.rs](file://server/src/cursor/tools/tool_call_result/mcp.rs)
- [mcp_state.rs](file://server/src/cursor/tools/tool_call_result/mcp_state.rs)
- [output.rs](file://server/src/cursor/tools/tool_call_result/exec/output.rs)
- [render.rs](file://server/src/cursor/tools/tool_call_result/exec/render.rs)
- [request.rs](file://server/src/cursor/tools/codec/request.rs)
- [runtime.rs](file://server/src/cursor/tools/runtime.rs)
- [context.rs](file://server/src/cursor/compile/context.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与资源管理](#性能与资源管理)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录：协议与扩展](#附录协议与扩展)

## 简介
本文聚焦于 MCP（Model Context Protocol）工具调用在 Cursor 服务端的结果处理链路，涵盖以下主题：
- MCP 工具调用的请求编码、结果反序列化与类型转换
- 状态管理与错误传播机制
- 客户端连接管理、会话保持与重连策略的边界
- 生命周期管理、超时控制与资源清理
- 版本兼容性与扩展点

该文档以代码为依据，通过流程图和时序图帮助读者理解从“工具调用”到“最终结果”的完整路径。

## 项目结构
MCP 相关逻辑主要分布在 server 层的 tools 子系统中，包括请求编码、执行上下文、结果渲染与输出解析等模块。

```mermaid
graph TB
subgraph "工具运行时"
RT["CursorToolRuntime<br/>运行期跟踪"]
RC["ExecContext<br/>执行上下文"]
end
subgraph "编解码层"
REQ["request.rs<br/>请求编码"]
REND["render.rs<br/>结果渲染"]
OUT["output.rs<br/>结果解析"]
end
subgraph "结果处理"
MCP_RES["mcp.rs<br/>失败快速返回"]
MCP_STATE["mcp_state.rs<br/>GetMcpTools 状态"]
end
subgraph "编译期元数据"
CTX["context.rs<br/>动态 MCP 定义"]
end
RT --> REQ
RT --> REND
RT --> OUT
REQ --> OUT
REND --> OUT
OUT --> MCP_RES
OUT --> MCP_STATE
CTX --> REQ
CTX --> REND
```

**图表来源**
- [runtime.rs:1-120](file://server/src/cursor/tools/runtime.rs#L1-L120)
- [request.rs:247-347](file://server/src/cursor/tools/codec/request.rs#L247-L347)
- [render.rs:151-184](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L151-L184)
- [output.rs:336-404](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L404)
- [mcp.rs:1-62](file://server/src/cursor/tools/tool_call_result/mcp.rs#L1-L62)
- [mcp_state.rs:1-149](file://server/src/cursor/tools/tool_call_result/mcp_state.rs#L1-L149)
- [context.rs:318-513](file://server/src/cursor/compile/context.rs#L318-L513)

**章节来源**
- [runtime.rs:1-120](file://server/src/cursor/tools/runtime.rs#L1-L120)
- [request.rs:247-347](file://server/src/cursor/tools/codec/request.rs#L247-L347)
- [render.rs:151-184](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L151-L184)
- [output.rs:336-404](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L404)
- [mcp.rs:1-62](file://server/src/cursor/tools/tool_call_result/mcp.rs#L1-L62)
- [mcp_state.rs:1-149](file://server/src/cursor/tools/tool_call_result/mcp_state.rs#L1-L149)
- [context.rs:318-513](file://server/src/cursor/compile/context.rs#L318-L513)

## 核心组件
- 请求编码器：负责将 ToolCall 转换为 ExecServerMessage，并构造 MCP 参数。
- 结果解析器：将底层 exec_client_message 中的 MCP 结果解析为人类可读文本或结构化内容。
- 结果渲染器：将 MCP 结果映射为协议层面的 McpToolResult。
- 运行时管理器：维护执行 ID、阶段、取消与清理。
- 状态处理器：处理 GetMcpTools 的状态查询与过滤。
- 编译期元数据：生成动态 MCP 工具定义与路由。

**章节来源**
- [request.rs:247-347](file://server/src/cursor/tools/codec/request.rs#L247-L347)
- [output.rs:336-404](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L404)
- [render.rs:156-183](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L156-L183)
- [runtime.rs:130-376](file://server/src/cursor/tools/runtime.rs#L130-L376)
- [mcp_state.rs:13-149](file://server/src/cursor/tools/tool_call_result/mcp_state.rs#L13-L149)
- [context.rs:474-513](file://server/src/cursor/compile/context.rs#L474-L513)

## 架构总览
下图展示一次 MCP 工具调用的端到端流程：从工具调用进入运行时，到请求编码、执行、结果解析与最终呈现。

```mermaid
sequenceDiagram
participant Caller as "调用方"
participant Runtime as "CursorToolRuntime"
participant Codec as "请求编码器"
participant Exec as "执行端"
participant Parser as "结果解析器"
participant Renderer as "结果渲染器"
Caller->>Runtime : 预留执行槽位
Runtime-->>Caller : 返回执行ID
Caller->>Codec : 编码 MCP 请求
Codec-->>Exec : 发送 ExecServerMessage(McpArgs)
Exec-->>Parser : 返回 exec_client_message(McpResult)
Parser->>Renderer : 解析并映射为 McpToolResult
Renderer-->>Caller : 返回最终结果
```

**图表来源**
- [runtime.rs:141-206](file://server/src/cursor/tools/runtime.rs#L141-L206)
- [request.rs:247-279](file://server/src/cursor/tools/codec/request.rs#L247-L279)
- [output.rs:336-381](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L381)
- [render.rs:156-183](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L156-L183)

## 详细组件分析

### 请求编码与参数校验
- 入口函数负责将 ToolCall 的参数对象序列化为 Prost Value，并填充 McpArgs。
- 对缺失字段进行严格校验，如 toolName、arguments 必须存在且为对象。
- 支持 meta 路由校验，确保请求的工具名与路由一致。

```mermaid
flowchart TD
Start(["开始"]) --> Validate["校验参数完整性"]
Validate --> Valid{"参数有效?"}
Valid --> |否| Error["返回协议错误"]
Valid --> |是| Encode["序列化为 Prost Value"]
Encode --> Build["构建 McpArgs"]
Build --> Send["发送 ExecServerMessage"]
Send --> End(["结束"])
```

**图表来源**
- [request.rs:247-329](file://server/src/cursor/tools/codec/request.rs#L247-L329)

**章节来源**
- [request.rs:247-329](file://server/src/cursor/tools/codec/request.rs#L247-L329)

### 结果解析与类型转换
- 解析 exec_client_message 中的 MCP 结果，区分成功、错误、拒绝、权限拒绝、未找到工具/服务器等分支。
- 成功分支中，提取文本、图片、结构化内容，并拼接为可读字符串。
- 非终端状态（如 Approved）直接报错，避免挂起。

```mermaid
flowchart TD
In(["收到 MCP 结果"]) --> Branch{"结果类型"}
Branch --> |Success| Success["提取文本/图片/结构化内容"]
Branch --> |Error| Err["标记错误并返回消息"]
Branch --> |Rejected| Rej["标记拒绝并返回原因"]
Branch --> |PermissionDenied| Perm["标记权限拒绝"]
Branch --> |ToolNotFound| Tnf["报告工具未找到"]
Branch --> |ServerNotFound| Snf["报告服务器未找到"]
Branch --> |Approved| App["报错：非终端状态"]
Success --> Out(["输出可读内容"])
Err --> Out
Rej --> Out
Perm --> Out
Tnf --> Out
Snf --> Out
App --> OutErr["抛出协议错误"]
```

**图表来源**
- [output.rs:336-381](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L381)

**章节来源**
- [output.rs:336-381](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L381)

### 结果渲染与协议映射
- 将内部解析结果映射为协议层面的 McpToolResult。
- 对错误分支统一封装为 McpToolError，包含错误信息与提示字段。
- 对 Approved 等非终端状态立即报错，防止后续流程阻塞。

```mermaid
classDiagram
class McpToolResult {
+result : Result
}
class Result {
<<union>>
+Success
+Error
+Rejected
+PermissionDenied
+ToolNotFound
+ServerNotFound
}
class McpToolError {
+error : string
+read_tool_def_reminder : string
}
McpToolResult --> Result : "包含"
Result --> McpToolError : "错误分支"
```

**图表来源**
- [render.rs:156-183](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L156-L183)

**章节来源**
- [render.rs:156-183](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L156-L183)

### 失败快速返回
- 在到达 MCP 客户端前，若参数缺失或校验失败，直接构造失败结果。
- 保留原始 call_id、arguments 与描述信息，便于追踪。

**章节来源**
- [mcp.rs:12-61](file://server/src/cursor/tools/tool_call_result/mcp.rs#L12-L61)

### 状态查询与过滤
- GetMcpTools 支持按 server、toolName、pattern 过滤。
- 将服务器状态、工具列表与输入 schema 组装为 JSON 内容。
- 对无效 pattern 或必填字段缺失进行错误返回。

**章节来源**
- [mcp_state.rs:13-149](file://server/src/cursor/tools/tool_call_result/mcp_state.rs#L13-L149)

### 动态 MCP 定义与路由
- 从请求上下文与外部配置合并生成动态 MCP 工具定义。
- 校验名称唯一性、schema 有效性，并进行标准化处理。
- 生成 XML 元数据用于提示模型可用工具。

**章节来源**
- [context.rs:318-513](file://server/src/cursor/compile/context.rs#L318-L513)

## 依赖关系分析
- 请求编码器依赖运行时上下文，获取 conversation_id、mcp_routes 等。
- 结果解析器依赖协议定义，将底层消息转换为高层语义。
- 运行时管理器提供执行 ID 分配、中断与清理能力。
- 编译期元数据为请求编码提供工具定义与路由信息。

```mermaid
graph LR
RT["运行时"] --> REQ["请求编码"]
REQ --> OUT["结果解析"]
OUT --> RND["结果渲染"]
CTX["编译期元数据"] --> REQ
CTX --> RND
```

**图表来源**
- [runtime.rs:130-376](file://server/src/cursor/tools/runtime.rs#L130-L376)
- [request.rs:247-347](file://server/src/cursor/tools/codec/request.rs#L247-L347)
- [output.rs:336-404](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L404)
- [render.rs:151-184](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L151-L184)
- [context.rs:318-513](file://server/src/cursor/compile/context.rs#L318-L513)

**章节来源**
- [runtime.rs:130-376](file://server/src/cursor/tools/runtime.rs#L130-L376)
- [request.rs:247-347](file://server/src/cursor/tools/codec/request.rs#L247-L347)
- [output.rs:336-404](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L404)
- [render.rs:151-184](file://server/src/cursor/tools/tool_call_result/exec/render.rs#L151-L184)
- [context.rs:318-513](file://server/src/cursor/compile/context.rs#L318-L513)

## 性能与资源管理
- 执行 ID 使用原子计数器分配，避免冲突。
- 运行时维护执行队列、交互队列与已完成集合，支持批量清理。
- 中断机制可在消息替换或新消息到达时取消非 Task 执行。
- 输出流式追加 stdout/stderr，减少内存峰值。

**章节来源**
- [runtime.rs:130-376](file://server/src/cursor/tools/runtime.rs#L130-L376)

## 故障排查指南
- 常见错误：
  - 缺少 toolName 或 arguments 对象：检查请求参数是否完整。
  - 工具未找到或服务器未找到：核对路由与工具定义。
  - 非终端状态 Approved：说明上游尚未完成审批，需等待或调整流程。
- 调试建议：
  - 查看执行 ID 与 call_id 对应关系，定位具体调用。
  - 检查 pattern 正则是否合法，避免 GetMcpTools 失败。
  - 关注结构化内容的 JSON 序列化结果，确认数据格式正确。

**章节来源**
- [request.rs:281-329](file://server/src/cursor/tools/codec/request.rs#L281-L329)
- [output.rs:336-404](file://server/src/cursor/tools/tool_call_result/exec/output.rs#L336-L404)
- [mcp_state.rs:13-149](file://server/src/cursor/tools/tool_call_result/mcp_state.rs#L13-L149)

## 结论
MCP 工具结果处理在 Cursor 服务端形成了清晰的流水线：请求编码 → 执行 → 结果解析 → 渲染 → 输出。各模块职责明确，错误传播路径清晰，运行时管理保障了资源安全与可中断性。对于版本兼容与扩展，当前实现通过动态定义与路由机制提供了良好基础。

## 附录：协议与扩展
- 协议版本兼容性：
  - 当前实现基于内部协议定义，未显式声明 MCP 协议版本字段。
  - 扩展点集中在 McpArgs、McpToolResult 与 GetMcpTools 相关字段。
- 扩展机制：
  - 新增工具可通过动态定义注入，无需修改核心逻辑。
  - 结果解析器支持新增内容类型（如新的结构化字段）。
  - 运行时可扩展更多执行阶段与清理策略。

[本节为概念性说明，不直接分析具体文件]