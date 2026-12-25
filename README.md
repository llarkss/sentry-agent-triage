# SentinelTriage

Dependency & Security Triage AI Agent instrumented with `@sentry/node` (`11.29.0`) AI Agent Tracing (`gen_ai.invoke_agent`, `gen_ai.chat`, `gen_ai.execute_tool`) and local ONNX neural inference via `@huggingface/transformers`.

## Setup

```bash
npm install
cp .env.example .env
# Optional: set SENTRY_DSN in .env to stream traces & errors to Sentry
```

## Run

```bash
npm test
npm run triage:baseline
npm run triage:optimized
```

Both CLI runs export structured trace and token metrics to `docs/data/runs.json`, powering the interactive trace waterfall in `docs/index.html`.
