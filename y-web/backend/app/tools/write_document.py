"""
write_document — 智能文档写作工具

当用户意图是产出一篇**完整的、结构化的文档**（而非简短的聊天回复）时，
LLM 应当自主调用此工具。

典型场景：
  • 报告 / 分析报告 / 项目进展报告
  • 方案 / 策划书 / 计划书
  • 总结 / 工作总结 / 读书笔记
  • 邮件 / 通知 / 公告
  • 文章 / 博客 / 论文初稿
  • 产品需求文档 / 技术方案

**区分对话 vs 文档**：
  如果回复只需要 1-3 段文字（如回答问题、解释概念），直接在对话中回复即可，
  不需要调用此工具。只有当内容具有**标题 + 多级章节 + 正式文体**特征时，
  才适合调用此工具生成文档。

工具会将 HTML 格式的文档内容保存为可下载的 .docx 文件，
并在前端侧边栏展示富文本预览面板。
"""
from __future__ import annotations

import io
import logging
import re
from html import unescape
from html.parser import HTMLParser
from typing import Any

from docx import Document as DocxDocument
from docx.enum.text import WD_PARAGRAPH_ALIGNMENT
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

from ..attachment_service import AttachmentService
from .base import BaseTool, PermissionLevel, ToolContext, ToolResult

logger = logging.getLogger(__name__)


def _normalize_text(value: str) -> str:
    lines = [re.sub(r"\s+", " ", unescape(part).replace("\xa0", " ")).strip() for part in value.splitlines()]
    return "\n".join(line for line in lines if line).strip()


