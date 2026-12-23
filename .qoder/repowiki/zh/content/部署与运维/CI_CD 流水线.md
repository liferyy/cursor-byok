# CI/CD 流水线

<cite>
**本文引用的文件**   
- [.github/workflows/ci.yml](file://.github/workflows/ci.yml)
- [.github/workflows/release.yml](file://.github/workflows/release.yml)
- [Makefile](file://Makefile)
- [Dockerfile](file://Dockerfile)
- [.github/scripts/check-release.mjs](file://.github/scripts/check-release.mjs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能与缓存优化](#性能与缓存优化)
8. [故障排查指南](#故障排查指南)
9. [结论](#结论)

## 简介
本文件为 cursor-byok 项目的 CI/CD 流水线文档，覆盖自动化构建、测试、发布、质量检查、部署与回滚策略。重点说明：
- 代码编译、依赖解析与二进制打包流程
- 单元测试、集成测试与端到端验证策略
- 版本标签、变更日志生成与发布包分发
- 静态分析、代码格式化与安全扫描
- 容器化部署与环境切换
- 灰度发布与回滚机制建议

## 项目结构
仓库采用多语言、多模块工程组织方式：
- Rust 后端服务与桌面 Tauri 应用
- Node.js 前端资源（Vite 构建）
- GitHub Actions 工作流定义 CI 与 Release 流程
- Makefile 提供本地开发、构建与检查命令
- Dockerfile 提供服务端镜像构建与运行入口

```mermaid
graph TB
A["GitHub Actions<br/>CI 工作流"] --> B["Rust 检查与测试"]
A --> C["前端检查与构建"]
A --> D["桌面端平台 Clippy"]
E["Release 工作流"] --> F["准备发布<br/>校验标签与版本"]
E --> G["跨平台构建与签名"]
E --> H["生成更新清单与发布说明"]
I["Makefile"] --> J["本地 check/dev/build"]
K["Dockerfile"] --> L["服务端镜像构建"]
```

**图表来源** 
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)
- [Makefile:1-46](file://Makefile#L1-L46)
- [Dockerfile:1-53](file://Dockerfile#L1-L53)

**章节来源**
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)
- [Makefile:1-46](file://Makefile#L1-L46)
- [Dockerfile:1-53](file://Dockerfile#L1-L53)

## 核心组件
- CI 工作流：负责拉取代码、安装依赖、执行格式检查、Clippy 静态分析、Rust 测试、前端类型检查与生产构建、安全审计、桌面端平台检查。
- Release 工作流：负责版本标签校验、作者权限校验、签名密钥校验、重复发布检测、跨平台构建与签名、更新清单生成、发布说明组装、资产上传与最终发布。
- Makefile：封装本地开发、检查、构建与 Docker 构建命令，便于开发者快速复现 CI 环境。
- Dockerfile：分阶段构建前端资源与 Rust 服务端，输出可运行的轻量镜像，暴露健康检查接口。
- 发布校验脚本：确保版本号一致性、更新端点配置、许可证与协议文件完整性。

**章节来源**
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)
- [Makefile:1-46](file://Makefile#L1-L46)
- [Dockerfile:1-53](file://Dockerfile#L1-L53)
- [.github/scripts/check-release.mjs:1-56](file://.github/scripts/check-release.mjs#L1-L56)

## 架构总览
下图展示从 PR/Push 到发布的端到端流水线，包括质量门禁、构建产物与发布资产。

```mermaid
sequenceDiagram
participant Dev as "开发者"
participant GH as "GitHub"
participant CI as "CI 工作流"
participant REL as "Release 工作流"
participant ART as "制品库/GitHub Releases"
Dev->>GH : 提交代码或创建标签
GH->>CI : 触发 pull_request/push/main
CI->>CI : 安装依赖/格式检查/Clippy/测试
CI-->>GH : 检查结果通过/失败
Dev->>GH : 推送 v* 标签或手动触发 release
GH->>REL : 触发 release 工作流
REL->>REL : 校验作者/签名密钥/版本一致性
REL->>REL : 跨平台构建与签名
REL->>ART : 上传安装包/更新清单/许可证
REL->>ART : 生成发布说明并正式发布
```

**图表来源** 
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)

## 详细组件分析

### CI 流水线
- 触发条件：PR、push 到 main，以及 workflow_call 复用。
- 并发控制：按分支与工作流名分组，取消进行中的任务。
- 作业划分：
  - 仓库检查：Node 环境初始化、发布配置校验、脚本测试。
  - Rust 检查与测试：Linux 系统依赖安装、rustfmt/clippy/test。
  - 前端检查与构建：npm ci、安全审计、类型检查与生产构建。
  - 桌面端平台检查：Windows/macOS 上执行 Clippy。

```mermaid
flowchart TD
Start(["PR/Push/Workflow Call"]) --> Checkout["检出代码"]
Checkout --> SetupNode["安装 Node 22"]
SetupNode --> CheckRelease["校验发布配置"]
CheckRelease --> TestScripts["运行脚本测试"]
Checkout --> InstallSys["安装 Linux 系统依赖"]
InstallSys --> RustFmt["cargo fmt --check"]
RustFmt --> Clippy["cargo clippy --locked"]
Clippy --> Tests["cargo test --locked"]
Checkout --> NpmCi["npm ci"]
NpmCi --> Audit["npm audit --audit-level=high"]
Audit --> Build["npm run check"]
Checkout --> DesktopClippy["桌面端 Clippy"]
Tests --> End(["结果上报"])
Build --> End
DesktopClippy --> End
```

**图表来源** 
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)

**章节来源**
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)

### Release 流水线
- 触发条件：推送 v* 标签或手动触发 workflow_dispatch。
- 准备阶段：
  - 校验发布作者与签名密钥。
  - 读取并校验应用版本、标签与 commit 对应关系。
  - 检测是否已发布过该版本。
- 检查阶段：复用 CI 工作流对指定 commit 进行检查。
- 发布阶段：
  - 跨平台构建与签名（Linux、Windows、macOS）。
  - 上传 DMG、EXE、AppImage、DEB、RPM 等安装包。
  - 生成 Windows 便携更新包与签名。
  - 标准化 Tauri 更新清单并上传。
  - 生成发布说明与下载指南，并发布草稿为正式版本。

```mermaid
flowchart TD
Trigger(["推送标签/手动触发"]) --> Prepare["准备发布<br/>校验作者/密钥/版本"]
Prepare --> Checks["复用 CI 检查"]
Checks --> Publish["跨平台构建与签名"]
Publish --> Upload["上传安装包与更新清单"]
Upload --> Finalize["生成发布说明/正式发布"]
Finalize --> Done(["完成"])
```

**图表来源** 
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)

**章节来源**
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)

### 本地开发与构建（Makefile）
- check：执行发布脚本校验、脚本测试、Rust 格式化检查、Clippy、Rust 测试、前端检查。
- dev-web/server/desktop：分别启动 Web 开发服务器、Rust 服务端、Tauri 桌面应用。
- build-web/server/desktop：分别构建前端、Rust 服务端、桌面安装包。
- build-docker：构建本地 Docker 镜像。

```mermaid
flowchart TD
MStart(["make check"]) --> ScriptCheck["校验发布配置"]
ScriptCheck --> ScriptTest["脚本测试"]
ScriptTest --> CargoFmt["cargo fmt --check"]
CargoFmt --> CargoClippy["cargo clippy --workspace"]
CargoClippy --> CargoTest["cargo test --workspace"]
CargoTest --> NpmCheck["npm run check"]
NpmCheck --> MEnd(["完成"])
```

**图表来源** 
- [Makefile:1-46](file://Makefile#L1-L46)

**章节来源**
- [Makefile:1-46](file://Makefile#L1-L46)

### 容器化部署（Dockerfile）
- 分阶段构建：
  - web：基于 node:22 构建前端资源。
  - server：基于 rust:1 构建 Rust 服务端二进制。
  - runtime：基于 debian:bookworm-slim，复制二进制与前端资源，设置环境变量与健康检查。
- 暴露端口与数据卷：默认监听 3000，持久化 /data。
- 健康检查：通过 HTTP 健康接口探测服务可用性。

```mermaid
flowchart TD
DStart(["docker build"]) --> WebStage["构建前端资源"]
WebStage --> ServerStage["构建 Rust 服务端"]
ServerStage --> RuntimeStage["组装运行时镜像"]
RuntimeStage --> Health["配置健康检查"]
Health --> DEnd(["镜像可用"])
```

**图表来源** 
- [Dockerfile:1-53](file://Dockerfile#L1-L53)

**章节来源**
- [Dockerfile:1-53](file://Dockerfile#L1-L53)

### 发布配置校验（check-release.mjs）
- 校验桌面应用版本为稳定 SemVer。
- 校验发布说明文件存在且标题匹配版本。
- 校验 package-lock.json、tauri.conf.json、Cargo.toml、Cargo.lock 中版本一致。
- 校验仓库地址、更新端点、公钥格式、许可证与协议文件完整性。
- 支持传入 --tag 参数校验标签与版本一致性。

```mermaid
flowchart TD
SStart(["check-release.mjs"]) --> ReadVersion["读取桌面版本"]
ReadVersion --> AssertSemVer{"版本符合 SemVer?"}
AssertSemVer --> |否| Fail["失败"]
AssertSemVer --> |是| AssertNotes["校验发布说明标题"]
AssertNotes --> AssertLocks["校验 lock/conf/cargo 版本一致"]
AssertLocks --> AssertRepo["校验仓库与更新端点"]
AssertRepo --> AssertKey["校验更新公钥格式"]
AssertKey --> AssertFiles["校验许可证与协议文件"]
AssertFiles --> TagCheck{"传入 --tag?"}
TagCheck --> |是| AssertTag["校验标签与版本一致"]
TagCheck --> |否| Success["成功"]
AssertTag --> Success
```

**图表来源** 
- [.github/scripts/check-release.mjs:1-56](file://.github/scripts/check-release.mjs#L1-L56)

**章节来源**
- [.github/scripts/check-release.mjs:1-56](file://.github/scripts/check-release.mjs#L1-L56)

## 依赖关系分析
- CI 与 Release 工作流相互协作：Release 在准备阶段后调用 CI 对指定 commit 进行检查，保证发布前质量门禁。
- 构建依赖：
  - Rust 工具链与 cargo 缓存。
  - Node 22 与 npm 缓存。
  - Linux 系统依赖（webkit2gtk、appindicator、rsvg、patchelf）。
- 发布依赖：
  - Tauri 签名私钥与密码。
  - GitHub Token 用于访问 API 与上传资产。
  - macOS 签名身份（可选）。

```mermaid
graph LR
CI[".github/workflows/ci.yml"] --> RUST["Rust 工具链"]
CI --> NODE["Node 22 + npm"]
CI --> SYS["Linux 系统依赖"]
REL[".github/workflows/release.yml"] --> CI
REL --> TAURI["Tauri 签名密钥"]
REL --> GH["GitHub Token"]
REL --> MAC["macOS 签名身份"]
```

**图表来源** 
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)

**章节来源**
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)

## 性能与缓存优化
- Rust 缓存：使用 Swatinem/rust-cache 缓存 target 目录，加速增量构建与测试。
- Node 缓存：使用 actions/setup-node 的 npm 缓存，减少依赖下载时间。
- 并发与超时：为各作业设置超时分钟数，避免长时间占用 runner。
- 并行矩阵：Release 阶段按平台矩阵并行构建，缩短整体耗时。

[本节为通用指导，不直接分析具体文件]

## 故障排查指南
- 版本不一致：
  - 现象：check-release.mjs 报错提示版本不匹配。
  - 处理：统一 apps/desktop/package.json、package-lock.json、tauri.conf.json、Cargo.toml、Cargo.lock 的版本号。
- 更新端点错误：
  - 现象：校验更新端点失败。
  - 处理：确认 tauri.plugins.updater.endpoints 指向正确的 releases/latest.json。
- 签名密钥缺失：
  - 现象：Release 阶段报签名密钥未配置。
  - 处理：在 Secrets 中配置 TAURI_SIGNING_PRIVATE_KEY 与密码。
- 依赖安装失败：
  - 现象：Linux 系统依赖安装失败。
  - 处理：确认 apt-get 源可用，安装 libwebkit2gtk-4.1-dev、libayatana-appindicator3-dev、librsvg2-dev、patchelf。
- 前端构建失败：
  - 现象：npm run check 失败。
  - 处理：检查 TypeScript 类型错误与 Vite 构建配置。

**章节来源**
- [.github/scripts/check-release.mjs:1-56](file://.github/scripts/check-release.mjs#L1-L56)
- [.github/workflows/release.yml:1-355](file://.github/workflows/release.yml#L1-L355)
- [.github/workflows/ci.yml:1-125](file://.github/workflows/ci.yml#L1-L125)

## 结论
本项目通过 GitHub Actions 实现了完整的 CI/CD 流水线：
- 代码质量门禁：格式检查、静态分析、测试、安全审计。
- 自动化构建与打包：跨平台桌面应用与服务端二进制。
- 发布管理：版本标签校验、更新清单生成、发布说明与资产分发。
- 部署支持：Docker 镜像构建与健康检查。
建议在后续迭代中补充灰度发布与回滚策略，例如：
- 灰度发布：先向小比例用户或内部环境推送新版本，监控指标后再全量发布。
- 回滚机制：保留上一版本的安装包与更新清单，出现问题时快速切回旧版本。

[本节为总结性内容，不直接分析具体文件]