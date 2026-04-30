"""
weather_utils — 天气相关检测与定位工具

从 query_engine.py 提取，负责：
- 判断用户输入是否为天气查询
- 判断是否需要追问城市
- 提取天气查询中的地名
- 生成定位状态描述
"""
from __future__ import annotations

import re
from typing import Any

from .patterns import (
    WEATHER_HELPER_WORD_PATTERN,
    WEATHER_LOCAL_WORD_PATTERN,
    WEATHER_PUNCT_PATTERN,
    WEATHER_QUERY_PATTERN,
    WEATHER_TIME_WORD_PATTERN,
)


def is_weather_query(user_input: str) -> bool:
    return bool(WEATHER_QUERY_PATTERN.search(str(user_input or "").strip()))


def weather_query_requires_location_confirmation(
    user_input: str,
    client_context: dict[str, Any] | None,
) -> bool:
    if not is_weather_query(user_input):
        return False
    if client_context_has_location(client_context):
        return False
    return not extract_weather_location_candidate(user_input)


def client_context_has_location(client_context: dict[str, Any] | None) -> bool:
    if not client_context:
        return False
    current_city = str(client_context.get("current_city") or "").strip()
    latitude = str(client_context.get("latitude") or "").strip()
    longitude = str(client_context.get("longitude") or "").strip()
    return bool(current_city or (latitude and longitude))


def describe_client_location_status(client_context: dict[str, Any] | None) -> str:
    if not client_context:
        return "前端没有提供定位结果"

    status = str(client_context.get("location_status") or "").strip().lower()
    if status == "resolved":
        return "已获取定位"

    status_mapping = {
        "permission_denied": "用户拒绝了浏览器定位权限",
        "position_unavailable": "浏览器暂时无法获取有效定位",
        "timeout": "浏览器定位超时",
        "timeout_waiting": "等待浏览器定位结果超时",
        "insecure_context": "当前页面环境不支持浏览器定位",
        "unsupported": "当前浏览器不支持定位",
        "error": "浏览器定位过程中出现异常",
    }
    if status in status_mapping:
        return status_mapping[status]

    return "没有拿到可用定位结果"


def extract_weather_location_candidate(user_input: str) -> str:
    stripped = str(user_input or "")
    stripped = WEATHER_QUERY_PATTERN.sub(" ", stripped)
    stripped = WEATHER_TIME_WORD_PATTERN.sub(" ", stripped)
    stripped = WEATHER_HELPER_WORD_PATTERN.sub(" ", stripped)
    stripped = WEATHER_LOCAL_WORD_PATTERN.sub(" ", stripped)
    stripped = WEATHER_PUNCT_PATTERN.sub(" ", stripped)
    stripped = re.sub(r"\s+", " ", stripped).strip()
    return stripped


def enforce_weather_location_clarification_reply(
    content: str,
    *,
    clarification_required: bool,
) -> str:
    if not clarification_required:
        return content

    text = str(content or "").strip()
    confirmation_markers = (
        "哪个城市", "哪座城市", "什么城市", "告诉我城市", "提供城市",
        "城市名", "你的城市", "查询哪个城市", "没拿到定位", "没有拿到定位",
        "定位", "地点",
    )
    if text and any(marker in text for marker in confirmation_markers):
        return text

    return "我这边没拿到你的定位。请告诉我你想查哪个城市，我再帮你看天气。"


def infer_client_city(client_context: dict[str, Any] | None) -> str:
    if not client_context:
        return ""
    return str(client_context.get("current_city") or "").strip()
