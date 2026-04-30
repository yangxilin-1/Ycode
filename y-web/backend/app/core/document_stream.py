"""
document_stream — 文档流式写入追踪器

从 query_engine.py 提取。
截获 write_document 工具的流式 JSON 参数，
实时提取 title/content 字段，发送 document_start/document_delta 事件。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class EngineEvent:
    """查询引擎输出的事件。"""
    type: str
    data: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"type": self.type, **self.data}


class DocumentStreamTracker:
    """
    从流式 JSON 工具参数中提取 write_document 的 title 和 content 字段，
    实时发送 document_start / document_delta 事件。

    LLM 生成的参数 JSON 大致为：
      {"title": "报告标题", "content": "<h2>第一章</h2><p>...", "document_type": "report"}

    本 tracker 用简单的状态机识别 "content" 字段值的开始和结束，
    将其中的字符串片段实时转发为 document_delta 事件。
    """

    def __init__(self) -> None:
        self._buffer = ""
        self.started = False
        self._in_content = False
        self._in_title = False
        self._title = ""
        self._doc_type = ""
        self._escape_next = False
        self._field_scan_pos = 0

    def feed(self, delta: str) -> list[EngineEvent]:
        """接收一段 JSON 增量文本，返回要发出的事件列表。"""
        events: list[EngineEvent] = []
        self._buffer += delta

        for ch in delta:
            if self._escape_next:
                if self._in_content:
                    if ch == "n":
                        events.append(EngineEvent("document_delta", {"content": "\n"}))
                    elif ch == "t":
                        events.append(EngineEvent("document_delta", {"content": "\t"}))
                    elif ch == '"':
                        events.append(EngineEvent("document_delta", {"content": '"'}))
                    elif ch == "\\":
                        events.append(EngineEvent("document_delta", {"content": "\\"}))
                    elif ch == "/":
                        events.append(EngineEvent("document_delta", {"content": "/"}))
                    else:
                        events.append(EngineEvent("document_delta", {"content": ch}))
                elif self._in_title:
                    if ch == '"':
                        self._title += '"'
                    else:
                        self._title += ch
                self._escape_next = False
                continue

            if ch == "\\" and (self._in_content or self._in_title):
                self._escape_next = True
                continue

            if self._in_content:
                if ch == '"':
                    self._in_content = False
                else:
                    events.append(EngineEvent("document_delta", {"content": ch}))
                continue

            if self._in_title:
                if ch == '"':
                    self._in_title = False
                else:
                    self._title += ch
                continue

            if ch == '"':
                buf = self._buffer
                content_markers = ['"content": "', '"content":"']
                for marker in content_markers:
                    if buf.endswith(marker):
                        self._in_content = True
                        if not self.started:
                            self.started = True
                            events.append(EngineEvent("document_start", {
                                "title": self._title or "",
                                "document_type": self._doc_type or "other",
                            }))
                        break

                title_markers = ['"title": "', '"title":"']
                for marker in title_markers:
                    if buf.endswith(marker):
                        self._in_title = True
                        self._title = ""
                        break

                doc_type_markers = ['"document_type": "', '"document_type":"']
                for marker in doc_type_markers:
                    if buf.endswith(marker):
                        self._in_title = False
                        break

        return events
