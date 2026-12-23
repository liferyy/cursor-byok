---
kind: external_dependency
name: Tauri 桌面壳与插件体系
slug: tauri
category: external_dependency
category_hints:
    - vendor_identity
scope:
    - '**'
source_files:
    - apps/desktop/src-tauri/tauri.conf.json
    - apps/desktop/package.json
---

### Tauri
- 角色：桌面端（`apps/desktop`）的宿主框架，前端由 Vite + React 构建，Rust 侧通过 `src-tauri` 暴露原生能力。
- 集成点：`apps/desktop/src-tauri/tauri.conf.json` 声明产物名 `Cursor BYOK`、identifier `dev.cursorbyok.desktop`、更新源 `https://github.com/hainuoli/cursor-byok/releases/latest/download/latest.json`；`package.json` 中依赖 `@tauri-apps/api` 及 autostart / clipboard-manager / opener / process / updater 等插件。
- 使用方式：开发时 `npm run tauri:dev` 启动 Vite 前端并桥接本地服务；打包时 `tauri build` 生成跨平台安装包。更新器使用 minisign 公钥校验 release artifact。