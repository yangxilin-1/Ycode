"""
routers/knowledge_base — 知识库 + 附件 API
"""
from __future__ import annotations

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from ..schemas import IngestTextRequest
from .deps import get_services

router = APIRouter(prefix="/v1", tags=["knowledge_base"])


# ── 附件 ──

@router.get("/attachments/{attachment_id}/content")
def get_attachment_content(request: Request, attachment_id: str):
    try:
        svc = get_services(request)
        record = svc.attachments.get_attachment_record(attachment_id)
        if record is None:
            raise HTTPException(status_code=404, detail="attachment not found")
        path = svc.attachments.get_attachment_content_path(attachment_id)
        if path is None:
            raise HTTPException(status_code=404, detail="attachment content not found")
        return FileResponse(
            path,
            media_type=str(record.get("media_type") or "application/octet-stream"),
            filename=str(record.get("name") or path.name),
            content_disposition_type="attachment",
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/chat/attachments/prepare")
async def prepare_chat_attachments(request: Request, files: list[UploadFile] = File(...)) -> dict:
    try:
        svc = get_services(request)
        return await svc.attachments.prepare_chat_attachments(files)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ── 知识库 ──

@router.post("/kb/ingest/text")
def ingest_text(request: Request, payload: IngestTextRequest) -> dict:
    try:
        svc = get_services(request)
        return svc.knowledge_base.ingest_text(payload.title, payload.text, metadata=payload.metadata)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/kb/ingest/files")
async def ingest_files(request: Request, files: list[UploadFile] = File(...)) -> dict:
    try:
        svc = get_services(request)
        return await svc.knowledge_base.ingest_files(files)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/kb/stats")
def kb_stats(request: Request) -> dict:
    svc = get_services(request)
    return svc.runtime.status()["knowledge_base"]


@router.get("/kb/documents")
def kb_documents(request: Request) -> dict:
    svc = get_services(request)
    return {"documents": svc.knowledge_base.list_documents()}


@router.post("/kb/rebuild")
def kb_rebuild(request: Request) -> dict:
    try:
        svc = get_services(request)
        return svc.knowledge_base.rebuild_index()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/kb/reset")
def kb_reset(request: Request) -> dict:
    svc = get_services(request)
    return svc.knowledge_base.reset_knowledge_base()
