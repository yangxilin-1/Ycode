"""
image_handler — 图片处理工具

从 query_engine.py 提取，负责：
- 提取 / 合并工具返回的图片结果
- 判断工具结果是否含图片 / widget
- 构建图片画廊 markdown
- 按段落结构插入配图
"""
from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

from ..tools.base import ToolResult
from .patterns import (
    MARKDOWN_IMAGE_INLINE_PATTERN,
    MARKDOWN_IMAGE_ONLY_LINE_PATTERNS,
    RECOMMENDATION_HELPER_PATTERN,
    VISUAL_QUERY_HELPER_PATTERN,
    VISUAL_RECOMMENDATION_QUERY_PATTERN,
    WEATHER_PUNCT_PATTERN,
)

logger = logging.getLogger(__name__)


def extract_inline_image_results(result: ToolResult) -> list[dict[str, str]]:
    display = result.display if isinstance(result.display, dict) else {}
    results = display.get("images")
    if not isinstance(results, list):
        results = display.get("results")
    if not isinstance(results, list):
        return []
    extracted: list[dict[str, str]] = []
    for item in results:
        if not isinstance(item, dict):
            continue
        image_url = str(item.get("image_url") or "").strip()
        thumbnail_url = str(item.get("thumbnail_url") or image_url).strip()
        title = str(item.get("title") or "").strip()
        if not (thumbnail_url or image_url):
            continue
        extracted.append({
            "title": title,
            "image_url": image_url,
            "thumbnail_url": thumbnail_url,
        })
    return extracted


def merge_inline_image_results(
    existing: list[dict[str, str]],
    incoming: list[dict[str, str]],
) -> list[dict[str, str]]:
    merged = list(existing)
    seen = {
        str(item.get("image_url") or item.get("thumbnail_url") or "").strip()
        for item in merged
        if isinstance(item, dict)
    }
    for item in incoming:
        if not isinstance(item, dict):
            continue
        key = str(item.get("image_url") or item.get("thumbnail_url") or "").strip()
        if not key or key in seen:
            continue
        merged.append(item)
        seen.add(key)
    return merged


def tool_result_has_images(tool_name: str, result: ToolResult) -> bool:
    if tool_name != "smart_search" or not result.success:
        return False
    display = result.display if isinstance(result.display, dict) else {}
    results = display.get("images")
    if not isinstance(results, list):
        results = display.get("results")
    return isinstance(results, list) and any(
        isinstance(item, dict) and (item.get("thumbnail_url") or item.get("image_url"))
        for item in results
    )


def tool_result_is_widget(tool_name: str, result: ToolResult) -> bool:
    if tool_name != "show_widget" or not result.success:
        return False
    display = result.display if isinstance(result.display, dict) else {}
    return display.get("type") == "widget" and isinstance(display.get("widget"), dict)


def is_visual_recommendation_query(user_input: str) -> bool:
    return bool(VISUAL_RECOMMENDATION_QUERY_PATTERN.search(str(user_input or "").strip()))


def build_image_search_query(user_input: str) -> str:
    text = str(user_input or "").strip()
    if not text:
        return ""

    stripped = RECOMMENDATION_HELPER_PATTERN.sub(" ", text)
    stripped = VISUAL_QUERY_HELPER_PATTERN.sub(" ", stripped)
    stripped = WEATHER_PUNCT_PATTERN.sub(" ", stripped)
    stripped = re.sub(r"\s+", " ", stripped).strip()
    stripped = re.sub(r"(?:的地方|地方|景点|好玩|可玩|类似|之类|的)$", "", stripped).strip()

    if is_visual_recommendation_query(text):
        base = stripped or text
        if base and not re.search(
            r"(景点|景区|旅游|旅行|古镇|古城|街区|博物馆|公园|寺|塔|城墙|遗址|山|湖|美食)",
            base,
            re.IGNORECASE,
        ):
            base = f"{base} 景点".strip()
        return base

    return stripped or text


def extract_topic_keyword(user_input: str) -> str:
    """从用户输入中提取主题关键词，如 '武汉有什么好玩的' → '武汉'。"""
    text = str(user_input or "").strip()
    if not text:
        return ""
    text = RECOMMENDATION_HELPER_PATTERN.sub("", text)
    text = VISUAL_QUERY_HELPER_PATTERN.sub("", text)
    text = re.sub(
        r"[有哪些什么的地方值得去好不好看吗呢啊吧呀嘛哦？?！!，,。.、\s]+",
        " ",
        text,
    ).strip()
    return text[:15].strip()


def build_image_gallery(
    images: list[dict[str, str]],
    max_images: int = 6,
) -> str:
    if not images:
        return ""

    items: list[str] = []
    seen_urls: set[str] = set()
    for img in images:
        if len(items) >= max_images:
            break
        url = img.get("thumbnail_url") or img.get("image_url") or ""
        if not url or url in seen_urls:
            continue
        seen_urls.add(url)
        alt = (img.get("title") or "image")
        alt = alt.replace("\n", " ").replace("[", "").replace("]", "").replace("(", "").replace(")", "").strip()[:60] or "image"
        items.append(f"![{alt}]({url})")

    if not items:
        return ""

    return "\n\n" + " ".join(items)


