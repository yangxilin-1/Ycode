"""
LlamaCppProvider — 基于 llama.cpp server 的 Provider

通过 llama.cpp 的 OpenAI 兼容接口调用本地模型。
如需工具调用，llama.cpp 应启用 Jinja 模板，并使用模型兼容的 tool-use 模板。
不要把 `tool_use` 直接作为 `--chat-template` 的值传入。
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

TOOL_CALL_OPEN = "<tool_call>"
TOOL_CALL_CLOSE = "</tool_call>"
TOOL_CALLS_OPEN = "<tool_calls>"
TOOL_CALLS_CLOSE = "</tool_calls>"
TOOL_CALL_LOOKBACK = max(len(TOOL_CALL_OPEN), len(TOOL_CALLS_OPEN))
THINK_OPEN = "<think>"
THINK_CLOSE = "</think>"
GEMMA_THINK_OPEN_MARKERS = ("<|channel|>thought", "<|channel>thought")
GEMMA_THINK_CLOSE_MARKERS = ("<channel|>", "<|channel|>")
THINK_OPEN_MARKERS = (THINK_OPEN, *GEMMA_THINK_OPEN_MARKERS)
THINK_CLOSE_MARKERS = (THINK_CLOSE, *GEMMA_THINK_CLOSE_MARKERS)
THINK_TAG_LOOKBACK = max(len(marker) for marker in THINK_OPEN_MARKERS + THINK_CLOSE_MARKERS)
THINK_BLOCK_RE = re.compile(r"<think>\s*(.*?)\s*</think>", flags=re.DOTALL | re.IGNORECASE)
THINK_TAG_RE = re.compile(r"</?think>", flags=re.IGNORECASE)
GEMMA_THINK_BLOCK_RE = re.compile(
    r"<\|channel\|?>\s*thought(?:\r?\n)?\s*(.*?)\s*(?:<channel\|>|<\|channel\|>)",
    flags=re.DOTALL | re.IGNORECASE,
)
GEMMA_THINK_TAG_RE = re.compile(
    r"<\|channel\|?>\s*thought|<channel\|>|<\|channel\|>",
    flags=re.IGNORECASE,
)
FUNCTION_BLOCK_RE = re.compile(
    r"<function=(?P<name>[^>]+)>\s*(?P<body>.*?)\s*</function>",
    flags=re.DOTALL,
)
PARAMETER_BLOCK_RE = re.compile(
    r"<parameter=(?P<name>[^>]+)>\s*(?P<value>.*?)\s*</parameter>",
    flags=re.DOTALL,
)


def _tool_call_signature(tool_call: ToolCall) -> str:
    return f"{tool_call.name}:{json.dumps(tool_call.arguments, ensure_ascii=False, sort_keys=True)}"


def _coerce_argument_value(value: str) -> Any:
    text = value.strip()
    if not text:
        return ""

    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return text


def _parse_xml_tool_calls(markup: str) -> list[ToolCall]:
    tool_calls: list[ToolCall] = []
    for function_match in FUNCTION_BLOCK_RE.finditer(markup):
        name = function_match.group("name").strip()
        if not name:
            continue
        body = function_match.group("body")
        arguments: dict[str, Any] = {}
        for parameter_match in PARAMETER_BLOCK_RE.finditer(body):
            param_name = parameter_match.group("name").strip()
            if not param_name:
                continue
            arguments[param_name] = _coerce_argument_value(parameter_match.group("value"))
        tool_calls.append(
            ToolCall(
                id=str(uuid4())[:8],
                name=name,
                arguments=arguments,
                raw={"format": "xml_tool_call", "markup": function_match.group(0)},
            )
        )
    return tool_calls


def _parse_json_tool_calls(markup: str) -> list[ToolCall]:
    text = markup.strip()
    if text.startswith(TOOL_CALLS_OPEN) and text.endswith(TOOL_CALLS_CLOSE):
        text = text[len(TOOL_CALLS_OPEN) : -len(TOOL_CALLS_CLOSE)].strip()
    if not text:
        return []

    try:
        payload = json.loads(text)
    except json.JSONDecodeError:
        return []

    items = payload if isinstance(payload, list) else [payload]
    tool_calls: list[ToolCall] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("function") or "").strip()
        arguments = item.get("arguments", {})
        if not name:
            continue
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments)
            except json.JSONDecodeError:
                arguments = {"_raw": arguments}
        if not isinstance(arguments, dict):
            arguments = {"value": arguments}
        tool_calls.append(
            ToolCall(
                id=str(item.get("id") or str(uuid4())[:8]),
                name=name,
                arguments=arguments,
                raw={"format": "json_tool_calls", "payload": item},
            )
        )
    return tool_calls


def _find_first_marker(text: str, markers: tuple[str, ...]) -> tuple[int, str] | None:
    lowered = text.lower()
    matches = [
        (idx, marker)
        for marker in markers
        for idx in [lowered.find(marker.lower())]
        if idx >= 0
    ]
    if not matches:
        return None
    return min(matches, key=lambda item: item[0])


def _strip_reasoning_tags(text: str) -> str:
    without_think = THINK_TAG_RE.sub("", text)
    return GEMMA_THINK_TAG_RE.sub("", without_think)


def _consume_leading_reasoning_whitespace(text: str) -> str:
    if text.startswith("\r\n"):
        return text[2:]
    if text.startswith("\n"):
        return text[1:]
    return text


def _extract_thinking_blocks(content: str) -> tuple[str, str]:
    if not content:
        return "", ""

    thinking_parts: list[str] = []

    def _replace(match: re.Match[str]) -> str:
        inner = str(match.group(1) or "").strip()
        if inner:
            thinking_parts.append(inner)
        return ""

    visible = THINK_BLOCK_RE.sub(_replace, content)
    visible = GEMMA_THINK_BLOCK_RE.sub(_replace, visible)
    visible = _strip_reasoning_tags(visible)
    thinking = "\n\n".join(part for part in thinking_parts if part)
    return visible.strip(), thinking.strip()


def _extract_inline_tool_calls(content: str) -> tuple[str, list[ToolCall]]:
    if not content:
        return "", []

    visible_parts: list[str] = []
    tool_calls: list[ToolCall] = []
    remaining = content

    while remaining:
        xml_idx = remaining.find(TOOL_CALL_OPEN)
        json_idx = remaining.find(TOOL_CALLS_OPEN)
        candidates = [(idx, kind) for idx, kind in ((xml_idx, "xml"), (json_idx, "json")) if idx >= 0]
        if not candidates:
            visible_parts.append(remaining)
            break

        start_idx, block_kind = min(candidates, key=lambda item: item[0])
        if start_idx > 0:
            visible_parts.append(remaining[:start_idx])

        open_tag = TOOL_CALL_OPEN if block_kind == "xml" else TOOL_CALLS_OPEN
        close_tag = TOOL_CALL_CLOSE if block_kind == "xml" else TOOL_CALLS_CLOSE
        close_idx = remaining.find(close_tag, start_idx)
        if close_idx < 0:
            visible_parts.append(remaining[start_idx:])
            break

        block = remaining[start_idx : close_idx + len(close_tag)]
        parsed = _parse_xml_tool_calls(block) if block_kind == "xml" else _parse_json_tool_calls(block)
        if parsed:
            tool_calls.extend(parsed)
        else:
            visible_parts.append(block)

        remaining = remaining[close_idx + len(close_tag) :]

    visible_text = "".join(visible_parts).strip()
    return visible_text, tool_calls


class _StreamingToolCallParser:
    def __init__(self) -> None:
        self._text_buffer = ""
        self._tool_buffer = ""
        self._active_block: str | None = None

    def push(self, chunk: str) -> tuple[list[str], list[ToolCall]]:
        visible_chunks: list[str] = []
        tool_calls: list[ToolCall] = []

        if self._active_block:
            self._tool_buffer += chunk
        else:
            self._text_buffer += chunk

        while True:
            if self._active_block:
                close_tag = TOOL_CALL_CLOSE if self._active_block == "xml" else TOOL_CALLS_CLOSE
                close_idx = self._tool_buffer.find(close_tag)
                if close_idx < 0:
                    break
                block = self._tool_buffer[: close_idx + len(close_tag)]
                parsed = _parse_xml_tool_calls(block) if self._active_block == "xml" else _parse_json_tool_calls(block)
                if parsed:
                    tool_calls.extend(parsed)
                else:
                    visible_chunks.append(block)
                remainder = self._tool_buffer[close_idx + len(close_tag) :]
                self._tool_buffer = ""
                self._active_block = None
                if remainder:
                    self._text_buffer += remainder
                    continue
                break

            xml_idx = self._text_buffer.find(TOOL_CALL_OPEN)
            json_idx = self._text_buffer.find(TOOL_CALLS_OPEN)
            candidates = [(idx, kind) for idx, kind in ((xml_idx, "xml"), (json_idx, "json")) if idx >= 0]
            if candidates:
                start_idx, block_kind = min(candidates, key=lambda item: item[0])
                if start_idx > 0:
                    visible_chunks.append(self._text_buffer[:start_idx])
                self._tool_buffer = self._text_buffer[start_idx:]
                self._text_buffer = ""
                self._active_block = block_kind
                continue

            flush_upto = max(0, len(self._text_buffer) - TOOL_CALL_LOOKBACK)
            if flush_upto > 0:
                visible_chunks.append(self._text_buffer[:flush_upto])
                self._text_buffer = self._text_buffer[flush_upto:]
            break

        return visible_chunks, tool_calls

    def finish(self) -> tuple[list[str], list[ToolCall]]:
        visible_chunks: list[str] = []
        tool_calls: list[ToolCall] = []

        if self._active_block and self._tool_buffer:
            parsed = _parse_xml_tool_calls(self._tool_buffer) if self._active_block == "xml" else _parse_json_tool_calls(self._tool_buffer)
            if parsed:
                tool_calls.extend(parsed)
            else:
                visible_chunks.append(self._tool_buffer)
            self._tool_buffer = ""
            self._active_block = None

        if self._text_buffer:
            visible_chunks.append(self._text_buffer)
            self._text_buffer = ""

        return visible_chunks, tool_calls


class _StreamingThinkingParser:
    def __init__(self) -> None:
        self._visible_buffer = ""
        self._thinking_buffer = ""
        self._inside_thinking = False

    def push(self, chunk: str) -> tuple[list[str], list[str]]:
        visible_chunks: list[str] = []
        thinking_chunks: list[str] = []

        if self._inside_thinking:
            self._thinking_buffer += chunk
        else:
            self._visible_buffer += chunk

        while True:
            if self._inside_thinking:
                close_match = _find_first_marker(self._thinking_buffer, THINK_CLOSE_MARKERS)
                if close_match is not None:
                    close_idx, close_marker = close_match
                    thinking_text = self._thinking_buffer[:close_idx]
                    if thinking_text:
                        thinking_chunks.append(thinking_text)
                    remainder = self._thinking_buffer[close_idx + len(close_marker) :]
                    self._thinking_buffer = ""
                    self._inside_thinking = False
                    if remainder:
                        self._visible_buffer += remainder
                        continue
                    break

                flush_upto = max(0, len(self._thinking_buffer) - THINK_TAG_LOOKBACK)
                if flush_upto > 0:
                    thinking_chunks.append(self._thinking_buffer[:flush_upto])
                    self._thinking_buffer = self._thinking_buffer[flush_upto:]
                break

            open_match = _find_first_marker(self._visible_buffer, THINK_OPEN_MARKERS)
            if open_match is not None:
                open_idx, open_marker = open_match
                if open_idx > 0:
                    visible_chunks.append(self._visible_buffer[:open_idx])
                remainder = self._visible_buffer[open_idx + len(open_marker) :]
                self._visible_buffer = ""
                self._thinking_buffer += _consume_leading_reasoning_whitespace(remainder)
                self._inside_thinking = True
                continue

            flush_upto = max(0, len(self._visible_buffer) - THINK_TAG_LOOKBACK)
            if flush_upto > 0:
                visible_chunks.append(self._visible_buffer[:flush_upto])
                self._visible_buffer = self._visible_buffer[flush_upto:]
            break

        return visible_chunks, thinking_chunks

    def finish(self) -> tuple[list[str], list[str]]:
        visible_chunks: list[str] = []
        thinking_chunks: list[str] = []

        if self._inside_thinking and self._thinking_buffer:
            thinking_chunks.append(self._thinking_buffer)
            self._thinking_buffer = ""
            self._inside_thinking = False

        if self._visible_buffer:
            visible_chunks.append(_strip_reasoning_tags(self._visible_buffer))
            self._visible_buffer = ""

        return visible_chunks, thinking_chunks


class LlamaCppProvider(BaseLLMProvider):
    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8012",
        model_alias: str = "local",
        model_path: str = "",
        ctx_size: int = 8192,
        has_mmproj: bool = False,
        emit_thinking: bool = False,
        timeout: float = 300.0,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._model_alias = model_alias
        self._model_path = model_path
        self._ctx_size = ctx_size
        self._has_mmproj = has_mmproj
        self._emit_thinking = emit_thinking
        self._timeout = timeout
        self._client = httpx.AsyncClient(base_url=self._base_url, timeout=timeout)
        self._supports_tools_cache: bool | None = None
        self._props_cache: dict[str, Any] | None = None
        self._props_cache_time: float = 0.0

    def provider_id(self) -> str:
        return "llama_cpp"

    def provider_name(self) -> str:
        return "本地"

    def get_default_model(self) -> str | None:
        return self._model_alias

    async def list_models(self) -> list[ModelInfo]:
        props = await self._fetch_props()
        caps = props.get("chat_template_caps", {}) if isinstance(props, dict) else {}
        supports_tools = bool(caps.get("supports_tools") or caps.get("supports_tool_calls"))
        self._supports_tools_cache = supports_tools
        return [
            ModelInfo(
                id=self._model_alias,
                name=f"llama.cpp: {self._model_alias}",
                provider="llama_cpp",
                context_window=self._ctx_size,
                max_output_tokens=min(4096, self._ctx_size // 2),
                supports_tools=supports_tools,
                supports_vision=self._has_mmproj,
                supports_streaming=True,
                supports_thinking=self._emit_thinking,
            )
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
        tools = await self._normalize_tools(tools)
        payload = self._build_payload(messages, tools, temperature, max_tokens, stream=False)
        start = time.perf_counter()
        resp = await self._client.post("/v1/chat/completions", json=payload, timeout=self._timeout)
        resp.raise_for_status()
        elapsed = time.perf_counter() - start
        return self._parse_response(resp.json(), elapsed)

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
        tools = await self._normalize_tools(tools)
        payload = self._build_payload(messages, tools, temperature, max_tokens, stream=True)
        start = time.perf_counter()
        total_content = ""
        total_thinking = ""
        completion_tokens = 0
        tool_calls_acc: dict[int, dict[str, Any]] = {}
        thinking_parser = _StreamingThinkingParser()
        inline_parser = _StreamingToolCallParser()
        emitted_tool_signatures: set[str] = set()

        async with self._client.stream(
            "POST", "/v1/chat/completions", json=payload, timeout=self._timeout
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

                content = delta.get("content", "")
                if content:
                    visible_segments, thinking_segments = thinking_parser.push(content)
                    for thinking_chunk in thinking_segments:
                        normalized_thinking = str(thinking_chunk or "")
                        if not normalized_thinking:
                            continue
                        total_thinking += normalized_thinking
                        if self._emit_thinking:
                            yield StreamEvent(type=StreamEventType.THINKING_DELTA, content=normalized_thinking)
                    for segment in visible_segments:
                        visible_chunks, inline_tool_calls = inline_parser.push(segment)
                        for visible_chunk in visible_chunks:
                            if not visible_chunk:
                                continue
                            total_content += visible_chunk
                            completion_tokens += 1
                            yield StreamEvent(type=StreamEventType.TEXT_DELTA, content=visible_chunk)
                        for tool_call in inline_tool_calls:
                            signature = _tool_call_signature(tool_call)
                            if signature in emitted_tool_signatures:
                                continue
                            emitted_tool_signatures.add(signature)
                            yield StreamEvent(type=StreamEventType.TOOL_CALL_START, tool_call=tool_call)
                            yield StreamEvent(type=StreamEventType.TOOL_CALL_END, tool_call=tool_call)

                for tc in delta.get("tool_calls", []):
                    idx = tc.get("index", 0)
                    if idx not in tool_calls_acc:
                        tool_calls_acc[idx] = {
                            "id": tc.get("id", ""),
                            "name": "",
                            "arguments": "",
                        }
                    func = tc.get("function", {})
                    if tc.get("id"):
                        tool_calls_acc[idx]["id"] = tc["id"]
                    if func.get("name"):
                        tool_calls_acc[idx]["name"] = func["name"]
                    if func.get("arguments"):
                        tool_calls_acc[idx]["arguments"] += func["arguments"]
                        # 实时发射参数增量，让 QueryEngine 可以流式解析文档内容
                        yield StreamEvent(
                            type=StreamEventType.TOOL_CALL_DELTA,
                            content=func["arguments"],
                            tool_call=ToolCall(
                                id=tool_calls_acc[idx]["id"] or str(uuid4())[:8],
                                name=tool_calls_acc[idx]["name"],
                                arguments={},
                            ),
                        )

        trailing_visible_from_thinking, trailing_thinking = thinking_parser.finish()
        for thinking_chunk in trailing_thinking:
            normalized_thinking = str(thinking_chunk or "")
            if not normalized_thinking:
                continue
            total_thinking += normalized_thinking
            if self._emit_thinking:
                yield StreamEvent(type=StreamEventType.THINKING_DELTA, content=normalized_thinking)
        for segment in trailing_visible_from_thinking:
            visible_chunks, inline_tool_calls = inline_parser.push(segment)
            for visible_chunk in visible_chunks:
                if not visible_chunk:
                    continue
                total_content += visible_chunk
                completion_tokens += 1
                yield StreamEvent(type=StreamEventType.TEXT_DELTA, content=visible_chunk)
            for tool_call in inline_tool_calls:
                signature = _tool_call_signature(tool_call)
                if signature in emitted_tool_signatures:
                    continue
                emitted_tool_signatures.add(signature)
                yield StreamEvent(type=StreamEventType.TOOL_CALL_START, tool_call=tool_call)
                yield StreamEvent(type=StreamEventType.TOOL_CALL_END, tool_call=tool_call)

        trailing_visible, trailing_inline_tool_calls = inline_parser.finish()
        for visible_chunk in trailing_visible:
            if not visible_chunk:
                continue
            total_content += visible_chunk
            completion_tokens += 1
            yield StreamEvent(type=StreamEventType.TEXT_DELTA, content=visible_chunk)
        for tool_call in trailing_inline_tool_calls:
            signature = _tool_call_signature(tool_call)
            if signature in emitted_tool_signatures:
                continue
            emitted_tool_signatures.add(signature)
            yield StreamEvent(type=StreamEventType.TOOL_CALL_START, tool_call=tool_call)
            yield StreamEvent(type=StreamEventType.TOOL_CALL_END, tool_call=tool_call)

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
            signature = _tool_call_signature(tool_call)
            if signature in emitted_tool_signatures:
                continue
            emitted_tool_signatures.add(signature)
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
            resp = await self._client.get("/health")
            resp.raise_for_status()
            props = await self._fetch_props()
            caps = props.get("chat_template_caps", {}) if isinstance(props, dict) else {}
            self._supports_tools_cache = bool(caps.get("supports_tools") or caps.get("supports_tool_calls"))
            return {
                "ok": True,
                "provider": "llama_cpp",
                "endpoint": self._base_url,
                "model_alias": self._model_alias,
                "chat_template": props.get("chat_template") if isinstance(props, dict) else None,
                "chat_template_caps": caps,
                "supports_tools": bool(caps.get("supports_tools") or caps.get("supports_tool_calls")),
            }
        except Exception as exc:
            return {
                "ok": False,
                "provider": "llama_cpp",
                "endpoint": self._base_url,
                "error": str(exc),
            }

    def supports_tools(self, model: str | None = None) -> bool:
        del model
        return True if self._supports_tools_cache is None else self._supports_tools_cache

    async def resolve_tool_support(self, model: str | None = None) -> bool:
        del model
        props = await self._fetch_props()
        caps = props.get("chat_template_caps", {}) if isinstance(props, dict) else {}
        supports_tools = bool(caps.get("supports_tools") or caps.get("supports_tool_calls"))
        self._supports_tools_cache = supports_tools
        return supports_tools

    def supports_vision(self, model: str | None = None) -> bool:
        return self._has_mmproj

    def get_context_window(self, model: str | None = None) -> int:
        return self._ctx_size

    # ── 内部方法 ──

    async def _fetch_props(self) -> dict[str, Any]:
        """Fetch /props with 120s cache."""
        now = time.perf_counter()
        if self._props_cache is not None and (now - self._props_cache_time) < 120:
            return self._props_cache
        try:
            resp = await self._client.get("/props")
            resp.raise_for_status()
            data = resp.json()
            self._props_cache = data if isinstance(data, dict) else {}
            self._props_cache_time = now
            return self._props_cache
        except Exception:
            return self._props_cache or {}

    async def _normalize_tools(self, tools: list[ToolDefinition] | None) -> list[ToolDefinition] | None:
        if not tools:
            return tools

        props = await self._fetch_props()
        caps = props.get("chat_template_caps", {}) if isinstance(props, dict) else {}
        supports_tools = bool(caps.get("supports_tools") or caps.get("supports_tool_calls"))
        self._supports_tools_cache = supports_tools
        if supports_tools:
            return tools

        logger.warning(
            "Ignoring tools for llama.cpp because current chat template does not support them: template=%s caps=%s",
            props.get("chat_template") if isinstance(props, dict) else None,
            caps,
        )
        return None

    def _build_payload(
        self,
        messages: list[ChatMessage],
        tools: list[ToolDefinition] | None,
        temperature: float,
        max_tokens: int | None,
        stream: bool,
    ) -> dict[str, Any]:
        formatted: list[dict[str, Any]] = []
        for msg in messages:
            m: dict[str, Any] = {"role": msg.role, "content": msg.content}

            # 图片（多模态，需要 mmproj）
            if msg.images and self._has_mmproj:
                parts: list[dict[str, Any]] = []
                if msg.content:
                    parts.append({"type": "text", "text": msg.content})
                for img in msg.images:
                    data_url = img.get("data_url") or img.get("data", "")
                    parts.append({"type": "image_url", "image_url": {"url": data_url}})
                m["content"] = parts

            # assistant 携带 tool_calls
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

            # tool 结果
            if msg.tool_call_id:
                m["tool_call_id"] = msg.tool_call_id

            formatted.append(m)

        payload: dict[str, Any] = {
            "model": self._model_alias,
            "messages": formatted,
            "temperature": temperature,
            "stream": stream,
        }
        if max_tokens and max_tokens > 0:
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
            payload["tool_choice"] = "auto"
        return payload

    def _parse_response(self, data: dict[str, Any], elapsed: float) -> ChatResponse:
        choices = data.get("choices", [])
        if not choices:
            return ChatResponse(content="", model=self._model_alias)

        choice = choices[0]
        msg = choice.get("message", {})
        content = msg.get("content", "") or ""
        content, thinking = _extract_thinking_blocks(content)
        content, inline_tool_calls = _extract_inline_tool_calls(content)

        tool_calls: list[ToolCall] = []
        seen_signatures: set[str] = set()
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
            seen_signatures.add(_tool_call_signature(tool_calls[-1]))

        for tool_call in inline_tool_calls:
            signature = _tool_call_signature(tool_call)
            if signature in seen_signatures:
                continue
            seen_signatures.add(signature)
            tool_calls.append(tool_call)

        usage_data = data.get("usage", {})
        prompt_tokens = usage_data.get("prompt_tokens", 0)
        completion_tokens = usage_data.get("completion_tokens", 0)
        tps = (completion_tokens / elapsed) if elapsed > 0 else None

        return ChatResponse(
            content=content,
            tool_calls=tool_calls,
            thinking=thinking if self._emit_thinking and thinking else None,
            usage=UsageStats(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=prompt_tokens + completion_tokens,
                tokens_per_second=round(tps, 2) if tps else None,
                generation_seconds=round(elapsed, 2),
            ),
            model=self._model_alias,
            finish_reason="tool_calls" if tool_calls else choice.get("finish_reason", "stop"),
            raw=data,
        )

    async def close(self) -> None:
        await self._client.aclose()
