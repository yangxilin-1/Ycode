"""
AnthropicProvider — Claude API Provider

支持 Claude 4.x / 3.5 系列，原生 tool_use 格式。
改进: 指数退避重试机制（rate_limit / 5xx / 网络错误）。
"""
from __future__ import annotations

import asyncio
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

ANTHROPIC_MODELS: dict[str, dict[str, Any]] = {
    "claude-sonnet-4-20250514": {"name": "Claude Sonnet 4", "context": 200000, "output": 16384, "vision": True, "thinking": True},
    "claude-3-5-sonnet-20241022": {"name": "Claude 3.5 Sonnet", "context": 200000, "output": 8192, "vision": True},
    "claude-3-5-haiku-20241022": {"name": "Claude 3.5 Haiku", "context": 200000, "output": 8192, "vision": False},
    "claude-3-opus-20240229": {"name": "Claude 3 Opus", "context": 200000, "output": 4096, "vision": True},
}

API_VERSION = "2023-06-01"
MAX_RETRIES = 3
RETRY_BASE_DELAY = 1.0  # 秒
RETRY_MAX_DELAY = 30.0
RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 529}


class AnthropicProvider(BaseLLMProvider):
    def __init__(
        self,
        api_key: str,
        default_model: str = "claude-sonnet-4-20250514",
        base_url: str = "https://api.anthropic.com",
        timeout: float = 120.0,
    ) -> None:
        self._api_key = api_key
        self._default_model = default_model
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            headers={
                "x-api-key": self._api_key,
                "anthropic-version": API_VERSION,
                "content-type": "application/json",
            },
            timeout=timeout,
        )

    def provider_id(self) -> str:
        return "anthropic"

    def provider_name(self) -> str:
        return "Anthropic (Claude)"

    def get_default_model(self) -> str | None:
        return self._default_model

    async def list_models(self) -> list[ModelInfo]:
        return [
            ModelInfo(
                id=model_id,
                name=info["name"],
                provider="anthropic",
                context_window=info["context"],
                max_output_tokens=info["output"],
                supports_tools=True,
                supports_vision=info.get("vision", False),
                supports_streaming=True,
                supports_thinking=info.get("thinking", False),
            )
            for model_id, info in ANTHROPIC_MODELS.items()
        ]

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
        payload = self._build_payload(messages, model, tools, temperature, max_tokens)
        start = time.perf_counter()

        resp = await self._request_with_retry("POST", "/v1/messages", json=payload)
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
        payload = self._build_payload(messages, model, tools, temperature, max_tokens)
        payload["stream"] = True

        # 流式请求也走重试（只在连接阶段重试）
        last_exc: Exception | None = None
        for attempt in range(MAX_RETRIES):
            try:
                async for event in self._stream_inner(payload, model):
                    yield event
                return  # 成功完成
            except httpx.HTTPStatusError as exc:
                if exc.response.status_code not in RETRYABLE_STATUS_CODES:
                    raise
                last_exc = exc
                delay = min(RETRY_BASE_DELAY * (2 ** attempt), RETRY_MAX_DELAY)
                logger.warning(
                    "Stream attempt %d/%d got %d, retrying in %.1fs",
                    attempt + 1, MAX_RETRIES, exc.response.status_code, delay,
                )
                await asyncio.sleep(delay)
            except (httpx.ConnectError, httpx.ReadTimeout) as exc:
                last_exc = exc
                delay = min(RETRY_BASE_DELAY * (2 ** attempt), RETRY_MAX_DELAY)
                logger.warning(
                    "Stream attempt %d/%d network error: %s, retrying in %.1fs",
                    attempt + 1, MAX_RETRIES, exc, delay,
                )
                await asyncio.sleep(delay)
        if last_exc:
            raise last_exc

    async def _stream_inner(self, payload: dict, model: str) -> AsyncIterator[StreamEvent]:
        start = time.perf_counter()
        total_content = ""
        total_thinking = ""
        tool_calls: list[ToolCall] = []
        current_tool_input = ""
        current_tool_id = ""
        current_tool_name = ""

        async with self._client.stream(
            "POST", "/v1/messages", json=payload, timeout=self._timeout
        ) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                line = line.strip()
                if not line or not line.startswith("data: "):
                    continue
                data_str = line[6:]
                try:
                    event = json.loads(data_str)
                except json.JSONDecodeError:
                    continue

                event_type = event.get("type", "")

                if event_type == "content_block_start":
                    block = event.get("content_block", {})
                    if block.get("type") == "tool_use":
                        current_tool_id = block.get("id", str(uuid4())[:8])
                        current_tool_name = block.get("name", "")
                        current_tool_input = ""

                elif event_type == "content_block_delta":
                    delta = event.get("delta", {})
                    delta_type = delta.get("type", "")

                    if delta_type == "text_delta":
                        text = delta.get("text", "")
                        if text:
                            total_content += text
                            yield StreamEvent(type=StreamEventType.TEXT_DELTA, content=text)

                    elif delta_type == "thinking_delta":
                        thinking = delta.get("thinking", "")
                        if thinking:
                            total_thinking += thinking
                            yield StreamEvent(type=StreamEventType.THINKING_DELTA, content=thinking)

                    elif delta_type == "input_json_delta":
                        partial = delta.get("partial_json", "")
                        current_tool_input += partial
                        # 实时发射参数增量，让前端可以流式渲染
                        if partial:
                            yield StreamEvent(
                                type=StreamEventType.TOOL_CALL_DELTA,
                                content=partial,
                                tool_call=ToolCall(
                                    id=current_tool_id,
                                    name=current_tool_name,
                                    arguments={},
                                ),
                            )

                elif event_type == "content_block_stop":
                    if current_tool_name:
                        try:
                            args = json.loads(current_tool_input) if current_tool_input else {}
                        except json.JSONDecodeError:
                            args = {"_raw": current_tool_input}
                        tool_call = ToolCall(
                            id=current_tool_id,
                            name=current_tool_name,
                            arguments=args,
                        )
                        tool_calls.append(tool_call)
                        yield StreamEvent(type=StreamEventType.TOOL_CALL_START, tool_call=tool_call)
                        yield StreamEvent(type=StreamEventType.TOOL_CALL_END, tool_call=tool_call)
                        current_tool_name = ""
                        current_tool_input = ""
                        current_tool_id = ""

                elif event_type == "message_delta":
                    usage_data = event.get("usage", {})
                    if usage_data:
                        pass  # will compute at the end

                elif event_type == "message_stop":
                    pass

        elapsed = time.perf_counter() - start
        usage = UsageStats(generation_seconds=round(elapsed, 2))
        yield StreamEvent(type=StreamEventType.USAGE, usage=usage)
        yield StreamEvent(type=StreamEventType.DONE, content=total_content, usage=usage)

    async def health_check(self) -> dict[str, Any]:
        # Anthropic 没有专门的健康检查端点，尝试列出模型
        try:
            resp = await self._client.post(
                "/v1/messages",
                json={
                    "model": self._default_model,
                    "max_tokens": 1,
                    "messages": [{"role": "user", "content": "hi"}],
                },
                timeout=15,
            )
            ok = resp.status_code in (200, 429)  # 429 说明 key 有效但限流
            return {
                "ok": ok,
                "provider": "anthropic",
                "model": self._default_model,
                "status_code": resp.status_code,
            }
        except Exception as exc:
            return {"ok": False, "provider": "anthropic", "error": str(exc)}

    def supports_tools(self, model: str | None = None) -> bool:
        return True

    def supports_vision(self, model: str | None = None) -> bool:
        m = model or self._default_model
        info = ANTHROPIC_MODELS.get(m, {})
        return info.get("vision", False)

    def get_context_window(self, model: str | None = None) -> int:
        m = model or self._default_model
        info = ANTHROPIC_MODELS.get(m, {})
        return info.get("context", 200000)

    # ── 内部方法 ──

    async def _request_with_retry(
        self, method: str, url: str, **kwargs: Any,
    ) -> httpx.Response:
        """带指数退避的 HTTP 请求重试（参考 Claude Code 的 API 重试逻辑）"""
        last_exc: Exception | None = None
        for attempt in range(MAX_RETRIES):
            try:
                resp = await self._client.request(method, url, timeout=self._timeout, **kwargs)
                if resp.status_code in RETRYABLE_STATUS_CODES:
                    delay = min(RETRY_BASE_DELAY * (2 ** attempt), RETRY_MAX_DELAY)
                    # 尝试读取 Retry-After 头
                    retry_after = resp.headers.get("retry-after")
                    if retry_after:
                        try:
                            delay = max(float(retry_after), delay)
                        except ValueError:
                            pass
                    logger.warning(
                        "Request %s %s got %d, retry %d/%d in %.1fs",
                        method, url, resp.status_code, attempt + 1, MAX_RETRIES, delay,
                    )
                    await asyncio.sleep(delay)
                    continue
                resp.raise_for_status()
                return resp
            except (httpx.ConnectError, httpx.ReadTimeout, httpx.WriteTimeout) as exc:
                last_exc = exc
                delay = min(RETRY_BASE_DELAY * (2 ** attempt), RETRY_MAX_DELAY)
                logger.warning(
                    "Request %s %s network error: %s, retry %d/%d in %.1fs",
                    method, url, exc, attempt + 1, MAX_RETRIES, delay,
                )
                await asyncio.sleep(delay)
        if last_exc:
            raise last_exc
        raise RuntimeError("Max retries exceeded")

    def _build_payload(
        self,
        messages: list[ChatMessage],
        model: str,
        tools: list[ToolDefinition] | None,
        temperature: float,
        max_tokens: int | None,
    ) -> dict[str, Any]:
        system_text = ""
        anthropic_messages: list[dict[str, Any]] = []

        for msg in messages:
            if msg.role == "system":
                system_text += msg.content + "\n"
                continue

            if msg.role == "tool":
                # Anthropic 用 tool_result content block
                anthropic_messages.append({
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": msg.tool_call_id or "",
                            "content": msg.content,
                        }
                    ],
                })
                continue

            if msg.role == "assistant" and msg.tool_calls:
                content_blocks: list[dict[str, Any]] = []
                if msg.content:
                    content_blocks.append({"type": "text", "text": msg.content})
                for tc in msg.tool_calls:
                    content_blocks.append({
                        "type": "tool_use",
                        "id": tc.id,
                        "name": tc.name,
                        "input": tc.arguments,
                    })
                anthropic_messages.append({"role": "assistant", "content": content_blocks})
                continue

            # 普通消息
            if msg.images:
                content_blocks = []
                for img in msg.images:
                    data_url = img.get("data_url") or img.get("data", "")
                    # data:image/png;base64,xxxxx
                    if "," in data_url:
                        _prefix, b64data = data_url.split(",", 1)
                        media_type = _prefix.split(":")[1].split(";")[0] if ":" in _prefix else "image/png"
                    else:
                        b64data = data_url
                        media_type = "image/png"
                    content_blocks.append({
                        "type": "image",
                        "source": {"type": "base64", "media_type": media_type, "data": b64data},
                    })
                if msg.content:
                    content_blocks.append({"type": "text", "text": msg.content})
                anthropic_messages.append({"role": msg.role, "content": content_blocks})
            else:
                anthropic_messages.append({"role": msg.role, "content": msg.content})

        model_info = ANTHROPIC_MODELS.get(model, {})
        default_max = model_info.get("output", 4096)
        payload: dict[str, Any] = {
            "model": model,
            "messages": anthropic_messages,
            "max_tokens": max_tokens or default_max,
            "temperature": temperature,
        }
        if system_text.strip():
            payload["system"] = system_text.strip()
        if tools:
            payload["tools"] = [
                {
                    "name": t.name,
                    "description": t.description,
                    "input_schema": t.parameters,
                }
                for t in tools
            ]
        return payload

    def _parse_response(self, data: dict[str, Any], model: str, elapsed: float) -> ChatResponse:
        content = ""
        thinking = ""
        tool_calls: list[ToolCall] = []

        for block in data.get("content", []):
            block_type = block.get("type", "")
            if block_type == "text":
                content += block.get("text", "")
            elif block_type == "thinking":
                thinking += block.get("thinking", "")
            elif block_type == "tool_use":
                tool_calls.append(
                    ToolCall(
                        id=block.get("id", str(uuid4())[:8]),
                        name=block.get("name", ""),
                        arguments=block.get("input", {}),
                    )
                )

        usage_data = data.get("usage", {})
        prompt_tokens = usage_data.get("input_tokens", 0)
        completion_tokens = usage_data.get("output_tokens", 0)

        stop_reason = data.get("stop_reason", "end_turn")
        finish = "tool_calls" if stop_reason == "tool_use" else "stop"

        return ChatResponse(
            content=content,
            tool_calls=tool_calls,
            thinking=thinking or None,
            usage=UsageStats(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=prompt_tokens + completion_tokens,
                generation_seconds=round(elapsed, 2),
            ),
            model=model,
            finish_reason=finish,
            raw=data,
        )

    async def close(self) -> None:
        await self._client.aclose()
