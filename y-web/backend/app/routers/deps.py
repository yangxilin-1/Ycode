"""
routers/deps — 路由共享依赖

提供 FastAPI Depends() 可注入的公共依赖函数，
避免路由模块直接访问 main.py 的全局变量。
"""
from __future__ import annotations

from fastapi import HTTPException, Request

from ..providers.registry import ProviderRegistry


def get_services(request: Request):
    """获取应用服务容器（存储在 app.state.services）。"""
    svc = getattr(request.app.state, "services", None)
    if not svc:
        raise HTTPException(status_code=503, detail="Services not initialized")
    return svc


def get_provider_registry(request: Request) -> ProviderRegistry:
    """获取 Provider 注册表。"""
    registry = getattr(request.app.state, "provider_registry", None)
    if not registry:
        raise HTTPException(status_code=503, detail="Provider registry not initialized")
    return registry


def get_tool_registry(request: Request):
    """获取工具注册表。"""
    return getattr(request.app.state, "tool_registry", None)
