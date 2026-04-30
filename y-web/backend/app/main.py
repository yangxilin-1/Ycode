"""
YANG Web Agent — 精简入口

职责仅限于：
- 日志配置
- 应用服务初始化
- FastAPI 应用创建 + 中间件挂载
- 生命周期管理（lifespan）
- 路由注册

所有业务端点已拆分至 app/routers/ 模块。
"""
from __future__ import annotations

import json
import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

from .config import _load_env_values, load_app_config
from .middleware.rate_limit import rate_limit_middleware
from .providers.registry import create_registry_from_env, set_registry
from .routers import (
    chat_router,
    conversations_router,
    documents_router,
    knowledge_base_router,
    providers_router,
    proxy_router,
)
from .services import build_app_services
from .tools.registry import create_default_registry
from .utils.cache import TTLCache


# ── 结构化日志配置 ──
def _setup_logging() -> None:
    log_level = os.environ.get("LOG_LEVEL", "INFO").upper()
    log_format = os.environ.get("LOG_FORMAT", "text")  # "text" or "json"

    if log_format == "json":
        fmt = json.dumps({
            "time": "%(asctime)s",
            "level": "%(levelname)s",
            "logger": "%(name)s",
            "message": "%(message)s",
        })
        logging.basicConfig(level=log_level, format=fmt, force=True)
    else:
        logging.basicConfig(
            level=log_level,
            format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
            force=True,
        )

_setup_logging()

config = load_app_config()
services = build_app_services(config)
logger = logging.getLogger(__name__)
env_values = _load_env_values()


# ── 生命周期 ──

@asynccontextmanager
async def lifespan(application: FastAPI):
    services.runtime.startup()

    env_vars: dict[str, str] = dict(os.environ)
    env_vars.update(_load_env_values())

    registry = create_registry_from_env(env_vars)
    set_registry(registry)

    tool_reg = create_default_registry(
        vector_store=services.vector_store,
        attachment_service=services.attachment_service,
    )

    # 存储到 app.state，路由通过 request.app.state 访问
    application.state.services = services
    application.state.provider_registry = registry
    application.state.tool_registry = tool_reg
    application.state.active_engines = {}
    application.state.image_proxy_client = None
    application.state.image_cache = TTLCache(max_size=80, ttl_seconds=3600)

    logger.info("Providers ready: %s", [p["id"] for p in registry.list_providers()])

    try:
        yield
    finally:
        services.runtime.shutdown()
        services.conversation_store.close()
        if registry:
            await registry.close_all()
        # 关闭图片代理的复用客户端
        client = getattr(application.state, "image_proxy_client", None)
        if client and not client.is_closed:
            await client.aclose()


# ── 应用创建 ──

app = FastAPI(title="YANG Web Agent", version="2.2.0", lifespan=lifespan)

# CORS
_cors_origins = [
    o.strip()
    for o in env_values.get(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000",
    ).split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 速率限制（函数式中间件，替代 BaseHTTPMiddleware）
# 配置通过环境变量读取，详见 middleware/rate_limit.py
app.middleware("http")(rate_limit_middleware)


# ── 路由注册 ──

app.include_router(chat_router)
app.include_router(conversations_router)
app.include_router(providers_router)
app.include_router(knowledge_base_router)
app.include_router(documents_router)
app.include_router(proxy_router)


# ── 基础端点（太小不值得独立路由文件） ──

@app.get("/health")
def health() -> dict:
    return {"status": "ok", "version": "2.2.0"}


@app.get("/v1/ui/status")
async def ui_status(request: Request) -> dict:
    try:
        svc_status = services.runtime.status()
        tool_reg = getattr(request.app.state, "tool_registry", None)
        if tool_reg:
            svc_status["agent_profile"] = tool_reg.profile_info()
            svc_status["tools"] = tool_reg.to_info_list()
            svc_status["tool_groups"] = tool_reg.grouped_info()
        registry = getattr(request.app.state, "provider_registry", None)
        if registry:
            svc_status["providers"] = registry.status()
        return svc_status
    except Exception as exc:
        logger.exception("status endpoint failed")
        raise HTTPException(status_code=503, detail=str(exc)) from exc
