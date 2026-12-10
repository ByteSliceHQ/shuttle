---
'@swirls/shuttle': minor
---

Add a pluggable host inference port (`HostPorts.llm`) and an HTTP-backed `microsandbox` sandbox provider:

- **`HostPorts.llm` (`HostLlmPort`)**: hosts can plug in a custom inference gateway for Shuttle's own agent loop via `resolve({ runId, orgId })` and optionally advertise provider/model metadata via `describe({ runId, orgId })`. Returning `null` falls back to Shuttle's default OpenRouter adapter and model picker.
- **Session LLM API & Build UI**: `sessions.llmModel.get` and `sessions.llmModel.set` now include `provider: HostLlmProvider | null` when a host describes an inference provider. Shuttle's React composer renders the host provider's label, models, and `contextWindow` (and respects `allowOtherHarnesses: false`) instead of showing OpenRouter / Claude Sonnet defaults.
- **`microsandbox` sandbox provider**: setting `SHUTTLE_WORKSPACE_MODE=microsandbox` with `MICROSANDBOX_URL` (and optional `MICROSANDBOX_TOKEN`) routes sandbox `exec`, file I/O, previews, and lifecycle calls to a local microsandbox HTTP bridge.
