"""
routers/conversations — 会话管理 API
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from ..schemas import ConversationCreateRequest, ConversationDetail, ConversationSummary
from .deps import get_services

router = APIRouter(prefix="/v1", tags=["conversations"])


@router.get("/conversations", response_model=list[ConversationSummary])
def list_conversations(request: Request, limit: int = 30) -> list[ConversationSummary]:
    try:
        svc = get_services(request)
        return [ConversationSummary.model_validate(item) for item in svc.conversations.list_conversations(limit=limit)]
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/conversations/search")
def search_conversations(request: Request, q: str, limit: int = 20) -> dict:
    """
    全文搜索对话历史（参考 Claude Code 的 GlobalSearchDialog）
    在对话标题和消息内容中搜索关键词（SQL 级别搜索，替代 Python 层 O(N) 过滤）
    """
    if not q or not q.strip():
        raise HTTPException(status_code=400, detail="Search query is required")
    try:
        svc = get_services(request)
        q = q.strip()
        results = svc.conversations.search_conversations(q, limit=limit)
        return {"query": q, "results": results, "total": len(results)}
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/conversations", response_model=ConversationDetail)
def create_conversation(request: Request, payload: ConversationCreateRequest) -> ConversationDetail:
    try:
        svc = get_services(request)
        conversation = svc.conversations.create_conversation(conversation_id=payload.id, mode=payload.mode)
        return ConversationDetail.model_validate(conversation)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
def get_conversation(request: Request, conversation_id: str) -> ConversationDetail:
    try:
        svc = get_services(request)
        conversation = svc.conversations.get_conversation(conversation_id)
        if conversation is None:
            raise HTTPException(status_code=404, detail="conversation not found")
        return ConversationDetail.model_validate(conversation)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.delete("/conversations/{conversation_id}")
def delete_conversation(request: Request, conversation_id: str) -> dict:
    try:
        svc = get_services(request)
        deleted = svc.conversations.delete_conversation(conversation_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="conversation not found")
        return {"ok": True}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
