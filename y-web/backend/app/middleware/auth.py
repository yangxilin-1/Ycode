"""
可选 API 认证（Bearer Token）

使用 hmac.compare_digest 防止时序攻击。
"""
from __future__ import annotations

import hmac
import os

from fastapi import Depends, HTTPException
from fastapi.security import APIKeyHeader

_API_KEY = os.environ.get("API_AUTH_KEY", "").strip()
_api_key_header = APIKeyHeader(name="Authorization", auto_error=False)


async def verify_api_key(
    authorization: str | None = Depends(_api_key_header),
) -> None:
    """如果设置了 API_AUTH_KEY 环境变量，则要求 Bearer token 认证。"""
    if not _API_KEY:
        return  # 未配置则跳过认证
    if not authorization:
        raise HTTPException(status_code=401, detail="Authorization header required")
    token = authorization.removeprefix("Bearer ").strip()
    if not hmac.compare_digest(token, _API_KEY):
        raise HTTPException(status_code=403, detail="Invalid API key")
