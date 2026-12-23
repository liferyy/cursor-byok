---
kind: error_handling
name: Cursor BYOK 错误处理体系：统一 Error 枚举、HTTP 状态映射与结构化日志
category: error_handling
scope:
    - '**'
source_files:
    - server/src/error.rs
    - server/src/lib.rs
    - server/src/api/byok/mod.rs
    - crates/semble-core/src/error.rs
    - server/tests/error_lifecycle.rs
---

## 1. 使用的系统/方法

仓库采用 **Rust `thiserror` + 自定义顶层 `Error` 枚举** 作为跨 crate 的错误表示，并通过 Axum 的 `IntoResponse` trait 将错误直接映射为 HTTP 响应；内部库（如 `crates/semble-core`）使用独立的 `Error` 枚举配合 `map_err` 链式转换。错误传播以 `Result<T, E>` 为主，未观察到 `panic!` / `catch_unwind` 作为业务错误恢复手段。日志通过 `tracing` 宏记录，所有返回给 UI 的错误在 `server/src/error.rs` 中统一落盘。

## 2. 关键文件与包

- `server/src/error.rs`：服务器级 `Error` 枚举、`Result<T, E = Error>` 别名、`IntoResponse` 实现（HTTP 状态码 → JSON `{code,message}` 映射）。
- `server/src/lib.rs`：`pub mod error;` 暴露顶层错误类型供外部 crate 使用。
- `server/src/api/byok/mod.rs`：OpenAI/Anthropic 兼容 API 的独立错误构造器 `api_error(status, message)`，返回 `{"error":{"message":...,"type":"invalid_request_error"|"server_error"}}`。
- `crates/semble-core/src/error.rs`：索引/持久化/模型加载/检索共享错误枚举，提供 `Error::io(path, source)` 辅助构造函数。
- `server/tests/error_lifecycle.rs`：覆盖取消、Provider 失败重试、Length 限制、未知 tool result 等错误生命周期的集成测试，断言最终流中的 `error.code` 与 `aiserver.v1.ErrorDetails` 结构。

## 3. 架构与约定

### 3.1 服务器级错误枚举 (`server/src/error.rs`)

`Error` 是一个 `#[derive(thiserror::Error)]` 枚举，按领域分桶：

- 配置/协议/Provider/Store/Run 语义错误：`Config(String)`, `Protocol(String)`, `Provider(String)`, `Store(String)`, `Cancelled`, `RunNotFound(String)`。
- 第三方库自动转换：`Database(#[from] sqlx::Error)`, `Migration(#[from] MigrateError)`, `Http(#[from] reqwest::Error)`, `Decode(#[from] prost::DecodeError)`, `Encode(#[from] prost::EncodeError)`, `Json(#[from] serde_json::Error)`, `Io(#[from] std::io::Error)`。
- 迁移超时专用变体：`MigrationTimeout { stage, timeout_seconds }`。

### 3.2 HTTP 状态码映射 (`IntoResponse`)

`impl IntoResponse for Error` 将变体映射为 `StatusCode` 与 gRPC-style `code` 字符串：

| 变体 | StatusCode | code |
|---|---|---|
| `Config` / `Protocol` / `Decode` / `Json` | `BAD_REQUEST` (400) | `invalid_argument` |
| `RunNotFound` | `NOT_FOUND` (404) | `not_found` |
| `Cancelled` | `CONFLICT` (409) | `aborted` |
| `Provider` / `Http` | `BAD_GATEWAY` (502) | `unavailable` |
| `Store` / `Database` / `Migration` / `MigrationTimeout` / `Encode` / `Io` | `INTERNAL_SERVER_ERROR` (500) | `internal` |

每个分支先执行 `tracing::warn!(%status, error = %self, "request failed")`，再返回 `(status, Json({"code", "message"}))`。注释明确说明“所有回给 UI 的错误统一落日志”。

### 3.3 byok 兼容 API 的独立错误路径

`server/src/api/byok/mod.rs` 不经过顶层 `Error::IntoResponse`，而是定义本地 `api_error(status, message)` 返回 OpenAI/Anthropic 风格结构：

