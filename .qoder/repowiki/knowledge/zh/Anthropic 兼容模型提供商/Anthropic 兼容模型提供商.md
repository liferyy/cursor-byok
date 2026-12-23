---
kind: external_dependency
name: Anthropic 兼容模型提供商
slug: anthropic-compatible-api
category: external_dependency
category_hints:
    - framework_behavior
scope:
    - '**'
source_files:
    - server/src/provider/router.rs
    - server/src/provider/anthropic.rs
    - server/src/config.rs
---

### Anthropic 兼容 API
- 角色：用户可接入任意 Anthropic 兼容的服务端（含自建），作为 cursor-byok 的模型提供方之一。
- 集成点：`ProviderKind::Anthropic` 走 `AnthropicProvider`，同样基于 `reqwest` + SSE 事件流。
- 稳定用法：与 OpenAI 分支共享 `ProviderConfig` 结构（kind/url/api_key/custom_headers/max_output_tokens/request_timeout），由 `ProviderRouter` 根据 `ModelType` 选择实现。
- 注意：超时语义与 OpenAI 分支一致，需同时关注请求级与流空闲超时。