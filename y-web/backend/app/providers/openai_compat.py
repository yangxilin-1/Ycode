"""
OpenAICompatProvider — 兼容 OpenAI API 格式的通用 Provider

支持所有 OpenAI 兼容服务：
- OpenAI (GPT-4o, GPT-4-turbo, ...)
- DeepSeek (deepseek-chat, deepseek-reasoner)
- 月之暗面 Moonshot (kimi)
- 通义千问 (qwen-plus, qwen-turbo)
- 零一万物 (yi-large)
- 智谱 (glm-4)
- 硅基流动 SiliconFlow
- 任何 OpenAI 兼容的本地/云端服务
"""
from __future__ import annotations

import json
import logging
import re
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


def _normalize_openai_base_url(base_url: str) -> str:
    normalized = (base_url or "").strip().rstrip("/")
    normalized = re.sub(r"/chat/completions/?$", "", normalized, flags=re.IGNORECASE)
    normalized = re.sub(r"/completions/?$", "", normalized, flags=re.IGNORECASE)
    return normalized.rstrip("/")

# 常见模型的元信息
KNOWN_MODELS: dict[str, dict[str, Any]] = {
    "gpt-4o": {"context": 128000, "tools": True, "vision": True},
    "gpt-4o-mini": {"context": 128000, "tools": True, "vision": True},
    "gpt-4-turbo": {"context": 128000, "tools": True, "vision": True},
    "gpt-3.5-turbo": {"context": 16385, "tools": True, "vision": False},
    "deepseek-chat": {"context": 65536, "tools": True, "vision": False, "thinking": True},
    "deepseek-reasoner": {"context": 65536, "tools": False, "vision": False, "thinking": True},
    "moonshot-v1-128k": {"context": 131072, "tools": True, "vision": False},
    "qwen-plus": {"context": 131072, "tools": True, "vision": False},
    "glm-4": {"context": 128000, "tools": True, "vision": False},
    "yi-large": {"context": 32768, "tools": True, "vision": False},
}


