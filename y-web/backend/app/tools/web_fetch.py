"""网页抓取工具 — 获取指定 URL 的内容"""
from __future__ import annotations

import re
from typing import Any

import httpx

try:
    import trafilatura
    _HAS_TRAFILATURA = True
except ImportError:
    _HAS_TRAFILATURA = False

from .base import BaseTool, PermissionLevel, ToolContext, ToolResult


class WebFetchTool(BaseTool):
    @property
    def name(self) -> str:
        return "web_fetch"

    @property
    def description(self) -> str:
        return (
            "读取指定 URL 的网页全文内容并提取纯文本。\n"
            "**应该调用的场景：**\n"
            "- 用户发了一个 URL 链接，想了解内容\n"
            "- 用户说「帮我看看这个网页」「总结一下这篇文章」\n"
            "- 从 smart_search 结果中，需要深入阅读某个网页的完整内容\n"
            "**不需要调用的场景：**\n"
            "- 用户没有提供 URL\n"
            "- 信息已经从 smart_search 摘要中获取到了\n"
            "返回提取后的纯文本内容。"
        )

    @property
    def parameters(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "url": {
                    "type": "string",
                    "description": "The URL to fetch",
                },
                "max_chars": {
                    "type": "integer",
                    "description": "Maximum characters to return (default: 8000)",
                    "default": 8000,
                },
            },
            "required": ["url"],
        }

    @property
    def permission_level(self) -> PermissionLevel:
        return PermissionLevel.AUTO

    def get_display_name(self) -> str:
        return "网页读取"

    def get_icon(self) -> str:
        return "link"

    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        url = arguments.get("url", "").strip()
        max_chars = arguments.get("max_chars", 8000)

        if not url:
            return ToolResult(success=False, error="Empty URL")

        if not url.startswith(("http://", "https://")):
            url = "https://" + url

        try:
            async with httpx.AsyncClient(
                timeout=20,
                follow_redirects=True,
                headers={"User-Agent": "Mozilla/5.0 (compatible; YANG-AI/1.0)"},
            ) as client:
                resp = await client.get(url)
                resp.raise_for_status()

            content_type = resp.headers.get("content-type", "")
            if "text/html" in content_type:
                text = self._html_to_text(resp.text)
            else:
                text = resp.text

            if len(text) > max_chars:
                text = text[:max_chars] + f"\n\n[Truncated at {max_chars} characters]"

            return ToolResult(
                success=True,
                output=f"Content from {url}:\n\n{text}",
                data={"url": url, "char_count": len(text)},
                display={"type": "web_content", "url": url},
            )
        except httpx.HTTPStatusError as exc:
            return ToolResult(success=False, error=f"HTTP {exc.response.status_code}: {url}")
        except Exception as exc:
            return ToolResult(success=False, error=f"Failed to fetch {url}: {exc}")

    def _html_to_text(self, html: str) -> str:
        """HTML 转纯文本 — 优先用 trafilatura 提取正文，fallback 到正则。"""
        if _HAS_TRAFILATURA:
            try:
                result = trafilatura.extract(
                    html,
                    include_tables=True,
                    include_links=False,
                    include_comments=False,
                    no_fallback=False,
                )
                if result and len(result.strip()) >= 50:
                    return result.strip()
            except Exception:
                pass
        # fallback: 正则方案
        return self._regex_html_to_text(html)

    @staticmethod
    def _regex_html_to_text(html: str) -> str:
        """正则 HTML 转文本（fallback）"""
        # 移除 script 和 style
        text = re.sub(r"<script[^>]*>.*?</script>", "", html, flags=re.DOTALL | re.IGNORECASE)
        text = re.sub(r"<style[^>]*>.*?</style>", "", text, flags=re.DOTALL | re.IGNORECASE)
        # 移除 HTML 注释
        text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
        # 块级标签换行
        text = re.sub(r"<(?:p|div|br|h[1-6]|li|tr|td|th|blockquote|pre)[^>]*>", "\n", text, flags=re.IGNORECASE)
        # 移除所有标签
        text = re.sub(r"<[^>]+>", "", text)
        # HTML 实体
        text = text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
        text = text.replace("&quot;", '"').replace("&#39;", "'")
        # 清理空白
        text = re.sub(r"\n{3,}", "\n\n", text)
        text = re.sub(r"[ \t]+", " ", text)
        return text.strip()