class _DocumentHtmlParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[dict[str, Any]] = []
        self._current_tag: str | None = None
        self._buffer: list[str] = []
        self._list_stack: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        del attrs
        normalized = tag.lower()
        if normalized in ("ul", "ol"):
            self._list_stack.append(normalized)
            return
        if normalized == "br" and self._current_tag:
            self._buffer.append("\n")
            return
        if normalized in ("h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "blockquote", "div"):
            if self._current_tag and self._buffer:
                self._flush_block()
            self._current_tag = normalized
            self._buffer = []

    def handle_endtag(self, tag: str) -> None:
        normalized = tag.lower()
        if normalized in ("ul", "ol"):
            if self._list_stack and self._list_stack[-1] == normalized:
                self._list_stack.pop()
            return
        if self._current_tag == normalized:
            self._flush_block()

    def handle_data(self, data: str) -> None:
        if self._current_tag:
            self._buffer.append(data)

    def _flush_block(self) -> None:
        text = _normalize_text("".join(self._buffer))
        tag = self._current_tag
        self._current_tag = None
        self._buffer = []
        if not text or not tag:
            return
        if tag.startswith("h") and len(tag) == 2 and tag[1].isdigit():
            self.blocks.append({"kind": "heading", "level": int(tag[1]), "text": text})
            return
        if tag == "li":
            self.blocks.append({
                "kind": "list_item",
                "ordered": bool(self._list_stack and self._list_stack[-1] == "ol"),
                "text": text,
            })
            return
        self.blocks.append({"kind": "paragraph", "text": text})


class WriteDocumentTool(BaseTool):


    def __init__(self, attachment_service: AttachmentService | None = None) -> None:
        self._attachment_service = attachment_service

    @property
    def name(self) -> str:
        return "write_document"

    @property
    def description(self) -> str:
        return (
            "生成结构化正式文档（自动生成 .docx 可下载文件）。\n"
            "**应该调用的场景：**\n"
            "- 用户要求写报告、方案、计划书、总结、需求文档、技术文档\n"
            "- 用户要求写正式邮件、通知、公告、会议纪要\n"
            "- 内容需要标题 + 多级章节 + 正式文体的长文\n"
            "**不需要调用的场景：**\n"
            "- 简短的回答（几段话就够了，直接在对话中回复）\n"
            "- 解释概念、回答问题等对话式内容\n"
            "content 参数使用 HTML 格式（h2/h3/p/ul/ol/table 等语义标签）。"
        )

    @property
    def parameters(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": (
                        "Document title. Should be concise and descriptive, "
                        "matching the user's language (e.g. '2026年第一季度项目进展报告')."
                    ),
                },
                "content": {
                    "type": "string",
                    "description": (
                        "Full document body in HTML format. Use semantic HTML: "
                        "<h2>/<h3> for section headings, <p> for paragraphs, "
                        "<ul>/<ol> for lists, <table> for tabular data, "
                        "<strong>/<em> for emphasis. "
                        "Do NOT include <html>/<head>/<body> wrappers or any <h1> — "
                        "the title is rendered separately. "
                        "Write comprehensive, professional content with proper structure."
                    ),
                },
                "document_type": {
                    "type": "string",
                    "enum": [
                        "report", "proposal", "summary", "letter",
                        "article", "specification", "minutes", "other",
                    ],
                    "description": (
                        "Category of the document. Helps with formatting and display."
                    ),
                },
            },
            "required": ["title", "content"],
        }

    @property
    def permission_level(self) -> PermissionLevel:
        return PermissionLevel.AUTO

    def get_display_name(self) -> str:
        return "文档写作"

    def get_icon(self) -> str:
        return "file-text"

    def set_attachment_service(self, attachment_service: AttachmentService) -> None:
        self._attachment_service = attachment_service

    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        if self._attachment_service is None:
            return ToolResult(success=False, error="Attachment service not initialized")

        title = str(arguments.get("title") or "").strip()
        content = str(arguments.get("content") or "").strip()
        doc_type = str(arguments.get("document_type") or "other").strip()

        if not title:
            return ToolResult(success=False, error="Document title cannot be empty")
        if not content:
            return ToolResult(success=False, error="Document content cannot be empty")

        # ── 生成 .docx ──
        try:
            docx_bytes = self._html_to_docx(title, content)
        except Exception as exc:
            logger.exception("Failed to generate docx for '%s'", title)
            return ToolResult(success=False, error=f"Failed to generate document: {exc}")

        # ── 保存为附件 ──
        file_name = f"{self._slugify(title)}.docx"
        media_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

        attachment = self._attachment_service.prepare_document_upload(
            file_name=file_name,
            media_type=media_type,
            payload=docx_bytes,
            conversation_id=context.conversation_id,
        )

        # ── 纯文本预览（给 LLM 回传） ──
        plain_text = self._html_to_plain(content)
        preview = plain_text[:300] + ("…" if len(plain_text) > 300 else "")

        output = (
            f"已生成文档《{title}》\n"
            f"类型: {doc_type}\n"
            f"字数: 约 {len(plain_text)} 字\n"
            f"文件名: {file_name}\n"
            f"下载地址: {attachment.get('content_url') or ''}"
        )

        return ToolResult(
            success=True,
            output=output,
            data={
                "attachment": attachment,
                "title": title,
                "document_type": doc_type,
            },
            display={
                "type": "document_artifact",
                "document": {
                    "title": title,
                    "document_type": doc_type,
                    "html_content": content,
                    "file_name": file_name,
                    "media_type": media_type,
                    "content_url": attachment.get("content_url"),
                    "attachment_id": attachment.get("attachment_id"),
                    "char_count": len(plain_text),
                    "preview_text": preview,
                },
            },
        )

    # ──────────────────────────────────────────────
    # HTML → DOCX 转换
    # ──────────────────────────────────────────────

    def _html_to_docx(self, title: str, html: str) -> bytes:
        """将 HTML 内容转换为 .docx 字节"""
        doc = DocxDocument()
        self._configure_docx_document(doc)
        self._add_docx_title(doc, title)
        self._render_blocks_to_docx(doc, self._html_to_blocks(html))

        stream = io.BytesIO()
        doc.save(stream)
        return stream.getvalue()

    def _html_to_pdf(self, title: str, html: str) -> bytes:
        from reportlab.lib import colors
        from reportlab.lib.enums import TA_LEFT
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
        from reportlab.lib.units import cm
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont
        from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer
        from xml.sax.saxutils import escape

        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))

        styles = getSampleStyleSheet()
        title_style = ParagraphStyle(
            "DocTitle",
            parent=styles["Title"],
            fontName="STSong-Light",
            fontSize=22,
            leading=28,
            textColor=colors.HexColor("#0f172a"),
            alignment=TA_LEFT,
            spaceAfter=10,
        )
        heading_styles = {
            1: ParagraphStyle("DocHeading1", parent=styles["Heading1"], fontName="STSong-Light", fontSize=18, leading=24, textColor=colors.HexColor("#0f172a"), spaceBefore=16, spaceAfter=8),
            2: ParagraphStyle("DocHeading2", parent=styles["Heading2"], fontName="STSong-Light", fontSize=15, leading=21, textColor=colors.HexColor("#111827"), spaceBefore=14, spaceAfter=6),
            3: ParagraphStyle("DocHeading3", parent=styles["Heading3"], fontName="STSong-Light", fontSize=13, leading=18, textColor=colors.HexColor("#1f2937"), spaceBefore=12, spaceAfter=4),
        }
        body_style = ParagraphStyle(
            "DocBody",
            parent=styles["BodyText"],
            fontName="STSong-Light",
            fontSize=11.5,
            leading=20,
            textColor=colors.HexColor("#1f2937"),
            wordWrap="CJK",
            spaceAfter=10,
        )
        list_style = ParagraphStyle(
            "DocList",
            parent=body_style,
            leftIndent=16,
            firstLineIndent=-10,
            bulletIndent=0,
        )

        def _to_markup(text: str) -> str:
            return escape(text).replace("\n", "<br/>")

        blocks = self._html_to_blocks(html)
        story: list[Any] = [
            Paragraph(_to_markup(_normalize_text(title) or "文档"), title_style),
            Spacer(1, 4),
            HRFlowable(width="100%", thickness=1.5, color=colors.HexColor("#6c5ce7"), spaceBefore=0, spaceAfter=12),
        ]

        ordered_index = 0
        last_list_mode: bool | None = None
        for block in blocks:
            kind = block.get("kind")
            if kind != "list_item":
                ordered_index = 0
                last_list_mode = None

            if kind == "heading":
                level = int(block.get("level") or 2)
                story.append(Paragraph(_to_markup(str(block.get("text") or "")), heading_styles.get(level, heading_styles[3])))
                story.append(Spacer(1, 2))
            elif kind == "list_item":
                ordered = bool(block.get("ordered"))
                ordered_index = ordered_index + 1 if ordered and last_list_mode is True else 1
                last_list_mode = ordered
                prefix = f"{ordered_index}. " if ordered else "• "
                story.append(Paragraph(_to_markup(prefix + str(block.get("text") or "")), list_style))
            elif kind == "paragraph":
                story.append(Paragraph(_to_markup(str(block.get("text") or "")), body_style))

        stream = io.BytesIO()
        doc = SimpleDocTemplate(
            stream,
            pagesize=A4,
            leftMargin=2.5 * cm,
            rightMargin=2.5 * cm,
            topMargin=2.5 * cm,
            bottomMargin=2.5 * cm,
        )
        doc.build(story)
        return stream.getvalue()

    def _html_to_blocks(self, html: str) -> list[dict[str, Any]]:
        parser = _DocumentHtmlParser()
        parser.feed(html or "")
        parser.close()
        return parser.blocks

    def _configure_docx_document(self, doc: DocxDocument) -> None:
        for section in doc.sections:
            section.top_margin = Cm(2.5)
            section.bottom_margin = Cm(2.5)
            section.left_margin = Cm(2.5)
            section.right_margin = Cm(2.5)

        self._configure_docx_style(doc.styles["Normal"], size=11.5, color=RGBColor(0x1F, 0x29, 0x37))
        normal_paragraph = doc.styles["Normal"].paragraph_format
        normal_paragraph.line_spacing = 1.75
        normal_paragraph.space_after = Pt(8)

        style_map = {
            "Heading 1": (18, RGBColor(0x0F, 0x17, 0x2A)),
            "Heading 2": (15, RGBColor(0x11, 0x18, 0x27)),
            "Heading 3": (13, RGBColor(0x1F, 0x29, 0x37)),
            "List Bullet": (11.5, RGBColor(0x1F, 0x29, 0x37)),
        }
        for style_name, (size, color) in style_map.items():
            if style_name in doc.styles:
                self._configure_docx_style(doc.styles[style_name], size=size, color=color)

    def _configure_docx_style(self, style: Any, *, size: float, color: RGBColor) -> None:
        font = style.font
        font.name = "Microsoft YaHei"
        font.size = Pt(size)
        font.color.rgb = color
        font.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")

    def _add_docx_title(self, doc: DocxDocument, title: str) -> None:
        paragraph = doc.add_paragraph()
        paragraph.alignment = WD_PARAGRAPH_ALIGNMENT.LEFT
        paragraph.paragraph_format.space_after = Pt(12)
        run = paragraph.add_run(_normalize_text(title) or "文档")
        run.bold = True
        run.font.name = "Microsoft YaHei"
        run.font.size = Pt(22)
        run.font.color.rgb = RGBColor(0x0F, 0x17, 0x2A)
        run._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")

    def _render_blocks_to_docx(self, doc: DocxDocument, blocks: list[dict[str, Any]]) -> None:
        for block in blocks:
            kind = block.get("kind")
            text = str(block.get("text") or "").strip()
            if not text:
                continue
            if kind == "heading":
                level = int(block.get("level") or 2)
                paragraph = doc.add_paragraph(style=f"Heading {1 if level <= 1 else min(level, 3)}")
                paragraph.paragraph_format.space_before = Pt(12)
                paragraph.paragraph_format.space_after = Pt(4)
                run = paragraph.add_run(text)
                run.bold = True
                run.font.name = "Microsoft YaHei"
                run._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
                continue
            if kind == "list_item":
                paragraph = doc.add_paragraph(style="List Bullet")
                paragraph.paragraph_format.space_after = Pt(4)
                run = paragraph.add_run(text)
                run.font.name = "Microsoft YaHei"
                run._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
                continue

            paragraph = doc.add_paragraph()
            paragraph.paragraph_format.space_after = Pt(8)
            paragraph.paragraph_format.line_spacing = 1.75
            for index, line in enumerate(text.split("\n")):
                if index > 0:
                    paragraph.add_run().add_break()
                run = paragraph.add_run(line)
                run.font.name = "Microsoft YaHei"
                run._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")

    def _strip_tags(self, html: str) -> str:
        """移除 HTML 标签，保留文本"""
        text = re.sub(r'<[^>]+>', '', html)
        # 解码常见 HTML 实体
        text = text.replace("&amp;", "&")
        text = text.replace("&lt;", "<")
        text = text.replace("&gt;", ">")
        text = text.replace("&quot;", '"')
        text = text.replace("&#39;", "'")
        text = text.replace("&nbsp;", " ")
        return text.strip()

    def _html_to_plain(self, html: str) -> str:
        """HTML → 纯文本"""
        # 将块级标签转为换行
        text = re.sub(r'</?(h[1-6]|p|div|br|li|tr)(?:\s[^>]*)?\s*/?>', '\n', html, flags=re.IGNORECASE)
        text = self._strip_tags(text)
        # 合并连续空行
        text = re.sub(r'\n{3,}', '\n\n', text)
        return text.strip()

    def _slugify(self, value: str) -> str:
        """生成文件名安全的 slug"""
        normalized = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", value.strip(), flags=re.UNICODE)
        compact = re.sub(r"-{2,}", "-", normalized).strip("-")
        return compact or "document"
