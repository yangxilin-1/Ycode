"""
OllamaProvider — 默认本地 Provider

通过 Ollama REST API 调用本地模型。
支持 tool calling（Ollama 0.4+ 原生支持）、流式输出、图片输入。
"""
from __future__ import annotations

import json
import logging
import time
from collections.abc import AsyncIterator
from typing import Any
from uuid import uuid4

import httpx

from .base import (
    BaseLLMProvider,
    ChatMessage,
    ChatResponse,
    ModelInfo,
    StreamEvent,
    StreamEventType,
    ToolCall,
    ToolDefinition,
    UsageStats,
)

logger = logging.getLogger(__name__)

DEFAULT_OLLAMA_HOST = "http://localhost:11434"


class OllamaProvider(BaseLLMProvider):
    def __init__(
        self,
        host: str = DEFAULT_OLLAMA_HOST,
        default_model: str = "qwen3:32b",
        timeout: float = 300.0,
    ) -> None:
        self._host = host.rstrip("/")
        self._default_model = default_model
        self._timeout = timeout
        self._client = httpx.AsyncClient(base_url=self._host, timeout=timeout)

    def provider_id(self) -> str:
        return "ollama"

    def provider_name(self) -> str:
        return "Ollama (本地)"

    def get_default_model(self) -> str | None:
        return self._default_model

    async def list_models(self) -> list[ModelInfo]:
        try:
            resp = await self._client.get("/api/tags")
            resp.raise_for_status()
            data = resp.json()
        except Exception as exc:
            logger.warning("Failed to list Ollama models: %s", exc)
            return []

        models: list[ModelInfo] = []
        for item in data.get("models", []):
            name = item.get("name", "")
            details = item.get("details", {})
            families = details.get("families", [])

            supports_vision = any(f in families for f in ("clip", "mllama"))
            param_size = details.get("parameter_size", "")

            models.append(
                ModelInfo(
                    id=name,
                    name=f"{name} ({param_size})" if param_size else name,
                    provider="ollama",
                    context_window=self._guess_context_window(name),
                    max_output_tokens=4096,
                    supports_tools=True,
                    supports_vision=supports_vision,
                    supports_streaming=True,
                    supports_thinking="deepseek" in name.lower() or "qwq" in name.lower(),
                )
            )
        return models

    async def chat(
        self,
        messages: list[ChatMessage],
        *,
        model: str | None = None,
        tools: list[ToolDefinition] | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        **kwargs: Any,
    ) -> ChatResponse:
        model = model or self._default_model
        payload = self._build_payload(messages, model, tools, temperature, max_tokens, stream=False, **kwargs)
        start = time.perf_counter()

        resp = await self._client.post("/api/chat", json=payload, timeout=self._timeout)
        resp.raise_for_status()
        data = resp.json()
        elapsed = time.perf_counter() - start

        return self._parse_response(data, model, elapsed)

    async def chat_stream(
        self,
        messages: list[ChatMessage],
        *,
        model: str | None = None,
        tools: list[ToolDefinition] | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[StreamEvent]:
        model = model or self._default_model
        payload = self._build_payload(messages, model, tools, temperature, max_tokens, stream=True, **kwargs)
        start = time.perf_counter()
        total_content = ""
        total_thinking = ""
        tool_calls: list[ToolCall] = []

        async with self._client.stream("POST", "/api/chat", json=payload, timeout=self._timeout) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                if not line.strip():
                    continue
                try:
                    chunk = json.loads(line)
                except json.JSONDecodeError:
                    continue

                msg = chunk.get("message", {})
                content = msg.get("content", "")

                # 思考过程（如果模型支持）
                thinking = msg.get("thinking", "")
                if thinking:
                    total_thinking += thinking
                    yield StreamEvent(type=StreamEventType.THINKING_DELTA, content=thinking)

                # 文本增量
                if content:
                    total_content += content
                    yield StreamEvent(type=StreamEventType.TEXT_DELTA, content=content)

                # 工具调用
                if msg.get("tool_calls"):
                    for tc in msg["tool_calls"]:
                        func = tc.get("function", {})
                        tool_call = ToolCall(
                            id=str(uuid4())[:8],
                            name=func.get("name", ""),
                            arguments=func.get("arguments", {}),
                            raw=tc,
                        )
                        tool_calls.append(tool_call)
                        yield StreamEvent(type=StreamEventType.TOOL_CALL_START, tool_call=tool_call)
                        yield StreamEvent(type=StreamEventType.TOOL_CALL_END, tool_call=tool_call)

                # 完成信号
                if chunk.get("done"):
                    elapsed = time.perf_counter() - start
                    prompt_tokens = chunk.get("prompt_eval_count", 0)
                    completion_tokens = chunk.get("eval_count", 0)
                    eval_duration_ns = chunk.get("eval_duration", 0)
                    tps = (completion_tokens / (eval_duration_ns / 1e9)) if eval_duration_ns > 0 else None

                    usage = UsageStats(
                        prompt_tokens=prompt_tokens,
                        completion_tokens=completion_tokens,
                        total_tokens=prompt_tokens + completion_tokens,
                        tokens_per_second=round(tps, 2) if tps else None,
                        generation_seconds=round(elapsed, 2),
                    )
                    yield StreamEvent(type=StreamEventType.USAGE, usage=usage)
                    yield StreamEvent(
                        type=StreamEventType.DONE,
                        content=total_content,
                        usage=usage,
                    )

    async def health_check(self) -> dict[str, Any]:
        try:
            resp = await self._client.get("/api/tags")
            resp.raise_for_status()
            data = resp.json()
            model_count = len(data.get("models", []))
            return {"ok": True, "provider": "ollama", "endpoint": self._host, "model_count": model_count}
        except Exception as exc:
            return {"ok": False, "provider": "ollama", "endpoint": self._host, "error": str(exc)}

    def supports_tools(self, model: str | None = None) -> bool:
        return True

    def supports_vision(self, model: str | None = None) -> bool:
        m = (model or self._default_model).lower()
        return any(kw in m for kw in ("llava", "bakllava", "moondream", "minicpm-v"))

    def get_context_window(self, model: str | None = None) -> int:
        return self._guess_context_window(model or self._default_model)

    # ── 内部方法 ──

    def _build_payload(
        self,
        messages: list[ChatMessage],
        model: str,
        tools: list[ToolDefinition] | None,
        temperature: float,
        max_tokens: int | None,
        stream: bool,
        **kwargs: Any,
    ) -> dict[str, Any]:
        formatted: list[dict[str, Any]] = []
        for msg in messages:
            m: dict[str, Any] = {"role": msg.role, "content": msg.content}
            if msg.images:
                m["images"] = [img.get("data", img.get("data_url", "")) for img in msg.images]
            if msg.tool_calls:
                m["tool_calls"] = [
                    {"function": {"name": tc.name, "arguments": tc.arguments}} for tc in msg.tool_calls
                ]
            formatted.append(m)

        payload: dict[str, Any] = {
            "model": model,
            "messages": formatted,
            "stream": stream,
            "options": {"temperature": temperature},
        }
        if max_tokens:
            payload["options"]["num_predict"] = max_tokens
        if tools:
            payload["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters,
                    },
                }
                for t in tools
            ]
        return payload

    def _parse_response(self, data: dict[str, Any], model: str, elapsed: float) -> ChatResponse:
        msg = data.get("message", {})
        content = msg.get("content", "")
        thinking = msg.get("thinking", "")

        tool_calls: list[ToolCall] = []
        for tc in msg.get("tool_calls", []):
            func = tc.get("function", {})
            tool_calls.append(
                ToolCall(
                    id=str(uuid4())[:8],
                    name=func.get("name", ""),
                    arguments=func.get("arguments", {}),
                    raw=tc,
                )
            )

        prompt_tokens = data.get("prompt_eval_count", 0)
        completion_tokens = data.get("eval_count", 0)
        eval_duration_ns = data.get("eval_duration", 0)
        tps = (completion_tokens / (eval_duration_ns / 1e9)) if eval_duration_ns > 0 else None

        return ChatResponse(
            content=content,
            tool_calls=tool_calls,
            thinking=thinking or None,
            usage=UsageStats(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=prompt_tokens + completion_tokens,
                tokens_per_second=round(tps, 2) if tps else None,
                generation_seconds=round(elapsed, 2),
            ),
            model=model,
            finish_reason="tool_calls" if tool_calls else "stop",
            raw=data,
        )

    def _guess_context_window(self, model: str) -> int:
        m = model.lower()
        if "128k" in m or "qwen3" in m:
            return 131072
        if "32k" in m:
            return 32768
        if "16k" in m:
            return 16384
        return 8192

    async def close(self) -> None:
        await self._client.aclose()
