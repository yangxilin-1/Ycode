from __future__ import annotations

import shutil
from pathlib import Path
from uuid import uuid4

from fastapi import UploadFile

from ..config import AppConfig
from ..document_loader import DocumentLoader
from ..vector_store import LocalVectorStore


class KnowledgeBaseAppService:
    def __init__(
        self,
        *,
        config: AppConfig,
        loader: DocumentLoader,
        vector_store: LocalVectorStore,
    ) -> None:
        self.config = config
        self.loader = loader
        self.vector_store = vector_store

    async def ingest_files(self, files: list[UploadFile]) -> dict:
        ingested: list[dict] = []
        for upload in files:
            file_name = upload.filename or f"upload-{uuid4().hex}.txt"
            payload = await upload.read()
            self._validate_upload_size(file_name, len(payload))

            safe_name = f"{uuid4().hex[:8]}-{Path(file_name).name}"
            saved_path = self.config.rag.uploads_dir / safe_name
            saved_path.write_bytes(payload)

            document = self.loader.load_bytes(
                file_name=file_name,
                data=payload,
                source_type="upload",
                metadata={
                    "stored_path": str(saved_path),
                    "content_type": upload.content_type or "application/octet-stream",
                },
            )
            saved = self.vector_store.upsert_document(
                source_name=document.source_name,
                text=document.text,
                source_type=document.source_type,
                metadata=document.metadata,
            )
            ingested.append(saved)

        return {
            "ingested": ingested,
            "stats": self.vector_store.stats(),
        }

    def ingest_text(self, title: str, text: str, metadata: dict | None = None) -> dict:
        saved = self.vector_store.upsert_document(
            source_name=title,
            text=text,
            source_type="manual",
            metadata=metadata or {},
        )
        return {
            "ingested": [saved],
            "stats": self.vector_store.stats(),
        }

    def rebuild_index(self) -> dict:
        self.vector_store.reset()
        ingested: list[dict] = []
        source_roots = [self.config.rag.seed_knowledge_dir, self.config.rag.uploads_dir]
        for root in source_roots:
            if not root.exists():
                continue
            for file_path in sorted(path for path in root.rglob("*") if path.is_file()):
                document = self.loader.load_path(file_path)
                ingested.append(
                    self.vector_store.upsert_document(
                        source_name=document.source_name,
                        text=document.text,
                        source_type="file",
                        metadata=document.metadata,
                    )
                )

        return {
            "ingested": ingested,
            "stats": self.vector_store.stats(),
        }

    def reset_knowledge_base(self) -> dict:
        self.vector_store.reset()
        for folder in (self.config.rag.uploads_dir,):
            for path in folder.glob("*"):
                if path.is_file():
                    path.unlink(missing_ok=True)
                elif path.is_dir():
                    shutil.rmtree(path, ignore_errors=True)
        return {"stats": self.vector_store.stats()}

    def stats(self) -> dict:
        return self.vector_store.stats()

    def list_documents(self) -> list[dict]:
        return self.vector_store.list_documents()

    def _validate_upload_size(self, file_name: str, byte_count: int) -> None:
        if byte_count > self.config.rag.max_upload_mb * 1024 * 1024:
            raise ValueError(f"文件过大，不能超过 {self.config.rag.max_upload_mb}MB: {file_name}")
