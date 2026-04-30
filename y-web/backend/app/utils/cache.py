"""
TTL 缓存（LRU + 自动过期）

线程安全（GIL 保护的 OrderedDict 操作），适用于图片代理等场景。
"""
from __future__ import annotations

import time
from collections import OrderedDict

# ── 默认配置常量 ──
DEFAULT_CACHE_MAX_SIZE = 80
DEFAULT_CACHE_TTL_SECONDS = 3600


class TTLCache:
    """带 TTL 的简易 LRU 缓存。"""

    __slots__ = ("_data", "_max_size", "_ttl")

    def __init__(
        self,
        max_size: int = DEFAULT_CACHE_MAX_SIZE,
        ttl_seconds: int = DEFAULT_CACHE_TTL_SECONDS,
    ) -> None:
        self._data: OrderedDict[str, tuple[float, bytes, str]] = OrderedDict()
        self._max_size = max_size
        self._ttl = ttl_seconds

    def get(self, key: str) -> tuple[bytes, str] | None:
        entry = self._data.get(key)
        if entry is None:
            return None
        ts, data, content_type = entry
        if time.monotonic() - ts > self._ttl:
            self._data.pop(key, None)
            return None
        self._data.move_to_end(key)
        return (data, content_type)

    def put(self, key: str, data: bytes, content_type: str) -> None:
        if key in self._data:
            self._data.move_to_end(key)
            self._data[key] = (time.monotonic(), data, content_type)
            return
        while len(self._data) >= self._max_size:
            self._data.popitem(last=False)
        self._data[key] = (time.monotonic(), data, content_type)

    def evict_expired(self) -> int:
        """主动清理已过期条目，返回清理数量。"""
        now = time.monotonic()
        expired_keys = [
            k for k, (ts, _, _) in self._data.items()
            if now - ts > self._ttl
        ]
        for k in expired_keys:
            self._data.pop(k, None)
        return len(expired_keys)
