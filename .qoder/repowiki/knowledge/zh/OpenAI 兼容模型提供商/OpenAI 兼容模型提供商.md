---
kind: external_dependency
name: OpenAI 兼容模型提供商
slug: openai-compatible-api
category: external_dependency
category_hints:
    - framework_behavior
scope:
    - '**'
source_files:
    - server/src/provider/router.rs
    - server/src/provider/openai_chat.rs
    - server/src/provider/openai_responses.rs
    - server/src/config.rs
---

### OpenAI 兼容 API
- 角色：用户可接入任意 OpenAI 兼容的服务端（含自建），作为 cursor-byok 的模型提供方之一。
- 集成点：`ProviderKind::OpenAiChat` 走 `OpenAiChatProvider`（`/v1/chat/completions` 风格），`ProviderKind::OpenAiResponses` 走 `OpenAiResponsesProvider`（responses 风格），二者均通过 `reqwest` 发送请求、解析 SSE 事件流。
- 稳定用法：请求 URL、API Key、自定义 Header、`max_output_tokens`、`allowed_body_fields` 由 `ProviderConfig` 注入；`extra_params` 支持以 `{{SessionId}}` 等模板变量渲染后拼入请求体。
- 注意：超时边界有两层——`request_timeout`（默认 60 分钟）与 `stream_idle_timeout`（默认 30 分钟），后者在事件间隔超过阈值时报错。