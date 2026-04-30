from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Iterable

import numpy as np
import torch
from transformers import AutoModel, AutoTokenizer

from .config import EmbeddingConfig


@dataclass(slots=True)
class EmbeddingInfo:
    model_id: str
    device: str
    dimension: int


class MiniLMEmbedder:
    def __init__(self, config: EmbeddingConfig) -> None:
        self.config = config
        self._tokenizer = None
        self._model = None
        self._device = self._resolve_device(config.device)
        self._dimension: int | None = None
        self._lock = threading.RLock()

    @property
    def device(self) -> str:
        return str(self._device)

    @property
    def model_id(self) -> str:
        return self.config.model_path.name

    @property
    def dimension(self) -> int:
        with self._lock:
            if self._dimension is None:
                self.load()
            return int(self._dimension or 0)

    def info(self) -> EmbeddingInfo:
        return EmbeddingInfo(model_id=self.model_id, device=self.device, dimension=self.dimension)

    def _resolve_device(self, preferred: str) -> str:
        value = preferred.lower().strip()
        if value == "auto":
            return "cuda" if torch.cuda.is_available() else "cpu"
        if value == "cuda" and not torch.cuda.is_available():
            return "cpu"
        return value

    def load(self) -> None:
        with self._lock:
            if self._tokenizer is not None and self._model is not None:
                return

            self._tokenizer = AutoTokenizer.from_pretrained(self.config.model_path)
            self._model = AutoModel.from_pretrained(self.config.model_path)
            self._model.to(self._device)
            self._model.eval()
            self._dimension = int(getattr(self._model.config, "hidden_size", 384))

    def encode(self, texts: Iterable[str]) -> np.ndarray:
        values = [str(text).strip() for text in texts if str(text).strip()]
        if not values:
            return np.empty((0, self.dimension), dtype=np.float32)

        with self._lock:
            self.load()

            batches: list[np.ndarray] = []
            max_length = min(self.config.max_length, int(self._tokenizer.model_max_length))

            for start in range(0, len(values), self.config.batch_size):
                batch = values[start : start + self.config.batch_size]
                encoded = self._tokenizer(
                    batch,
                    padding=True,
                    truncation=True,
                    max_length=max_length,
                    return_tensors="pt",
                )
                encoded = {key: tensor.to(self._device) for key, tensor in encoded.items()}

                with torch.inference_mode():
                    outputs = self._model(**encoded)
                    hidden_state = outputs.last_hidden_state
                    mask = encoded["attention_mask"].unsqueeze(-1)
                    pooled = (hidden_state * mask).sum(dim=1) / mask.sum(dim=1).clamp(min=1)
                    normalized = torch.nn.functional.normalize(pooled, p=2, dim=1)
                    batches.append(normalized.detach().cpu().numpy().astype(np.float32))

            return np.vstack(batches)
