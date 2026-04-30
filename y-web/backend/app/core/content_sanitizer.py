"""
content_sanitizer — 助手回复内容清洗

从 query_engine.py 提取，负责：
- 移除 LLM 生成的图片 markdown 标记
- 移除 think 块
- 清理重复推荐内容
- 移除图片元数据行
"""
from __future__ import annotations

import re

from .patterns import (
    EXPLICIT_LINK_REQUEST_PATTERN,
    GEMMA_THINK_BLOCK_PATTERN,
    GEMMA_THINK_TAG_PATTERN,
    IMAGE_METADATA_LINE_PATTERNS,
    MARKDOWN_IMAGE_INLINE_PATTERN,
    MARKDOWN_IMAGE_ONLY_LINE_PATTERNS,
    MARKDOWN_TABLE_BLOCK_PATTERN,
    NUMBERED_LIST_ITEM_PATTERN,
    THINK_BLOCK_PATTERN,
    THINK_TAG_PATTERN,
    VISUAL_RECOMMENDATION_QUERY_PATTERN,
)


def sanitize_assistant_content(
    content: str,
    *,
    allow_inline_images: bool,
    remove_markdown_tables: bool = False,
    source_user_input: str = "",
) -> str:
    if allow_inline_images or not content:
        sanitized = content
    else:
        sanitized = content
        for pattern in MARKDOWN_IMAGE_ONLY_LINE_PATTERNS:
            sanitized = pattern.sub("", sanitized)
        sanitized = MARKDOWN_IMAGE_INLINE_PATTERN.sub("", sanitized)

    if remove_markdown_tables:
        sanitized = MARKDOWN_TABLE_BLOCK_PATTERN.sub("\n", sanitized)
    sanitized = THINK_BLOCK_PATTERN.sub("", sanitized)
    sanitized = GEMMA_THINK_BLOCK_PATTERN.sub("", sanitized)
    sanitized = THINK_TAG_PATTERN.sub("", sanitized)
    sanitized = GEMMA_THINK_TAG_PATTERN.sub("", sanitized)
    if allow_inline_images and not user_explicitly_wants_links(source_user_input):
        sanitized = strip_image_result_metadata_lines(sanitized)
    sanitized = trim_repetitive_recommendation_content(
        sanitized,
        source_user_input=source_user_input,
    )
    sanitized = re.sub(r"[ \t]+\n", "\n", sanitized)
    sanitized = re.sub(r"\n{3,}", "\n\n", sanitized)
    return sanitized.strip()


def user_explicitly_wants_links(user_input: str) -> bool:
    return bool(EXPLICIT_LINK_REQUEST_PATTERN.search(str(user_input or "").strip()))


def strip_image_result_metadata_lines(content: str) -> str:
    sanitized = content
    for pattern in IMAGE_METADATA_LINE_PATTERNS:
        sanitized = pattern.sub("", sanitized)
    sanitized = re.sub(r"\n{3,}", "\n\n", sanitized)
    return sanitized


def is_visual_recommendation_query(user_input: str) -> bool:
    return bool(VISUAL_RECOMMENDATION_QUERY_PATTERN.search(str(user_input or "").strip()))


def normalize_numbered_item_title(title: str) -> str:
    normalized = str(title or "")
    normalized = re.sub(r"\*\*|__|[`#>*_]", "", normalized)
    normalized = re.sub(r"\s*\([^)]*\)\s*", " ", normalized)
    normalized = re.sub(r"\s+", " ", normalized)
    return normalized.strip().lower()


def trim_repetitive_recommendation_content(
    content: str, *, source_user_input: str = ""
) -> str:
    if not content or not is_visual_recommendation_query(source_user_input):
        return content

    matches = list(NUMBERED_LIST_ITEM_PATTERN.finditer(content))
    if len(matches) < 2:
        return content

    prefix = content[: matches[0].start()].strip()
    kept_sections: list[str] = []
    seen_titles: set[str] = set()
    changed = False

    for index, match in enumerate(matches):
        title_key = normalize_numbered_item_title(match.group(2))
        if title_key and title_key in seen_titles:
            changed = True
            break
        if len(kept_sections) >= 8:
            changed = True
            break

        if title_key:
            seen_titles.add(title_key)

        next_start = matches[index + 1].start() if index + 1 < len(matches) else len(content)
        section = content[match.start() : next_start].strip()
        if section:
            kept_sections.append(section)

    if not changed:
        return content

    result_parts: list[str] = []
    if prefix:
        result_parts.append(prefix)
    result_parts.extend(kept_sections)

    cleaned = "\n\n".join(part for part in result_parts if part.strip()).strip()
    if cleaned and kept_sections:
        cleaned += "\n\n如果你想，我可以再按美食、夜景、亲子、购物或一日路线继续细分推荐。"
    return cleaned or content
