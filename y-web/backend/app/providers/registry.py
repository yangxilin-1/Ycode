"""
ProviderRegistry — 多模型 Provider 注册表

管理所有已注册的 LLM Provider，支持动态切换。
从配置（.env / config.json）自动初始化可用的 Provider。
"""
from __future__ import annotations

import logging
import os
from typing import Any

from .base import BaseLLMProvider, ModelInfo

logger = logging.getLogger(__name__)

_global_registry: ProviderRegistry | None = None


class ProviderRegistry:
    """
    管理所有 LLM Provider 实例。

    职责：
    1. 根据配置自动注册可用的 Provider
    2. 提供 Provider/模型 的查询和切换
    3. 维护当前活跃的 Provider + Model
    """

    def __init__(self) -> None:
        self._providers: dict[str, BaseLLMProvider] = {}
        self._active_provider_id: str = ""
        self._active_model_id: str = ""
        self._runtime_online_config: dict[str, str] = {
            "base_url": "",
            "model": "",
        }

    def register(self, provider: BaseLLMProvider) -> None:
        pid = provider.provider_id()
        self._providers[pid] = provider
        logger.info("Registered provider: %s (%s)", pid, provider.provider_name())
        if not self._active_provider_id:
            self._active_provider_id = pid
            self._active_model_id = provider.get_default_model() or ""

    async def configure_online_api(
        self,
        *,
        api_key: str,
        base_url: str,
        model: str,
        activate: bool = True,
    ) -> dict[str, Any]:
        from .openai_compat import OpenAICompatProvider

        normalized_key = api_key.strip()
        normalized_url = base_url.strip().rstrip("/")
        normalized_model = model.strip()
        if not normalized_key:
            raise ValueError("API Key 不能为空")
        if not normalized_url:
            raise ValueError("在线 URL 不能为空")
        if not normalized_model:
            raise ValueError("在线模型不能为空")

        old_provider = self._providers.get("online_api")
        if old_provider:
            close = getattr(old_provider, "close", None)
            if close:
                try:
                    await close()
                except Exception as exc:
                    logger.warning("Error closing old online provider: %s", exc)

        provider = OpenAICompatProvider(
            api_key=normalized_key,
            base_url=normalized_url,
            default_model=normalized_model,
            provider_label="在线API",
            provider_id_str="online_api",
        )
        self._providers["online_api"] = provider
        self._runtime_online_config = {
            "base_url": normalized_url,
            "model": normalized_model,
        }
        if activate:
            self._active_provider_id = "online_api"
            self._active_model_id = normalized_model
        logger.info("Configured online provider: %s (model=%s)", normalized_url, normalized_model)
        return {
            "provider": self._active_provider_id,
            "model": self._active_model_id,
            "online": self.online_runtime_status(),
        }

    def get_provider(self, provider_id: str | None = None) -> BaseLLMProvider | None:
        if provider_id:
            return self._providers.get(provider_id)
        return self._providers.get(self._active_provider_id)

    @property
    def active_provider(self) -> BaseLLMProvider:
        provider = self._providers.get(self._active_provider_id)
        if not provider:
            raise RuntimeError(f"No active provider. Available: {list(self._providers.keys())}")
        return provider

    @property
    def active_provider_id(self) -> str:
        return self._active_provider_id

    @property
    def active_model_id(self) -> str:
        return self._active_model_id

    def set_active(self, provider_id: str, model_id: str | None = None) -> dict[str, str]:
        if provider_id not in self._providers:
            raise ValueError(f"Unknown provider: {provider_id}. Available: {list(self._providers.keys())}")
        self._active_provider_id = provider_id
        provider = self._providers[provider_id]
        self._active_model_id = model_id or provider.get_default_model() or ""
        logger.info("Switched to provider=%s model=%s", self._active_provider_id, self._active_model_id)
        return {"provider": self._active_provider_id, "model": self._active_model_id}

    async def list_all_models(self) -> list[ModelInfo]:
        all_models: list[ModelInfo] = []
        for pid, provider in self._providers.items():
            try:
                models = await provider.list_models()
                all_models.extend(models)
            except Exception as exc:
                logger.warning("Failed to list models from %s: %s", pid, exc)
        return all_models

    async def health_check_all(self) -> dict[str, Any]:
        results: dict[str, Any] = {}
        for pid, provider in self._providers.items():
            try:
                results[pid] = await provider.health_check()
            except Exception as exc:
                results[pid] = {"ok": False, "error": str(exc)}
        return results

    def list_providers(self) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        for pid, provider in self._providers.items():
            result.append({
                "id": pid,
                "name": provider.provider_name(),
                "active": pid == self._active_provider_id,
                "default_model": provider.get_default_model(),
            })
        return result

    def status(self) -> dict[str, Any]:
        return {
            "active_provider": self._active_provider_id,
            "active_model": self._active_model_id,
            "providers": self.list_providers(),
        }

    def online_runtime_status(self) -> dict[str, Any]:
        provider = self._providers.get("online_api")
        return {
            "configured": provider is not None,
            "base_url": self._runtime_online_config.get("base_url", ""),
            "model": self._runtime_online_config.get("model", ""),
            "active": self._active_provider_id == "online_api",
        }

    async def close_all(self) -> None:
        for provider in self._providers.values():
            close = getattr(provider, "close", None)
            if close:
                try:
                    await close()
                except Exception as exc:
                    logger.warning("Error closing provider: %s", exc)


