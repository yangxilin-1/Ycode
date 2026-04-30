"""
ToolRegistry — 工具注册表

管理所有可用的工具，提供工具查找和序列化。
"""
from __future__ import annotations

import logging
from typing import Any

from ..providers.base import ToolDefinition
from .base import BaseTool

logger = logging.getLogger(__name__)

_global_registry: ToolRegistry | None = None

WEB_PROFILE = "web"

WEB_TOOLSET: tuple[str, ...] = (
    "knowledge_search",
    "weather_fetch",
    "smart_search",
    "web_fetch",
    "create_file",
    "write_document",
    "show_widget",
)

PROFILE_INFO: dict[str, str] = {
    "id": WEB_PROFILE,
    "label": "Claude Web",
    "description": "面向网页聊天的 Agent。保留 Claude Code 的工具思路，但只提供适合 Web 的信息获取、文件生成与可视化能力。",
}

TOOL_GROUPS: tuple[dict[str, Any], ...] = (
    {
        "id": "information",
        "label": "信息获取工具",
        "description": "需要最新资料、网页内容或视觉参考时使用。",
        "accent": "blue",
        "tool_names": ["knowledge_search", "weather_fetch", "smart_search", "web_fetch"],
    },
    {
        "id": "creation",
        "label": "内容与可视化工具",
        "description": "把结果沉淀成文件、表格、图表或网页组件。",
        "accent": "mint",
        "tool_names": ["create_file", "write_document", "show_widget"],
    },
)

TOOL_TO_GROUP = {
    tool_name: group["id"]
    for group in TOOL_GROUPS
    for tool_name in group["tool_names"]
}


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, BaseTool] = {}
        self.profile = WEB_PROFILE

    def register(self, tool: BaseTool) -> None:
        self._tools[tool.name] = tool
        logger.info("Registered tool: %s", tool.name)

    def get(self, name: str) -> BaseTool | None:
        return self._tools.get(name)

    def list_tools(self) -> list[BaseTool]:
        return list(self._tools.values())

    def list_names(self) -> list[str]:
        return list(self._tools.keys())

    def to_tool_definitions(self, names: list[str] | None = None) -> list[ToolDefinition]:
        """将工具转为 LLM ToolDefinition 列表"""
        tools = self._tools.values() if names is None else [self._tools[n] for n in names if n in self._tools]
        return [
            ToolDefinition(name=t.name, description=t.description, parameters=t.parameters)
            for t in tools
        ]

    def to_info_list(self) -> list[dict[str, Any]]:
        """返回前端展示用的工具信息"""
        return [
            {
                "name": t.name,
                "display_name": t.get_display_name(),
                "description": t.description,
                "icon": t.get_icon(),
                "permission": t.permission_level.value,
                "group": TOOL_TO_GROUP.get(t.name, "misc"),
            }
            for t in self._tools.values()
        ]

    def grouped_info(self) -> list[dict[str, Any]]:
        tools_by_name = {tool["name"]: tool for tool in self.to_info_list()}
        groups: list[dict[str, Any]] = []
        for group in TOOL_GROUPS:
            groups.append(
                {
                    "id": group["id"],
                    "label": group["label"],
                    "description": group["description"],
                    "accent": group["accent"],
                    "tools": [tools_by_name[name] for name in group["tool_names"] if name in tools_by_name],
                }
            )
        return groups

    def profile_info(self) -> dict[str, Any]:
        return {
            "id": PROFILE_INFO["id"],
            "label": PROFILE_INFO["label"],
            "description": PROFILE_INFO["description"],
            "tool_names": self.list_names(),
        }


def get_profile_tool_names() -> tuple[str, ...]:
    return WEB_TOOLSET


def _register_builtin_tools(
    registry: ToolRegistry,
    tool_names: tuple[str, ...],
    *,
    vector_store: Any = None,
    attachment_service: Any = None,
) -> None:
    from .knowledge_search import KnowledgeSearchTool
    from .weather_fetch import WeatherFetchTool
    from .smart_search import SmartSearchTool
    from .web_fetch import WebFetchTool
    from .create_file import CreateFileTool
    from .write_document import WriteDocumentTool
    from .show_widget import ShowWidgetTool

    # 工具构造参数映射：需要运行时依赖的工具在此注入
    tool_kwargs: dict[str, dict[str, Any]] = {
        "knowledge_search": {"vector_store": vector_store},
        "create_file": {"attachment_service": attachment_service},
        "write_document": {"attachment_service": attachment_service},
    }

    factories: dict[str, type[BaseTool]] = {
        "knowledge_search": KnowledgeSearchTool,
        "weather_fetch": WeatherFetchTool,
        "smart_search": SmartSearchTool,
        "web_fetch": WebFetchTool,
        "create_file": CreateFileTool,
        "write_document": WriteDocumentTool,
        "show_widget": ShowWidgetTool,
    }

    for name in tool_names:
        factory = factories.get(name)
        if factory is None:
            logger.warning("Unknown tool in profile %s: %s", registry.profile, name)
            continue
        kwargs = tool_kwargs.get(name, {})
        registry.register(factory(**kwargs))


def create_default_registry(
    *,
    vector_store: Any = None,
    attachment_service: Any = None,
) -> ToolRegistry:
    """创建纯网页端工具注册表，通过构造函数注入运行时依赖。"""
    registry = ToolRegistry()
    _register_builtin_tools(
        registry,
        get_profile_tool_names(),
        vector_store=vector_store,
        attachment_service=attachment_service,
    )
    return registry


def get_tool_registry() -> ToolRegistry:
    global _global_registry
    if _global_registry is None:
        _global_registry = create_default_registry()
    return _global_registry
