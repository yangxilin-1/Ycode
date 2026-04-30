"""
routers/documents — 文档导出 API (Word / PDF)
"""
from __future__ import annotations

import logging
import os
import re
import tempfile

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1", tags=["documents"])


@router.post("/documents/export")
async def export_document(payload: dict) -> FileResponse:
    """
    将 HTML 内容导出为 Word (.docx) 或 PDF 格式
    请求体:
      - title: str
      - html_content: str
      - format: "docx" | "pdf"
    """
    title = str(payload.get("title") or "document").strip()
    html_content = str(payload.get("html_content") or "").strip()
    export_format = str(payload.get("format") or "docx").lower().strip()

    if not html_content:
        raise HTTPException(status_code=400, detail="html_content is required")

    if export_format not in ("docx", "pdf"):
        raise HTTPException(status_code=400, detail=f"Unsupported format: {export_format}")

    # 安全的文件名
    safe_title = re.sub(r"[^\w\u4e00-\u9fff-]+", "-", title, flags=re.UNICODE).strip("-") or "document"

    def _cleanup_temp_file(path: str) -> None:
        """响应发送完毕后删除临时文件。"""
        try:
            os.unlink(path)
        except OSError:
            pass

    try:
        if export_format == "docx":
            from ..tools.write_document import WriteDocumentTool
            tool = WriteDocumentTool()
            docx_bytes = tool._html_to_docx(title, html_content)
            tmp = tempfile.NamedTemporaryFile(suffix=".docx", delete=False)
            tmp.write(docx_bytes)
            tmp.flush()
            tmp.close()
            return FileResponse(
                tmp.name,
                media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                filename=f"{safe_title}.docx",
                content_disposition_type="attachment",
                background=BackgroundTask(_cleanup_temp_file, tmp.name),
            )
        else:  # pdf
            from ..tools.write_document import WriteDocumentTool
            tool = WriteDocumentTool()
            pdf_bytes = tool._html_to_pdf(title, html_content)

            tmp = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False)
            tmp.write(pdf_bytes)
            tmp.flush()
            tmp.close()
            return FileResponse(
                tmp.name,
                media_type="application/pdf",
                filename=f"{safe_title}.pdf",
                content_disposition_type="attachment",
                background=BackgroundTask(_cleanup_temp_file, tmp.name),
            )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Document export failed")
        raise HTTPException(status_code=500, detail=str(exc)) from exc
