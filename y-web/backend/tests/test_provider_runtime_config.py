from pathlib import Path
import sys
import asyncio

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.providers.openai_compat import OpenAICompatProvider
from app.providers.registry import ProviderRegistry


def test_configure_online_api_registers_and_activates_provider() -> None:
    registry = ProviderRegistry()

    result = asyncio.run(
        registry.configure_online_api(
            api_key="test-key",
            base_url="https://api.example.com/v1",
            model="gpt-4o-mini",
            activate=True,
        )
    )

    assert result["provider"] == "online_api"
    assert result["model"] == "gpt-4o-mini"
    assert registry.active_provider_id == "online_api"
    assert registry.active_model_id == "gpt-4o-mini"
    assert registry.online_runtime_status()["configured"] is True


def test_online_provider_normalizes_chat_completions_base_url() -> None:
    provider = OpenAICompatProvider(
        api_key="test-key",
        base_url="https://ark.cn-beijing.volces.com/api/v3/chat/completions",
        default_model="ep-20250519093226-q4pm7",
        provider_label="在线API",
        provider_id_str="online_api",
    )

    assert str(provider._client.base_url) == "https://ark.cn-beijing.volces.com/api/v3/"
