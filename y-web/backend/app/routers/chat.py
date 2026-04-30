"""
routers/chat — SSE 流式聊天端点
"""
from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from ..core.query_engine import QueryEngine
from .deps import get_provider_registry, get_services, get_tool_registry

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1", tags=["chat"])


def _sse_event(data: dict) -> str:
    """格式化为 SSE data 行。"""
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/chat/stream")
async def chat_stream_sse(payload: dict, request: Request):
    """
    SSE 流式聊天端点。

    使用标准 Server-Sent Events 协议，每个事件格式:
        data: {"type": "text_delta", "content": "你"}\n\n

    客户端用 fetch + ReadableStream 消费，支持 AbortController 取消。
    """
    registry = get_provider_registry(request)
    provider = registry.active_provider
    model = payload.get("model") or registry.active_model_id or None
    conversation_id = str(payload.get("conversation_id") or "").strip() or None

    svc = get_services(request)

    # 自动创建会话
    if conversation_id is None:
        try:
            conversation = svc.conversations.create_conversation(mode="direct")
            conversation_id = str(conversation.get("id") or "").strip() or None
        except Exception as exc:
            logger.warning("Failed to create conversation: %s", exc)

    tool_reg = get_tool_registry(request)
    engine = QueryEngine(
        provider=provider,
        tool_registry=tool_reg,
        conversation_store=svc.conversation_store,
    )

    # 用 conversation_id 追踪活跃引擎（支持取消）
    active_engines: dict = request.app.state.active_engines
    engine_key = f"sse-{conversation_id or id(engine)}"

    # 如果同一会话有正在进行的请求，先取消它
    old_engine = active_engines.get(engine_key)
    if old_engine is not None:
        old_engine.cancel()

    active_engines[engine_key] = engine

    async def event_generator():
        try:
            # 通知客户端会话 ID
            if conversation_id:
                yield _sse_event({"type": "conversation_assigned", "conversation_id": conversation_id})

            async for event in engine.run_stream(
                user_input=payload.get("content", ""),
                conversation_id=conversation_id,
                model=model,
                temperature=float(payload.get("temperature", 0.7)),
                enabled_tools=payload.get("enabled_tools"),
                images=payload.get("images"),
                attachments_context=payload.get("attachments_context", ""),
                client_context=payload.get("client_context"),
            ):
                yield _sse_event(event.to_dict())
        except asyncio.CancelledError:
            # 客户端断开连接 → 取消引擎
            engine.cancel()
        except Exception as exc:
            logger.exception("SSE stream error: %s", exc)
            yield _sse_event({"type": "error", "error": str(exc), "error_type": "unknown"})
        finally:
            active_engines.pop(engine_key, None)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/chat/cancel")
async def cancel_chat(payload: dict, request: Request) -> dict:
    """取消正在进行的 SSE 流式请求。"""
    conversation_id = str(payload.get("conversation_id") or "").strip()
    if not conversation_id:
        raise HTTPException(status_code=400, detail="conversation_id required")

    engine_key = f"sse-{conversation_id}"
    active_engines: dict = request.app.state.active_engines
    engine = active_engines.get(engine_key)
    if engine is not None:
        engine.cancel()
        return {"ok": True}
    return {"ok": False, "detail": "No active stream for this conversation"}
