"""天气查询工具 - 和风天气优先，高德天气兜底"""
from __future__ import annotations

import logging
import re
import time
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx
import jwt

from ..config import _load_env_values
from .base import BaseTool, PermissionLevel, ToolContext, ToolResult

logger = logging.getLogger(__name__)

DEFAULT_QWEATHER_API_HOST = ""
DEFAULT_QWEATHER_LANG = "zh"
DEFAULT_QWEATHER_UNIT = "m"
DEFAULT_QWEATHER_JWT_TTL_SECONDS = 900
DEFAULT_AMAP_BASE_URL = "https://restapi.amap.com"
DEFAULT_TIMEOUT_SECONDS = 12
DEFAULT_FORECAST_DAYS = 3
MAX_FORECAST_DAYS = 4

WEATHER_WORD_PATTERN = re.compile(
    r"(天气|气温|温度|下雨|下雪|降雨|降雪|晴天?|阴天?|多云|雷雨|风力|湿度|预报|几度|多少度|冷不冷|热不热|"
    r"带伞|weather|forecast|temperature|rain|snow|sunny|cloudy|windy)",
    re.IGNORECASE,
)
TIME_WORD_PATTERN = re.compile(
    r"(今天|明天|后天|今晚|现在|当前|此刻|最近|本周|这周|周末|未来|接下来|未来几天|"
    r"today|tomorrow|tonight|now|current|this week|weekend|next few days)",
    re.IGNORECASE,
)
HELPER_WORD_PATTERN = re.compile(
    r"(怎样|怎么样|如何|多少度|几度|冷不冷|热不热|带伞吗|要带伞吗|会不会|有没有|请问|帮我查(?:一下)?|"
    r"查(?:一下)?|看(?:一下)?|告诉我|给我看看|适合出门吗|适合穿什么)",
    re.IGNORECASE,
)
LOCAL_WORD_PATTERN = re.compile(
    r"(我这里|我们这里|这里|这边|当地|本地|当前城市|所在城市|当前位置|附近|周围|离我近的地方|"
    r"here|local|my city|current city)",
    re.IGNORECASE,
)
PUNCT_PATTERN = re.compile(r"[，。！？、,.!?/\\:;\"'()\[\]{}<>~`@#$%^&*_+=|-]+")
NUMBERED_DAY_PATTERN = re.compile(r"(未来|接下来)?([0-9一二三四])天", re.IGNORECASE)
FORECAST_TRIGGER_PATTERN = re.compile(r"(预报|未来|接下来|明天|后天|这周|周末)", re.IGNORECASE)

CHINESE_DIGIT_MAP = {"一": 1, "二": 2, "三": 3, "四": 4}
WEEKDAY_MAP = {"1": "周一", "2": "周二", "3": "周三", "4": "周四", "5": "周五", "6": "周六", "7": "周日"}


class WeatherProviderError(Exception):
    def __init__(self, message: str, *, fallback_to_amap: bool = False) -> None:
        super().__init__(message)
        self.fallback_to_amap = fallback_to_amap


def _normalize_qweather_host(value: str) -> str:
    text = str(value or "").strip().rstrip("/")
    if not text:
        return ""
    if text.startswith("http://") or text.startswith("https://"):
        return text
    return f"https://{text}"


@lru_cache(maxsize=1)
def _load_weather_settings() -> dict[str, Any]:
    env_values = _load_env_values()
    qweather_host = _normalize_qweather_host(
        str(env_values.get("WEATHER_QWEATHER_API_HOST") or env_values.get("QWEATHER_API_HOST") or DEFAULT_QWEATHER_API_HOST).strip()
    )
    qweather_project_id = str(
        env_values.get("WEATHER_QWEATHER_PROJECT_ID") or env_values.get("QWEATHER_PROJECT_ID") or ""
    ).strip()
    qweather_kid = str(env_values.get("WEATHER_QWEATHER_KID") or env_values.get("QWEATHER_KID") or "").strip()
    qweather_private_key = str(
        env_values.get("WEATHER_QWEATHER_PRIVATE_KEY") or env_values.get("QWEATHER_PRIVATE_KEY") or ""
    ).strip()
    qweather_private_key_path = str(env_values.get("WEATHER_QWEATHER_PRIVATE_KEY_PATH") or "").strip()
    amap_key = (
        str(env_values.get("WEATHER_AMAP_KEY") or "").strip()
        or str(env_values.get("AMAP_WEB_SERVICE_KEY") or "").strip()
        or str(env_values.get("AMAP_KEY") or "").strip()
    )
    amap_base_url = str(env_values.get("WEATHER_AMAP_BASE_URL") or DEFAULT_AMAP_BASE_URL).strip() or DEFAULT_AMAP_BASE_URL
    timeout_raw = str(env_values.get("WEATHER_FETCH_TIMEOUT_SECONDS") or DEFAULT_TIMEOUT_SECONDS).strip()
    jwt_ttl_raw = str(
        env_values.get("WEATHER_QWEATHER_JWT_TTL_SECONDS")
        or env_values.get("QWEATHER_JWT_TTL_SECONDS")
        or DEFAULT_QWEATHER_JWT_TTL_SECONDS
    ).strip()
    try:
        timeout = max(5, min(int(timeout_raw), 30))
    except ValueError:
        timeout = DEFAULT_TIMEOUT_SECONDS
    try:
        jwt_ttl_seconds = max(300, min(int(jwt_ttl_raw), 86400))
    except ValueError:
        jwt_ttl_seconds = DEFAULT_QWEATHER_JWT_TTL_SECONDS

    return {
        "timeout": timeout,
        "qweather": {
            "api_host": qweather_host,
            "project_id": qweather_project_id,
            "kid": qweather_kid,
            "private_key": qweather_private_key,
            "private_key_path": qweather_private_key_path,
            "jwt_ttl_seconds": jwt_ttl_seconds,
            "lang": str(env_values.get("WEATHER_QWEATHER_LANG") or env_values.get("QWEATHER_LANG") or DEFAULT_QWEATHER_LANG).strip() or DEFAULT_QWEATHER_LANG,
            "unit": str(env_values.get("WEATHER_QWEATHER_UNIT") or env_values.get("QWEATHER_UNIT") or DEFAULT_QWEATHER_UNIT).strip() or DEFAULT_QWEATHER_UNIT,
        },
        "amap": {
            "key": amap_key,
            "base_url": amap_base_url.rstrip("/"),
        },
    }


