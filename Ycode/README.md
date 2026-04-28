# Ycode

Ycode 是桌面端 AI 编程助手，由 Tauri 2、React 和 Bun sidecar 组成。

当前仓库只保留桌面端产品路径：

- `desktop/`：Tauri + React 桌面客户端
- `desktop/sidecars/ycode-sidecar.ts`：桌面端 sidecar 启动器，只支持 `server` 和 `adapters`
- `src/server/`：桌面端本地 HTTP/WebSocket 服务与原生 runtime
- `src/utils/`：桌面端仍在使用的少量共享工具
- `src/vendor/`：Computer Use 运行时依赖
- `adapters/`：Telegram / 飞书 IM 适配器

## 开发

```bash
bun install
bun run desktop:dev
```

## 构建

```bash
bun run desktop:build
bun run desktop:build:sidecars
```

Windows 上单独构建 sidecar 时可以显式指定目标：

```powershell
$env:TAURI_ENV_TARGET_TRIPLE = "x86_64-pc-windows-msvc"
bun run desktop:build:sidecars
```

## 验证

```bash
bun run desktop:lint
bun test src/server/__tests__/chat-engine.test.ts src/server/__tests__/code-engine.test.ts src/server/__tests__/mcp-runtime.test.ts src/server/__tests__/tool-runtime.test.ts src/server/__tests__/agents.test.ts src/server/__tests__/skills.test.ts
cd adapters && bun test common/ telegram/ feishu/
```
