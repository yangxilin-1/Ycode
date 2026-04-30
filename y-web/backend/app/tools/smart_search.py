"""智能搜索工具 — 统一编排网页搜索与图片参考"""
from __future__ import annotations

import asyncio
import html as _html_mod
import json
import logging
import re
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any
from urllib.parse import quote, quote_plus, urlparse

import httpx

from ..config import _load_env_values
from .base import BaseTool, PermissionLevel, ToolContext, ToolResult
from .web_fetch import WebFetchTool


def _build_image_proxy_url(original_url: str) -> str:
    """将外部图片 URL 转换为后端代理 URL，解决防盗链/CDN 过期问题。"""
    if not original_url or not original_url.strip():
        return original_url
    from ..config import load_app_config
    try:
        cfg = load_app_config()
        host = cfg.api.host if cfg.api.host not in ("0.0.0.0", "::") else "127.0.0.1"
        port = cfg.api.port
    except Exception:
        host, port = "127.0.0.1", 7860
    return f"http://{host}:{port}/v1/image-proxy?url={quote(original_url, safe='')}"


# 已知的搜索引擎中转/代理页面，不是真实图片
_BAD_IMAGE_HOST_PATTERN = re.compile(
    r"(yisou\.com|so\.com/link|sogou\.com/link)",
    re.IGNORECASE,
)


def _is_bad_image_url(url: str) -> bool:
    """判断 URL 是否为已知的坏图片链接（黑名单，用于 SearXNG 图片搜索结果）。

    SearXNG categories=images 返回的结果本身就是图片，
    只需要排除已知的搜索引擎中转页和明确的网页链接。
    """
    if not url:
        return True
    if not url.startswith(("http://", "https://")):
        return True
    # 搜索引擎中转/代理页面
    if _BAD_IMAGE_HOST_PATTERN.search(url):
        return True
    # URL 明确以网页扩展名结尾
    path = urlparse(url).path.lower()
    if path.endswith((".html", ".htm", ".php", ".asp", ".aspx", ".jsp")):
        return True
    return False


# ─── Bing 图片抓取正则 ───
_BING_IUSC_PATTERN = re.compile(r'class="iusc"[^>]*?m="([^"]*)"')


async def _fetch_bing_images(
    query: str,
    max_results: int = 6,
    *,
    timeout: float = 8,
) -> list[dict[str, str]]:
    """直接请求 Bing 图片搜索页面，解析结果返回图片列表。

    无需 API Key，通过网页抓取获取图片。
    返回格式与原 SearXNG 图片结果兼容:
        [{"title", "image_url", "thumbnail_url", "source_url", "source", "published_date"}, ...]
    """
    url = (
        f"https://www.bing.com/images/search"
        f"?q={quote_plus(query)}&first=1&FORM=HDRSC2"
    )
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/125.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    }

    async with httpx.AsyncClient(
        timeout=timeout, follow_redirects=True,
        headers=headers,
    ) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        html_text = resp.text

    matches = _BING_IUSC_PATTERN.findall(html_text)
    results: list[dict[str, str]] = []
    seen_urls: set[str] = set()

    for raw_m in matches:
        if len(results) >= max_results:
            break
        try:
            decoded = _html_mod.unescape(raw_m)
            meta = json.loads(decoded)
        except (json.JSONDecodeError, ValueError):
            continue

        murl = str(meta.get("murl") or "").strip()       # 原始大图
        turl = str(meta.get("turl") or "").strip()       # 缩略图
        title = str(meta.get("t") or query).strip()      # 图片标题
        purl = str(meta.get("purl") or "").strip()       # 来源页面

        image_url = murl or turl
        if not image_url or image_url in seen_urls:
            continue
        if _is_bad_image_url(image_url):
            continue

        seen_urls.add(image_url)

        # 走后端代理，解决防盗链 / CDN 问题
        proxy_image = _build_image_proxy_url(image_url)
        proxy_thumb = _build_image_proxy_url(turl) if turl else proxy_image

        results.append({
            "title": title or query,
            "image_url": proxy_image,
            "thumbnail_url": proxy_thumb,
            "source_url": purl,
            "source": "bing",
            "published_date": "",
        })

    return results