class WeatherFetchTool(BaseTool):
    @property
    def name(self) -> str:
        return "weather_fetch"

    @property
    def description(self) -> str:
        return (
            "查询城市实时天气和未来几天预报。\n"
            "**应该调用的场景：**\n"
            "- 用户问天气、气温、是否下雨、要不要带伞、穿什么衣服等\n"
            "- 用户问某个城市适不适合出行（与天气相关的判断）\n"
            "- 用户没指定城市时，从 client_context 的 current_city 或浏览器定位推断，不要追问\n"
            "**不需要调用的场景：**\n"
            "- 用户问的和天气无关的话题\n"
            "返回实时天气、温度、风力、湿度及未来预报。"
        )

    @property
    def parameters(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "The original weather request, such as '今天天气怎么样' or '上海明天天气'",
                },
                "days": {
                    "type": "integer",
                    "description": "How many forecast days to include (1-4). Omit to infer from the query.",
                    "default": DEFAULT_FORECAST_DAYS,
                },
            },
            "required": ["query"],
        }

    @property
    def permission_level(self) -> PermissionLevel:
        return PermissionLevel.AUTO

    def get_display_name(self) -> str:
        return "天气查询"

    def get_icon(self) -> str:
        return "cloud-sun"

    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        settings = _load_weather_settings()
        if not self._has_any_weather_provider(settings):
            return ToolResult(
                success=False,
                error=(
                    "天气工具未配置可用服务。请至少配置和风天气 "
                    "WEATHER_QWEATHER_API_HOST + WEATHER_QWEATHER_PROJECT_ID + WEATHER_QWEATHER_KID + "
                    "WEATHER_QWEATHER_PRIVATE_KEY_PATH（或 WEATHER_QWEATHER_PRIVATE_KEY），"
                    "或者配置 WEATHER_AMAP_KEY。"
                ),
            )

        query = str(arguments.get("query") or "").strip()
        if not query:
            city = str(arguments.get("city") or arguments.get("location") or "").strip()
            if city:
                query = f"{city}天气"
        if not query:
            return ToolResult(success=False, error="Empty weather query")

        requested_days = self._coerce_forecast_days(arguments.get("days"))
        forecast_days = self._infer_forecast_days(query, requested_days)

        try:
            async with httpx.AsyncClient(
                timeout=settings["timeout"],
                follow_redirects=True,
                headers={"User-Agent": "mode-b-weather/1.0"},
            ) as client:
                provider_name = ""
                location: dict[str, Any] | None = None
                current: dict[str, Any] | None = None
                forecast: list[dict[str, Any]] = []
                air_quality: dict[str, Any] | None = None

                qweather_error: WeatherProviderError | None = None
                if self._can_use_qweather(settings):
                    try:
                        location = await self._resolve_location_qweather(query, context, client, settings)
                        if location:
                            current = await self._fetch_current_weather_qweather(client, settings, location["location_id"])
                            forecast = await self._fetch_forecast_weather_qweather(client, settings, location["location_id"], forecast_days)
                            try:
                                air_quality = await self._fetch_air_quality_qweather(client, settings, location)
                            except WeatherProviderError as air_exc:
                                logger.info("QWeather air quality skipped: %s", air_exc)
                                air_quality = None
                            provider_name = "和风天气"
                    except WeatherProviderError as exc:
                        qweather_error = exc
                        logger.warning("QWeather failed: %s", exc)

                if location is None or current is None:
                    if qweather_error and not qweather_error.fallback_to_amap:
                        return ToolResult(success=False, error=f"和风天气请求失败：{qweather_error}")

                    if not self._can_use_amap(settings):
                        fallback_reason = f"和风天气请求失败：{qweather_error}" if qweather_error else "未配置高德天气兜底。"
                        return ToolResult(success=False, error=fallback_reason)

                    location = await self._resolve_location_amap(query, context, client, settings)
                    if not location:
                        return ToolResult(
                            success=False,
                            error=(
                                "没有从问题里解析到城市，浏览器也没有提供可用定位坐标。"
                                "请直接说城市名，或允许浏览器提供定位。"
                            ),
                        )

                    prefetched_current = location.pop("_prefetched_current", None)
                    current = prefetched_current if isinstance(prefetched_current, dict) else None
                    if current is None:
                        current = await self._fetch_current_weather_amap(client, settings, location["adcode"])
                    forecast = await self._fetch_forecast_weather_amap(client, settings, location["adcode"])
                    air_quality = None
                    provider_name = "高德天气"

        except httpx.HTTPStatusError as exc:
            logger.warning("Weather API HTTP error: %s", exc)
            return ToolResult(success=False, error=f"天气服务请求失败：HTTP {exc.response.status_code}")
        except WeatherProviderError as exc:
            logger.warning("Weather provider error: %s", exc)
            return ToolResult(success=False, error=f"天气服务请求失败：{exc}")
        except Exception as exc:
            logger.exception("Weather fetch failed: %s", exc)
            return ToolResult(success=False, error=f"天气服务请求失败：{exc}")

        assert location is not None and current is not None
        output = self._build_output(
            query,
            location,
            current,
            forecast,
            forecast_days,
            provider_name=provider_name,
            air_quality=air_quality,
        )

        location_name = str(location.get("display_name") or location.get("city") or location.get("province") or "当前位置")
        widget = self._build_weather_widget(
            location,
            current,
            forecast,
            forecast_days,
            provider_name=provider_name,
            air_quality=air_quality,
        )

        return ToolResult(
            success=True,
            output=output,
            data={
                "query": query,
                "location": location,
                "current": current,
                "forecast": forecast[:forecast_days],
                "provider": provider_name,
                "air_quality": air_quality,
            },
            display={
                "type": "widget",
                "widget": widget or {
                    "widget_type": "weather",
                    "title": f"{location_name}天气",
                    "description": f"定位来源：{self._location_source_label(str(location.get('source') or 'unknown'))} · 数据源：{provider_name or '未知'}",
                },
            },
        )

    @staticmethod
    def _has_any_weather_provider(settings: dict[str, Any]) -> bool:
        return WeatherFetchTool._can_use_qweather(settings) or WeatherFetchTool._can_use_amap(settings)

    @staticmethod
    def _can_use_qweather(settings: dict[str, Any]) -> bool:
        qweather = settings.get("qweather") or {}
        has_jwt_auth = bool(qweather.get("project_id")) and bool(qweather.get("kid")) and bool(
            qweather.get("private_key") or qweather.get("private_key_path")
        )
        return bool(qweather.get("api_host")) and has_jwt_auth

    @staticmethod
    def _can_use_amap(settings: dict[str, Any]) -> bool:
        amap = settings.get("amap") or {}
        return bool(amap.get("key"))

    @staticmethod
    def _coerce_forecast_days(raw_value: Any) -> int | None:
        if raw_value in (None, ""):
            return None
        try:
            value = int(raw_value)
        except (TypeError, ValueError):
            return None
        return max(1, min(value, MAX_FORECAST_DAYS))

    @staticmethod
    def _infer_forecast_days(query: str, requested_days: int | None) -> int:
        if requested_days is not None:
            return requested_days

        match = NUMBERED_DAY_PATTERN.search(query)
        if match:
            raw_days = match.group(2)
            inferred = CHINESE_DIGIT_MAP.get(raw_days, 0) if raw_days in CHINESE_DIGIT_MAP else int(raw_days)
            return max(1, min(inferred, MAX_FORECAST_DAYS))

        if FORECAST_TRIGGER_PATTERN.search(query):
            return MAX_FORECAST_DAYS

        return DEFAULT_FORECAST_DAYS

    async def _resolve_location_qweather(
        self,
        query: str,
        context: ToolContext,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
    ) -> dict[str, Any] | None:
        explicit_location = self._extract_explicit_location(query)
        metadata = context.metadata if isinstance(context.metadata, dict) else {}

        if explicit_location:
            resolved = await self._qweather_city_lookup(client, settings, explicit_location)
            if resolved:
                resolved["source"] = "query"
                return resolved

        current_city = str(metadata.get("current_city") or "").strip()
        if current_city:
            resolved = await self._qweather_city_lookup(client, settings, current_city)
            if resolved:
                resolved["source"] = "current_city"
                return resolved

        coordinates = self._extract_coordinates(metadata)
        if coordinates:
            coord_text = f"{coordinates[1]:.2f},{coordinates[0]:.2f}"
            resolved = await self._qweather_city_lookup(client, settings, coord_text)
            if resolved:
                resolved["source"] = "browser_geolocation"
                resolved["latitude"] = coordinates[0]
                resolved["longitude"] = coordinates[1]
                return resolved

        return None

    async def _resolve_location_amap(
        self,
        query: str,
        context: ToolContext,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
    ) -> dict[str, Any] | None:
        explicit_location = self._extract_explicit_location(query)
        metadata = context.metadata if isinstance(context.metadata, dict) else {}

        if explicit_location:
            resolved = await self._resolve_weather_city_amap(client, settings, explicit_location)
            if resolved:
                resolved["source"] = "query"
                return resolved

            resolved = await self._geocode_address_amap(client, settings, explicit_location)
            if resolved:
                resolved["source"] = "query"
                return resolved

        current_city = str(metadata.get("current_city") or "").strip()
        if current_city:
            resolved = await self._resolve_weather_city_amap(client, settings, current_city)
            if resolved:
                resolved["source"] = "current_city"
                return resolved

            resolved = await self._geocode_address_amap(client, settings, current_city)
            if resolved:
                resolved["source"] = "current_city"
                return resolved

        coordinates = self._extract_coordinates(metadata)
        if coordinates:
            resolved = await self._reverse_geocode_coordinates_amap(client, settings, coordinates[0], coordinates[1])
            if resolved:
                resolved["source"] = "browser_geolocation"
                resolved["latitude"] = coordinates[0]
                resolved["longitude"] = coordinates[1]
                return resolved

        return None

    @staticmethod
    def _extract_explicit_location(query: str) -> str:
        stripped = str(query or "")
        stripped = WEATHER_WORD_PATTERN.sub(" ", stripped)
        stripped = TIME_WORD_PATTERN.sub(" ", stripped)
        stripped = HELPER_WORD_PATTERN.sub(" ", stripped)
        stripped = LOCAL_WORD_PATTERN.sub(" ", stripped)
        stripped = PUNCT_PATTERN.sub(" ", stripped)
        stripped = re.sub(r"\s+", " ", stripped).strip()
        return stripped

    @staticmethod
    def _extract_coordinates(metadata: dict[str, Any]) -> tuple[float, float] | None:
        try:
            latitude = float(metadata.get("latitude"))
            longitude = float(metadata.get("longitude"))
        except (TypeError, ValueError):
            return None

        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            return None
        return latitude, longitude

    async def _qweather_city_lookup(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        location: str,
    ) -> dict[str, Any] | None:
        payload = await self._request_qweather_json(
            client,
            settings,
            "/geo/v2/city/lookup",
            params={"location": location},
        )
        locations = payload.get("location")
        if not isinstance(locations, list) or not locations:
            return None

        candidate = locations[0] if isinstance(locations[0], dict) else {}
        city_name = str(candidate.get("name") or "").strip()
        province = str(candidate.get("adm1") or "").strip()
        adm2 = str(candidate.get("adm2") or "").strip()
        country = str(candidate.get("country") or "").strip()
        location_id = str(candidate.get("id") or "").strip()
        latitude = str(candidate.get("lat") or "").strip()
        longitude = str(candidate.get("lon") or "").strip()

        if not location_id:
            return None

        return {
            "provider": "qweather",
            "provider_name": "和风天气",
            "location_id": location_id,
            "province": province,
            "city": city_name or adm2 or province,
            "district": adm2 if adm2 != city_name else "",
            "country": country,
            "latitude": latitude,
            "longitude": longitude,
            "display_name": self._compose_display_name(province, adm2 or city_name, city_name),
        }

    async def _fetch_current_weather_qweather(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        location_id: str,
    ) -> dict[str, Any]:
        payload = await self._request_qweather_json(
            client,
            settings,
            "/v7/weather/now",
            params={"location": location_id},
        )
        now = payload.get("now")
        if not isinstance(now, dict):
            raise WeatherProviderError("和风天气没有返回实时天气数据", fallback_to_amap=True)

        return {
            "weather": str(now.get("text") or "").strip(),
            "temperature": str(now.get("temp") or "").strip(),
            "winddirection": str(now.get("windDir") or "").strip(),
            "windpower": str(now.get("windScale") or "").strip(),
            "humidity": str(now.get("humidity") or "").strip(),
            "reporttime": str(now.get("obsTime") or "").strip(),
        }

    async def _fetch_forecast_weather_qweather(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        location_id: str,
        forecast_days: int,
    ) -> list[dict[str, Any]]:
        daily_path = "/v7/weather/7d" if forecast_days > 3 else "/v7/weather/3d"
        payload = await self._request_qweather_json(
            client,
            settings,
            daily_path,
            params={"location": location_id},
        )
        daily = payload.get("daily")
        if not isinstance(daily, list):
            return []

        normalized: list[dict[str, Any]] = []
        for item in daily:
            if not isinstance(item, dict):
                continue
            normalized.append(
                {
                    "date": str(item.get("fxDate") or "").strip(),
                    "week": self._week_from_date(str(item.get("fxDate") or "").strip()),
                    "dayweather": str(item.get("textDay") or "").strip(),
                    "nightweather": str(item.get("textNight") or "").strip(),
                    "daytemp": str(item.get("tempMax") or "").strip(),
                    "nighttemp": str(item.get("tempMin") or "").strip(),
                    "daywind": str(item.get("windDirDay") or "").strip(),
                    "nightwind": str(item.get("windDirNight") or "").strip(),
                    "daypower": str(item.get("windScaleDay") or "").strip(),
                    "nightpower": str(item.get("windScaleNight") or "").strip(),
                }
            )
        return normalized

    async def _fetch_air_quality_qweather(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        location: dict[str, Any],
    ) -> dict[str, Any] | None:
        latitude = str(location.get("latitude") or "").strip()
        longitude = str(location.get("longitude") or "").strip()
        if not latitude or not longitude:
            return None

        try:
            lat_value = float(latitude)
            lon_value = float(longitude)
        except (TypeError, ValueError):
            return None

        payload = await self._request_qweather_json(
            client,
            settings,
            f"/airquality/v1/current/{lat_value:.4f}/{lon_value:.4f}",
            params={},
        )
        indexes = payload.get("indexes")
        if not isinstance(indexes, list) or not indexes:
            return None

        preferred = None
        for item in indexes:
            if not isinstance(item, dict):
                continue
            code = str(item.get("code") or "").strip().lower()
            if code in {"cn-mep", "cn-mee", "qaqi"}:
                preferred = item
                break

        selected = preferred or next((item for item in indexes if isinstance(item, dict)), None)
        if not isinstance(selected, dict):
            return None

        primary = selected.get("primaryPollutant")
        advice = selected.get("health")
        if isinstance(primary, dict):
            primary_text = str(primary.get("name") or primary.get("fullName") or "").strip()
        else:
            primary_text = str(primary or "").strip()

        if isinstance(advice, dict):
            advice_text = str(
                advice.get("generalPopulation")
                or advice.get("sensitivePopulation")
                or advice.get("general")
                or ""
            ).strip()
        else:
            advice_text = str(advice or "").strip()

        return {
            "aqi": str(selected.get("aqi") or "").strip(),
            "category": str(selected.get("category") or "").strip(),
            "primary_pollutant": primary_text,
            "advice": advice_text,
            "standard": str(selected.get("name") or "").strip(),
        }

    async def _request_qweather_json(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        path: str,
        *,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        qweather = settings["qweather"]
        url = f"{qweather['api_host']}{path}"
        query_params = {
            **params,
            "lang": qweather["lang"],
        }
        if path.startswith("/v7/weather/"):
            query_params["unit"] = qweather["unit"]
        headers = self._qweather_headers(qweather)

        try:
            response = await client.get(url, params=query_params, headers=headers)
        except httpx.RequestError as exc:
            raise WeatherProviderError(f"和风天气网络请求失败：{exc}", fallback_to_amap=True) from exc

        payload = self._safe_json(response)
        if response.status_code >= 400:
            self._raise_qweather_error(response.status_code, payload)

        code = str(payload.get("code") or "").strip()
        if code and code != "200":
            self._raise_qweather_error(int(code) if code.isdigit() else response.status_code, payload)

        return payload

    @staticmethod
    def _qweather_headers(qweather_settings: dict[str, Any]) -> dict[str, str]:
        headers = {"Accept": "application/json"}
        if qweather_settings.get("project_id") and qweather_settings.get("kid") and (
            qweather_settings.get("private_key") or qweather_settings.get("private_key_path")
        ):
            headers["Authorization"] = f"Bearer {WeatherFetchTool._build_qweather_jwt(qweather_settings)}"
            return headers

        raise WeatherProviderError("和风天气 JWT 配置不完整", fallback_to_amap=False)

    @staticmethod
    def _build_qweather_jwt(qweather_settings: dict[str, Any]) -> str:
        kid = str(qweather_settings.get("kid") or "").strip()
        project_id = str(qweather_settings.get("project_id") or "").strip()
        private_key = WeatherFetchTool._load_qweather_private_key(qweather_settings)
        ttl_seconds = int(qweather_settings.get("jwt_ttl_seconds") or DEFAULT_QWEATHER_JWT_TTL_SECONDS)
        now = int(time.time())
        payload = {
            "sub": project_id,
            "iat": now,
            "exp": now + ttl_seconds,
        }
        headers = {"kid": kid}
        try:
            token = jwt.encode(payload, private_key, algorithm="EdDSA", headers=headers)
        except Exception as exc:
            raise WeatherProviderError(f"和风天气 JWT 生成失败：{exc}", fallback_to_amap=False) from exc
        return str(token)

    @staticmethod
    def _load_qweather_private_key(qweather_settings: dict[str, Any]) -> str:
        private_key = str(qweather_settings.get("private_key") or "").strip()
        if private_key:
            return private_key.replace("\\n", "\n")

        private_key_path = str(qweather_settings.get("private_key_path") or "").strip()
        if not private_key_path:
            raise WeatherProviderError("和风天气 JWT 私钥未配置", fallback_to_amap=True)

        checked_paths = WeatherFetchTool._qweather_private_key_path_candidates(private_key_path)
        for candidate in checked_paths:
            try:
                if candidate.exists():
                    return candidate.read_text(encoding="utf-8").strip()
            except Exception as exc:
                raise WeatherProviderError(
                    f"和风天气 JWT 私钥读取失败：{exc}",
                    fallback_to_amap=True,
                ) from exc

        checked_text = "，".join(str(path) for path in checked_paths)
        raise WeatherProviderError(
            f"和风天气 JWT 私钥读取失败：找不到 {private_key_path}。已检查：{checked_text}",
            fallback_to_amap=True,
        )

    @staticmethod
    def _qweather_private_key_path_candidates(private_key_path: str) -> list[Path]:
        raw_path = Path(private_key_path).expanduser()
        if raw_path.is_absolute():
            return [raw_path]

        module_path = Path(__file__).resolve()
        tools_dir = module_path.parent
        app_root = tools_dir.parent
        backend_root = app_root.parent
        project_root = backend_root.parent
        workspace_root = project_root.parent

        bases = [
            Path.cwd(),
            project_root,
            backend_root,
            app_root,
            tools_dir,
            workspace_root,
        ]
        candidates = [base / raw_path for base in bases]
        candidates.append(tools_dir / raw_path.name)

        unique: list[Path] = []
        seen: set[str] = set()
        for candidate in candidates:
            key = str(candidate)
            if key in seen:
                continue
            unique.append(candidate)
            seen.add(key)
        return unique

    def _raise_qweather_error(self, status_code: int, payload: dict[str, Any]) -> None:
        error_block = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(error_block, dict):
            title = str(error_block.get("title") or "").strip()
            detail = str(error_block.get("detail") or "").strip()
            type_text = str(error_block.get("type") or "").strip().lower()
            message = detail or title or f"HTTP {status_code}"
        else:
            code = str(payload.get("code") or "").strip() if isinstance(payload, dict) else ""
            message = code or f"HTTP {status_code}"
            title = message
            type_text = ""

        title_lower = title.lower()
        message_lower = message.lower()

        if status_code == 429 or "too many requests" in title_lower or "over monthly limit" in title_lower:
            raise WeatherProviderError(f"和风天气额度或频率已达上限：{message}", fallback_to_amap=True)
        if status_code == 403 and ("no credit" in title_lower or "no-credit" in type_text or "credit" in message_lower):
            raise WeatherProviderError(f"和风天气额度不足：{message}", fallback_to_amap=True)
        if status_code in {500, 502, 503, 504}:
            raise WeatherProviderError(f"和风天气服务暂时不可用：{message}", fallback_to_amap=True)
        if status_code in {400, 404}:
            raise WeatherProviderError(f"和风天气没有找到可用位置或天气数据：{message}", fallback_to_amap=True)
        if status_code in {401, 403}:
            raise WeatherProviderError(f"和风天气认证或权限配置有误：{message}", fallback_to_amap=False)

        raise WeatherProviderError(f"和风天气请求失败：{message}", fallback_to_amap=True)

    async def _geocode_address_amap(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        address: str,
    ) -> dict[str, Any] | None:
        amap = settings["amap"]
        payload = await self._request_amap_json(
            client,
            f"{amap['base_url']}/v3/geocode/geo",
            params={
                "key": amap["key"],
                "address": address,
                "output": "JSON",
            },
        )
        geocodes = payload.get("geocodes")
        if not isinstance(geocodes, list) or not geocodes:
            return None

        candidate = geocodes[0] if isinstance(geocodes[0], dict) else {}
        province = str(candidate.get("province") or "").strip()
        city = self._coerce_city_value(candidate.get("city"))
        district = str(candidate.get("district") or "").strip()
        adcode = str(candidate.get("adcode") or "").strip()
        location = str(candidate.get("location") or "").strip()

        if not adcode:
            return None

        return {
            "provider": "amap",
            "provider_name": "高德天气",
            "province": province,
            "city": city or province,
            "district": district,
            "adcode": adcode,
            "location": location,
            "display_name": self._compose_display_name(province, city, district),
        }

    async def _resolve_weather_city_amap(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        city_name: str,
    ) -> dict[str, Any] | None:
        try:
            current = await self._fetch_current_weather_amap(client, settings, city_name)
        except WeatherProviderError:
            return None

        province = str(current.get("province") or "").strip()
        city = str(current.get("city") or "").strip()
        adcode = str(current.get("adcode") or "").strip()
        if not adcode:
            return None

        return {
            "provider": "amap",
            "provider_name": "高德天气",
            "province": province,
            "city": city or province,
            "district": "",
            "adcode": adcode,
            "display_name": self._compose_display_name(province, city, ""),
            "_prefetched_current": current,
        }

    async def _reverse_geocode_coordinates_amap(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        latitude: float,
        longitude: float,
    ) -> dict[str, Any] | None:
        amap = settings["amap"]
        payload = await self._request_amap_json(
            client,
            f"{amap['base_url']}/v3/geocode/regeo",
            params={
                "key": amap["key"],
                "location": f"{longitude:.6f},{latitude:.6f}",
                "extensions": "base",
                "roadlevel": 0,
                "output": "JSON",
            },
        )
        regeocode = payload.get("regeocode")
        if not isinstance(regeocode, dict):
            return None

        component = regeocode.get("addressComponent")
        if not isinstance(component, dict):
            return None

        province = str(component.get("province") or "").strip()
        city = self._coerce_city_value(component.get("city"))
        district = str(component.get("district") or "").strip()
        adcode = str(component.get("adcode") or "").strip()
        if not adcode:
            return None

        return {
            "provider": "amap",
            "provider_name": "高德天气",
            "province": province,
            "city": city or province,
            "district": district,
            "adcode": adcode,
            "display_name": self._compose_display_name(province, city, district),
        }

    async def _fetch_current_weather_amap(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        city_or_adcode: str,
    ) -> dict[str, Any]:
        amap = settings["amap"]
        payload = await self._request_amap_json(
            client,
            f"{amap['base_url']}/v3/weather/weatherInfo",
            params={
                "key": amap["key"],
                "city": city_or_adcode,
                "extensions": "base",
                "output": "JSON",
            },
        )
        lives = payload.get("lives")
        if not isinstance(lives, list) or not lives:
            raise WeatherProviderError("高德天气没有返回实时天气数据")

        current = lives[0] if isinstance(lives[0], dict) else {}
        return {
            "province": str(current.get("province") or "").strip(),
            "city": str(current.get("city") or "").strip(),
            "adcode": str(current.get("adcode") or "").strip(),
            "weather": str(current.get("weather") or "").strip(),
            "temperature": str(current.get("temperature") or "").strip(),
            "winddirection": str(current.get("winddirection") or "").strip(),
            "windpower": str(current.get("windpower") or "").strip(),
            "humidity": str(current.get("humidity") or "").strip(),
            "reporttime": str(current.get("reporttime") or "").strip(),
        }

    async def _fetch_forecast_weather_amap(
        self,
        client: httpx.AsyncClient,
        settings: dict[str, Any],
        adcode: str,
    ) -> list[dict[str, Any]]:
        amap = settings["amap"]
        payload = await self._request_amap_json(
            client,
            f"{amap['base_url']}/v3/weather/weatherInfo",
            params={
                "key": amap["key"],
                "city": adcode,
                "extensions": "all",
                "output": "JSON",
            },
        )
        forecasts = payload.get("forecasts")
        if not isinstance(forecasts, list) or not forecasts:
            return []

        first_forecast = forecasts[0] if isinstance(forecasts[0], dict) else {}
        casts = first_forecast.get("casts")
        if not isinstance(casts, list):
            return []

        normalized: list[dict[str, Any]] = []
        for item in casts:
            if not isinstance(item, dict):
                continue
            normalized.append(
                {
                    "date": str(item.get("date") or "").strip(),
                    "week": str(item.get("week") or "").strip(),
                    "dayweather": str(item.get("dayweather") or "").strip(),
                    "nightweather": str(item.get("nightweather") or "").strip(),
                    "daytemp": str(item.get("daytemp") or "").strip(),
                    "nighttemp": str(item.get("nighttemp") or "").strip(),
                    "daywind": str(item.get("daywind") or "").strip(),
                    "nightwind": str(item.get("nightwind") or "").strip(),
                    "daypower": str(item.get("daypower") or "").strip(),
                    "nightpower": str(item.get("nightpower") or "").strip(),
                }
            )
        return normalized

    async def _request_amap_json(
        self,
        client: httpx.AsyncClient,
        url: str,
        *,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        response = await client.get(url, params=params)
        response.raise_for_status()
        payload = self._safe_json(response)

        if str(payload.get("status") or "") != "1":
            info = str(payload.get("info") or "未知错误").strip()
            raise WeatherProviderError(info)

        return payload

    @staticmethod
    def _safe_json(response: httpx.Response) -> dict[str, Any]:
        try:
            payload = response.json()
            return payload if isinstance(payload, dict) else {}
        except Exception:
            return {}

    @staticmethod
    def _coerce_city_value(raw_value: Any) -> str:
        if isinstance(raw_value, list):
            return str(raw_value[0]).strip() if raw_value else ""
        return str(raw_value or "").strip()

    @staticmethod
    def _compose_display_name(province: str, city: str, district: str) -> str:
        parts: list[str] = []
        normalized_parts: set[str] = set()
        for item in (province, city, district):
            text = str(item or "").strip()
            normalized = WeatherFetchTool._normalize_region_name(text)
            if text and normalized not in normalized_parts:
                parts.append(text)
                normalized_parts.add(normalized)
        return "".join(parts[:3]) or city or province or district

    @staticmethod
    def _normalize_region_name(value: str) -> str:
        text = str(value or "").strip()
        for suffix in ("特别行政区", "维吾尔自治区", "壮族自治区", "回族自治区", "自治区", "省", "市"):
            if text.endswith(suffix) and len(text) > len(suffix):
                return text[: -len(suffix)]
        return text

    @staticmethod
    def _location_source_label(source: str) -> str:
        return {
            "query": "问题中的城市名",
            "browser_geolocation": "浏览器定位坐标",
            "current_city": "前端传入的当前城市",
        }.get(source, "未知")

    @staticmethod
    def _week_from_date(date_text: str) -> str:
        try:
            weekday = date.fromisoformat(date_text).isoweekday()
        except ValueError:
            return ""
        return str(weekday)

    @staticmethod
    def _friendly_date_label(index: int, item: dict[str, Any]) -> str:
        if index == 0:
            return "今天"
        if index == 1:
            return "明天"
        if index == 2:
            return "后天"

        week_text = WEEKDAY_MAP.get(str(item.get("week") or "").strip(), "")
        date_text = str(item.get("date") or "").strip()
        if week_text and date_text:
            return f"{date_text} {week_text}"
        return date_text or week_text or f"第{index + 1}天"

    def _build_widget_rows(
        self,
        current: dict[str, Any],
        forecast: list[dict[str, Any]],
        forecast_days: int,
    ) -> list[dict[str, str]]:
        rows: list[dict[str, str]] = [
            {
                "时间": "当前",
                "天气": str(current.get("weather") or "-"),
                "温度": f"{current.get('temperature') or '-'}°C",
                "风力": self._format_wind(current.get("winddirection"), current.get("windpower")),
                "备注": f"湿度 {current.get('humidity') or '-'}% · {current.get('reporttime') or '-'}",
            }
        ]

        for index, item in enumerate(forecast[:forecast_days]):
            day_weather = str(item.get("dayweather") or "")
            night_weather = str(item.get("nightweather") or "")
            weather_text = day_weather if day_weather == night_weather else f"{day_weather} / {night_weather}"
            rows.append(
                {
                    "时间": self._friendly_date_label(index, item),
                    "天气": weather_text or "-",
                    "温度": f"{item.get('nighttemp') or '-'} ~ {item.get('daytemp') or '-'}°C",
                    "风力": self._format_day_night_wind(item),
                    "备注": self._format_day_night_note(item),
                }
            )

        return rows

    def _build_output(
        self,
        query: str,
        location: dict[str, Any],
        current: dict[str, Any],
        forecast: list[dict[str, Any]],
        forecast_days: int,
        *,
        provider_name: str,
        air_quality: dict[str, Any] | None = None,
    ) -> str:
        location_name = str(location.get("display_name") or location.get("city") or location.get("province") or "当前位置")
        source_label = self._location_source_label(str(location.get("source") or "unknown"))
        advice = self._build_weather_advice(current, forecast[:forecast_days], air_quality)

        lines = [
            f"已获取 {location_name} 的天气数据。",
            f"位置解析来源：{source_label}。",
            f"数据源：{provider_name or '未知'}。",
            f"用户原始问题：{query}",
            "",
            (
                "当前天气："
                f"{current.get('weather') or '-'}，"
                f"{current.get('temperature') or '-'}°C，"
                f"{self._format_wind(current.get('winddirection'), current.get('windpower'))}，"
                f"湿度 {current.get('humidity') or '-'}%，"
                f"更新时间 {self._format_report_time(current.get('reporttime'))}"
            ),
        ]

        forecast_lines = self._build_forecast_summary_lines(forecast[:forecast_days])
        if forecast_lines:
            lines.append("")
            lines.extend(forecast_lines)

        if air_quality:
            category = str(air_quality.get("category") or "").strip()
            aqi = str(air_quality.get("aqi") or "").strip()
            primary = str(air_quality.get("primary_pollutant") or "").strip()
            air_line = f"空气质量：{category or '-'}"
            if aqi:
                air_line += f"（AQI {aqi}）"
            if primary:
                air_line += f"，首要污染物 {primary}"
            lines.append("")
            lines.append(air_line)

        if advice:
            lines.append("")
            lines.append(f"建议：{advice}")

        lines.extend(
            [
                "",
                "请直接用自然、简洁的中文回答用户：",
                "- 如果用户没有写地点，只在开头自然点明一次解析到的位置。",
                "- 先给一句总体判断，再给 2-4 条关键要点。",
                "- 优先覆盖当前情况、今天/明天趋势、是否需要带伞或添衣。",
                "- 不要复述“位置解析来源 / 数据源 / 用户原始问题”。",
                "- 不要输出表格、JSON 或机械化标题。",
            ]
        )
        return "\n".join(lines)

    def _build_weather_widget(
        self,
        location: dict[str, Any],
        current: dict[str, Any],
        forecast: list[dict[str, Any]],
        forecast_days: int,
        *,
        provider_name: str,
        air_quality: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        location_name = str(location.get("display_name") or location.get("city") or location.get("province") or "当前位置")
        source_label = self._location_source_label(str(location.get("source") or "unknown"))
        advice = self._build_weather_advice(current, forecast[:forecast_days], air_quality)
        current_weather = str(current.get("weather") or "-")
        current_temp = str(current.get("temperature") or "-")

        return {
            "widget_type": "weather",
            "title": f"{location_name}天气",
            "description": f"{source_label} · {provider_name or '未知'}",
            "location_name": location_name,
            "source_label": source_label,
            "provider_name": provider_name or "未知",
            "updated_at": self._format_report_time(current.get("reporttime")),
            "current": {
                "weather": current_weather,
                "temperature": current_temp,
                "temperature_text": f"{current_temp}°C" if current_temp and current_temp != "-" else "-",
                "humidity": str(current.get("humidity") or "-"),
                "wind": self._format_wind(current.get("winddirection"), current.get("windpower")),
            },
            "forecast": self._build_forecast_cards(forecast[:forecast_days]),
            "air_quality": air_quality or None,
            "advice": advice,
        }

    def _build_forecast_cards(self, forecast: list[dict[str, Any]]) -> list[dict[str, str]]:
        cards: list[dict[str, str]] = []
        for index, item in enumerate(forecast):
            cards.append(
                {
                    "label": self._friendly_date_label(index, item),
                    "weather": self._combined_weather_text(item),
                    "temperature": self._temperature_range_text(item.get("nighttemp"), item.get("daytemp")),
                    "wind": self._format_day_night_wind(item),
                    "note": self._format_day_night_note(item),
                }
            )
        return cards

    def _build_forecast_summary_lines(self, forecast: list[dict[str, Any]]) -> list[str]:
        lines: list[str] = []
        for index, item in enumerate(forecast):
            lines.append(
                f"{self._friendly_date_label(index, item)}："
                f"{self._combined_weather_text(item)}，"
                f"{self._temperature_range_text(item.get('nighttemp'), item.get('daytemp'))}，"
                f"{self._format_day_night_wind(item)}"
            )
        return lines

    def _build_weather_advice(
        self,
        current: dict[str, Any],
        forecast: list[dict[str, Any]],
        air_quality: dict[str, Any] | None = None,
    ) -> str:
        weather_texts = [
            str(current.get("weather") or "").strip(),
            *[
                f"{item.get('dayweather') or ''} {item.get('nightweather') or ''}".strip()
                for item in forecast
                if isinstance(item, dict)
            ],
        ]
        combined_weather = " ".join(filter(None, weather_texts))

        numeric_values: list[int] = []
        for raw in [
            current.get("temperature"),
            *[item.get("daytemp") for item in forecast],
            *[item.get("nighttemp") for item in forecast],
        ]:
            try:
                numeric_values.append(int(str(raw).strip()))
            except (TypeError, ValueError):
                continue

        high = max(numeric_values) if numeric_values else None
        low = min(numeric_values) if numeric_values else None

        if any(token in combined_weather for token in ("雨", "雪", "雷")):
            return "有降水趋势，外出建议带伞，路面可能偏湿滑。"
        if high is not None and high >= 30:
            return "白天偏热，外出注意防晒和补水。"
        if low is not None and low <= 12:
            return "早晚偏凉，建议带一件薄外套。"
        if high is not None and low is not None and high - low >= 8:
            return "昼夜温差较大，早晚记得适当添衣。"
        if air_quality and str(air_quality.get("category") or "").strip() in {"轻度污染", "中度污染", "重度污染", "严重污染"}:
            return "空气质量一般，敏感人群尽量减少长时间户外活动。"
        return "整体体感较舒适，按日常通勤穿着即可。"

    @staticmethod
    def _temperature_range_text(low: Any, high: Any) -> str:
        low_text = str(low or "").strip()
        high_text = str(high or "").strip()
        if low_text and high_text:
            return f"{low_text} ~ {high_text}°C"
        if high_text:
            return f"最高 {high_text}°C"
        if low_text:
            return f"最低 {low_text}°C"
        return "-"

    @staticmethod
    def _format_report_time(raw_value: Any) -> str:
        text = str(raw_value or "").strip()
        if not text:
            return "-"
        return text.replace("T", " ")

    @staticmethod
    def _combined_weather_text(item: dict[str, Any]) -> str:
        day_weather = str(item.get("dayweather") or "").strip()
        night_weather = str(item.get("nightweather") or "").strip()
        if day_weather and day_weather == night_weather:
            return day_weather
        if day_weather and night_weather:
            return f"{day_weather} / {night_weather}"
        return day_weather or night_weather or "-"

    @staticmethod
    def _format_wind(direction: Any, power: Any) -> str:
        direction_text = str(direction or "").strip()
        power_text = str(power or "").strip()
        parts: list[str] = []
        if direction_text:
            parts.append(direction_text if direction_text.endswith("风") else f"{direction_text}风")
        if power_text:
            parts.append(f"{power_text}级")
        return "".join(parts) or "-"

    def _format_day_night_wind(self, item: dict[str, Any]) -> str:
        day_wind = self._format_wind(item.get("daywind"), item.get("daypower"))
        night_wind = self._format_wind(item.get("nightwind"), item.get("nightpower"))
        if day_wind == night_wind:
            return day_wind
        return f"白天 {day_wind} / 夜间 {night_wind}"

    def _format_day_night_note(self, item: dict[str, Any]) -> str:
        day_weather = str(item.get("dayweather") or "").strip()
        night_weather = str(item.get("nightweather") or "").strip()
        if day_weather == night_weather:
            return "白天夜间天气一致"
        return f"白天 {day_weather or '-'}，夜间 {night_weather or '-'}"
