---
kind: build_system
name: 多语言构建系统：Cargo Workspace + Vite/Tauri + Makefile + GitHub Actions
category: build_system
scope:
    - '**'
source_files:
    - Cargo.toml
    - Makefile
    - Dockerfile
    - .github/workflows/ci.yml
    - .github/workflows/release.yml
    - server/Cargo.toml
    - apps/desktop/package.json
    - apps/desktop/vite.config.ts
    - apps/desktop/vite.demo.config.ts
---

## 1. 整体方案

仓库采用 **Rust Cargo workspace** 作为核心编排点，聚合 `server`（Cursor BYOK 后端服务）、`apps/desktop/src-tauri`（Tauri 桌面端）、`crates/semble-core`（Semble 索引 crate）与 `support/benchmarks/semble`（基准测试）四个成员。Node.js 前端通过 `apps/desktop/package.json` 使用 **Vite + React + TypeScript** 构建，再由 **Tauri v2** 打包为跨平台桌面应用。顶层 `Makefile` 统一暴露 `check / dev-* / build-* / build-docker` 等目标，GitHub Actions (`ci.yml`, `release.yml`) 负责 CI 检查与跨平台发布。

## 2. 关键文件

- `Cargo.toml` — workspace 根，声明 members、resolver=2，并全局关闭 `profile.dev`/`profile.test` 的增量编译与第三方依赖 debug info，以压缩 `target/` 体积。
- `server/Cargo.toml` — `cursor-server` 二进制入口，`build-dependencies` 引入 `prost-build` + `protoc-bin-vendored`，在编译期从 `protocols/cursor/*.proto` 生成 Rust 代码。
- `apps/desktop/package.json` — 定义 `dev:web`（并发启动 cursor-server 与 vite）、`tauri:dev`、`tauri:build`、`check` 等脚本；依赖 `@tauri-apps/cli`、`vite`、`sass`、`monaco-editor` 等。
- `apps/desktop/vite.config.ts` / `vite.demo.config.ts` — Web 与 demo 两套 Vite 配置。
- `apps/desktop/src-tauri/Cargo.toml` + `tauri.conf.json` + `build.rs` — Tauri 桌面端 crate 与构建配置。
- `Makefile` — 顶层统一入口，含 Windows/macOS 分支处理 Tauri 签名密钥生成。
- `Dockerfile` — 三阶段构建：`node:22-bookworm-slim` 构建前端静态资源 → `rust:1-bookworm` 编译 `cursor-server` → `debian:bookworm-slim` 最小运行镜像，暴露 3000 端口并以 `__byok-api__/healthz` 做健康检查。
- `.github/workflows/ci.yml` — PR/push main 触发：repository checks、Rust (Linux)、Frontend、Desktop Rust (Windows/macOS) 四 job。
- `.github/workflows/release.yml` — 由 `v*` tag 或 workflow_dispatch 触发，校验 tag 与 commit/main 关系、读取 `apps/desktop/package.json` 版本、用 `tauri-action` 在 linux/windows/macos-aarch64/macos-x86_64 四平台构建并发布到 GitHub Release。

## 3. 架构与约定

### 3.1 构建流程分层

- **Rust 层**：`cargo build --release --package cursor-server --bin cursor-server`（Makefile `build-server`），CI 中额外执行 `cargo fmt --all -- --check` 与 `cargo clippy --workspace --all-targets -- -D warnings`。
- **前端层**：`npm --prefix apps/desktop run build`（Vite 输出到 `apps/desktop/dist/`），CI 中先 `npm ci` 再 `npm run check`（typecheck + typecheck:node + build）。
- **桌面层**：`tauri build`，Windows 下 Makefile 通过 `--bundles nsis` 生成 NSIS 安装包；CI release 矩阵中 Linux 无显式 args（默认 AppImage/DEB/RPM），macOS 指定 `--bundles app,dmg` 与对应 target。
- **容器层**：`docker build --tag cursor-byok:local .`（Makefile `build-docker`），Dockerfile 内复用 `npm ci` 缓存与 cargo registry/git/target 缓存 mount。

### 3.2 开发工作流

