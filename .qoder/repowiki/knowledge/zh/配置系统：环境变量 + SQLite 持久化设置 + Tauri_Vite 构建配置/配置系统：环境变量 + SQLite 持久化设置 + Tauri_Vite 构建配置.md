---
kind: configuration_system
name: 配置系统：环境变量 + SQLite 持久化设置 + Tauri/Vite 构建配置
category: configuration_system
scope:
    - '**'
source_files:
    - server/src/config.rs
    - server/src/store/settings.rs
    - server/src/store/legacy_config.rs
    - server/src/local_app/settings.rs
    - apps/desktop/src-tauri/tauri.conf.json
    - apps/desktop/src-tauri/tauri.macos.conf.json
    - apps/desktop/vite.config.ts
    - crates/semble-core/src/config.rs
---

## 1. 整体方案

本仓库采用「进程级环境变量 + SQLite 持久化用户设置 + Tauri/Vite 构建期配置」三层组合的轻量配置体系，没有引入 `dotenv`、`config-rs` 等外部配置框架。

- **进程级配置**（server）：通过 `std::env::var` 直接读取环境变量，由 `server/src/config.rs` 中的 `Config::from_env()` 与 `Config::desktop()` 两个构造入口组装。
- **用户持久化设置**（server）：所有可编辑的用户偏好（端口、代理、TAB 服务、桌面生命周期、提交提示词、外部 API Key 等）统一写入 SQLite 表 `service_settings`，键名常量集中在 `server/src/store/settings.rs`。
- **旧版迁移**：v0.0.49 的 YAML 模型定义通过 `server/src/store/legacy_config.rs` 的 `preview_v0049_model_config` / `import_v0049_model_config` 导入为新的模型记录。
- **桌面端/前端**：Tauri 应用配置在 `apps/desktop/src-tauri/tauri.conf.json`（及 macOS 覆盖文件 `tauri.macos.conf.json`），Vite 开发服务器配置在 `apps/desktop/vite.config.ts`，均使用 JSON 与 TS 模块而非运行时配置文件。
- **Semble crate**：`crates/semble-core/src/config.rs` 提供仅含默认值的 `SembleConfig`，缓存目录可通过 `SEMBLE_CACHE_LOCATION` 环境变量覆盖。

## 2. 关键文件

- `server/src/config.rs` — 进程级 `Config` 结构体、`ProviderConfig`、`ConsoleSource`，以及 `CURSOR_*` 环境变量的解析与校验。
- `server/src/store/settings.rs` — 用户设置的持久化 schema（`PortSettings`、`ProxySettings`、`TabSettings`、`DesktopSettings`、`CommitSettings`、`ExternalApiSettings`）与 `Store` 上的读写方法。
- `server/src/store/legacy_config.rs` — v0.0.49 `config.yaml` 到当前模型定义的导入逻辑。
- `server/src/local_app/settings.rs` — 读取/写入 Cursor 宿主应用的 `settings.json`（JSONC），用于同步 HTTP 代理设置。
- `apps/desktop/src-tauri/tauri.conf.json` — Tauri 应用元数据、bundle、updater pubkey 与 endpoints。
- `apps/desktop/src-tauri/tauri.macos.conf.json` — macOS 专属 bundle targets 覆盖。
- `apps/desktop/vite.config.ts` — Vite 开发服务器端口、HMR、base path 与插件。
- `crates/semble-core/src/config.rs` — `SembleConfig` 与 `INDEX_FORMAT_VERSION` 常量。

## 3. 架构与约定

### 3.1 进程级配置（`server/src/config.rs`）

`Config` 字段包括 `listen_addr`、`database_url`、`provider_request_timeout`、`provider_stream_idle_timeout`、`console`、`use_persisted_ports`、`app_version`。

环境变量清单（全部大写前缀 `CURSOR_`）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `CURSOR_LISTEN_ADDR` | `127.0.0.1:3000` | 监听地址，解析失败返回 `Error::Config` |
| `CURSOR_PROVIDER_TIMEOUT_SECONDS` | `60 * 60` 秒 | Provider 请求超时 |
| `CURSOR_CONSOLE_DIR` | 无 | 控制台输出目录（与 `CURSOR_CONSOLE_PROXY` 互斥） |
| `CURSOR_CONSOLE_PROXY` | 无 | 控制台代理 URL（与 `CURSOR_CONSOLE_DIR` 互斥） |
| `CURSOR_DATABASE_URL` | `sqlite://<home>/.cursor-byok-v3/cursor-byok.db` | 数据库连接串 |

`managed_data_dir()` 会在用户 home 下创建 `.cursor-byok-v3` 目录，并在 Unix 上强制权限 `0o700`；`default_database_url()` 基于该目录生成 `sqlite://...` 连接串。

`Config::from_env()` 同时校验 `CURSOR_CONSOLE_DIR` 与 `CURSOR_CONSOLE_PROXY` 不能同时设置，否则返回错误；`Config::desktop()` 则固定 `listen_addr = 127.0.0.1:0`、`use_persisted_ports = true`、`console = None`，不读取环境变量。

