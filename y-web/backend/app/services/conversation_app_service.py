from __future__ import annotations

from typing import Any

from ..conversation_store import ConversationStore


class ConversationAppService:
    def __init__(self, store: ConversationStore) -> None:
        self.store = store

    def list_conversations(self, limit: int = 30) -> list[dict[str, Any]]:
        return self.store.list_conversations(limit=limit)

    def search_conversations(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        return self.store.search_conversations(query, limit=limit)

    def create_conversation(
        self,
        *,
        conversation_id: str | None = None,
        mode: str = "direct",
    ) -> dict[str, Any]:
        return self.store.create_conversation(mode=mode, conversation_id=conversation_id)

    def get_conversation(self, conversation_id: str) -> dict[str, Any] | None:
        return self.store.get_conversation(conversation_id)

    def delete_conversation(self, conversation_id: str) -> bool:
        return self.store.delete_conversation(conversation_id)