```json
{"error":{"message": <string>, "type": "invalid_request_error" | "server_error"}}
```

其中 `type` 由 `status.is_client_error()` 决定。该模块还实现了基于 `constant_time_eq` 的 Bearer/x-api-key 校验，失败时返回 `UNAUTHORIZED` / `FORBIDDEN`。

### 3.4 Semble 核心库错误

`crates/semble-core/src/error.rs` 定义领域内错误（`SourceMissing`, `UnsafePath`, `UnsupportedUrl`, `Git`, `ModelAsset`, `Model`, `EmptyIndex`, `InvalidRequest`, `CorruptIndex`, `Io { path, source }`, `Json`, `Serialization`），并提供 `Error::io(path, source)` 工厂方法，调用方统一使用 `.map_err(|e| Error::io(path, e))?` 形式包装 `std::io::Error`。

### 3.5 错误传播与重试

- 上层 handler 通过 `match` 或 `?` 将底层 `Error` 转换为 HTTP 响应；例如 `byok/mod.rs` 中 `Err(Error::Protocol(message)) => api_error(BAD_REQUEST, ...)`，其余 `Err(error) => api_error(BAD_GATEWAY, ...)`。
- Provider 层失败通过 `ModelEvent::Err(Error::Provider(...))` 事件上报，运行时根据错误类型决定是否重试（见 `tests/error_lifecycle.rs` 中 `provider_failure_retries_from_the_current_checkpoint_without_hiding_partial_output` 与 `provider_failure_keeps_the_initial_checkpoint_then_returns_structured_error`）。

### 3.6 结构化错误详情（协议层）

`server/src/cursor/protocol/proto.rs` 中生成 `error_details` 子模块（对应 `aiserver_v1.proto` 的 `ErrorDetails`），测试断言 provider 错误被编码为 `aiserver.v1.ErrorDetails`，包含 `error: ProviderError`、`is_expected: true`、`details.title = "Provider Error"`、`is_retryable: Some(true)`、`should_show_immediate_error: Some(false)` 等字段。

## 4. 约定与约束

- **服务器端错误必须走 `server/src/error.rs` 的 `Error` 枚举**，并由其 `IntoResponse` 统一输出 `{code, message}` JSON，同时写入 `tracing::warn!` 日志（`server/src/error.rs` 第 60–61 行注释与实现即为此约束的落地处）。
- **byok 兼容 API 不使用顶层 `Error::IntoResponse`**，而是使用本地 `api_error` 返回 OpenAI/Anthropic 风格的 `{error:{message,type}}` 结构（`server/src/api/byok/mod.rs` 第 53–55 行）。
- **HTTP 状态码到 `code` 的映射是固定的**：`invalid_argument`(400)、`not_found`(404)、`aborted`(409)、`unavailable`(502)、`internal`(500)，新增 `Error` 变体时必须显式补充分支，否则编译期不会报错但会落入默认分支（`_ => "internal"`）。
- **Semble 库的 I/O 错误必须经 `Error::io(path, source)` 包装**，以便携带失败路径上下文（`crates/semble-core/src/error.rs` 第 39–46 行）。
- **Provider 失败以 `ModelEvent::Err` 事件形式向上传播**，由运行层决定重试策略，而非直接向上抛出（`server/tests/error_lifecycle.rs` 多处断言了重试后 partial output 的处理与最终 `error.code`）。
- **日志级别约定**：可预期/非致命问题用 `tracing::warn!`（如端口不可用、规则读取失败、广告缓存失败），真正失败用 `tracing::error!`（如 checkpoint 构建失败、conversation runtime 错误）；`app.rs` 与 `ads.rs` 中的用法体现了这一区分。
- **未观察到 panic/recover 用于业务错误恢复**，也未发现全局 panic 捕获中间件；错误主要通过 `Result` 与事件冒泡传递。
- **认证失败使用常量时间比较**（`constant_time_eq`），避免时序侧信道（`server/src/api/byok/mod.rs` 第 91–102 行）。

## 5. 适用性判定

本仓库存在明确的错误类型定义、HTTP 状态映射、结构化日志与协议级错误详情编码，属于已建立的错误处理体系，因此 `applicable: true`，置信度 `high`。