logger = logging.getLogger(__name__)

# ─── SearXNG 默认配置 ───
DEFAULT_SEARXNG_URL = "http://localhost:7888/search"
DEFAULT_SEARXNG_ENGINES = "baidu,bing,brave"
DEFAULT_SEARXNG_LANGUAGE = "zh-CN"
DEFAULT_SEARXNG_CATEGORY = "general"
DEFAULT_SEARXNG_RECENT_CATEGORIES = "news,general"
DEFAULT_SEARXNG_IMAGE_CATEGORY = "images"

# ─── 通用正则 ───
MULTI_SPACE_PATTERN = re.compile(r"\s+")
RECENCY_SIGNAL_PATTERN = re.compile(
    r"(最新|最近|近期|近来|今天|今日|昨天|昨日|前天|这两天|这几天|这阵子|前一段|前段时间|"
    r"刚刚|刚|目前|现在|当前|今年|本周|这周|上周|本月|上个月|近几天|近几个月|"
    r"latest|recent|newest|today|yesterday|this week|this month|current)",
    re.IGNORECASE,
)
SHORT_WINDOW_RECENCY_PATTERN = re.compile(
    r"(最近|近期|今天|今日|昨天|昨日|前天|这两天|这几天|这阵子|前一段|前段时间|"
    r"刚刚|刚|目前|现在|当前|本周|这周|上周|本月|"
    r"today|yesterday|this week|this month)",
    re.IGNORECASE,
)
EXPLICIT_YEAR_PATTERN = re.compile(r"\b(?:20\d{2}|19\d{2})\b")
DATE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?P<year>20\d{2}|19\d{2})[-/.年](?P<month>\d{1,2})(?:[-/.月](?P<day>\d{1,2}))?"),
    re.compile(r"(?P<year>20\d{2}|19\d{2})(?P<month>\d{2})(?P<day>\d{2})"),
    re.compile(r"(?P<year>20\d{2}|19\d{2})"),
)

# ─── 页面抓取跳过列表（社交媒体/短视频等无法直接抓取正文的站点）───
PAGE_FETCH_SKIP_HOSTS: tuple[str, ...] = (
    "douyin.com",
    "iesdouyin.com",
    "tiktok.com",
    "weibo.com",
    "xiaohongshu.com",
    "bilibili.com",
    "youtube.com",
    "instagram.com",
    "x.com",
    "twitter.com",
    "facebook.com",
)


@lru_cache(maxsize=1)
def _load_search_settings() -> dict[str, Any]:
    env_values = _load_env_values()
    searxng_url = str(env_values.get("WEB_SEARCH_SEARXNG_URL", DEFAULT_SEARXNG_URL) or DEFAULT_SEARXNG_URL).strip()
    searxng_language = str(env_values.get("WEB_SEARCH_SEARXNG_LANGUAGE", DEFAULT_SEARXNG_LANGUAGE) or DEFAULT_SEARXNG_LANGUAGE).strip()
    searxng_category = str(env_values.get("WEB_SEARCH_SEARXNG_CATEGORY", DEFAULT_SEARXNG_CATEGORY) or DEFAULT_SEARXNG_CATEGORY).strip()
    searxng_recent_categories = str(
        env_values.get("WEB_SEARCH_SEARXNG_RECENT_CATEGORIES", DEFAULT_SEARXNG_RECENT_CATEGORIES)
        or DEFAULT_SEARXNG_RECENT_CATEGORIES
    ).strip()
    _engines_raw = env_values.get("WEB_SEARCH_SEARXNG_ENGINES")
    if _engines_raw is None:
        # 环境变量完全未设置 → 使用内置默认引擎列表
        searxng_engines = [e.strip() for e in DEFAULT_SEARXNG_ENGINES.split(",") if e.strip()]
    else:
        # 环境变量已设置（哪怕为空字符串）→ 尊重用户意图；空值表示不传 engines，由 SearXNG 自己决定
        searxng_engines = [e.strip() for e in str(_engines_raw).split(",") if e.strip()]
    return {
        "searxng_url": searxng_url,
        "searxng_language": searxng_language,
        "searxng_category": searxng_category,
        "searxng_recent_categories": searxng_recent_categories,
        "searxng_engines": searxng_engines,
        "searxng_image_category": DEFAULT_SEARXNG_IMAGE_CATEGORY,
    }


