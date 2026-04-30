from __future__ import annotations

import hashlib
import json
import re
import threading
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any
from uuid import uuid4

import numpy as np

from .embeddings import MiniLMEmbedder


TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]{2,}")


@dataclass(slots=True)
class DocumentRecord:
    id: str
    source_name: str
    source_type: str
    checksum: str
    created_at: str
    updated_at: str
    metadata: dict[str, Any]
    char_count: int
    chunk_count: int


@dataclass(slots=True)
class ChunkRecord:
    id: str
    document_id: str
    source_name: str
    source_type: str
    chunk_index: int
    text: str
    metadata: dict[str, Any]


class LocalVectorStore:
    def __init__(
        self,
        storage_dir: Path,
        embedder: MiniLMEmbedder,
        chunk_size: int,
        chunk_overlap: int,
        lexical_weight: float,
    ) -> None:
        self.storage_dir = storage_dir
        self.embedder = embedder
        self.chunk_size = chunk_size
        self.chunk_overlap = chunk_overlap
        self.lexical_weight = lexical_weight
        self.documents_path = storage_dir / "documents.json"
        self.chunks_path = storage_dir / "chunks.jsonl"
        self.embeddings_path = storage_dir / "embeddings.npy"
        self._documents: list[DocumentRecord] = []
        self._chunks: list[ChunkRecord] = []
        self._embeddings = np.empty((0, 0), dtype=np.float32)
        self._lock = threading.RLock()
        self.storage_dir.mkdir(parents=True, exist_ok=True)

    def load(self) -> None:
        with self._lock:
            if self.documents_path.exists():
                docs = json.loads(self.documents_path.read_text(encoding="utf-8"))
                self._documents = [DocumentRecord(**item) for item in docs]
            if self.chunks_path.exists():
                rows = []
                for line in self.chunks_path.read_text(encoding="utf-8").splitlines():
                    if line.strip():
                        rows.append(ChunkRecord(**json.loads(line)))
                self._chunks = rows
            if self.embeddings_path.exists():
                self._embeddings = np.load(self.embeddings_path)

    def reset(self) -> None:
        with self._lock:
            self._documents = []
            self._chunks = []
            self._embeddings = np.empty((0, 0), dtype=np.float32)
            self._persist_locked()

    def list_documents(self) -> list[dict[str, Any]]:
        with self._lock:
            docs = sorted(self._documents, key=lambda item: item.updated_at, reverse=True)
            return [asdict(document) for document in docs]

    def stats(self) -> dict[str, Any]:
        with self._lock:
            return {
                "documents": len(self._documents),
                "chunks": len(self._chunks),
                "embedding_dimension": int(self._embeddings.shape[1]) if self._embeddings.size else 0,
                "storage_dir": str(self.storage_dir),
            }

    def upsert_document(self, source_name: str, text: str, source_type: str, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        metadata = dict(metadata or {})
        checksum = hashlib.sha256(text.encode("utf-8")).hexdigest()
        chunks = self._chunk_text(text)
        if not chunks:
            raise ValueError(f"文档切分失败，没有得到可索引分块: {source_name}")

        embeddings = self.embedder.encode(chunks)
        if embeddings.size == 0:
            raise ValueError(f"文档向量化失败: {source_name}")

        timestamp = datetime.utcnow().isoformat(timespec="seconds") + "Z"
        document_id = uuid4().hex
        with self._lock:
            self._remove_source_locked(source_name)

            document = DocumentRecord(
                id=document_id,
                source_name=source_name,
                source_type=source_type,
                checksum=checksum,
                created_at=timestamp,
                updated_at=timestamp,
                metadata=metadata,
                char_count=len(text),
                chunk_count=len(chunks),
            )
            chunk_records = [
                ChunkRecord(
                    id=uuid4().hex,
                    document_id=document_id,
                    source_name=source_name,
                    source_type=source_type,
                    chunk_index=index,
                    text=chunk,
                    metadata=metadata,
                )
                for index, chunk in enumerate(chunks, start=1)
            ]

            self._documents.append(document)
            self._chunks.extend(chunk_records)
            if self._embeddings.size == 0:
                self._embeddings = embeddings
            else:
                self._embeddings = np.vstack([self._embeddings, embeddings]).astype(np.float32)

            self._persist_locked()
            return asdict(document)

    def search(self, query: str, top_k: int, score_threshold: float) -> list[dict[str, Any]]:
        with self._lock:
            if not self._chunks or self._embeddings.size == 0:
                return []

            query_vector = self.embedder.encode([query])
            if query_vector.size == 0:
                return []

            semantic_scores = (self._embeddings @ query_vector[0]).astype(np.float32)
            query_tokens = set(self._tokenize(query))
            lexical_scores = np.array([self._lexical_overlap(query_tokens, chunk.text) for chunk in self._chunks], dtype=np.float32)
            combined = semantic_scores * (1.0 - self.lexical_weight) + lexical_scores * self.lexical_weight

            candidate_count = min(max(top_k * 3, top_k), len(self._chunks))
            indices = np.argsort(-combined)[:candidate_count]

            results = []
            for index in indices:
                score = float(combined[index])
                if score < score_threshold:
                    continue
                chunk = self._chunks[int(index)]
                results.append(
                    {
                        "id": chunk.id,
                        "source_name": chunk.source_name,
                        "source_type": chunk.source_type,
                        "chunk_index": chunk.chunk_index,
                        "score": score,
                        "lexical_score": float(lexical_scores[index]),
                        "semantic_score": float(semantic_scores[index]),
                        "text": chunk.text,
                        "metadata": chunk.metadata,
                    }
                )

            return results[:top_k]

    def _remove_source_locked(self, source_name: str) -> None:
        if not self._documents:
            return

        doc_ids = {document.id for document in self._documents if document.source_name == source_name}
        if not doc_ids:
            return

        keep_indices = [index for index, chunk in enumerate(self._chunks) if chunk.document_id not in doc_ids]
        self._chunks = [self._chunks[index] for index in keep_indices]
        self._documents = [document for document in self._documents if document.id not in doc_ids]

        if self._embeddings.size == 0:
            return

        if keep_indices:
            self._embeddings = self._embeddings[np.array(keep_indices, dtype=np.int64)]
        else:
            self._embeddings = np.empty((0, self._embeddings.shape[1]), dtype=np.float32)

    def _persist_locked(self) -> None:
        self._write_text_atomic(self.documents_path, json.dumps([asdict(item) for item in self._documents], ensure_ascii=False, indent=2))
        self._write_text_atomic(
            self.chunks_path,
            "\n".join(json.dumps(asdict(item), ensure_ascii=False) for item in self._chunks),
        )

        with NamedTemporaryFile("wb", delete=False, dir=self.storage_dir) as handle:
            np.save(handle, self._embeddings.astype(np.float32))
            temp_path = Path(handle.name)
        temp_path.replace(self.embeddings_path)

    def _write_text_atomic(self, target: Path, content: str) -> None:
        with NamedTemporaryFile("w", delete=False, dir=target.parent, encoding="utf-8") as handle:
            handle.write(content)
            temp_path = Path(handle.name)
        temp_path.replace(target)

    def _chunk_text(self, text: str) -> list[str]:
        value = text.strip()
        if len(value) <= self.chunk_size:
            return [value]

        paragraphs = [paragraph.strip() for paragraph in re.split(r"\n\s*\n", value) if paragraph.strip()]
        chunks: list[str] = []
        current = ""

        for paragraph in paragraphs:
            candidate = f"{current}\n\n{paragraph}".strip() if current else paragraph
            if len(candidate) <= self.chunk_size:
                current = candidate
                continue

            if current:
                chunks.append(current)

            if len(paragraph) <= self.chunk_size:
                current = paragraph
                continue

            chunks.extend(self._split_long_paragraph(paragraph))
            current = ""

        if current:
            chunks.append(current)

        normalized = [chunk.strip() for chunk in chunks if chunk.strip()]
        deduped: list[str] = []
        seen: set[str] = set()
        for chunk in normalized:
            checksum = hashlib.md5(chunk.encode("utf-8")).hexdigest()
            if checksum in seen:
                continue
            seen.add(checksum)
            deduped.append(chunk)
        return deduped

    def _split_long_paragraph(self, paragraph: str) -> list[str]:
        chunks: list[str] = []
        start = 0
        length = len(paragraph)
        while start < length:
            end = min(start + self.chunk_size, length)
            window = paragraph[start:end]
            if end < length:
                break_at = max(window.rfind("。"), window.rfind("！"), window.rfind("？"), window.rfind("."), window.rfind(" "), window.rfind("\n"))
                if break_at > int(self.chunk_size * 0.55):
                    end = start + break_at + 1
                    window = paragraph[start:end]
            chunks.append(window.strip())
            if end >= length:
                break
            start = max(end - self.chunk_overlap, start + 1)
        return chunks

    def _lexical_overlap(self, query_tokens: set[str], text: str) -> float:
        if not query_tokens:
            return 0.0
        text_tokens = set(self._tokenize(text))
        if not text_tokens:
            return 0.0
        overlap = len(query_tokens & text_tokens)
        return overlap / max(len(query_tokens), 1)

    def _tokenize(self, text: str) -> list[str]:
        return [token.lower() for token in TOKEN_PATTERN.findall(text)]