def _detect_online_api_config(env: dict[str, str]) -> tuple[str, str, str]:
    """
    检测在线 API 配置，返回 (api_key, base_url, model)。

    优先级：
    1. 统一配置 ONLINE_API_KEY / ONLINE_API_BASE_URL / ONLINE_API_MODEL
    2. 向后兼容旧配置（OPENAI → DeepSeek → Moonshot → SiliconFlow → Anthropic）
    """
    # ── 优先：统一配置 ──
    online_key = env.get("ONLINE_API_KEY", "").strip()
    if online_key:
        return (
            online_key,
            env.get("ONLINE_API_BASE_URL", "https://api.openai.com/v1").strip(),
            env.get("ONLINE_API_MODEL", "gpt-4o").strip(),
        )

    # ── 向后兼容：按优先级检测旧配置 ──
    _LEGACY_PROVIDERS: list[tuple[str, str, str]] = [
        ("OPENAI_API_KEY",      "OPENAI_BASE_URL",      "OPENAI_MODEL"),
        ("DEEPSEEK_API_KEY",    "DEEPSEEK_BASE_URL",    "DEEPSEEK_MODEL"),
        ("MOONSHOT_API_KEY",    "MOONSHOT_BASE_URL",    "MOONSHOT_MODEL"),
        ("SILICONFLOW_API_KEY", "SILICONFLOW_BASE_URL", "SILICONFLOW_MODEL"),
        ("ANTHROPIC_API_KEY",   "ANTHROPIC_BASE_URL",   "ANTHROPIC_MODEL"),
    ]
    _LEGACY_DEFAULTS: dict[str, tuple[str, str]] = {
        "OPENAI_API_KEY":      ("https://api.openai.com/v1",      "gpt-4o"),
        "DEEPSEEK_API_KEY":    ("https://api.deepseek.com",       "deepseek-chat"),
        "MOONSHOT_API_KEY":    ("https://api.moonshot.cn/v1",     "moonshot-v1-128k"),
        "SILICONFLOW_API_KEY": ("https://api.siliconflow.cn/v1",  "Qwen/Qwen2.5-72B-Instruct"),
        "ANTHROPIC_API_KEY":   ("https://api.anthropic.com/v1",   "claude-sonnet-4-20250514"),
    }

    for key_var, url_var, model_var in _LEGACY_PROVIDERS:
        api_key = env.get(key_var, "").strip()
        if api_key:
            defaults = _LEGACY_DEFAULTS[key_var]
            base_url = env.get(url_var, defaults[0]).strip()
            model = env.get(model_var, defaults[1]).strip()
            logger.info("在线API: 使用旧配置 %s (建议迁移到 ONLINE_API_*)", key_var)
            return (api_key, base_url, model)

    return ("", "", "")


def create_registry_from_env(env: dict[str, str] | None = None) -> ProviderRegistry:
    """
    从环境变量/配置创建 Provider 注册表。

    只注册两个 Provider，对应前端下拉框：
    - "本地"    → llama.cpp 本地推理
    - "在线API" → 统一 OpenAI 兼容接口（一套请求适配所有厂商）
    """
    if env is None:
        env = dict(os.environ)

    registry = ProviderRegistry()

    # ── 1. 本地 Provider：llama.cpp ──
    llama_port = env.get("LLAMA_CPP_PORT", "").strip()
    if llama_port:
        from .llama_cpp_provider import LlamaCppProvider

        llama_host = env.get("LLAMA_CPP_HOST", "127.0.0.1")
        llama_alias = env.get("LLAMA_CPP_MODEL_ALIAS", "local")
        llama_ctx = int(env.get("LLAMA_CPP_CTX_SIZE", "8192"))
        has_mmproj = bool(env.get("LLAMA_CPP_MMPROJ_PATH", "").strip())
        reasoning = env.get("LLAMA_CPP_REASONING", "off").strip().lower()
        reasoning_format = env.get("LLAMA_CPP_REASONING_FORMAT", "none").strip().lower()
        emit_thinking = (
            reasoning not in {"", "off", "false", "0", "none"}
            or reasoning_format not in {"", "none", "off"}
        )
        registry.register(
            LlamaCppProvider(
                base_url=f"http://{llama_host}:{llama_port}",
                model_alias=llama_alias,
                ctx_size=llama_ctx,
                has_mmproj=has_mmproj,
                emit_thinking=emit_thinking,
            )
        )
        logger.info("本地 Provider 已注册: llama.cpp @ %s:%s", llama_host, llama_port)

    # ── 2. 在线API Provider：OpenAI 兼容 ──
    api_key, base_url, model = _detect_online_api_config(env)
    if api_key:
        from .openai_compat import OpenAICompatProvider

        registry.register(
            OpenAICompatProvider(
                api_key=api_key,
                base_url=base_url,
                default_model=model,
                provider_label="在线API",
                provider_id_str="online_api",
            )
        )
        registry._runtime_online_config = {
            "base_url": base_url,
            "model": model,
        }
        logger.info("在线API Provider 已注册: %s (model=%s)", base_url, model)

    # ── 设置默认活跃 Provider ──
    default_provider = env.get("DEFAULT_PROVIDER", "").strip()
    # 兼容旧配置值：映射到新 ID
    _LEGACY_ID_MAP = {
        "ollama": "llama_cpp",
        "openai": "online_api",
        "deepseek": "online_api",
        "moonshot": "online_api",
        "siliconflow": "online_api",
        "anthropic": "online_api",
    }
    default_provider = _LEGACY_ID_MAP.get(default_provider, default_provider)

    provider_ids = [p["id"] for p in registry.list_providers()]
    if "llama_cpp" in provider_ids:
        registry.set_active("llama_cpp")
    elif default_provider and default_provider in provider_ids:
        registry.set_active(default_provider)

    return registry


def get_registry() -> ProviderRegistry:
    global _global_registry
    if _global_registry is None:
        _global_registry = create_registry_from_env()
    return _global_registry


def set_registry(registry: ProviderRegistry) -> None:
    global _global_registry
    _global_registry = registry
