from __future__ import annotations

import base64
import hashlib
import mimetypes
import re
from pathlib import Path
from typing import Any
from uuid import uuid4

from .conversation_store import DEFAULT_WORKSPACE_ID, ConversationStore
from .document_loader import DocumentLoader


TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]{2,}")
ATTACHMENT_REFERENCE_PATTERN = re.compile(r"(这个|那个|上面|前面|刚才|附件|文件|文档|pdf|图片|截图|照片)")


class AttachmentService:
    def __init__(self, store: ConversationStore, loader: DocumentLoader, storage_dir: Path) -> None:
        self.store = store
        self.loader = loader
        self.storage_dir = storage_dir
        self.storage_dir.mkdir(parents=True, exist_ok=True)

    def prepare_document_upload(
        self,
        *,
        file_name: str,
        media_type: str,
        payload: bytes,
        workspace_id: str = DEFAULT_WORKSPACE_ID,
        conversation_id: str = "",
    ) -> dict[str, Any]:
        attachment_id = uuid4().hex
        source_hash = hashlib.sha1(payload).hexdigest()
        suffix = Path(file_name).suffix or self._guess_suffix(media_type, "txt")
        stored_path = self.storage_dir / f"{attachment_id}{suffix}"
        stored_path.write_bytes(payload)

        document = self.loader.load_bytes(
            file_name=file_name,
            data=payload,
            source_type="attachment",
            metadata={"content_type": media_type or "application/octet-stream"},
        )
        preview_text = self._build_preview(document.text)
        record = self.store.save_attachment(
            {
                "id": attachment_id,
                "workspace_id": workspace_id,
                "conversation_id": conversation_id or None,
                "kind": "document",
                "name": file_name,
                "media_type": media_type or "application/octet-stream",
                "storage_path": str(stored_path),
                "source_hash": source_hash,
                "extracted_text": document.text,
                "preview_text": preview_text,
                "char_count": len(document.text),
                "metadata": {"content_type": media_type or "application/octet-stream"},
            }
        )
        self.store.save_attachment_chunks(record["attachment_id"], self._chunk_text(document.text))
        return self.to_chat_attachment(record, include_text=True)

    def prepare_runtime_attachments(
        self,
        *,
        attachments: list[Any],
        workspace_id: str,
        conversation_id: str,
    ) -> list[dict[str, Any]]:
        prepared: list[dict[str, Any]] = []
        for item in attachments or []:
            if not isinstance(item, dict):
                continue
            kind = str(item.get("kind") or "").strip().lower()
            attachment_id = str(item.get("attachment_id") or item.get("id") or "").strip()

            if attachment_id:
                record = self.store.get_attachment(attachment_id)
                if record:
                    if conversation_id:
                        self.store.bind_attachment_to_conversation(attachment_id, conversation_id)
                        record["conversation_id"] = conversation_id
                    prepared.append(
                        self.to_chat_attachment(
                            record,
                            include_text=kind == "document",
                            include_data_url=kind == "image" and bool(item.get("data_url")),
                        )
                    )
                    continue

            if kind == "image":
                data_url = str(item.get("data_url") or "")
                if not data_url:
                    continue
                record = self._save_image_data_url(
                    name=str(item.get("name") or "image"),
                    media_type=str(item.get("media_type") or "image/png"),
                    data_url=data_url,
                    workspace_id=workspace_id,
                    conversation_id=conversation_id,
                )
                prepared.append(self.to_chat_attachment(record, include_data_url=True))
                continue

            extracted_text = str(item.get("extracted_text") or "").strip()
            if not extracted_text:
                continue
            record = self._save_document_text(
                name=str(item.get("name") or "attachment.txt"),
                media_type=str(item.get("media_type") or "text/plain"),
                text=extracted_text,
                preview_text=str(item.get("preview_text") or ""),
                char_count=int(item.get("char_count") or len(extracted_text)),
                workspace_id=workspace_id,
                conversation_id=conversation_id,
            )
            prepared.append(self.to_chat_attachment(record, include_text=True))
        return prepared

    def to_chat_attachment(
        self,
        record: dict[str, Any],
        *,
        include_text: bool = False,
        include_data_url: bool = False,
    ) -> dict[str, Any]:
        payload = {
            "id": record.get("attachment_id") or record.get("id"),
            "attachment_id": record.get("attachment_id") or record.get("id"),
            "kind": record.get("kind") or "document",
            "name": record.get("name") or "attachment",
            "media_type": record.get("media_type") or "application/octet-stream",
            "content_url": record.get("content_url") or self.store.attachment_content_url(str(record.get("attachment_id") or record.get("id") or "")),
        }
        if payload["kind"] == "document":
            payload.update(
                {
                    "preview_text": record.get("preview_text") or "",
                    "char_count": int(record.get("char_count") or 0),
                    "truncated": False,
                }
            )
            if include_text:
                payload["extracted_text"] = record.get("extracted_text") or ""
        if include_data_url and payload["kind"] == "image":
            payload["data_url"] = self.load_image_data_url(str(payload["attachment_id"]))
        return payload

    def load_image_data_url(self, attachment_id: str) -> str:
        record = self.store.get_attachment(attachment_id)
        if not record:
            return ""
        path = Path(str(record.get("storage_path") or ""))
        if not path.exists():
            return ""
        media_type = str(record.get("media_type") or mimetypes.guess_type(path.name)[0] or "image/png")
        encoded = base64.b64encode(path.read_bytes()).decode("ascii")
        return f"data:{media_type};base64,{encoded}"

    def select_relevant_attachment_chunks(
        self,
        *,
        conversation_id: str,
        query: str,
        workspace_id: str = DEFAULT_WORKSPACE_ID,
        limit: int = 3,
    ) -> list[dict[str, Any]]:
        query_tokens = self._tokenize(query)
        reference_query = bool(ATTACHMENT_REFERENCE_PATTERN.search(query))
        chunks = self.store.list_attachment_chunks(conversation_id=conversation_id)
        scored = self._score_attachment_chunks(chunks, query_tokens, reference_query)
        if not scored and workspace_id:
            chunks = self.store.list_attachment_chunks(workspace_id=workspace_id)
            scored = self._score_attachment_chunks(chunks, query_tokens, reference_query)
        scored.sort(key=lambda item: (item[0], str(item[1].get("updated_at") or "")), reverse=True)
        return [item for _, item in scored[: max(limit, 1)]]

    def select_relevant_images(
        self,
        *,
        conversation_id: str,
        query: str,
        workspace_id: str = DEFAULT_WORKSPACE_ID,
        limit: int = 2,
    ) -> list[dict[str, Any]]:
        attachments = self.store.list_attachments(conversation_id=conversation_id)
        images = [item for item in attachments if item.get("kind") == "image"]
        reference_query = bool(ATTACHMENT_REFERENCE_PATTERN.search(query))
        if not images and workspace_id:
            attachments = self.store.list_attachments(workspace_id=workspace_id)
            images = [item for item in attachments if item.get("kind") == "image"]
        if not images:
            return []
        query_tokens = self._tokenize(query)
        scored: list[tuple[float, dict[str, Any]]] = []
        for item in images:
            score = self._overlap_ratio(query_tokens, self._tokenize(item.get("name", "")))
            if reference_query:
                score += 0.15
            scored.append((score, item))
        scored.sort(key=lambda pair: (pair[0], str(pair[1].get("updated_at") or "")), reverse=True)
        return [item for _, item in scored[: max(limit, 1)]]

    def build_history_attachment_context(
        self,
        *,
        conversation_id: str,
        query: str,
        workspace_id: str = DEFAULT_WORKSPACE_ID,
    ) -> tuple[str, list[dict[str, Any]]]:
        document_chunks = self.select_relevant_attachment_chunks(
            conversation_id=conversation_id,
            query=query,
            workspace_id=workspace_id,
            limit=3,
        )
        blocks: list[str] = []
        for index, chunk in enumerate(document_chunks, start=1):
            blocks.append(f"[历史附件{index}] {chunk['name']}\n{chunk['text']}")
        images = self.select_relevant_images(
            conversation_id=conversation_id,
            query=query,
            workspace_id=workspace_id,
            limit=2,
        )
        hydrated_images = [
            self.to_chat_attachment(item, include_data_url=True)
            for item in images
        ]
        return "\n\n".join(blocks), hydrated_images

    def _score_attachment_chunks(
        self,
        chunks: list[dict[str, Any]],
        query_tokens: set[str],
        reference_query: bool,
    ) -> list[tuple[float, dict[str, Any]]]:
        scored: list[tuple[float, dict[str, Any]]] = []
        for chunk in chunks:
            if chunk.get("kind") != "document":
                continue
            chunk_tokens = self._tokenize(chunk.get("text", ""))
            score = self._overlap_ratio(query_tokens, chunk_tokens)
            name_tokens = self._tokenize(chunk.get("name", ""))
            score += self._overlap_ratio(query_tokens, name_tokens) * 0.3
            if reference_query:
                score += 0.05
                if int(chunk.get("chunk_index") or 0) == 0:
                    score += 0.04
            if score <= 0:
                continue
            scored.append((score, chunk))
        return scored

    def _save_image_data_url(
        self,
        *,
        name: str,
        media_type: str,
        data_url: str,
        workspace_id: str,
        conversation_id: str,
    ) -> dict[str, Any]:
        try:
            header, encoded = data_url.split(",", 1)
        except ValueError as exc:
            raise ValueError("图片 data_url 格式无效。") from exc
        payload = base64.b64decode(encoded)
        attachment_id = uuid4().hex
        source_hash = hashlib.sha1(payload).hexdigest()
        suffix = Path(name).suffix or self._guess_suffix(media_type, "png")
        stored_path = self.storage_dir / f"{attachment_id}{suffix}"
        stored_path.write_bytes(payload)
        return self.store.save_attachment(
            {
                "id": attachment_id,
                "workspace_id": workspace_id,
                "conversation_id": conversation_id or None,
                "kind": "image",
                "name": name,
                "media_type": media_type or "image/png",
                "storage_path": str(stored_path),
                "source_hash": source_hash,
                "metadata": {"data_url_header": header[:64]},
            }
        )

    def _save_document_text(
        self,
        *,
        name: str,
        media_type: str,
        text: str,
        preview_text: str,
        char_count: int,
        workspace_id: str,
        conversation_id: str,
    ) -> dict[str, Any]:
        attachment_id = uuid4().hex
        source_hash = hashlib.sha1(text.encode("utf-8")).hexdigest()
        stored_path = self.storage_dir / f"{attachment_id}.txt"
        stored_path.write_text(text, encoding="utf-8")
        record = self.store.save_attachment(
            {
                "id": attachment_id,
                "workspace_id": workspace_id,
                "conversation_id": conversation_id or None,
                "kind": "document",
                "name": name,
                "media_type": media_type or "text/plain",
                "storage_path": str(stored_path),
                "source_hash": source_hash,
                "extracted_text": text,
                "preview_text": preview_text or self._build_preview(text),
                "char_count": char_count,
                "metadata": {"synthetic": True},
            }
        )
        self.store.save_attachment_chunks(record["attachment_id"], self._chunk_text(text))
        return record

    def _build_preview(self, text: str, limit: int = 120) -> str:
        compact = re.sub(r"\s+", " ", str(text or "")).strip()
        if len(compact) <= limit:
            return compact
        return f"{compact[:limit].rstrip()}..."

    def _chunk_text(self, text: str, chunk_size: int = 900, overlap: int = 140) -> list[dict[str, Any]]:
        normalized = str(text or "").strip()
        if not normalized:
            return []
        chunks: list[dict[str, Any]] = []
        start = 0
        while start < len(normalized):
            end = min(start + chunk_size, len(normalized))
            block = normalized[start:end].strip()
            if block:
                chunks.append({"chunk_index": len(chunks), "text": block, "metadata": {}})
            if end >= len(normalized):
                break
            start = max(end - overlap, start + 1)
        return chunks

    def _guess_suffix(self, media_type: str, fallback: str) -> str:
        suffix = mimetypes.guess_extension(media_type or "")
        if suffix:
            return suffix
        return f".{fallback}"

    def _tokenize(self, text: str) -> set[str]:
        return {token.lower() for token in TOKEN_PATTERN.findall(str(text or ""))}

    def _overlap_ratio(self, left: set[str], right: set[str]) -> float:
        if not left or not right:
            return 0.0
        return len(left & right) / max(len(left), 1)