class OpenAICompatProvider(BaseLLMProvider):
    def __init__(
        self,
        api_key: str,
        base_url: str = "https://api.openai.com/v1",
        default_model: str = "gpt-4o",
        provider_label: str = "OpenAI",
        provider_id_str: str = "openai",
        available_models: list[str] | None = None,
        timeout: float = 120.0,
    ) -> None:
        self._api_key = api_key
        self._base_url = _normalize_openai_base_url(base_url)
        self._default_model = default_model
        self._provider_label = provider_label
        self._provider_id_str = provider_id_str
        self._available_models = available_models
        self._timeout = timeout
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            headers={
                "Authorization": f"Bearer {self._api_key}",
                "Content-Type": "application/json",
            },
            timeout=timeout,
        )

    def provider_id(self) -> str:
        return self._provider_id_str

    def provider_name(self) -> str:
        return self._provider_label

    def get_default_model(self) -> str | None:
        return self._default_model

    async def list_models(self) -> list[ModelInfo]:
        if self._available_models:
            return [self._model_info(m) for m in self._available_models]
        # 尝试从 API 获取模型列表
        try:
            resp = await self._client.get("/models")
            resp.raise_for_status()
            data = resp.json()
            model_ids = [m["id"] for m in data.get("data", []) if m.get("id")]
            return [self._model_info(m) for m in model_ids[:50]]
        except Exception:
            return [self._model_info(self._default_model)]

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
        payload = self._build_payload(messages, model, tools, temperature, max_tokens, stream=False)
        start = time.perf_counter()

        resp = await self._client.post("/chat/completions", json=payload, timeout=self._timeout)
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
        payload = self._build_payload(messages, model, tools, temperature, max_tokens, stream=True)
        start = time.perf_counter()
        total_content = ""
        total_thinking = ""
        completion_tokens = 0
        tool_calls_acc: dict[int, dict[str, Any]] = {}

        async with self._client.stream(
            "POST", "/chat/completions", json=payload, timeout=self._timeout
        ) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                line = line.strip()
                if not line or not line.startswith("data: "):
                    continue
                data_str = line[6:]
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                except json.JSONDecodeError:
                    continue

                choices = chunk.get("choices", [])
                if not choices:
                    continue
                delta = choices[0].get("delta", {})

                # 思考过程（DeepSeek reasoning_content）
                reasoning = delta.get("reasoning_content", "")
                if reasoning:
                    total_thinking += reasoning
                    yield StreamEvent(type=StreamEventType.THINKING_DELTA, content=reasoning)

                # 文本增量
                content = delta.get("content", "")
                if content:
                    total_content += content
                    completion_tokens += 1
                    yield StreamEvent(type=StreamEventType.TEXT_DELTA, content=content)

                # 工具调用（累积模式 + delta 发射）
                for tc in delta.get("tool_calls", []):
                    idx = tc.get("index", 0)
                    if idx not in tool_calls_acc:
                        tool_calls_acc[idx] = {
                            "id": tc.get("id", ""),
                            "name": "",
                            "arguments": "",
                        }
                    func = tc.get("function", {})
                    if func.get("name"):
                        tool_calls_acc[idx]["name"] = func["name"]
                    if func.get("arguments"):
                        tool_calls_acc[idx]["arguments"] += func["arguments"]
                        # 实时发射参数增量，让前端可以流式渲染
                        yield StreamEvent(
                            type=StreamEventType.TOOL_CALL_DELTA,
                            content=func["arguments"],
                            tool_call=ToolCall(
                                id=tool_calls_acc[idx]["id"] or str(uuid4())[:8],
                                name=tool_calls_acc[idx]["name"],
                                arguments={},  # delta 阶段不解析完整参数
                            ),
                        )

        # 发送累积的工具调用
        for _idx, tc_data in sorted(tool_calls_acc.items()):
            try:
                args = json.loads(tc_data["arguments"]) if tc_data["arguments"] else {}
            except json.JSONDecodeError:
                args = {"_raw": tc_data["arguments"]}
            tool_call = ToolCall(
                id=tc_data["id"] or str(uuid4())[:8],
                name=tc_data["name"],
                arguments=args,
            )
            yield StreamEvent(type=StreamEventType.TOOL_CALL_START, tool_call=tool_call)
            yield StreamEvent(type=StreamEventType.TOOL_CALL_END, tool_call=tool_call)

        elapsed = time.perf_counter() - start
        tps = (completion_tokens / elapsed) if elapsed > 0 else None
        usage = UsageStats(
            completion_tokens=completion_tokens,
            total_tokens=completion_tokens,
            tokens_per_second=round(tps, 2) if tps else None,
            generation_seconds=round(elapsed, 2),
        )
        yield StreamEvent(type=StreamEventType.USAGE, usage=usage)
        yield StreamEvent(type=StreamEventType.DONE, content=total_content, usage=usage)

    async def health_check(self) -> dict[str, Any]:
        try:
            resp = await self._client.get("/models")
            resp.raise_for_status()
            return {
                "ok": True,
                "provider": self._provider_id_str,
                "endpoint": self._base_url,
                "model": self._default_model,
            }
        except Exception as exc:
            return {
                "ok": False,
                "provider": self._provider_id_str,
                "endpoint": self._base_url,
                "error": str(exc),
            }

    def supports_tools(self, model: str | None = None) -> bool:
        m = model or self._default_model
        info = KNOWN_MODELS.get(m, {})
        return info.get("tools", True)

    def supports_vision(self, model: str | None = None) -> bool:
        m = model or self._default_model
        info = KNOWN_MODELS.get(m, {})
        return info.get("vision", False)

    def get_context_window(self, model: str | None = None) -> int:
        m = model or self._default_model
        info = KNOWN_MODELS.get(m, {})
        return info.get("context", 8192)

    # ── 内部方法 ──

    def _model_info(self, model_id: str) -> ModelInfo:
        known = KNOWN_MODELS.get(model_id, {})
        return ModelInfo(
            id=model_id,
            name=f"{self._provider_label}: {model_id}",
            provider=self._provider_id_str,
            context_window=known.get("context", 8192),
            max_output_tokens=min(4096, known.get("context", 8192) // 2),
            supports_tools=known.get("tools", True),
            supports_vision=known.get("vision", False),
            supports_streaming=True,
            supports_thinking=known.get("thinking", False),
        )

    def _build_payload(
        self,
        messages: list[ChatMessage],
        model: str,
        tools: list[ToolDefinition] | None,
        temperature: float,
        max_tokens: int | None,
        stream: bool,
    ) -> dict[str, Any]:
        formatted: list[dict[str, Any]] = []
        for msg in messages:
            m: dict[str, Any] = {"role": msg.role}

            if msg.images:
                content_parts: list[dict[str, Any]] = []
                if msg.content:
                    content_parts.append({"type": "text", "text": msg.content})
                for img in msg.images:
                    data_url = img.get("data_url") or img.get("data", "")
                    content_parts.append({
                        "type": "image_url",
                        "image_url": {"url": data_url},
                    })
                m["content"] = content_parts
            else:
                m["content"] = msg.content

            if msg.tool_call_id:
                m["tool_call_id"] = msg.tool_call_id
            if msg.name:
                m["name"] = msg.name
            if msg.tool_calls:
                m["tool_calls"] = [
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.name,
                            "arguments": json.dumps(tc.arguments, ensure_ascii=False),
                        },
                    }
                    for tc in msg.tool_calls
                ]
            formatted.append(m)

        payload: dict[str, Any] = {
            "model": model,
            "messages": formatted,
            "temperature": temperature,
            "stream": stream,
        }
        if max_tokens:
            payload["max_tokens"] = max_tokens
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
        if stream:
            payload["stream_options"] = {"include_usage": True}
        return payload

    def _parse_response(self, data: dict[str, Any], model: str, elapsed: float) -> ChatResponse:
        choices = data.get("choices", [])
        if not choices:
            return ChatResponse(content="", model=model)

        choice = choices[0]
        msg = choice.get("message", {})
        content = msg.get("content", "") or ""

        tool_calls: list[ToolCall] = []
        for tc in msg.get("tool_calls", []):
            func = tc.get("function", {})
            args_str = func.get("arguments", "")
            try:
                args = json.loads(args_str) if args_str else {}
            except json.JSONDecodeError:
                args = {"_raw": args_str}
            tool_calls.append(
                ToolCall(
                    id=tc.get("id", str(uuid4())[:8]),
                    name=func.get("name", ""),
                    arguments=args,
                )
            )

        usage_data = data.get("usage", {})
        prompt_tokens = usage_data.get("prompt_tokens", 0)
        completion_tokens = usage_data.get("completion_tokens", 0)
        tps = (completion_tokens / elapsed) if elapsed > 0 else None

        return ChatResponse(
            content=content,
            tool_calls=tool_calls,
            thinking=msg.get("reasoning_content"),
            usage=UsageStats(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=prompt_tokens + completion_tokens,
                tokens_per_second=round(tps, 2) if tps else None,
                generation_seconds=round(elapsed, 2),
            ),
            model=model,
            finish_reason="tool_calls" if tool_calls else choice.get("finish_reason", "stop"),
            raw=data,
        )

    async def close(self) -> None:
        await self._client.aclose()