async def search_and_insert_section_images(
    content: str,
    user_input: str,
    *,
    existing_images: list[dict[str, str]] | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """按标题精准配图：优先使用工具已获取的图片，不足时再搜索补充。"""
    from ..tools.smart_search import (
        _fetch_bing_images,
    )

    # 先清除 LLM 可能生成的通用/不匹配图片
    content = MARKDOWN_IMAGE_INLINE_PATTERN.sub("", content)
    for pattern in MARKDOWN_IMAGE_ONLY_LINE_PATTERNS:
        content = pattern.sub("", content)
    content = re.sub(r"\n{3,}", "\n\n", content).strip()

    section_pattern = re.compile(
        r"(?m)^(?:"
        r"\s*\d+[\.)\、]\s*\**\s*(.+?)\s*\**"
        r"|"
        r"[^\n*]{0,10}\*\*([^\n*]+)\*\*"
        r")\s*$"
    )
    matches = list(section_pattern.finditer(content))
    if len(matches) < 2:
        return content, []

    headings: list[str] = []
    for m in matches:
        raw = (m.group(1) or m.group(2) or "").strip()
        heading_text = re.sub(r"\*\*|__|[`#>*_]", "", raw).strip()
        if heading_text:
            headings.append(heading_text)

    if not headings:
        return content, []

    headings = headings[:10]
    matches = matches[:10]
    num_sections = len(headings)
    IMAGES_PER_SECTION = 1
    section_images: list[list[dict[str, str]]] = [[] for _ in range(num_sections)]
    used_indices: set[int] = set()

    if existing_images:
        def _is_strong_match(img_title: str, heading: str) -> bool:
            if not img_title or not heading or len(heading) < 2:
                return False
            for i in range(len(heading) - 1):
                if heading[i : i + 2] in img_title:
                    return True
            return False

        for sec_idx, heading in enumerate(headings):
            for img_idx, img in enumerate(existing_images):
                if img_idx in used_indices:
                    continue
                if len(section_images[sec_idx]) >= IMAGES_PER_SECTION:
                    break
                if _is_strong_match(img.get("title", ""), heading):
                    url = img.get("thumbnail_url") or img.get("image_url") or ""
                    alt = (img.get("title") or heading).replace("[", "").replace("]", "")[:80]
                    if url:
                        section_images[sec_idx].append({"alt": alt, "url": url})
                        used_indices.add(img_idx)

    if existing_images:
        unused_images = [
            img for idx, img in enumerate(existing_images) if idx not in used_indices
        ]
        unused_idx = 0
        for sec_idx in range(num_sections):
            need = IMAGES_PER_SECTION - len(section_images[sec_idx])
            while need > 0 and unused_idx < len(unused_images):
                img = unused_images[unused_idx]
                url = img.get("thumbnail_url") or img.get("image_url") or ""
                alt = (img.get("title") or headings[sec_idx]).replace("[", "").replace("]", "")[:80]
                if url:
                    section_images[sec_idx].append({"alt": alt, "url": url})
                    need -= 1
                unused_idx += 1

    sections_needing: list[tuple[int, int]] = []
    for sec_idx in range(num_sections):
        need = IMAGES_PER_SECTION - len(section_images[sec_idx])
        if need > 0:
            sections_needing.append((sec_idx, need))

    if sections_needing:
        topic = extract_topic_keyword(user_input)

        async def _bing_fetch(heading: str, count: int = 2) -> list[dict[str, str]]:
            query = f"{topic} {heading}" if topic else heading
            try:
                bing_results = await _fetch_bing_images(query, count, timeout=6)
                found: list[dict[str, str]] = []
                for img in bing_results:
                    embed_url = img.get("thumbnail_url") or img.get("image_url") or ""
                    alt = (img.get("title") or heading).replace("[", "").replace("]", "")[:80] or heading
                    if embed_url:
                        found.append({"alt": alt, "url": embed_url})
                return found
            except Exception as exc:
                logger.warning("Bing section image search failed for %r: %s", heading, exc)
                return []

        fetch_tasks = [
            _bing_fetch(headings[sec_idx], need) for sec_idx, need in sections_needing
        ]
        results = await asyncio.gather(*fetch_tasks, return_exceptions=True)
        for (sec_idx, _need), result in zip(sections_needing, results):
            if isinstance(result, list):
                section_images[sec_idx].extend(result)

    section_image_data: list[dict[str, Any]] = []
    for idx, heading in enumerate(headings):
        imgs = section_images[idx] if idx < len(section_images) else []
        if imgs:
            section_image_data.append({
                "section_index": idx,
                "heading": heading,
                "images": [{"alt": img["alt"], "url": img["url"]} for img in imgs],
            })

    result_parts: list[str] = []
    for i, match in enumerate(matches):
        section_start = match.start()
        next_start = matches[i + 1].start() if i + 1 < len(matches) else len(content)
        if i == 0 and section_start > 0:
            result_parts.append(content[:section_start].rstrip())
        section_text = content[section_start:next_start].rstrip()
        result_parts.append(section_text)

    assembled = "\n\n".join(part for part in result_parts if part.strip())
    return assembled, section_image_data
