"""网页文件创建工具 — 生成可下载的文档、代码文件和数据文件"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from pathlib import Path
from typing import Any

from docx import Document as DocxDocument
from openpyxl import Workbook

from ..attachment_service import AttachmentService
from .base import BaseTool, PermissionLevel, ToolContext, ToolResult


PLAIN_TEXT_TYPES = {
    "txt": ("text/plain", ".txt"),
    "md": ("text/markdown", ".md"),
    "html": ("text/html", ".html"),
    "json": ("application/json", ".json"),
    "csv": ("text/csv", ".csv"),
    "js": ("text/javascript", ".js"),
    "ts": ("text/plain", ".ts"),
    "jsx": ("text/plain", ".jsx"),
    "tsx": ("text/plain", ".tsx"),
    "vue": ("text/plain", ".vue"),
    "css": ("text/css", ".css"),
    "py": ("text/x-python", ".py"),
    "sql": ("text/plain", ".sql"),
}

STRUCTURED_TYPES = {
    "docx": (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".docx",
    ),
    "xlsx": (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xlsx",
    ),
}

SUPPORTED_FILE_TYPES = tuple(sorted((*PLAIN_TEXT_TYPES.keys(), *STRUCTURED_TYPES.keys())))
OUTPUT_ONLY_FILLER_PATTERN = re.compile(
    r"(?:帮我|给我|请|请帮我|麻烦你|生成|导出|输出|创建|制作|做|做成|整理成|保存为|下载|"
    r"一个|一份|一张|个|份|张|excel|xlsx|csv|表格|表|文件|工作表|\s|，|。|,|\.|!|！|？|\?)+",
    re.IGNORECASE,
)


class CreateFileTool(BaseTool):
    def __init__(self, attachment_service: AttachmentService | None = None) -> None:
        self._attachment_service = attachment_service

    @property
    def name(self) -> str:
        return "create_file"

    @property
    def description(self) -> str:
        return (
            "创建可下载文件（代码文件、CSV、Excel、JSON、Word 等）。\n"
            "**应该调用的场景：**\n"
            "- 用户说「生成一个文件」「导出数据」「下载 Excel/CSV」\n"
            "- 用户要求生成代码文件（.py, .js, .ts 等）\n"
            "- 用户要求把数据整理成表格文件\n"
            "**不需要调用的场景：**\n"
            "- 用户只是问问题，不需要下载文件\n"
            "- 用户只说「生成 Excel/CSV」但没提供主题、字段、数据或来源；这种情况应先追问，不要编造模拟数据\n"
            "- 正式文档请用 write_document（生成 .docx 带格式）\n"
            "文件生成后可在网页端直接下载。"
        )

    @property
    def parameters(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": "Human-friendly title for the file",
                },
                "file_type": {
                    "type": "string",
                    "enum": list(SUPPORTED_FILE_TYPES),
                    "description": "Desired file type",
                },
                "content": {
                    "type": "string",
                    "description": "Main file content. For xlsx/csv it can be CSV-like text; for code files it is the code.",
                },
                "structured_data": {
                    "description": "Optional structured rows for csv/xlsx/json export",
                    "anyOf": [
                        {"type": "array", "items": {"type": "object"}},
                        {"type": "array", "items": {"type": "array"}},
                        {"type": "object"},
                    ],
                },
                "file_name": {
                    "type": "string",
                    "description": "Optional exact filename including extension",
                },
            },
            "required": ["title", "file_type", "content"],
        }

    @property
    def permission_level(self) -> PermissionLevel:
        return PermissionLevel.AUTO

    def get_display_name(self) -> str:
        return "文件创建"

    def get_icon(self) -> str:
        return "file-plus"

    def set_attachment_service(self, attachment_service: AttachmentService) -> None:
        self._attachment_service = attachment_service

    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        if self._attachment_service is None:
            return ToolResult(success=False, error="Attachment service not initialized")

        title = str(arguments.get("title") or "").strip()
        file_type = str(arguments.get("file_type") or "").strip().lower()
        content = str(arguments.get("content") or "")
        structured_data = arguments.get("structured_data")
        requested_file_name = str(arguments.get("file_name") or "").strip()

        if not title:
            return ToolResult(success=False, error="File title cannot be empty")
        if file_type not in SUPPORTED_FILE_TYPES:
            return ToolResult(success=False, error=f"Unsupported file type: {file_type}")
        clarification_error = self._validate_generation_request(
            file_type=file_type,
            content=content,
            structured_data=structured_data,
            user_input=str(context.metadata.get("user_input") or ""),
        )
        if clarification_error:
            return ToolResult(success=False, error=clarification_error)

        media_type, suffix = self._resolve_file_meta(file_type)
        file_name = requested_file_name or f"{self._slugify(title)}{suffix}"

        try:
            payload, extracted_text = self._build_payload(
                file_type=file_type,
                title=title,
                content=content,
                structured_data=structured_data,
            )
        except Exception as exc:
            return ToolResult(success=False, error=f"Failed to create file payload: {exc}")

        if not payload:
            return ToolResult(success=False, error="Generated file content is empty")

        attachment = self._attachment_service.prepare_document_upload(
            file_name=file_name,
            media_type=media_type,
            payload=payload,
            conversation_id=context.conversation_id,
        )

        preview_text = str(attachment.get("preview_text") or extracted_text[:160]).strip()
        output = (
            f"已创建文件《{title}》\n"
            f"类型: {file_type}\n"
            f"文件名: {file_name}\n"
            f"下载地址: {attachment.get('content_url') or ''}"
        )

        return ToolResult(
            success=True,
            output=output,
            data={"attachment": attachment, "title": title, "file_type": file_type},
            display={
                "type": "file_artifact",
                "artifact": {
                    "title": title,
                    "file_type": file_type,
                    "file_name": file_name,
                    "media_type": media_type,
                    "content_url": attachment.get("content_url"),
                    "attachment_id": attachment.get("attachment_id"),
                    "preview_text": preview_text,
                    "char_count": int(attachment.get("char_count") or len(extracted_text)),
                },
            },
        )

    def _resolve_file_meta(self, file_type: str) -> tuple[str, str]:
        if file_type in PLAIN_TEXT_TYPES:
            return PLAIN_TEXT_TYPES[file_type]
        return STRUCTURED_TYPES[file_type]

    def _build_payload(
        self,
        *,
        file_type: str,
        title: str,
        content: str,
        structured_data: Any,
    ) -> tuple[bytes, str]:
        if file_type in {"json"}:
            payload_obj = structured_data if structured_data is not None else self._safe_json_payload(content)
            rendered = json.dumps(payload_obj, ensure_ascii=False, indent=2)
            return rendered.encode("utf-8"), rendered

        if file_type in {"csv"}:
            rendered = self._render_csv(content, structured_data)
            return rendered.encode("utf-8"), rendered

        if file_type in {"xlsx"}:
            payload = self._render_xlsx(content, structured_data)
            preview = self._preview_tabular(content, structured_data)
            return payload, preview

        if file_type == "docx":
            payload = self._render_docx(title, content)
            return payload, content

        return content.encode("utf-8"), content

    def _render_docx(self, title: str, content: str) -> bytes:
        document = DocxDocument()
        document.add_heading(title, level=1)
        blocks = [block.strip() for block in re.split(r"\n\s*\n", content) if block.strip()]
        if not blocks:
            blocks = [content.strip()]
        for block in blocks:
            document.add_paragraph(block)
        stream = io.BytesIO()
        document.save(stream)
        return stream.getvalue()

    def _render_xlsx(self, content: str, structured_data: Any) -> bytes:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Sheet1"

        rows = self._normalize_rows(content, structured_data)
        if rows and isinstance(rows[0], dict):
            headers = list(rows[0].keys())
            sheet.append(headers)
            for row in rows:
                sheet.append([row.get(header, "") for header in headers])
        else:
            for row in rows:
                sheet.append(list(row))

        stream = io.BytesIO()
        workbook.save(stream)
        return stream.getvalue()

    def _render_csv(self, content: str, structured_data: Any) -> str:
        rows = self._normalize_rows(content, structured_data)
        stream = io.StringIO()
        if rows and isinstance(rows[0], dict):
            headers = list(rows[0].keys())
            writer = csv.DictWriter(stream, fieldnames=headers)
            writer.writeheader()
            writer.writerows(rows)
        else:
            writer = csv.writer(stream)
            writer.writerows(rows)
        return stream.getvalue().strip() or content

    def _preview_tabular(self, content: str, structured_data: Any) -> str:
        rows = self._normalize_rows(content, structured_data)
        if rows and isinstance(rows[0], dict):
            headers = list(rows[0].keys())
            lines = ["\t".join(headers)]
            for row in rows[:12]:
                lines.append("\t".join(str(row.get(header, "")) for header in headers))
            return "\n".join(lines)

        lines = []
        for row in rows[:12]:
            lines.append("\t".join(str(cell) for cell in row))
        return "\n".join(lines)

    def _normalize_rows(self, content: str, structured_data: Any) -> list[dict[str, Any]] | list[list[str]]:
        if isinstance(structured_data, list) and structured_data:
            if all(isinstance(item, dict) for item in structured_data):
                return structured_data
            if all(isinstance(item, list) for item in structured_data):
                return [[str(cell) for cell in row] for row in structured_data]

        rows = []
        for raw_line in content.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if "\t" in line:
                rows.append([cell.strip() for cell in line.split("\t")])
            else:
                rows.append([cell.strip() for cell in line.split(",")])

        return rows or [[content.strip()]]

    def _safe_json_payload(self, content: str) -> Any:
        text = content.strip()
        if not text:
            return {}
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return {"content": text}

    def _slugify(self, value: str) -> str:
        normalized = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", value.strip(), flags=re.UNICODE)
        compact = re.sub(r"-{2,}", "-", normalized).strip("-")
        return compact or "web-file"

    def _validate_generation_request(
        self,
        *,
        file_type: str,
        content: str,
        structured_data: Any,
        user_input: str,
    ) -> str:
        if file_type not in {"xlsx", "csv"}:
            return ""
        if structured_data not in (None, [], {}):
            return ""

        text = str(user_input or "").strip()
        if not text:
            return ""

        residue = OUTPUT_ONLY_FILLER_PATTERN.sub("", text)
        if residue:
            return ""

        normalized_content = str(content or "").strip()
        if "\n" in normalized_content or "\t" in normalized_content or "," in normalized_content:
            return ""

        return (
            "当前还不能直接生成可用的 Excel/CSV，因为你还没说明要放什么数据。"
            "请告诉我要整理的主题、字段列名、数据内容，或先让我帮你搜索/汇总后再导出。"
        )