- `make dev-web` → `npm run dev:web`，内部用 `concurrently` 同时跑 `cargo run --bin cursor-server` 与 `vite`，并用 `wait-on` 等待 `http://127.0.0.1:3000/__byok-api__/healthz` 就绪。
- `make dev-server` → 直接 `cargo run --bin cursor-server`，环境变量 `CURSOR_CONSOLE_DIR=apps/desktop/dist` 指向本地构建的前端产物。
- `make dev-desktop` → `npm run tauri:dev`。

### 3.3 版本与发布策略

- 桌面应用版本号唯一来源是 `apps/desktop/package.json` 的 `version` 字段（当前 `1.1.0`），release workflow 通过 `node -p "require('./apps/desktop/package.json').version"` 读取。
- 发布 tag 必须形如 `v*`，且 tag 指向的 commit 必须位于 `origin/main` 之上（`git merge-base --is-ancestor` 校验）。
- 发布前调用 `.github/scripts/check-release.mjs --tag <TAG>` 校验 release 配置，并检查该 tag 是否已存在 published release。
- macOS DMG 为 ad-hoc 签名（非 Apple notarized），Windows portable update 使用 `tauri signer sign` 对 zip 签名并生成 `.sig`，最终由 `generate-portable-update.mjs` 生成 `portable-latest.json`。
- Tauri updater manifest 经 `normalize-tauri-update.mjs` 修正下载 URL 后上传为 `latest.json`。

### 3.4 安全与签名

- Tauri 签名私钥通过 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 注入；本地开发时 Makefile 在 Windows 上通过 PowerShell 调用 `tauri.cmd signer generate --ci`，在非 Windows 上通过 `install -d -m 700` + `chmod 600` 生成并保护密钥权限。
- Release workflow 要求 `TAURI_SIGNING_PRIVATE_KEY` 不为空，否则直接失败。

## 4. 约定与约束

- **格式与 lint 强制**：`make check` 与 CI 均执行 `cargo fmt --all -- --check` 与 `cargo clippy --workspace --all-targets -- -D warnings`，任何 warning 都会导致构建失败（Clippy `-D warnings`）。
- **依赖锁定**：CI 中所有 cargo 命令使用 `--locked`，确保 `Cargo.lock` 与源码一致。
- **前端审计**：CI 执行 `npm audit --audit-level=high`，高危漏洞会中断流水线。
- **缓存策略**：CI 使用 `Swatinem/rust-cache`（workspaces: `. -> target`）与 `actions/setup-node` 的 npm cache（依赖 `apps/desktop/package-lock.json`）；Dockerfile 使用 `--mount=type=cache` 挂载 cargo registry/git/target 与 npm cache。
- **系统依赖**：Linux 上需要 `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf` 才能构建 Tauri 桌面端（CI 与 Dockerfile 均有安装）。
- **多平台产物命名**：release workflow 在 finalize 阶段断言以下资产必须存在于 draft release 中：`cursor-byok-${VERSION}-macos-arm64.dmg`、`cursor-byok-${VERSION}-macos-x64.dmg`、`Cursor.BYOK_${VERSION}_x64-setup.exe`、`cursor-byok-${VERSION}-windows-amd64.zip`、`Cursor.BYOK_${VERSION}_amd64.AppImage`、`Cursor.BYOK_${VERSION}_amd64.deb`、`Cursor.BYOK-${VERSION}-1.x86_64.rpm`。
- **健康检查**：容器镜像暴露 `/__byok-api__/healthz`，Dockerfile 的 HEALTHCHECK 每 10s 轮询一次，失败重试 5 次。
- **Profile 优化**：根 `Cargo.toml` 将 `profile.dev`/`profile.test` 的 `debug` 设为 1、`incremental = false`，并对 `profile.dev.package."*"` 与 `profile.test.package."*"` 设置 `debug = 0`，以减小 `target/` 体积（注释明确说明这是为了保持本地构建紧凑）。
- **Protobuf 生成**：`server/Cargo.toml` 的 `[build-dependencies]` 包含 `prost-build` 与 `protoc-bin-vendored`，意味着每次编译 `cursor-server` 都会重新从 `protocols/cursor/*.proto` 生成 Rust 绑定。
