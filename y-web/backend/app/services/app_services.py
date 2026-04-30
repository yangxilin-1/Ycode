from __future__ import annotations

from dataclasses import dataclass

from ..attachment_service import AttachmentService
from ..config import AppConfig
from ..conversation_store import DEFAULT_WORKSPACE_ID, ConversationStore
from ..document_loader import DocumentLoader
from ..embeddings import MiniLMEmbedder
from ..llama_cpp import LlamaCppServerManager
from ..vector_store import LocalVectorStore
from .attachment_app_service import AttachmentAppService
from .conversation_app_service import ConversationAppService
from .knowledge_base_app_service import KnowledgeBaseAppService
from .runtime_service import RuntimeService


@dataclass(slots=True)
class AppServices:
    config: AppConfig
    workspace_id: str
    embedder: MiniLMEmbedder
    loader: DocumentLoader
    llama: LlamaCppServerManager
    vector_store: LocalVectorStore
    conversation_store: ConversationStore
    attachment_service: AttachmentService
    runtime: RuntimeService
    conversations: ConversationAppService
    attachments: AttachmentAppService
    knowledge_base: KnowledgeBaseAppService


def build_app_services(config: AppConfig, workspace_id: str = DEFAULT_WORKSPACE_ID) -> AppServices:
    embedder = MiniLMEmbedder(config.embedding)
    loader = DocumentLoader()
    llama = LlamaCppServerManager(config.llama_cpp)
    vector_store = LocalVectorStore(
        storage_dir=config.rag.vector_store_dir,
        embedder=embedder,
        chunk_size=config.rag.chunk_size,
        chunk_overlap=config.rag.chunk_overlap,
        lexical_weight=config.rag.lexical_weight,
    )
    conversation_store = ConversationStore(config.conversations.database_path)
    attachment_service = AttachmentService(
        conversation_store,
        loader,
        config.conversations.database_path.parent / "chat_assets",
    )

    runtime = RuntimeService(
        config=config,
        workspace_id=workspace_id,
        embedder=embedder,
        llama=llama,
        vector_store=vector_store,
        conversation_store=conversation_store,
        attachment_service=attachment_service,
    )
    conversations = ConversationAppService(conversation_store)
    attachments = AttachmentAppService(
        config=config,
        store=conversation_store,
        attachment_service=attachment_service,
        workspace_id=workspace_id,
    )
    knowledge_base = KnowledgeBaseAppService(
        config=config,
        loader=loader,
        vector_store=vector_store,
    )

    return AppServices(
        config=config,
        workspace_id=workspace_id,
        embedder=embedder,
        loader=loader,
        llama=llama,
        vector_store=vector_store,
        conversation_store=conversation_store,
        attachment_service=attachment_service,
        runtime=runtime,
        conversations=conversations,
        attachments=attachments,
        knowledge_base=knowledge_base,
    )
