from __future__ import annotations

from pathlib import Path
from uuid import uuid4

from fastapi import UploadFile

from ..attachment_service import AttachmentService
from ..config import AppConfig
from ..conversation_store import DEFAULT_WORKSPACE_ID, ConversationStore


class AttachmentAppService:
    def __init__(
        self,
        *,
        config: AppConfig,
        store: ConversationStore,
        attachment_service: AttachmentService,
        workspace_id: str = DEFAULT_WORKSPACE_ID,
    ) -> None:
        self.config = config
        self.store = store
        self.attachment_service = attachment_service
        self.workspace_id = workspace_id

    def get_attachment_content_path(self, attachment_id: str) -> Path | None:
        record = self.store.get_attachment(attachment_id)
        if not record:
            return None
        path = Path(str(record.get("storage_path") or ""))
        if not path.exists():
            return None
        return path

    def get_attachment_record(self, attachment_id: str) -> dict | None:
        return self.store.get_attachment(attachment_id)

    async def prepare_chat_attachments(self, files: list[UploadFile]) -> dict:
        prepared: list[dict] = []
        rejected: list[dict[str, str]] = []

        for upload in files:
            file_name = upload.filename or f"attachment-{uuid4().hex}.txt"
            payload = await upload.read()

            try:
                self._validate_upload_size(file_name, len(payload))
                prepared.append(
                    self.attachment_service.prepare_document_upload(
                        file_name=file_name,
                        media_type=upload.content_type or "application/octet-stream",
                        payload=payload,
                        workspace_id=self.workspace_id,
                    )
                )
            except Exception as exc:
                rejected.append({"name": file_name, "error": str(exc)})

        return {
            "prepared": prepared,
            "rejected": rejected,
        }

    def _validate_upload_size(self, file_name: str, byte_count: int) -> None:
        if byte_count > self.config.rag.max_upload_mb * 1024 * 1024:
            raise ValueError(f"文件过大，不能超过 {self.config.rag.max_upload_mb}MB: {file_name}")
