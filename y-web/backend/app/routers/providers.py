"""
routers/providers — Provider / 模型 / 工具管理 API
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request

from .deps import get_provider_registry, get_services, get_tool_registry

router = APIRouter(prefix="/v1", tags=["providers"])


@router.get("/providers")
async def list_providers(request: Request) -> dict:
    registry = get_provider_registry(request)
    return {"providers": registry.list_providers(), "active": registry.status()}


@router.get("/providers/runtime-config")
async def provider_runtime_config(request: Request) -> dict:
    registry = get_provider_registry(request)
    return {
        "online": registry.online_runtime_status(),
    }


@router.post("/providers/switch")
async def switch_provider(payload: dict, request: Request) -> dict:
    registry = get_provider_registry(request)
    provider_id = payload.get("provider_id", "")
    model_id = payload.get("model_id")
    try:
        return registry.set_active(provider_id, model_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

@router.get("/models")
async def list_models(request: Request) -> dict:
    registry = get_provider_registry(request)
    models = await registry.list_all_models()
    return {
        "models": [
            {
                "id": m.id,
                "name": m.name,
                "provider": m.provider,
                "context_window": m.context_window,
                "supports_tools": m.supports_tools,
                "supports_vision": m.supports_vision,
                "supports_thinking": m.supports_thinking,
            }
            for m in models
        ],
        "active_provider": registry.active_provider_id,
        "active_model": registry.active_model_id,
    }


@router.get("/providers/health")
async def provider_health(request: Request) -> dict:
    registry = getattr(request.app.state, "provider_registry", None)
    if not registry:
        return {"error": "not initialized"}
    return await registry.health_check_all()


@router.get("/tools")
def list_tools(request: Request) -> dict:
    tool_reg = get_tool_registry(request)
    if not tool_reg:
        return {"profile": {}, "groups": [], "tools": []}
    return {
        "profile": tool_reg.profile_info(),
        "groups": tool_reg.grouped_info(),
        "tools": tool_reg.to_info_list(),
    }
