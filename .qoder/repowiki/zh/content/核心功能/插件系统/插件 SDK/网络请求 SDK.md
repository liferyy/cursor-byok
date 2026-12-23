# 网络请求 SDK

<cite>
**本文引用的文件**
- [plugin.ts](file://server/src/plugin/sdk/plugin.ts)
- [worker.ts](file://server/src/plugin/sdk/worker.ts)
- [protocol.rs](file://server/src/plugin/protocol.rs)
- [origin.rs](file://server/src/plugin/origin.rs)
- [network.rs](file://server/src/network.rs)
- [anthropic.ts](file://server/src/plugin/sdk/protocol/anthropic.ts)
- [openai_chat.ts](file://server/src/plugin/sdk/protocol/openai_chat.ts)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考量](#性能考量)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)
10. [附录](#附录)

## 简介
本文件面向插件开发者，系统化说明 PluginContext.network 接口的使用方法与安全限制，覆盖 HTTP 请求处理（请求头、参数编码、响应解析）、流式响应（SSE 事件流、数据分块与连接管理），以及安全策略（域名白名单、HTTPS 强制、CORS 处理）。同时提供 REST API 调用、WebSocket 连接和文件下载的完整示例思路，并给出超时、重试与错误恢复的实用技巧。

## 项目结构
围绕网络请求 SDK 的关键代码分布在以下位置：
- TypeScript 类型定义与宿主桥接：plugin.ts、worker.ts
- 宿主侧协议与消息：protocol.rs
- 安全校验与 Origin 归一化：origin.rs
- 底层 HTTP 客户端与代理配置：network.rs
- 典型 Provider 协议实现中的网络使用：anthropic.ts、openai_chat.ts

```mermaid
graph TB
subgraph "插件运行环境"
PT["plugin.ts<br/>类型定义"]
WT["worker.ts<br/>宿主桥接与流式读取"]
end
subgraph "宿主服务"
PR["protocol.rs<br/>跨进程消息协议"]
OR["origin.rs<br/>Origin 校验与归一化"]
NW["network.rs<br/>HTTP 客户端与代理"]
end
subgraph "Provider 协议实现"
AN["anthropic.ts<br/>SSE 流式调用"]
OC["openai_chat.ts<br/>SSE 流式调用"]
end
PT --> WT
WT --> PR
PR --> OR
PR --> NW
AN --> PT
OC --> PT
```

**图表来源**
- [plugin.ts:14-44](file://server/src/plugin/sdk/plugin.ts#L14-L44)
- [worker.ts:45-64](file://server/src/plugin/sdk/worker.ts#L45-L64)
- [protocol.rs:1-48](file://server/src/plugin/protocol.rs#L1-L48)
- [origin.rs:6-73](file://server/src/plugin/origin.rs#L6-L73)
- [network.rs:1-128](file://server/src/network.rs#L1-L128)
- [anthropic.ts:260-270](file://server/src/plugin/sdk/protocol/anthropic.ts#L260-L270)
- [openai_chat.ts:195-205](file://server/src/plugin/sdk/protocol/openai_chat.ts#L195-L205)

**章节来源**
- [plugin.ts:14-44](file://server/src/plugin/sdk/plugin.ts#L14-L44)
- [worker.ts:45-64](file://server/src/plugin/sdk/worker.ts#L45-L64)
- [protocol.rs:1-48](file://server/src/plugin/protocol.rs#L1-L48)
- [origin.rs:6-73](file://server/src/plugin/origin.rs#L6-L73)
- [network.rs:1-128](file://server/src/network.rs#L1-L128)

## 核心组件
- PluginContext.network
  - fetch(url, init?): Promise<NetworkResponse>
  - stream(url, init?): Promise<NetworkEventStream>
- NetworkRequestInit
  - method?: string
  - headers?: Record<string, string>
  - body?: string
- NetworkResponse
  - status: number
  - headers: Record<string, string>
  - body: string
- NetworkEventStream
  - status: number
  - headers: Record<string, string>
  - lines: AsyncIterable<string>

这些类型定义了插件侧发起网络请求的统一契约，包括同步请求与按行交付的流式响应。

**章节来源**
- [plugin.ts:14-44](file://server/src/plugin/sdk/plugin.ts#L14-L44)

## 架构总览
插件通过 worker.ts 将 network.fetch 与 network.stream 调用以 host_call 形式转发给宿主；宿主根据 protocol.rs 解析消息，执行 origin 校验后，使用 network.rs 提供的 reqwest 客户端完成实际网络访问。对于 SSE 场景，宿主返回状态码与响应头，并通过“打开-读取-关闭”的流式协议逐行推送事件。

```mermaid
sequenceDiagram
participant P as "插件代码"
participant W as "worker.ts"
participant H as "宿主(协议层)"
participant O as "origin.rs"
participant N as "network.rs"
P->>W : context.network.fetch(url, init)
W->>H : host_call("network.fetch", {url,...init})
H->>O : 校验 URL scheme/host/凭据
O-->>H : 允许的 origin
H->>N : 构建 reqwest 客户端并发送请求
N-->>H : 响应(status, headers, body)
H-->>W : result
W-->>P : NetworkResponse
P->>W : context.network.stream(url, init)
W->>H : host_call("network.stream.open", {url,...init})
H->>O : 校验 URL
H->>N : 建立连接并返回初始状态
N-->>H : status, headers
H-->>W : {streamId, status, headers}
loop 逐行读取
P->>W : 迭代 lines
W->>H : host_call("network.stream.read", {streamId})
H->>N : 读取下一批行
N-->>H : lines[], done?
H-->>W : {lines, done}
W-->>P : yield line
end
P->>W : 结束迭代
W->>H : host_call("network.stream.close", {streamId})
```

**图表来源**
- [worker.ts:22-64](file://server/src/plugin/sdk/worker.ts#L22-L64)
- [protocol.rs:25-48](file://server/src/plugin/protocol.rs#L25-L48)
- [origin.rs:55-73](file://server/src/plugin/origin.rs#L55-L73)
- [network.rs:97-128](file://server/src/network.rs#L97-L128)

## 详细组件分析

### PluginContext.network 接口与安全限制
- 接口能力
  - fetch：一次性获取完整响应体（字符串）。
  - stream：打开长连接并按行返回事件，适合 SSE。
- 安全限制
  - 默认仅允许 plugin.json 声明的 HTTPS 主机。
  - 当 permissions.resourceOrigin 为 true 时，本次调用还可访问绑定资源的 origin（可为 HTTP）。
  - 宿主在取消调用时会通过 signal 中止当前请求。

```mermaid
flowchart TD
A["调用 context.network.*"] --> B{"URL 是否合法?"}
B -- "否" --> E["拒绝: 非 http/https 或含凭据"]
B -- "是" --> C{"是否在允许的主机白名单?"}
C -- "否" --> F["拒绝: 不在 plugin.json 白名单"]
C -- "是" --> D["放行: 由宿主发起真实请求"]
```

**图表来源**
- [plugin.ts:33-44](file://server/src/plugin/sdk/plugin.ts#L33-L44)
- [origin.rs:55-73](file://server/src/plugin/origin.rs#L55-L73)

**章节来源**
- [plugin.ts:33-44](file://server/src/plugin/sdk/plugin.ts#L33-L44)
- [origin.rs:55-73](file://server/src/plugin/origin.rs#L55-L73)

### HTTP 请求处理：请求头、参数编码与响应解析
- 请求头设置
  - 通过 init.headers 传入键值对，宿主原样透传至上游。
- 参数编码
  - init.body 为字符串，插件负责序列化（如 JSON.stringify）后再传入。
- 响应解析
  - fetch 返回 NetworkResponse，包含 status、headers、body（字符串）。
  - 插件需自行解析 body（如 JSON.parse）。

```mermaid
classDiagram
class NetworkRequestInit {
+string method
+Record~string,string~ headers
+string body
}
class NetworkResponse {
+number status
+Record~string,string~ headers
+string body
}
class NetworkEventStream {
+number status
+Record~string,string~ headers
+AsyncIterable~string~ lines
}
```

**图表来源**
- [plugin.ts:14-31](file://server/src/plugin/sdk/plugin.ts#L14-L31)

**章节来源**
- [plugin.ts:14-31](file://server/src/plugin/sdk/plugin.ts#L14-L31)

### 流式响应处理：SSE 事件流、数据分块与连接管理
- 打开阶段
  - 调用 stream 后，宿主返回 streamId、status、headers。
- 读取阶段
  - 通过 lines 异步迭代器逐行消费；内部以“read”轮询方式拉取批次行。
- 关闭阶段
  - 迭代结束后自动调用 close，释放服务端资源。

```mermaid
sequenceDiagram
participant P as "插件代码"
participant W as "worker.ts"
participant H as "宿主"
participant S as "上游服务"
P->>W : stream(url, init)
W->>H : open(streamId)
H->>S : 建立连接
S-->>H : 首包(status, headers)
H-->>W : {streamId, status, headers}
loop 逐行
P->>W : for await(line of lines)
W->>H : read(streamId)
H->>S : 拉取下一批行
S-->>H : lines[]
H-->>W : {lines, done?}
W-->>P : yield line
end
P->>W : 结束
W->>H : close(streamId)
```

**图表来源**
- [worker.ts:30-64](file://server/src/plugin/sdk/worker.ts#L30-L64)

**章节来源**
- [worker.ts:30-64](file://server/src/plugin/sdk/worker.ts#L30-L64)

### 安全策略：域名白名单、HTTPS 强制与 CORS 处理
- 域名白名单
  - 默认仅允许 plugin.json 中声明的主机。
  - 当 permissions.resourceOrigin 为 true 时，可额外访问绑定资源的 origin（可能为 HTTP）。
- HTTPS 强制
  - 普通网络请求要求 scheme 为 http 或 https，且不允许在 URL 中包含用户名/密码等凭据。
- CORS 处理
  - 该 SDK 聚焦于插件到上游的网络通道，不直接处理浏览器端 CORS；若涉及前端代理，请在上游或网关层配置相应策略。

```mermaid
flowchart TD
A["URL 输入"] --> B{"scheme 是否为 http/https?"}
B -- "否" --> X["拒绝"]
B -- "是" --> C{"URL 是否含凭据?"}
C -- "是" --> Y["拒绝"]
C -- "否" --> D{"是否在允许主机白名单?"}
D -- "否" --> Z["拒绝"]
D -- "是" --> OK["放行"]
```

**图表来源**
- [origin.rs:55-73](file://server/src/plugin/origin.rs#L55-L73)
- [plugin.ts:33-44](file://server/src/plugin/sdk/plugin.ts#L33-L44)

**章节来源**
- [origin.rs:55-73](file://server/src/plugin/origin.rs#L55-L73)
- [plugin.ts:33-44](file://server/src/plugin/sdk/plugin.ts#L33-L44)

### 完整示例思路
- REST API 调用
  - 使用 fetch 构造 method、headers、body，再解析返回的 body。
  - 参考路径：[anthropic.ts:260-270](file://server/src/plugin/sdk/protocol/anthropic.ts#L260-L270)、[openai_chat.ts:195-205](file://server/src/plugin/sdk/protocol/openai_chat.ts#L195-L205)
- WebSocket 连接
  - 该 SDK 未暴露 WebSocket 接口；如需 WS，建议通过宿主扩展或外部网关中转。
- 文件下载
  - 大文件建议使用 stream 接口按行/分块处理，避免一次性加载到内存。

**章节来源**
- [anthropic.ts:260-270](file://server/src/plugin/sdk/protocol/anthropic.ts#L260-L270)
- [openai_chat.ts:195-205](file://server/src/plugin/sdk/protocol/openai_chat.ts#L195-L205)

### 超时处理、重试机制与错误恢复
- 超时
  - 宿主侧可通过 provider_client 配置超时时间；插件侧应结合 signal 做取消控制。
- 重试
  - 建议在插件层实现指数退避重试，并在每次重试前检查 signal 是否已中止。
- 错误恢复
  - 捕获异常并记录上下文（URL、method、headers 摘要），必要时降级或提示用户。

**章节来源**
- [network.rs:65-90](file://server/src/network.rs#L65-L90)
- [worker.ts:84-94](file://server/src/plugin/sdk/worker.ts#L84-L94)

## 依赖关系分析
- worker.ts 将 network.fetch 与 network.stream 映射为宿主方法调用。
- protocol.rs 定义了跨进程的消息类型（HostMessage/WorkerMessage），确保事件与结果有序传递。
- origin.rs 负责 URL 与 Origin 的规范化与校验，阻止不安全输入。
- network.rs 提供 reqwest 客户端构建与代理配置，支持本地回环地址绕过代理。

```mermaid
graph LR
WT["worker.ts"] --> PR["protocol.rs"]
PR --> OR["origin.rs"]
PR --> NW["network.rs"]
PT["plugin.ts"] --> WT
```

**图表来源**
- [worker.ts:22-64](file://server/src/plugin/sdk/worker.ts#L22-L64)
- [protocol.rs:1-48](file://server/src/plugin/protocol.rs#L1-L48)
- [origin.rs:6-73](file://server/src/plugin/origin.rs#L6-L73)
- [network.rs:97-128](file://server/src/network.rs#L97-L128)

**章节来源**
- [worker.ts:22-64](file://server/src/plugin/sdk/worker.ts#L22-L64)
- [protocol.rs:1-48](file://server/src/plugin/protocol.rs#L1-L48)
- [origin.rs:6-73](file://server/src/plugin/origin.rs#L6-L73)
- [network.rs:97-128](file://server/src/network.rs#L97-L128)

## 性能考量
- 复用客户端
  - 宿主侧缓存 reqwest 客户端，减少握手开销。
- 流式传输
  - 优先使用 stream 接口处理长响应，降低内存占用。
- 代理与 TLS
  - 使用原生 TLS 提升兼容性；本地回环地址自动绕过代理，减少不必要的跳板。

**章节来源**
- [network.rs:21-90](file://server/src/network.rs#L21-L90)
- [network.rs:97-128](file://server/src/network.rs#L97-L128)

## 故障排查指南
- 常见错误
  - URL 非法或非 http/https：检查 scheme 与凭据。
  - 不在白名单：确认 plugin.json 声明或 permissions.resourceOrigin。
  - 流式未关闭：确保在 finally 中调用 close。
- 定位步骤
  - 查看 worker.ts 的 hostCall 与 streamLines 流程。
  - 核对 protocol.rs 的消息类型与字段。
  - 检查 origin.rs 的校验规则。

**章节来源**
- [worker.ts:30-64](file://server/src/plugin/sdk/worker.ts#L30-L64)
- [protocol.rs:25-48](file://server/src/plugin/protocol.rs#L25-L48)
- [origin.rs:55-73](file://server/src/plugin/origin.rs#L55-L73)

## 结论
PluginContext.network 提供了统一、安全的网络访问能力。通过严格的 Origin 校验与主机白名单，结合流式接口与宿主侧客户端缓存，可在保证安全的前提下高效处理 REST 与 SSE 场景。插件开发者应遵循类型契约，合理设置请求头与参数编码，并在流式场景中做好连接管理与错误恢复。

## 附录
- 关键类型与接口路径
  - [plugin.ts:14-44](file://server/src/plugin/sdk/plugin.ts#L14-L44)
- 宿主协议与消息
  - [protocol.rs:1-48](file://server/src/plugin/protocol.rs#L1-L48)
- 安全校验
  - [origin.rs:6-73](file://server/src/plugin/origin.rs#L6-L73)
- 客户端与代理
  - [network.rs:97-128](file://server/src/network.rs#L97-L128)
- Provider 协议中的网络使用
  - [anthropic.ts:260-270](file://server/src/plugin/sdk/protocol/anthropic.ts#L260-L270)
  - [openai_chat.ts:195-205](file://server/src/plugin/sdk/protocol/openai_chat.ts#L195-L205)