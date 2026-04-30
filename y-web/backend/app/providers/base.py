"""
BaseLLMProvider — 多模型 Provider 统一抽象层

参考 Claude Code 的 QueryEngine 设计，所有 LLM Provider 必须实现此接口。
支持：Ollama（默认本地）、llama.cpp、OpenAI 兼容、Anthropic Claude 等。
"""
from __future__ import annotations

import json
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Literal


class Role(str, Enum):
    SYSTEM = "system"
    USER = "user"
    ASSISTANT = "assistant"
    TOOL = "tool"


@dataclass(slots=True)
class ModelInfo:
    """模型元信息"""
    id: str                                    # e.g. "qwen3:32b", "gpt-4o", "claude-sonnet-4-20250514"
    name: str                                  # 显示名称
    provider: str                              # provider 标识 e.g. "ollama", "openai", "anthropic"
    context_window: int = 8192                 # 上下文窗口大小
    max_output_tokens: int = 4096              # 最大输出 token
    supports_tools: bool = False               # 是否支持 function calling / tool_use
    supports_vision: bool = False              # 是否支持图片输入
    supports_streaming: bool = True            # 是否支持流式输出
    supports_thinking: bool = False            # 是否支持思考过程输出


@dataclass(slots=True)
class ToolDefinition:
    """传给 LLM 的工具定义（OpenAI function calling 格式）"""
    name: str
    description: str
    parameters: dict[str, Any]                 # JSON Schema


@dataclass(slots=True)
class ToolCall:
    """LLM 返回的工具调用"""
    id: str                                    # tool call id
    name: str                                  # 工具名称
    arguments: dict[str, Any]                  # 参数
    raw: dict[str, Any] = field(default_factory=dict)  # 原始数据


@dataclass(slots=True)
class ChatMessage:
    """统一消息格式"""
    role: str                                  # system / user / assistant / tool
    content: str = ""
    name: str | None = None                    # tool name (for role=tool)
    tool_call_id: str | None = None            # 对应的 tool_call id
    tool_calls: list[ToolCall] = field(default_factory=list)
    images: list[dict[str, Any]] = field(default_factory=list)  # 图片附件
    thinking: str | None = None                # 思考过程

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"role": self.role, "content": self.content}
        if self.name:
            d["name"] = self.name
        if self.tool_call_id:
            d["tool_call_id"] = self.tool_call_id
        if self.tool_calls:
            d["tool_calls"] = [
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {"name": tc.name, "arguments": json.dumps(tc.arguments, ensure_ascii=False)},
                }
                for tc in self.tool_calls
            ]
        return d


@dataclass(slots=True)
class UsageStats:
    """Token 使用统计"""
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    tokens_per_second: float | None = None
    generation_seconds: float | None = None


@dataclass(slots=True)
class ChatResponse:
    """完整的聊天响应"""
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    thinking: str | None = None
    usage: UsageStats = field(default_factory=UsageStats)
    model: str = ""
    finish_reason: str = "stop"                # stop / tool_calls / length
    raw: dict[str, Any] = field(default_factory=dict)

    @property
    def has_tool_calls(self) -> bool:
        return len(self.tool_calls) > 0


class StreamEventType(str, Enum):
    TEXT_DELTA = "text_delta"                   # 文本增量
    THINKING_DELTA = "thinking_delta"          # 思考过程增量
    TOOL_CALL_START = "tool_call_start"        # 工具调用开始
    TOOL_CALL_DELTA = "tool_call_delta"        # 工具调用参数增量
    TOOL_CALL_END = "tool_call_end"            # 工具调用结束
    USAGE = "usage"                            # 使用统计
    DONE = "done"                              # 完成
    ERROR = "error"                            # 错误


@dataclass(slots=True)
class StreamEvent:
    """流式事件"""
    type: str                                  # StreamEventType
    content: str = ""
    tool_call: ToolCall | None = None
    usage: UsageStats | None = None
    error: str | None = None
    raw: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"type": self.type}
        if self.content:
            d["content"] = self.content
        if self.tool_call:
            d["tool_call"] = {
                "id": self.tool_call.id,
                "name": self.tool_call.name,
                "arguments": self.tool_call.arguments,
            }
        if self.usage:
            d["usage"] = {
                "prompt_tokens": self.usage.prompt_tokens,
                "completion_tokens": self.usage.completion_tokens,
                "total_tokens": self.usage.total_tokens,
                "tokens_per_second": self.usage.tokens_per_second,
            }
        if self.error:
            d["error"] = self.error
        return d


class BaseLLMProvider(ABC):
    """
    LLM Provider 基类。

    所有 Provider（Ollama、llama.cpp、OpenAI、Anthropic...）必须实现此接口。
    设计原则：
    1. 统一的消息格式（ChatMessage）
    2. 统一的工具调用协议（ToolDefinition → ToolCall）
    3. 统一的流式事件（StreamEvent）
    4. Provider 负责将统一格式转换为各自 API 的格式
    """

    @abstractmethod
    def provider_id(self) -> str:
        """Provider 唯一标识 e.g. 'ollama', 'openai', 'anthropic'"""
        ...

    @abstractmethod
    def provider_name(self) -> str:
        """Provider 显示名称"""
        ...

    @abstractmethod
    async def list_models(self) -> list[ModelInfo]:
        """列出可用模型"""
        ...

    @abstractmethod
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
        """同步聊天（等待完整响应）"""
        ...

    @abstractmethod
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
        """流式聊天"""
        ...

    @abstractmethod
    async def health_check(self) -> dict[str, Any]:
        """健康检查"""
        ...

    def get_default_model(self) -> str | None:
        """获取默认模型 ID"""
        return None

    def supports_tools(self, model: str | None = None) -> bool:
        """该模型是否支持工具调用"""
        return False

    async def resolve_tool_support(self, model: str | None = None) -> bool:
        """解析本次请求是否可用工具，默认退化为同步能力判断。"""
        return self.supports_tools(model)

    def supports_vision(self, model: str | None = None) -> bool:
        """该模型是否支持图片"""
        return False

    def get_context_window(self, model: str | None = None) -> int:
        """获取上下文窗口大小"""
        return 8192
