"""Router package — 路由模块集合。"""
from .chat import router as chat_router
from .conversations import router as conversations_router
from .documents import router as documents_router
from .knowledge_base import router as knowledge_base_router
from .providers import router as providers_router
from .proxy import router as proxy_router

__all__ = [
    "chat_router",
    "conversations_router",
    "documents_router",
    "knowledge_base_router",
    "providers_router",
    "proxy_router",
]
