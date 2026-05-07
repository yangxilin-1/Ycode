# 企业级本地 RAG 实现说明

## 1. 目标

本项目当前已经落地一套适配现有 `web` 页面的本地 RAG 方案：

- 推理引擎：`llama.cpp` + GPU
- 主模型：`models/Qwen3.5-35B-A3B-UD-IQ3_S.gguf`
  来源：`unsloth/Qwen3.5-35B-A3B-GGUF`
- 模板策略：优先使用模型内置官方 chat template
- 向量模型：`models/all-MiniLM-L6-v2`
- 页面模式：默认进入 `AI 创作` 直连模式，只有切到 `知识库问答` 时才启用 RAG
- Web 接入：`web` 通过 Vite 代理访问 `http://127.0.0.1:7860`
- API：FastAPI
- 向量库：本地持久化 JSON/JSONL + `embeddings.npy`

## 2. 当前目录结构

- `backend/app/main.py`
  FastAPI 入口
- `backend/app/service.py`
  RAG 主流程、文档入库、检索、回退策略
- `backend/app/llama_cpp.py`
  `llama-server` 启停与 OpenAI 兼容接口调用
- `backend/app/embeddings.py`
  本地 `all-MiniLM-L6-v2` 编码
- `backend/app/vector_store.py`
  本地持久化向量索引
- `web/src/App.jsx`
  已接入模型状态、知识库运维、文档预览、RAG/直连双模式
- `web/src/styles.css`
  已补知识库相关 UI 样式
- `scripts/build-llama-cpp.ps1`
  构建 CUDA 版 `llama-server.exe`
- `scripts/start-backend.ps1`
  启动 FastAPI + 自动拉起 `llama.cpp`
- `scripts/start-rag-stack.ps1`
  一键拉起后端和前端

## 3. 启动方式

### 配置方式

当前后端配置已经支持 `.env` 优先加载：

- 推荐编辑项目根目录 `.env`
- 参考模板：项目根目录 `.env.example`
- 兼容保留：`backend/config.json`

加载优先级：

1. 默认值
2. `backend/config.json`
3. `.env` / 系统环境变量

前端默认模式也支持通过 `web/.env` 配置：

- 参考模板：`web/.env.example`
- 变量名：`VITE_DEFAULT_CHAT_MODE`
- 推荐值：`direct`

### 构建 llama.cpp

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-llama-cpp.ps1
```

### 启动后端

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-backend.ps1
```

### 启动整套前后端

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-rag-stack.ps1
```

## 4. 已实现能力

- 文档入库
  - `txt/md/json/csv/tsv/pdf/docx/xlsx/xlsm`
- 本地持久化知识库
- 语义检索 + 词法重排
- RAG 问答
- 知识库重建 / 清空
- Web 侧模型状态展示
- Web 侧知识库上传、重建、清空、文档预览

## 5. 关键运行参数

当前运行配置已经按 GPU 优先方式固化：

- `-ngl 2000000`（由 `n_gpu_layers = auto` 解析得到，尽可能全量上 GPU）
- `--reasoning off`
- `--reasoning-format none`
- `-np 1`
- `embedding.device = cuda`

当前配置中 `n_cpu_moe_layers = 0`，也就是不再走 `-ncmoe 32` 的 CPU MoE 混合路线，而是按你的要求优先使用全 GPU 方案。

以上参数可以直接在项目根目录 `.env` 中修改，后端启动时会自动读取。

## 6. 当前验证结果

### 已验证通过

- `torch` 已修复，可正常导入并使用 CUDA
- `llama.cpp` 已成功编译 CUDA 版本
- `llama-server.exe` 可正常加载 Qwen3.5 35B GGUF
- `/health` 正常
- `/v1/ui/status` 正常
- `/v1/kb/ingest/text` 正常
- `/ws/chat` 正常返回带工具事件与会话持久化的流式答案
- `web` 前端可成功 `npm run build`

### 当前模型特性说明

`Qwen3.5-35B-A3B-UD-IQ3_S.gguf` 在本机 `llama.cpp` 环境下：

- 直连聊天模式可以工作，但这个量化版本在 `llama.cpp` 下存在输出不稳定现象
- 问候类短问题曾出现过异常输出，因此后端已补充确定性回退
- RAG 模式下，模型生成偶发乱码、偏题或拒答时，后端会切到抽取式引用回退
- 当前最稳定的是“知识库问答链路”，不是“自由创作链路”

即：

- 当模型回答为空、异常、偏离知识库或声称“没有依据”时
- 当模型回答出现乱码、伪引用、HTML 碎片或异常符号密度过高时
- 后端会自动退回到基于命中文档的引用式抽取答案

因此当前最稳定的能力是：

- 企业知识库问答
- 有来源片段展示
- 可继续在前端页面中做 FAQ / SOP / 文档助手型交互

## 7. 路由收敛

当前网页端主链路已经统一为：

- `web` 前端 -> `WebSocket /ws/chat` -> `QueryEngine`

旧的 HTTP 聊天入口：

- `/v1/chat`
- `/v1/chat/stream`
- `/v1/rag/chat`
- `/v1/rag/chat/stream`

已经不再作为主链路，建议不要继续依赖。

## 8. 建议

如果后续要把“直连模型创作”也做到生产可用，建议：

1. 保留当前 35B 作为实验模型
2. 将当前 `UD-IQ3_S` 主要用于 RAG 场景，并继续观测其输出质量
3. 如果要提升自由对话稳定性，优先尝试同仓库下更高精度的量化版本，而不是继续堆 prompt 修补