### 3.2 用户设置持久化（`server/src/store/settings.rs`）

所有设置项以 `setting_key` + `value_json` 行存储在 `service_settings` 表中，键名常量集中定义：

- `PORT_SETTINGS_KEY = "network_ports"`
- `PROXY_SETTINGS_KEY = "outbound_proxy"`
- `TAB_SETTINGS_KEY = "cursor_tab"`
- `INSTALLATION_ID_KEY = "installation_id"`
- `DESKTOP_SETTINGS_KEY = "desktop_lifecycle"`
- `COMMIT_SETTINGS_KEY = "commit_settings"`
- `EXTERNAL_API_SETTINGS_KEY = "external_api"`
- `CURSOR_TAKEOVER_ENABLED_KEY = "cursor_takeover_enabled"`

每个 setter 都先做输入校验（如 `set_proxy_settings` 要求 scheme 为 `http|https|socks5|socks5h`，`set_tab_settings` 要求 `http|https` 且无 query/fragment），再写库；读操作对缺失行返回 `Default`，对损坏行（如旧版 `system` -> `default` 枚举重命名后的 proxy row）静默降级并告警。

密码处理：内部存储用 `ProxySettingsSecret`（含明文 `password`），对外暴露 `ProxySettings`（仅 `has_password` 布尔），避免泄露。

### 3.3 旧版 YAML 配置迁移（`server/src/store/legacy_config.rs`）

v0.0.49 的 `config.yaml`（位于 `<home>/.cursor-local-assistant-v2/config.yaml`）被解析为 `LegacyConfig { model_adapters }`，再映射为 `ModelConfigInput` 列表，支持 `openai` / `anthropic` 两种类型，并通过 `OPENAI_CHAT_ENDPOINT` / `OPENAI_RESPONSES_ENDPOINT` 推断协议。`preview_v0049_model_config` 返回去重后的导入计划，`import_v0049_model_config` 实际写入模型。

### 3.4 宿主应用 settings.json 集成（`server/src/local_app/settings.rs`）

按平台定位 Cursor 宿主应用的 `settings.json`：
- macOS: `~/Library/Application Support/Cursor/User/settings.json`
- Windows: `%APPDATA%/Cursor/User/settings.json`
- Linux: `$XDG_CONFIG_HOME/Cursor/User/settings.json`

使用 `json5` 解析，只读写一组受管 key（`http.proxy`、`http.proxyKerberosServicePrincipal`、`http.proxySupport`、`cursor.general.disableHttp2`、`http.experimental.systemCertificatesV2`），并以 `http.noProxy` 作为清理信号；写入走临时文件 + `rename` 原子替换。

### 3.5 Tauri 与 Vite 配置

- `apps/desktop/src-tauri/tauri.conf.json`：声明 `productName`、`version`、`identifier`、`build.beforeDevCommand`、`devUrl`、`frontendDist`、`security.csp`、`bundle.targets`、`plugins.updater.pubkey` 与 `endpoints`。
- `apps/desktop/src-tauri/tauri.macos.conf.json`：仅覆盖 `bundle.targets = ["app"]`。
- `apps/desktop/vite.config.ts`：`base = "/__byok-api__/"`，开发服务器固定 `port: 1420`、`strictPort: true`，HMR 端口 1421，通过 `TAURI_DEV_HOST` 环境变量切换 host。

### 3.6 Semble crate 配置

`SembleConfig` 只有 `cache_dir`、`desired_chunk_bytes`（750）、`max_file_bytes`（1,000,000）三个字段；`Default` 实现优先取 `SEMBLE_CACHE_LOCATION`（必须绝对路径），回退到 `~/.cursor-byok-v3/cache/semble`。

## 4. 约定与约束

- 进程级配置一律通过 `CURSOR_*` 环境变量注入，不使用 `.env` 文件或命令行参数（除 `AUTOSTART_ARG` 这类启动标志外）。
- `CURSOR_CONSOLE_DIR` 与 `CURSOR_CONSOLE_PROXY` 互斥，同时设置会报错。
- 用户设置统一通过 `Store` 的 setter 写入 `service_settings` 表，禁止直接 SQL 拼接；所有 setter 都会 trim 字符串并对 URL/scheme 做白名单校验。
- 代理密码仅在内部 `ProxySettingsSecret` 中保留明文，对外 API 只暴露 `has_password`。
- 旧版 `proxy` 枚举值 `system` 已废弃，读取时若反序列化失败则降级为 `Default` 并记录 warning，保证设置页仍可覆盖。
- 宿主应用 `settings.json` 的受管 key 集合硬编码在 `local_app/settings.rs` 的 `KEYS` 数组中，新增需同步修改 `write_proxy_settings`、`clear_proxy_settings`、`settings_match`、`clear_stale_managed_settings`。
- Tauri 构建产物通过 `tauri.conf.json` 中的 `pubkey` 与 `endpoints` 指定更新源，macOS 单独通过 `tauri.macos.conf.json` 覆盖打包目标。
- Semble 索引格式版本由 `INDEX_FORMAT_VERSION` 常量显式管理，不兼容变更需递增该值。