class SmartSearchTool(BaseTool):
    _shared_client: httpx.AsyncClient | None = None

    @classmethod
    def _get_http_client(cls) -> httpx.AsyncClient:
        """复用 httpx 连接池，避免每次搜索新建 TCP/SSL 连接。"""
        if cls._shared_client is None or cls._shared_client.is_closed:
            cls._shared_client = httpx.AsyncClient(
                timeout=20,
                follow_redirects=True,
                limits=httpx.Limits(max_connections=15, max_keepalive_connections=8),
                headers={
                    "User-Agent": "Mozilla/5.0 (compatible; mode-b-web/1.0)",
                    "Accept-Encoding": "gzip, deflate",
                },
            )
        return cls._shared_client

    @property
    def name(self) -> str:
        return "smart_search"

    @property
    def description(self) -> str:
        return (
            "统一执行互联网搜索，可按需同时返回网页结果和图片参考。\n"
            "**应该调用的场景：**\n"
            "- 用户问最新信息、事件进展、公告、新闻、价格、排名、流行话题\n"
            "- 用户问某个作品、游戏、产品、地点是否有新玩法/新变化，需要先查证\n"
            "- 用户既想知道事实，也希望顺带看看图片、截图、视觉参考\n"
            "- 旅游/景点/美食/产品外观/游戏画面等既需要文字又需要图片的场景\n"
            "**参数使用建议：**\n"
            "- 普通事实查询：只传 query\n"
            "- 用户明确想看图、截图、照片、长什么样：把 include_images 设为 true\n"
            "- 如果文字搜索词和搜图词不同，可单独传 image_query\n"
            "**不需要调用的场景：**\n"
            "- 纯数学、代码、改写、翻译等不依赖外部资料的问题\n"
            "返回结构化网页结果；若 include_images=true，还会附带图片参考。"
        )

    @property
    def parameters(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Primary search query for web results",
                },
                "max_results": {
                    "type": "integer",
                    "description": "Maximum number of web results (default: 5)",
                    "default": 5,
                },
                "include_images": {
                    "type": "boolean",
                    "description": "Whether to also fetch image references",
                    "default": False,
                },
                "image_query": {
                    "type": "string",
                    "description": "Optional query dedicated to image search; defaults to query",
                },
                "image_max_results": {
                    "type": "integer",
                    "description": "Maximum number of image results when include_images=true",
                    "default": 9,
                },
            },
            "required": ["query"],
        }

    @property
    def permission_level(self) -> PermissionLevel:
        return PermissionLevel.AUTO

    def get_display_name(self) -> str:
        return "智能搜索"

    def get_icon(self) -> str:
        return "globe"

    # ─────────────────────────────────────────────
    #  入口
    # ─────────────────────────────────────────────

    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        del context
        query = str(arguments.get("query") or "").strip()
        if not query:
            return ToolResult(success=False, error="Empty search query")

        try:
            max_results = int(arguments.get("max_results", 5) or 5)
        except (TypeError, ValueError):
            max_results = 5
        max_results = max(1, min(max_results, 8))

        include_images = bool(arguments.get("include_images"))
        image_query = str(arguments.get("image_query") or "").strip() or query
        try:
            image_max_results = int(arguments.get("image_max_results", 9) or 9)
        except (TypeError, ValueError):
            image_max_results = 9
        image_max_results = max(1, min(image_max_results, 12))

        quick_mode = bool(arguments.get("_quick_mode"))

        # ★ Web + Image 搜索并行化
        if include_images:
            web_result, image_result = await asyncio.gather(
                self._search_web(query, max_results, quick_mode=quick_mode),
                self._search_images(image_query, image_max_results),
            )
        else:
            web_result = await self._search_web(query, max_results, quick_mode=quick_mode)
            image_result = None

        web_results = self._extract_web_results(web_result)
        image_results = self._extract_image_results(image_result)

        success = web_result.success or (include_images and bool(image_results))
        if not success:
            error_message = web_result.error or (image_result.error if image_result else "") or "Smart search failed"
            return ToolResult(success=False, error=error_message)

        output_lines: list[str] = [f"Smart search results for: {query}", ""]

        # ★ 图片由前端组件自动渲染，LLM 只需知道图片存在即可
        if include_images and image_results:
            output_lines.append(f"[系统已在回答上方自动展示 {len(image_results)} 张相关图片]")
            output_lines.append(
                "【图文规则】图片已由系统自动在回答上方展示为画廊，你不需要在回答中插入任何图片。"
                "文字回答必须完整独立。不要写 ![](url) 图片标记。不要写「如图所示」「见下图」。"
            )
            output_lines.append("")

        if web_results:
            output_lines.append("Web results:")
            for index, item in enumerate(web_results, start=1):
                output_lines.append(f"[{index}] {item.get('title', 'No title')}")
                if item.get("url"):
                    output_lines.append(f"    URL: {item['url']}")
                if item.get("published_date"):
                    output_lines.append(f"    Date: {item['published_date']}")
                if item.get("snippet"):
                    output_lines.append(f"    {item['snippet']}")
                page_excerpt = str(item.get("page_excerpt") or "").strip()
                snippet_text = str(item.get("snippet") or "").strip()
                if page_excerpt and page_excerpt != snippet_text and len(page_excerpt) > len(snippet_text):
                    output_lines.append(f"    Detail: {page_excerpt}")
                output_lines.append("")
        else:
            output_lines.append("No relevant web results were found.")
            output_lines.append("")

        if include_images and image_result and not image_result.success:
            output_lines.append(f"Note: image search failed: {image_result.error}")

        display: dict[str, Any] = {
            "type": "smart_search_results",
            "query": query,
            "results": web_results,
        }
        if isinstance(web_result.data, dict):
            display["effective_query"] = web_result.data.get("effective_query")
        if include_images:
            display["image_query"] = image_query
            display["images"] = image_results
            display["image_layout"] = "gallery_top"

        data: dict[str, Any] = {
            "query": query,
            "results": web_results,
            "include_images": include_images,
            "provider": web_result.data.get("provider") if isinstance(web_result.data, dict) else None,
            "effective_query": web_result.data.get("effective_query") if isinstance(web_result.data, dict) else None,
        }
        if include_images:
            data["image_query"] = image_query
            data["image_results"] = image_results

        return ToolResult(
            success=True,
            output="\n".join(output_lines).strip(),
            data=data,
            display=display,
        )

    # ─────────────────────────────────────────────
    #  Web 搜索（简化流程：查询 → 准备 → 丰富 → 去重）
    # ─────────────────────────────────────────────

    async def _search_web(self, query: str, max_results: int, *, quick_mode: bool = False) -> ToolResult:
        settings = _load_search_settings()
        freshness = self._build_freshness_profile(query)

        try:
            result = await self._search_searxng(query, max_results, settings, freshness=freshness)
        except Exception as exc:
            logger.warning("SearXNG search failed for %r: %s", query, exc)
            return ToolResult(success=False, error=f"SearXNG web search failed: {exc}")

        if not result.success:
            return result

        # 用页面正文丰富搜索结果
        results = self._extract_web_results(result)
        # quick_mode（投机预取）跳过页面抓取 — SearXNG snippet 足够给 LLM 提供上下文
        max_pages = 0 if quick_mode else 5
        enriched = await self._enrich_results_with_page_fetch(results, max_pages=max_pages)
        enriched = self._apply_host_diversity(enriched, max_results)

        metadata = dict(result.data or {})
        metadata["results"] = enriched
        metadata["effective_query"] = query

        primary_result = ToolResult(
            success=True,
            output=self._format_web_output(query, enriched, metadata.get("provider")),
            data=metadata,
            display={
                "type": "search_results",
                "results": enriched,
                "query": query,
                "effective_query": query,
            },
        )
        return self._attach_query_metadata(primary_result, query=query)

    # ─────────────────────────────────────────────
    #  Image 搜索
    # ─────────────────────────────────────────────

    async def _search_images(self, query: str, max_results: int) -> ToolResult:
        logger.info("Image search requested: query=%r, max_results=%d", query, max_results)
        try:
            result = await self._search_bing_images(query, max_results)
            image_count = len(result.data.get("results", [])) if isinstance(result.data, dict) else 0
            logger.info("Image search completed: success=%s, images=%d", result.success, image_count)
            return result
        except Exception as exc:
            logger.warning("Bing image search failed: %s", exc)
            return ToolResult(success=False, error=f"Bing image search failed: {exc}")

    # ─────────────────────────────────────────────
    #  SearXNG 请求
    # ─────────────────────────────────────────────

    async def _search_searxng(
        self,
        query: str,
        max_results: int,
        settings: dict[str, Any],
        *,
        freshness: dict[str, Any],
    ) -> ToolResult:
        params: dict[str, Any] = {
            "q": query,
            "format": "json",
            "pageno": 1,
            "language": settings["searxng_language"],
            "categories": self._resolve_searxng_categories(settings, freshness),
        }
        # 时效性查询 → 不指定 engines，让 SearXNG 按 categories=news,general 自动选新闻引擎
        # 普通查询 → 使用配置的引擎列表
        if not freshness.get("wants_recent") and settings["searxng_engines"]:
            params["engines"] = ",".join(settings["searxng_engines"])

        time_range = self._resolve_searxng_time_range(freshness)
        if time_range:
            params["time_range"] = time_range

        client = self._get_http_client()
        resp = await client.get(settings["searxng_url"], params=params, timeout=15)
        resp.raise_for_status()
        data = resp.json()

        raw_results = list(data.get("results", []) or [])
        prepared = self._prepare_web_results(raw_results, query)
        prepared = self._apply_host_diversity(prepared, max_results)

        if not prepared:
            return ToolResult(
                success=True,
                output=f"No results found for: {query}",
                data={"results": [], "query": query, "provider": "searxng"},
                display={"type": "search_results", "results": [], "query": query},
            )

        provider_label = f"searxng:{','.join(settings['searxng_engines'])}" if settings["searxng_engines"] else "searxng"
        return ToolResult(
            success=True,
            output=self._format_web_output(query, prepared, provider_label),
            data={
                "results": prepared,
                "query": query,
                "provider": "searxng",
                "engines": settings["searxng_engines"],
                "url": settings["searxng_url"],
            },
            display={"type": "search_results", "results": prepared, "query": query},
        )

    async def _search_bing_images(
        self,
        query: str,
        max_results: int,
    ) -> ToolResult:
        """通过 Bing 网页抓取获取图片结果（无需 API Key）。"""
        logger.info("Bing image request: query=%r, max_results=%d", query, max_results)
        results = await _fetch_bing_images(query, max_results)
        logger.info("Bing image response: %d results for query=%r", len(results), query)

        if not results:
            return ToolResult(
                success=True,
                output=f"No image results found for: {query}",
                data={"query": query, "results": [], "provider": "bing"},
                display={"type": "image_search_results", "query": query, "results": []},
            )

        lines = [
            f"Visual references for: {query}",
            "",
            "回答规则：不要在回答中写 ![](url) 图片标记，系统会自动在合适位置配图。不要输出原始 URL。",
            "",
        ]
        for index, item in enumerate(results, start=1):
            caption = self._natural_caption(item["title"], query, index)
            embed_url = item["thumbnail_url"] or item["image_url"]
            alt_text = caption.replace("]", "").replace("[", "")[:80] or f"image-{index}"
            lines.append(f"[{index}] Caption: {caption}")
            lines.append(f"    Embed: ![{alt_text}]({embed_url})")
            lines.append("")

        return ToolResult(
            success=True,
            output="\n".join(lines),
            data={
                "query": query,
                "results": results,
                "provider": "bing",
            },
            display={"type": "image_search_results", "query": query, "results": results},
        )

    # ─────────────────────────────────────────────
    #  结果准备与页面正文丰富
    # ─────────────────────────────────────────────

    def _prepare_web_results(
        self,
        raw_results: list[dict[str, Any]],
        query: str,
    ) -> list[dict[str, str]]:
        """将 SearXNG 原始结果转换为标准格式，保持搜索引擎原始排序。"""
        prepared: list[dict[str, str]] = []
        for index, item in enumerate(raw_results):
            title = str(item.get("title") or "").strip()
            url = str(item.get("url") or "").strip()
            snippet = str(item.get("content") or item.get("snippet") or "").strip()
            published_date = self._extract_published_date(item, title, snippet, url)
            prepared.append(
                {
                    "title": title or f"结果 {index + 1}",
                    "url": url,
                    "snippet": snippet,
                    "published_date": published_date,
                }
            )
        return prepared

    async def _enrich_results_with_page_fetch(
        self,
        results: list[dict[str, str]],
        *,
        max_pages: int = 5,
    ) -> list[dict[str, str]]:
        """并发抓取页面正文，用更丰富的摘要替换搜索引擎 snippet。"""
        if not results:
            return results

        enriched = [dict(item) for item in results]
        candidate_indexes: list[int] = []
        for index, item in enumerate(enriched):
            url = str(item.get("url") or "").strip()
            if not url or self._should_skip_page_fetch(url):
                continue
            candidate_indexes.append(index)
            if len(candidate_indexes) >= max_pages:
                break

        if not candidate_indexes:
            return enriched

        tasks = [self._fetch_page_excerpt(enriched[i]["url"]) for i in candidate_indexes]
        excerpts = await asyncio.gather(*tasks, return_exceptions=True)

        for index, excerpt in zip(candidate_indexes, excerpts, strict=False):
            if isinstance(excerpt, Exception):
                logger.warning("Page fetch failed for %s: %s", enriched[index].get("url"), excerpt)
                continue
            excerpt_text = str(excerpt or "").strip()
            if not excerpt_text:
                continue
            enriched[index]["page_excerpt"] = excerpt_text
            if self._should_replace_snippet(
                str(enriched[index].get("snippet") or ""),
                excerpt_text,
            ):
                enriched[index]["snippet"] = excerpt_text

        return enriched

    async def _fetch_page_excerpt(self, url: str) -> str:
        """抓取单个页面，提取正文摘要。"""
        target_url = str(url or "").strip()
        if not target_url:
            return ""
        if not target_url.startswith(("http://", "https://")):
            target_url = "https://" + target_url
        if self._should_skip_page_fetch(target_url):
            return ""

        client = self._get_http_client()
        resp = await client.get(target_url, timeout=12)
        resp.raise_for_status()
        content_type = str(resp.headers.get("content-type") or "").lower()
        if "text/html" in content_type:
            text = WebFetchTool()._html_to_text(resp.text)
        elif content_type.startswith("text/"):
            text = resp.text
        else:
            return ""
        return self._select_relevant_excerpt(text)

    def _should_skip_page_fetch(self, url: str) -> bool:
        """跳过无法/不适合抓取正文的站点。"""
        host = self._extract_host(url)
        if not host:
            return True
        return any(self._host_matches(host, blocked) for blocked in PAGE_FETCH_SKIP_HOSTS)

    @staticmethod
    def _select_relevant_excerpt(text: str) -> str:
        """从页面正文中提取有意义的前几行作为摘要。"""
        lines = [
            MULTI_SPACE_PATTERN.sub(" ", line).strip()
            for line in re.split(r"[\r\n]+", str(text or ""))
        ]
        filtered: list[str] = []
        for line in lines:
            if len(line) < 28 or len(line) > 260:
                continue
            if re.search(r"(首页|登录|注册|打开App|打开APP|客户端下载|免责声明|版权所有|返回顶部)", line, re.IGNORECASE):
                continue
            filtered.append(line)

        if not filtered:
            compact = MULTI_SPACE_PATTERN.sub(" ", str(text or "")).strip()
            return compact[:400].strip()

        selected = filtered[:4]
        return " ".join(selected).strip()[:600]

    @staticmethod
    def _should_replace_snippet(current_snippet: str, new_excerpt: str) -> bool:
        """判断是否用页面摘要替换原始 snippet。"""
        current = str(current_snippet or "").strip()
        excerpt = str(new_excerpt or "").strip()
        if not excerpt:
            return False
        if not current:
            return True
        return len(current) < 60 and len(excerpt) >= 80

    # ─────────────────────────────────────────────
    #  Host 多样性去重
    # ─────────────────────────────────────────────

    def _apply_host_diversity(self, results: list[dict[str, str]], max_results: int) -> list[dict[str, str]]:
        """同一站点最多保留 2 条结果，保证来源多样性。"""
        selected: list[dict[str, str]] = []
        deferred: list[dict[str, str]] = []
        host_counts: dict[str, int] = {}

        for item in results:
            host = self._extract_host(str(item.get("url") or ""))
            site_key = self._host_site_key(host)
            if site_key and host_counts.get(site_key, 0) >= 2:
                deferred.append(item)
                continue
            selected.append(item)
            if site_key:
                host_counts[site_key] = host_counts.get(site_key, 0) + 1
            if len(selected) >= max_results:
                return selected

        for item in deferred:
            selected.append(item)
            if len(selected) >= max_results:
                break

        return selected[:max_results]

    @staticmethod
    def _host_site_key(host: str) -> str:
        """提取站点主域名用于去重（如 m.baidu.com → baidu.com）。"""
        value = str(host or "").strip().lower()
        if not value:
            return ""

        parts = [part for part in value.split(".") if part]
        if len(parts) <= 2:
            return value

        if len(parts) >= 3 and parts[-2] in {"com", "net", "org", "gov", "edu"}:
            return ".".join(parts[-3:])

        return ".".join(parts[-2:])

    # ─────────────────────────────────────────────
    #  Freshness（时效性检测 → SearXNG 参数）
    # ─────────────────────────────────────────────

    @staticmethod
    def _build_freshness_profile(query: str) -> dict[str, Any]:
        """检测查询是否需要时效性过滤。"""
        text = str(query or "").strip()
        now = datetime.now(timezone.utc)
        return {
            "wants_recent": bool(RECENCY_SIGNAL_PATTERN.search(text)),
            "short_window": bool(SHORT_WINDOW_RECENCY_PATTERN.search(text)),
            "has_explicit_year": bool(EXPLICIT_YEAR_PATTERN.search(text)),
            "current_year": now.year,
        }

    @staticmethod
    def _resolve_searxng_time_range(freshness: dict[str, Any]) -> str | None:
        if not freshness.get("wants_recent"):
            return None
        if freshness.get("short_window"):
            return "month"
        return "year"

    @staticmethod
    def _resolve_searxng_categories(settings: dict[str, Any], freshness: dict[str, Any]) -> str:
        if freshness.get("wants_recent"):
            return str(settings.get("searxng_recent_categories") or DEFAULT_SEARXNG_RECENT_CATEGORIES).strip()
        return str(settings.get("searxng_category") or DEFAULT_SEARXNG_CATEGORY).strip()

    # ─────────────────────────────────────────────
    #  日期提取
    # ─────────────────────────────────────────────

    @staticmethod
    def _extract_published_date(
        raw_item: dict[str, Any],
        title: str,
        snippet: str,
        url: str,
    ) -> str:
        for key in ("publishedDate", "published_date", "published", "date", "pubdate"):
            value = str(raw_item.get(key) or "").strip()
            if value:
                return value

        for text in (title, snippet, url):
            matched = SmartSearchTool._match_date_text(text)
            if matched:
                return matched
        return ""

    @staticmethod
    def _match_date_text(text: str) -> str:
        value = str(text or "")
        for pattern in DATE_PATTERNS:
            match = pattern.search(value)
            if not match:
                continue
            year = match.groupdict().get("year") or ""
            month = match.groupdict().get("month") or ""
            day = match.groupdict().get("day") or ""
            if year and month and day:
                return f"{year}-{int(month):02d}-{int(day):02d}"
            if year and month:
                return f"{year}-{int(month):02d}"
            if year:
                return year
        return ""

    # ─────────────────────────────────────────────
    #  工具函数
    # ─────────────────────────────────────────────

    @staticmethod
    def _extract_host(url: str) -> str:
        host = urlparse(str(url or "")).netloc.lower().strip()
        if host.startswith("www."):
            host = host[4:]
        return host

    @staticmethod
    def _host_matches(host: str, domain: str) -> bool:
        value = str(host or "").strip().lower()
        target = str(domain or "").strip().lower()
        return bool(value and target and (value == target or value.endswith(f".{target}")))

    @staticmethod
    def _attach_query_metadata(result: ToolResult, *, query: str) -> ToolResult:
        if not result.success:
            return result

        if result.data is None:
            result.data = {}
        result.data["query"] = query

        if isinstance(result.display, dict):
            result.display["query"] = query

        return result

    @staticmethod
    def _format_web_output(query: str, results: list[dict[str, str]], provider_label: str | None) -> str:
        lines: list[str] = [f"Search results for: {query}", ""]
        for i, item in enumerate(results, 1):
            lines.append(f"[{i}] {item.get('title', 'No title')}")
            if item.get("url"):
                lines.append(f"    URL: {item['url']}")
            if item.get("published_date"):
                lines.append(f"    Date: {item['published_date']}")
            if item.get("snippet"):
                lines.append(f"    {item['snippet']}")
            lines.append("")
        if provider_label:
            lines.append(f"Source: {provider_label}")
        return "\n".join(lines).strip()

    @staticmethod
    def _natural_caption(title: str, query: str, index: int) -> str:
        text = MULTI_SPACE_PATTERN.sub(" ", str(title or "")).strip(" -_|")
        text = re.sub(r"https?://\S+", "", text, flags=re.IGNORECASE).strip(" -_|")
        if not text:
            text = query
        if len(text) > 36:
            text = text[:36].rstrip(" -_|,，。；;:：") + "..."
        return text or f"{query} 图片 {index}"

    @staticmethod
    def _extract_web_results(result: ToolResult | None) -> list[dict[str, str]]:
        if not result or not result.success or not isinstance(result.data, dict):
            return []
        results = result.data.get("results")
        if not isinstance(results, list):
            return []
        return [item for item in results if isinstance(item, dict)]

    @staticmethod
    def _extract_image_results(result: ToolResult | None) -> list[dict[str, str]]:
        if not result or not result.success or not isinstance(result.data, dict):
            return []
        results = result.data.get("results")
        if not isinstance(results, list):
            return []
        return [item for item in results if isinstance(item, dict)]
