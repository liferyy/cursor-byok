---
kind: dependency_management
name: 多语言依赖管理：Cargo workspace + npm + Go modules
category: dependency_management
scope:
    - '**'
source_files:
    - Cargo.toml
    - Cargo.lock
    - apps/desktop/package.json
    - apps/desktop/package-lock.json
    - server/Cargo.toml
    - crates/semble-core/Cargo.toml
    - .github/dependabot.yml
    - Makefile
    - support/cursor-capture/go.mod
    - support/cursor-protocol-extractor/go.mod
    - Dockerfile
---

## 1. 使用的系统/工具

仓库是一个多语言 monorepo，依赖管理按语言分治：

- **Rust**：使用 Cargo workspace（根 `Cargo.toml`）聚合 `server`、`apps/desktop/src-tauri`、`crates/semble-core`、`support/benchmarks/semble` 四个 crate；通过 `Cargo.lock` 锁定版本。
- **Node.js / TypeScript**：桌面端位于 `apps/desktop`，使用 `package.json` + `package-lock.json`，构建工具为 Vite + Tauri CLI。
- **Go**：`support/cursor-capture` 与 `support/cursor-protocol-extractor` 各自维护独立的 `go.mod` + `go.sum`。
- **更新自动化**：GitHub Dependabot（`.github/dependabot.yml`）统一监控 GitHub Actions、npm、cargo 三类生态。

## 2. 关键文件

| 文件 | 作用 |
|---|---|
| `Cargo.toml` | Workspace 定义、resolver=2、dev/test profile 关闭增量编译并降低 debug 级别以缩小 `target/` |
| `Cargo.lock` | Rust 依赖锁定文件 |
| `apps/desktop/package.json` | 桌面端依赖声明（dependencies/devDependencies），含 `overrides.domdupurify` |
| `apps/desktop/package-lock.json` | npm 锁文件 |
| `server/Cargo.toml` | cursor-server crate 的依赖与 build-dependencies（prost-build、protoc-bin-vendored） |
| `crates/semble-core/Cargo.toml` | semble-core crate 的 tree-sitter 系列等依赖 |
| `.github/dependabot.yml` | Dependabot 配置，按 ecosystem 分组 PR |
| `Makefile` | 统一编排 `cargo test --workspace`、`npm --prefix apps/desktop run check` 等命令 |
| `support/cursor-capture/go.mod` | Go 模块，`replace` 指向本地 `../cursor-protocol-extractor` |
| `support/cursor-protocol-extractor/go.mod` | Go 模块，被上述 replace 引用 |
| `Dockerfile` | `--mount=type=cache,target=/usr/local/cargo/registry` 缓存 cargo registry |

## 3. 架构与约定

### 3.1 Rust 依赖

- 所有 Rust 依赖集中在各 crate 的 `Cargo.toml` 中，workspace 根不声明依赖，仅声明 members 与 profile。
- 内部 crate 之间通过 `path = "../crates/semble-core"` 方式引用（`server/Cargo.toml` 中的 `semble-core`），未发布到 crates.io（`publish = false`）。
- 条件依赖：`server/Cargo.toml` 使用 `[target.'cfg(windows)'.dependencies]` 引入 `windows-sys`。
- 构建期依赖（`build-dependencies`）用于代码生成：`prost-build` + `protoc-bin-vendored`，配合 `protocols/cursor/*.proto` 生成 Rust 绑定。
- 特性裁剪：如 `reqwest` 显式 `default-features = false` 再按需开启 `blocking, brotli, deflate, gzip, json, native-tls, socks, stream, system-proxy, zstd`；`image` 仅启用 gif/jpeg/png/webp。
- 调试体积优化：根 `Cargo.toml` 设置 `[profile.dev] debug = 1` 且 `[profile.dev.package."*"] debug = 0`，同时 `incremental = false`，注释说明是为了保持本地构建紧凑。

### 3.2 Node.js 依赖

- 依赖声明在 `apps/desktop/package.json`，运行时依赖与开发依赖分离。
- 使用 `overrides` 强制覆盖 `dompurify` 到 `3.4.17`（安全修复场景）。
- 无 `.npmrc`，无私有 registry 配置；`package-lock.json` 中 `resolved` 字段指向 `https://registry.npmjs.org/...`，即默认 npm 官方源。
- 构建脚本通过 `npm --prefix apps/desktop` 调用，由顶层 `Makefile` 统一触发。

### 3.3 Go 依赖

- `support/cursor-capture` 与 `support/cursor-protocol-extractor` 各自独立 module，分别有 `go.mod` + `go.sum`。
- 两者通过 `go.mod` 的 `replace` 指令建立本地替换关系：`cursor-capture` 的 `replace github.com/leookun/cursor-byok/cursor-proto => ../cursor-protocol-extractor`，实现协议提取器作为本地包被调试器引用。

### 3.4 更新策略（Dependabot）

`.github/dependabot.yml` 定义了三个 ecosystem 的更新规则：

- **github-actions**：每周一下午 9:00 (Asia/Shanghai)，commit prefix `chore(deps)`，`open-pull-requests-limit: 3`。
- **npm**（目录 `/apps/desktop`）：
  - 分组 `react`（react/react-dom/@types/react/@types/react-dom）、`babel`（@babel/*/@types/babel__*）、`tauri`（@tauri-apps/*）。
  - 通用 `patches` 组仅接受 patch 级更新，并通过 `exclude-patterns` 排除 react、babel、tauri 家族，避免重复。
  - `open-pull-requests-limit: 5`。
- **cargo**（目录 `/`）：
  - 分组 `protobuf`（prost/prost-*/protoc-bin-vendored*）、`tauri`（tauri/tauri-*）。
  - 通用 `patches` 组仅 patch 级更新，并通过 `exclude-patterns` 排除 prost、tauri、sqlx、similar、json5、auto-launch。

## 4. 约束与规则

- **Workspace 解析**：根 `Cargo.toml` 显式设置 `resolver = "2"`，所有成员 crate 共享同一份 `Cargo.lock`。
- **Dev/Test 体积约束**：根 `Cargo.toml` 中 `[profile.dev]` 与 `[profile.test]` 均设置 `debug = 1` 且 `incremental = false`，并对 `package."*"` 子段设置 `debug = 0`，注释明确说明目的是“Keep local Rust builds compact”。
- **CI 校验链**：`Makefile` 的 `check` 目标依次执行 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace --all-targets`、`npm --prefix apps/desktop run check`，将依赖相关构建/类型检查纳入统一门禁。
- **Docker 缓存**：`Dockerfile` 使用 `RUN --mount=type=cache,target=/usr/local/cargo/registry` 缓存 cargo registry，加速镜像构建。
- **Go 本地替换**：`support/cursor-capture/go.mod` 使用 `replace` 将远端路径映射到同级 `../cursor-protocol-extractor`，使两个 Go 子项目可在仓库内协同开发。
- **Dependabot 分组与限流**：对 protobuf、tauri、react、babel 等强耦合家族单独分组，确保相关 crate 在同一 PR 中升级；对 `patches` 组限制仅 patch 级更新，减少破坏性变更风险。