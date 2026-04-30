"""
BaseTool — 工具系统基类

参考 Claude Code 的 Tool 架构设计。
每个工具定义：名称、描述、参数 Schema、权限级别、执行逻辑。
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from enum import Enum
from typing import Any


class PermissionLevel(str, Enum):
    """工具权限级别"""
    AUTO = "auto"              # 自动执行，无需用户确认
    CONFIRM = "confirm"        # 每次执行前需要用户确认
    DANGEROUS = "dangerous"    # 危险操作，需要明确警告


@dataclass(slots=True)
class ToolContext:
    """工具执行上下文"""
    conversation_id: str = ""
    workspace_dir: str = ""         # 当前工作目录
    user_id: str = ""
    session_id: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class ToolResult:
    """工具执行结果"""
    success: bool = True
    output: str = ""                 # 主要输出（文本形式，送回 LLM）
    data: dict[str, Any] = field(default_factory=dict)   # 结构化数据
    error: str = ""
    display: dict[str, Any] = field(default_factory=dict)  # 前端展示数据

    def to_llm_text(self) -> str:
        """转换为发送给 LLM 的文本"""
        if not self.success:
            return f"Error: {self.error}"
        return self.output

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {
            "success": self.success,
            "output": self.output,
        }
        if self.error:
            d["error"] = self.error
        if self.data:
            d["data"] = self.data
        if self.display:
            d["display"] = self.display
        return d


class BaseTool(ABC):
    """
    工具基类。所有工具必须实现此接口。

    工具被注册后，其 name / description / parameters 会被序列化为
    OpenAI function calling 格式传给 LLM。
    """

    @property
    @abstractmethod
    def name(self) -> str:
        """工具名称（唯一标识符，snake_case）"""
        ...

    @property
    @abstractmethod
    def description(self) -> str:
        """工具描述（给 LLM 看的，说明用途和使用场景）"""
        ...

    @property
    @abstractmethod
    def parameters(self) -> dict[str, Any]:
        """参数的 JSON Schema"""
        ...

    @property
    def permission_level(self) -> PermissionLevel:
        """权限级别，默认自动执行"""
        return PermissionLevel.AUTO

    @abstractmethod
    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        """执行工具"""
        ...

    def get_display_name(self) -> str:
        """前端展示名称"""
        return self.name.replace("_", " ").title()

    def get_icon(self) -> str:
        """前端图标标识"""
        return "tool"

    def to_tool_definition(self) -> dict[str, Any]:
        """转换为 LLM 工具定义格式"""
        from ..providers.base import ToolDefinition

        return {
            "name": self.name,
            "description": self.description,
            "parameters": self.parameters,
        }
