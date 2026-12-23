---
kind: external_dependency
name: SQLite 持久化存储
slug: sqlite-sqlx
category: external_dependency
category_hints:
    - vendor_identity
scope:
    - '**'
source_files:
    - server/Cargo.toml
    - server/src/config.rs
    - server/migrations/0001_initial.sql
---

### SQLite
- 角色：服务端（`server`）的会话、模型配置、LLM 调用记录等数据的默认存储。
- 集成点：`server/Cargo.toml` 引入 `sqlx` with `runtime-tokio, sqlite`；`server/src/config.rs` 默认数据目录为 `~/.cursor-byok-v3`，数据库文件名为 `cursor-byok.db`，URL 形如 `sqlite://{path}`；可通过环境变量 `CURSOR_DATABASE_URL` 覆盖。
- 迁移：`server/migrations/` 下的 `0001_initial.sql` … `0010_add_model_pricing.sql` 按顺序应用。