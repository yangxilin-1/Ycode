# Ycode

Ycode is a desktop AI coding assistant built with Tauri 2, React, and a Bun sidecar.

This repository now keeps only the desktop product path:

- `desktop/`: Tauri + React desktop client
- `desktop/sidecars/ycode-sidecar.ts`: desktop sidecar launcher, supporting only `server` and `adapters`
- `src/server/`: local HTTP/WebSocket server and native desktop runtime
- `src/utils/`: small set of shared utilities still used by the desktop runtime
- `src/vendor/`: Computer Use runtime dependencies
- `adapters/`: Telegram / Feishu IM adapters

## Development

```bash
bun install
bun run desktop:dev
```

## Build

```bash
bun run desktop:build
bun run desktop:build:sidecars
```

On Windows, you can build the sidecar with an explicit target triple:

```powershell
$env:TAURI_ENV_TARGET_TRIPLE = "x86_64-pc-windows-msvc"
bun run desktop:build:sidecars
```

## Verification

```bash
bun run desktop:lint
bun test src/server/__tests__/chat-engine.test.ts src/server/__tests__/code-engine.test.ts src/server/__tests__/mcp-runtime.test.ts src/server/__tests__/tool-runtime.test.ts src/server/__tests__/agents.test.ts src/server/__tests__/skills.test.ts
cd adapters && bun test common/ telegram/ feishu/
```
