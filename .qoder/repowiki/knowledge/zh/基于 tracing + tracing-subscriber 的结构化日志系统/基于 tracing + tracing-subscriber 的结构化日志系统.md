---
kind: logging_system
name: 基于 tracing + tracing-subscriber 的结构化日志系统
category: logging_system
scope:
    - '**'
source_files:
    - server/src/bin/cursor-server.rs
    - apps/desktop/src-tauri/src/startup.rs
    - apps/desktop/src-tauri/Cargo.toml
    - server/Cargo.toml
    - apps/desktop/src-tauri/src/desktop.rs
---

## 1. 使用的框架与工具

仓库采用 Rust 生态的 `tracing` 作为结构化日志/追踪框架，配合 `tracing-subscriber` 完成订阅者装配、`EnvFilter` 级别过滤以及 `fmt::layer` 格式化输出。桌面端额外使用 `tracing-appender` 将日志写入本地文件。

- 依赖声明位置：
  - `server/Cargo.toml`：`tracing = "0.1"`、`tracing-subscriber = { version = "0.3", features = ["env-filter"] }`
  - `apps/desktop/src-tauri/Cargo.toml`：`tracing = "0.1"`、`tracing-appender = "0.2"`、`tracing-subscriber = { version = "0.3", features = ["env-filter"] }`

未使用 `log` crate（仅 `crates/semble-core` 中 `pub use catalog::{...}` 这类 `catalog` 模块被误匹配），也未使用 `slog`、`log4rs`、`winston`、`pino` 等其它日志方案。

## 2. 关键文件

- `server/src/bin/cursor-server.rs`：服务端二进制入口，初始化全局 `tracing` 订阅者。
- `apps/desktop/src-tauri/src/startup.rs`：桌面端启动诊断模块，负责创建日志目录、滚动文件追加器、双 sink（stdout + 文件）及失败时的用户提示。
- `apps/desktop/src-tauri/src/desktop.rs`：通过 `tracing::info!` / `warn!` / `error!` 记录桌面服务生命周期事件。
- `server/src/app.rs`、`server/src/api/cursor/proxy.rs`、`server/src/control/mod.rs`：业务层大量使用 `tracing::info!` / `warn!` / `error!` 宏。

## 3. 架构与约定

### 3.1 订阅者初始化

**服务端** (`cursor-server`) 在 `main()` 中直接构建订阅者：

```rust
tracing_subscriber::registry()
    .with(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "cursor_server=info".into()))
    .with(tracing_subscriber::fmt::layer())
    .init();
```

默认级别为 `cursor_server=info`；可通过环境变量 `RUST_LOG` 覆盖（由 `EnvFilter::try_from_default_env` 解析）。

**桌面端** (`cursor-byok-desktop`) 在 `StartupDiagnostics::initialize()` 中初始化：

- 日志目录：`managed_data_dir()?.join("logs")`，常量 `LOG_DIRECTORY_NAME = "logs"`。
- 文件追加器：`RollingFileAppender`，`Rotation::DAILY` 按日滚动，文件名前缀 `cursor-byok`、后缀 `log`，保留 `RETAINED_LOG_FILES = 15` 个文件。
- 非阻塞写入：`tracing_appender::non_blocking(file_appender)` 返回 `(file_writer, WorkerGuard)`，`WorkerGuard` 保存在结构体字段 `_writer_guard` 中以保证进程退出时 flush。
- 双 sink：一个 `fmt::layer()` 输出到 stdout（控制台），另一个 `fmt::layer().with_ansi(false).with_writer(file_writer)` 输出到文件。
- 默认级别：`"cursor_byok_desktop=info,cursor_server=info"`。

### 3.2 结构化字段

日志调用统一使用命名参数形式传递结构化字段，例如：

- `tracing::info!(%address, "cursor server listening")` — `%` 语法绑定字段名与值
- `tracing::warn!(%error, "failed to disable Cursor harness after server stop")`
- `tracing::error!(%requested, %error, "configured service port unavailable; selecting a random port")`
- `tracing::error!(error = %details, log_directory = %self.log_directory.display(), "desktop failed to start")`

### 3.3 日志级别策略

- 默认级别为 `info`，通过 `RUST_LOG` 环境变量可调整（`EnvFilter::try_from_default_env`）。
- 错误路径使用 `error!`，警告性降级使用 `warn!`，正常流程使用 `info!`，调试信息使用 `debug!` / `trace!`（如 `startup.rs` 中的 `report_logging_failure` 会 fallback 到 `eprintln!`）。

### 3.4 日志路由

| 组件 | 输出目标 | 说明 |
| --- | --- | --- |
| cursor-server (服务端) | stdout (fmt layer) | 无文件落盘，依赖容器/进程管理器收集 stdout |
| cursor-byok-desktop (桌面端) | stdout + 本地 `logs/cursor-byok*.log` | 双 sink，文件按日滚动并保留 15 份 |

## 4. 约定与约束

- **所有日志均通过 `tracing` 宏发出**，不使用 `println!` / `eprintln!` 作为常规日志（仅在日志系统初始化失败时回退到 `eprintln!`，见 `startup.rs:report_logging_failure`）。
- **日志级别通过 `RUST_LOG` 环境变量控制**，默认值为 `cursor_server=info`（服务端）或 `cursor_byok_desktop=info,cursor_server=info`（桌面端）。
- **结构化字段使用命名参数**（`field_name = value` 或 `%name`），不拼接字符串构造消息主体。
- **桌面端日志文件命名与轮转规则**：目录 `logs`，文件名 `cursor-byok.log`，按天滚动，最多保留 15 个文件（常量定义于 `startup.rs`）。
- **日志目录路径来自配置**：`cursor_server::config::managed_data_dir()`，确保日志位于受管数据目录下。
- **`WorkerGuard` 必须保持存活**：桌面端将其保存在 `StartupDiagnostics` 字段中，避免进程退出前日志丢失。
- **日志初始化失败需上报**：`StartupDiagnostics::report_logging_failure` 会将错误链打印到 stderr 并通过 `MessageDialog` 弹窗提示用户，同时附带日志目录指引。

## 5. 未覆盖范围

- `crates/semble-core` 未引入 `tracing` 依赖，该 crate 内部不产生结构化日志。
- 前端 TypeScript 代码（`apps/desktop/src`）未使用浏览器侧日志框架（未发现 `console.log` 之外的日志库）。