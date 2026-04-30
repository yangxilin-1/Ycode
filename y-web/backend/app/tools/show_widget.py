"""网页可视化工具 — 生成适合前端展示的小组件/图表"""
from __future__ import annotations

from typing import Any

from .base import BaseTool, PermissionLevel, ToolContext, ToolResult


SUPPORTED_WIDGET_TYPES = {"metric", "table", "bar_chart", "timeline", "list"}


class ShowWidgetTool(BaseTool):
    @property
    def name(self) -> str:
        return "show_widget"

    @property
    def description(self) -> str:
        return (
            "在聊天界面中渲染可视化组件。支持：表格(table)、柱状图(bar_chart)、指标卡(metric)、时间线(timeline)、列表(list)。\n"
            "**应该调用的场景：**\n"
            "- 用户说「做个表」「列个表格」「对比一下」→ 用 table\n"
            "- 用户说「画个图」「柱状图」「饼图」「折线图」「可视化」→ 用 bar_chart\n"
            "- 用户说「展示一个数据」「关键指标」→ 用 metric\n"
            "- 用户说「时间线」「发展历程」「演进过程」→ 用 timeline\n"
            "- 当你觉得数据用图表展示比纯文字更清晰时，主动使用\n"
            "**不需要调用的场景：**\n"
            "- 简单的文字回答就够了\n"
            "- 数据量太少（1-2 条数据不需要可视化）"
        )

    @property
    def parameters(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "widget_type": {
                    "type": "string",
                    "enum": sorted(SUPPORTED_WIDGET_TYPES),
                    "description": "Type of widget to render",
                },
                "title": {
                    "type": "string",
                    "description": "Widget title",
                },
                "description": {
                    "type": "string",
                    "description": "Short helper text for the widget",
                },
                "value": {
                    "type": "string",
                    "description": "Primary value for metric widgets",
                },
                "unit": {
                    "type": "string",
                    "description": "Optional unit suffix for metric widgets",
                },
                "columns": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional columns for table widgets",
                },
                "items": {
                    "type": "array",
                    "items": {"type": "object"},
                    "description": "Rows or points used by table, bar chart, timeline, and list widgets",
                },
            },
            "required": ["widget_type", "title"],
        }

    @property
    def permission_level(self) -> PermissionLevel:
        return PermissionLevel.AUTO

    def get_display_name(self) -> str:
        return "图表与可视化"

    def get_icon(self) -> str:
        return "chart"

    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        del context
        widget_type = str(arguments.get("widget_type") or "").strip().lower()
        title = str(arguments.get("title") or "").strip()
        description = str(arguments.get("description") or "").strip()
        value = str(arguments.get("value") or "").strip()
        unit = str(arguments.get("unit") or "").strip()
        columns = [str(item).strip() for item in arguments.get("columns") or [] if str(item).strip()]
        raw_items = arguments.get("items") or []
        items = [item for item in raw_items if isinstance(item, dict)]

        if widget_type not in SUPPORTED_WIDGET_TYPES:
            return ToolResult(success=False, error=f"Unsupported widget type: {widget_type}")
        if not title:
            return ToolResult(success=False, error="Widget title cannot be empty")

        widget = {
            "widget_type": widget_type,
            "title": title,
            "description": description,
            "value": value,
            "unit": unit,
            "columns": columns,
            "items": items,
        }

        summary = self._build_summary(widget)
        return ToolResult(
            success=True,
            output=summary,
            data={"widget": widget},
            display={"type": "widget", "widget": widget},
        )

    def _build_summary(self, widget: dict[str, Any]) -> str:
        widget_type = widget["widget_type"]
        title = widget["title"]
        items = widget.get("items") or []

        if widget_type == "metric":
            value = str(widget.get("value") or "-")
            unit = str(widget.get("unit") or "")
            return f"已生成指标卡《{title}》：{value}{unit}"
        if widget_type == "table":
            return f"已生成表格《{title}》，共 {len(items)} 行。"
        if widget_type == "bar_chart":
            return f"已生成柱状图《{title}》，共 {len(items)} 个数据项。"
        if widget_type == "timeline":
            return f"已生成时间线《{title}》，共 {len(items)} 个节点。"
        return f"已生成列表组件《{title}》，共 {len(items)} 项。"
