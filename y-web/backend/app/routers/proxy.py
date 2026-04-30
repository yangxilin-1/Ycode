"""
routers/proxy — 图片代理（解决外部图片防盗链 / CDN 过期 / 404 问题）
"""
from __future__ import annotations

import hashlib
import ipaddress
import logging
import socket
from urllib.parse import unquote, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from ..utils.cache import TTLCache

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1", tags=["proxy"])

# 已知的云元数据域名 / 主机名黑名单
_METADATA_HOSTNAMES = frozenset({
    "localhost",
    "metadata.google.internal",
    "metadata.internal",
    "instance-data",
})


def _get_image_proxy_client(request: Request) -> httpx.AsyncClient:
    client = getattr(request.app.state, "image_proxy_client", None)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            timeout=15,
            follow_redirects=True,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=5),
            headers={
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/125.0.0.0 Safari/537.36"
                ),
                "Accept": "image/webp,image/apng,image/*,*/*;q=0.8",
                "Accept-Encoding": "gzip, deflate, br",
            },
        )
        request.app.state.image_proxy_client = client
    return client


def _is_private_url(url: str) -> bool:
    """
    检测 URL 是否指向私有/内部网络地址（SSRF 防护）。
    增强：对域名做 DNS 解析，防止 DNS rebinding 攻击。
    """
    try:
        parsed = urlparse(url)
        hostname = parsed.hostname or ""
        if not hostname:
            return True

        # 非标准端口限制（只允许 80/443）
        port = parsed.port
        if port is not None and port not in (80, 443):
            return True

        # 已知内网/元数据主机名
        if hostname in _METADATA_HOSTNAMES:
            return True
        if hostname.endswith(".internal") or hostname.endswith(".local"):
            return True

        # 直接 IP 检查
        try:
            addr = ipaddress.ip_address(hostname)
            return addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_reserved
        except ValueError:
            pass  # 域名，继续 DNS 检查

        # DNS 解析检查：防止域名指向私有 IP（DNS rebinding）
        try:
            addrinfos = socket.getaddrinfo(hostname, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
            for family, _, _, _, sockaddr in addrinfos:
                ip_str = sockaddr[0]
                try:
                    addr = ipaddress.ip_address(ip_str)
                    if addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_reserved:
                        return True
                except ValueError:
                    continue
        except socket.gaierror:
            return True  # DNS 解析失败，安全起见拒绝

    except Exception:
        return True
    return False


@router.get("/image-proxy")
async def image_proxy(request: Request, url: str = Query(..., description="要代理的外部图片 URL")):
    """
    后端代理外部图片请求。
    浏览器直接加载外部图片会因防盗链 / Referer 检查 / CDN token 过期而 404。
    通过后端中转，使用干净的请求头获取图片，返回给前端。
    """
    if not url or not url.strip():
        raise HTTPException(status_code=400, detail="url parameter required")

    url = unquote(url.strip())
    if not url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="Invalid URL scheme")

    # SSRF 防护：阻止访问内网地址
    if _is_private_url(url):
        raise HTTPException(status_code=403, detail="Access to private/internal URLs is not allowed")

    # 命中缓存直接返回（TTL 自动过期）
    cache: TTLCache = request.app.state.image_cache
    cache_key = hashlib.md5(url.encode()).hexdigest()
    cached = cache.get(cache_key)
    if cached:
        return Response(content=cached[0], media_type=cached[1])

    try:
        client = _get_image_proxy_client(request)
        resp = await client.get(url)
        resp.raise_for_status()

        content_type = resp.headers.get("content-type", "image/jpeg")
        data = resp.content

        # 校验是否真的是图片
        if not content_type.startswith("image/"):
            raise HTTPException(status_code=502, detail="Remote URL did not return an image")

        # 缓存 < 2MB 的图片
        if len(data) < 2 * 1024 * 1024:
            cache.put(cache_key, data, content_type)

        return Response(
            content=data,
            media_type=content_type,
            headers={"Cache-Control": "public, max-age=3600"},
        )
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Remote server returned {exc.response.status_code}",
        ) from exc
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Image proxy failed for %s: %s", url, exc)
        raise HTTPException(status_code=502, detail=f"Failed to fetch image: {exc}") from exc
