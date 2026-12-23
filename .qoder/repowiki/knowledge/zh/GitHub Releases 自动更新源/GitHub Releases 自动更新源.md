---
kind: external_dependency
name: GitHub Releases 自动更新源
slug: github-releases
category: external_dependency
category_hints:
    - vendor_identity
scope:
    - '**'
source_files:
    - apps/desktop/src-tauri/tauri.conf.json
---

### GitHub Releases
- 角色：桌面端 Tauri 更新器的发布渠道。
- 集成点：`apps/desktop/src-tauri/tauri.conf.json` 中 `plugins.updater.endpoints` 指向 `https://github.com/hainuoli/cursor-byok/releases/latest/download/latest.json`，并使用 minisign 公钥校验签名。
- 稳定用法：Windows 安装模式为 `passive`；macOS/Linux 遵循 Tauri 默认行为。发布新版本时需同步更新 `latest.json` 与对应 artifact 签名。