"""
API 速率限制中间件（滑动窗口 + 自动清理）

修复原版内存泄漏：旧 IP 记录永远不清理的问题。
每 N 次请求自动触发一次全局清理。
"""
from __future__ import annotations

import json
import os
import time

from fastapi import Request
from fastapi.responses import Response

# ── 默认配置 ──
DEFAULT_MAX_REQUESTS = 120
DEFAULT_WINDOW_SECONDS = 60
_CLEANUP_INTERVAL = 200  # 每处理 N 次请求执行一次全局清理


class RateLimiter:
    """Per-IP 滑动窗口速率限制器（带自动清理）。"""

    __slots__ = ("_max", "_window", "_hits", "_request_count")

    def __init__(
        self,
        max_requests: int = DEFAULT_MAX_REQUESTS,
        window_seconds: int = DEFAULT_WINDOW_SECONDS,
    ) -> None:
        self._max = max_requests
        self._window = window_seconds
        self._hits: dict[str, list[float]] = {}
        self._request_count = 0

    def is_allowed(self, key: str) -> bool:
        now = time.monotonic()
        window_start = now - self._window
        hits = self._hits.get(key, [])
        hits = [t for t in hits if t > window_start]
        if len(hits) >= self._max:
            self._hits[key] = hits
            return False
        hits.append(now)
        self._hits[key] = hits

        # 定期清理全局过期记录，防止内存泄漏
        self._request_count += 1
        if self._request_count >= _CLEANUP_INTERVAL:
            self._cleanup(now)
            self._request_count = 0

        return True

    def _cleanup(self, now: float) -> None:
        """清理所有 IP 的过期记录，删除空 key。"""
        cutoff = now - self._window
        to_delete: list[str] = []
        for ip, timestamps in self._hits.items():
            filtered = [t for t in timestamps if t > cutoff]
            if filtered:
                self._hits[ip] = filtered
            else:
                to_delete.append(ip)
        for ip in to_delete:
            del self._hits[ip]


# ── 单例与配置 ──

_rate_limiter = RateLimiter(
    max_requests=int(os.environ.get("RATE_LIMIT_MAX", str(DEFAULT_MAX_REQUESTS))),
    window_seconds=int(os.environ.get("RATE_LIMIT_WINDOW", str(DEFAULT_WINDOW_SECONDS))),
)

RATE_LIMIT_ENABLED = os.environ.get(
    "RATE_LIMIT_ENABLED", ""
).strip().lower() in ("1", "true", "yes")


async def rate_limit_middleware(request: Request, call_next):
    """函数式中间件，替代 BaseHTTPMiddleware（避免其性能问题）。"""
    if RATE_LIMIT_ENABLED:
        client_ip = request.client.host if request.client else "unknown"
        if not _rate_limiter.is_allowed(client_ip):
            return Response(
                content=json.dumps({"detail": "Too many requests"}),
                status_code=429,
                media_type="application/json",
            )
    return await call_next(request)
