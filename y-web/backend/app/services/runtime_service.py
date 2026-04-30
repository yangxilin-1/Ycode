from __future__ import annotations

from typing import Any

from ..attachment_service import AttachmentService
from ..config import AppConfig
from ..conversation_store import DEFAULT_WORKSPACE_ID, ConversationStore
from ..embeddings import MiniLMEmbedder
from ..llama_cpp import LlamaCppServerManager
from ..vector_store import LocalVectorStore


class RuntimeService:
    def __init__(
        self,
        *,
        config: AppConfig,
        workspace_id: str = DEFAULT_WORKSPACE_ID,
        embedder: MiniLMEmbedder,
        llama: LlamaCppServerManager,
        vector_store: LocalVectorStore,
        conversation_store: ConversationStore,
        attachment_service: AttachmentService,
    ) -> None:
        self.config = config
        self.workspace_id = workspace_id
        self.embedder = embedder
        self.llama = llama
        self.vector_store = vector_store
        self.conversation_store = conversation_store
        self.attachment_service = attachment_service

    def startup(self) -> None:
        self.conversation_store.initialize()
        self.vector_store.load()
        self.llama.ensure_ready()

    def shutdown(self) -> None:
        self.llama.stop()

    def status(self) -> dict[str, Any]:
        kb_stats = self.vector_store.stats()
        try:
            llama_status = self.llama.status()
        except Exception as exc:
            llama_status = {
                "ok": False,
                "endpoint": self.llama.base_url,
                "model_path": str(self.config.llama_cpp.model_path),
                "model_alias": self.config.llama_cpp.model_alias,
                "error": str(exc),
            }

        embedding_error = None
        try:
            embedding_info = self.embedder.info()
            embedding_model_id = embedding_info.model_id
            embedding_device = embedding_info.device
        except Exception as exc:
            embedding_error = str(exc)
            embedding_model_id = self.config.embedding.model_path.name
            embedding_device = self.embedder.device

        api_status = {
            "status": "ok",
            "mode": "enterprise-local-rag",
            "embedding_model_id": embedding_model_id,
            "embedding_device": embedding_device,
            "vector_store_mode": "local-persistent",
        }
        if embedding_error:
            api_status["embedding_error"] = embedding_error

        return {
            "api": api_status,
            "llama": llama_status,
            "knowledge_base": {
                **kb_stats,
                "seed_directory": str(self.config.rag.seed_knowledge_dir),
                "uploads_directory": str(self.config.rag.uploads_dir),
                "documents_preview": self.vector_store.list_documents()[:12],
            },
            "agent": {
                "workspace_id": self.workspace_id,
                "attachment_storage_dir": str(self.attachment_service.storage_dir),
            },
            "vllm": llama_status,
        }
