from pathlib import Path
import os
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.tools.weather_fetch import WeatherFetchTool, WeatherProviderError, _load_weather_settings


def test_weather_settings_reads_qweather_private_key_path_from_weather_env(monkeypatch) -> None:
    _load_weather_settings.cache_clear()
    monkeypatch.setenv("WEATHER_QWEATHER_PRIVATE_KEY_PATH", "backend/app/tools/private.key")
    monkeypatch.setenv("QWEATHER_PRIVATE_KEY_PATH", "wrong/private.key")

    try:
        settings = _load_weather_settings()
    finally:
        _load_weather_settings.cache_clear()

    assert settings["qweather"]["private_key_path"] == "backend/app/tools/private.key"


def test_qweather_private_key_path_resolves_from_project_root(monkeypatch) -> None:
    backend_root = Path(__file__).resolve().parents[1]
    project_root = backend_root.parent
    key_path = backend_root / "app" / "tools" / "private.key"

    monkeypatch.chdir(project_root)

    assert WeatherFetchTool._load_qweather_private_key(
        {"private_key_path": os.path.join("backend", "app", "tools", "private.key")}
    ) == key_path.read_text(encoding="utf-8").strip()


def test_qweather_private_key_missing_can_fallback_to_amap(monkeypatch, tmp_path) -> None:
    monkeypatch.chdir(tmp_path)

    try:
        WeatherFetchTool._load_qweather_private_key({"private_key_path": "missing-private.key"})
    except WeatherProviderError as exc:
        assert exc.fallback_to_amap is True
        assert "missing-private.key" in str(exc)
    else:
        raise AssertionError("Expected missing private key to raise WeatherProviderError")
