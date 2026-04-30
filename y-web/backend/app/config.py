from __future__ import annotations

import os
import json
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG_PATH = PROJECT_ROOT / "backend" / "config.json"
DEFAULT_SHARED_LLAMA_ENV_PATH = PROJECT_ROOT.parent / "ycode-local" / "llama.cpp.env"
DEFAULT_DOTENV_PATHS = (
    PROJECT_ROOT / "backend" / ".env",
    PROJECT_ROOT / ".env",
)
SHARED_LLAMA_PATH_KEYS = {
    "LLAMA_CPP_SOURCE_DIR",
    "LLAMA_CPP_BINARY_PATH",
    "LLAMA_CPP_MODEL_PATH",
    "LLAMA_CPP_MMPROJ_PATH",
    "LLAMA_CPP_LOG_PATH",
}


@dataclass(slots=True)
class ApiConfig:
    host: str = "127.0.0.1"
    port: int = 7860


@dataclass(slots=True)
class LlamaCppConfig:
    source_dir: Path = PROJECT_ROOT / "llama.cpp"
    binary_path: Path | None = None
    auto_start: bool = True
    startup_timeout_seconds: int = 240
    host: str = "127.0.0.1"
    port: int = 8012
    model_path: Path = PROJECT_ROOT / "models" / "Qwen3.5-35B-A3B-UD-IQ3_S.gguf"
    mmproj_path: Path | None = None
    model_alias: str = "Qwen3.5-35B-A3B-UD-IQ3_S"
    ctx_size: int = 8192
    n_predict: int = 1536
    n_gpu_layers: str = "auto"
    parallel: int = 1
    n_cpu_moe_layers: int = 0
    threads_http: int = 8
    flash_attn: str = "auto"
    reasoning: str = "off"
    reasoning_format: str = "none"
    reasoning_budget: int = -1
    extra_args: list[str] = field(default_factory=lambda: ["--metrics", "--slots", "--no-webui"])
    log_path: Path = PROJECT_ROOT / "backend" / "data" / "llama-server.log"


@dataclass(slots=True)
class EmbeddingConfig:
    model_path: Path = PROJECT_ROOT / "models" / "all-MiniLM-L6-v2"
    device: str = "cuda"
    batch_size: int = 16
    max_length: int = 256


@dataclass(slots=True)
class RagConfig:
    vector_store_dir: Path = PROJECT_ROOT / "backend" / "data" / "vector_store"
    uploads_dir: Path = PROJECT_ROOT / "backend" / "data" / "uploads"
    seed_knowledge_dir: Path = PROJECT_ROOT / "backend" / "data" / "knowledge_base"
    chunk_size: int = 900
    chunk_overlap: int = 140
    top_k: int = 6
    score_threshold: float = 0.16
    lexical_weight: float = 0.12
    max_context_chars: int = 4200
    max_upload_mb: int = 25


@dataclass(slots=True)
class ConversationConfig:
    database_path: Path = PROJECT_ROOT / "backend" / "data" / "app.db"
    recent_message_limit: int = 8
    summary_trigger_messages: int = 12
    summary_max_chars: int = 1500
    summary_source_chars: int = 4200
    prompt_safety_margin_tokens: int = 640


@dataclass(slots=True)
class AppConfig:
    api: ApiConfig = field(default_factory=ApiConfig)
    llama_cpp: LlamaCppConfig = field(default_factory=LlamaCppConfig)
    embedding: EmbeddingConfig = field(default_factory=EmbeddingConfig)
    rag: RagConfig = field(default_factory=RagConfig)
    conversations: ConversationConfig = field(default_factory=ConversationConfig)


ENV_FIELD_SPECS: dict[str, tuple[tuple[str, ...], str]] = {
    "API_HOST": (("api", "host"), "str"),
    "API_PORT": (("api", "port"), "int"),
    "LLAMA_CPP_SOURCE_DIR": (("llama_cpp", "source_dir"), "str"),
    "LLAMA_CPP_BINARY_PATH": (("llama_cpp", "binary_path"), "str"),
    "LLAMA_CPP_AUTO_START": (("llama_cpp", "auto_start"), "bool"),
    "LLAMA_CPP_STARTUP_TIMEOUT_SECONDS": (("llama_cpp", "startup_timeout_seconds"), "int"),
    "LLAMA_CPP_HOST": (("llama_cpp", "host"), "str"),
    "LLAMA_CPP_PORT": (("llama_cpp", "port"), "int"),
    "LLAMA_CPP_MODEL_PATH": (("llama_cpp", "model_path"), "str"),
    "LLAMA_CPP_MMPROJ_PATH": (("llama_cpp", "mmproj_path"), "str"),
    "LLAMA_CPP_MODEL_ALIAS": (("llama_cpp", "model_alias"), "str"),
    "LLAMA_CPP_CTX_SIZE": (("llama_cpp", "ctx_size"), "int"),
    "LLAMA_CPP_N_PREDICT": (("llama_cpp", "n_predict"), "int"),
    "LLAMA_CPP_N_GPU_LAYERS": (("llama_cpp", "n_gpu_layers"), "str"),
    "LLAMA_CPP_PARALLEL": (("llama_cpp", "parallel"), "int"),
    "LLAMA_CPP_N_CPU_MOE_LAYERS": (("llama_cpp", "n_cpu_moe_layers"), "int"),
    "LLAMA_CPP_THREADS_HTTP": (("llama_cpp", "threads_http"), "int"),
    "LLAMA_CPP_FLASH_ATTN": (("llama_cpp", "flash_attn"), "str"),
    "LLAMA_CPP_REASONING": (("llama_cpp", "reasoning"), "str"),
    "LLAMA_CPP_REASONING_FORMAT": (("llama_cpp", "reasoning_format"), "str"),
    "LLAMA_CPP_REASONING_BUDGET": (("llama_cpp", "reasoning_budget"), "int"),
    "LLAMA_CPP_EXTRA_ARGS": (("llama_cpp", "extra_args"), "list"),
    "LLAMA_CPP_LOG_PATH": (("llama_cpp", "log_path"), "str"),
    "EMBEDDING_MODEL_PATH": (("embedding", "model_path"), "str"),
    "EMBEDDING_DEVICE": (("embedding", "device"), "str"),
    "EMBEDDING_BATCH_SIZE": (("embedding", "batch_size"), "int"),
    "EMBEDDING_MAX_LENGTH": (("embedding", "max_length"), "int"),
    "RAG_VECTOR_STORE_DIR": (("rag", "vector_store_dir"), "str"),
    "RAG_UPLOADS_DIR": (("rag", "uploads_dir"), "str"),
    "RAG_SEED_KNOWLEDGE_DIR": (("rag", "seed_knowledge_dir"), "str"),
    "RAG_CHUNK_SIZE": (("rag", "chunk_size"), "int"),
    "RAG_CHUNK_OVERLAP": (("rag", "chunk_overlap"), "int"),
    "RAG_TOP_K": (("rag", "top_k"), "int"),
    "RAG_SCORE_THRESHOLD": (("rag", "score_threshold"), "float"),
    "RAG_LEXICAL_WEIGHT": (("rag", "lexical_weight"), "float"),
    "RAG_MAX_CONTEXT_CHARS": (("rag", "max_context_chars"), "int"),
    "RAG_MAX_UPLOAD_MB": (("rag", "max_upload_mb"), "int"),
    "CONVERSATION_DB_PATH": (("conversations", "database_path"), "str"),
    "CONVERSATION_RECENT_MESSAGE_LIMIT": (("conversations", "recent_message_limit"), "int"),
    "CONVERSATION_SUMMARY_TRIGGER_MESSAGES": (("conversations", "summary_trigger_messages"), "int"),
    "CONVERSATION_SUMMARY_MAX_CHARS": (("conversations", "summary_max_chars"), "int"),
    "CONVERSATION_SUMMARY_SOURCE_CHARS": (("conversations", "summary_source_chars"), "int"),
    "CONVERSATION_PROMPT_SAFETY_MARGIN_TOKENS": (("conversations", "prompt_safety_margin_tokens"), "int"),
}


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    result = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = _deep_merge(result[key], value)
        else:
            result[key] = value
    return result


def _resolve_path(value: str | Path | None) -> Path | None:
    if value in (None, ""):
        return None

    path = Path(value)
    if path.is_absolute():
        return path
    return (PROJECT_ROOT / path).resolve()


def _parse_bool(value: str) -> bool:
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"Invalid boolean value: {value}")


def _parse_list(value: str) -> list[str]:
    text = value.strip()
    if not text:
        return []
    if text.startswith("["):
        parsed = json.loads(text)
        return [str(item).strip() for item in parsed if str(item).strip()]
    return [item.strip() for item in text.split(",") if item.strip()]


def _parse_dotenv_value(value: str) -> str:
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in {"'", '"'}:
        if text[0] == '"':
            return bytes(text[1:-1], "utf-8").decode("unicode_escape")
        return text[1:-1]
    return text


def _read_dotenv_file(path: Path) -> dict[str, str]:
    if not path.exists():
        return {}

    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, raw_value = line.split("=", 1)
        key = key.strip()
        if not key:
            continue
        values[key] = _parse_dotenv_value(raw_value)
    return values


def _resolve_dotenv_path(value: str, base_dir: Path) -> str:
    if not value.strip():
        return value

    path = Path(value)
    if path.is_absolute():
        return str(path)
    return str((base_dir / path).resolve())


def _resolve_shared_llama_env_path(env_values: dict[str, str]) -> Path:
    configured = (
        os.environ.get("YCODE_LLAMA_ENV_PATH")
        or env_values.get("YCODE_LLAMA_ENV_PATH")
        or str(DEFAULT_SHARED_LLAMA_ENV_PATH)
    )
    path = Path(configured)
    if path.is_absolute():
        return path
    return (PROJECT_ROOT / path).resolve()


def _normalize_shared_llama_values(values: dict[str, str], env_path: Path) -> dict[str, str]:
    normalized = dict(values)
    base_dir = env_path.parent
    for key in SHARED_LLAMA_PATH_KEYS:
        if key in normalized:
            normalized[key] = _resolve_dotenv_path(normalized[key], base_dir)
    return normalized


def _load_env_values() -> dict[str, str]:
    file_values: dict[str, str] = {}
    for path in DEFAULT_DOTENV_PATHS:
        file_values.update(_read_dotenv_file(path))
    shared_llama_env_path = _resolve_shared_llama_env_path(file_values)
    file_values.update(
        _normalize_shared_llama_values(
            _read_dotenv_file(shared_llama_env_path),
            shared_llama_env_path,
        )
    )
    return {**file_values, **os.environ}


def _coerce_env_value(raw_value: str, value_type: str) -> Any:
    if value_type == "str":
        return str(raw_value)
    if value_type == "int":
        return int(raw_value)
    if value_type == "float":
        return float(raw_value)
    if value_type == "bool":
        return _parse_bool(raw_value)
    if value_type == "list":
        return _parse_list(raw_value)
    raise ValueError(f"Unsupported env value type: {value_type}")


def _set_nested_value(target: dict[str, Any], keys: tuple[str, ...], value: Any) -> None:
    current = target
    for key in keys[:-1]:
        next_value = current.get(key)
        if not isinstance(next_value, dict):
            next_value = {}
            current[key] = next_value
        current = next_value
    current[keys[-1]] = value


def _apply_env_overrides(data: dict[str, Any], env_values: dict[str, str]) -> dict[str, Any]:
    result = deepcopy(data)
    for env_name, (keys, value_type) in ENV_FIELD_SPECS.items():
        raw_value = env_values.get(env_name)
        if raw_value is None:
            continue
        coerced = _coerce_env_value(raw_value, value_type)
        _set_nested_value(result, keys, coerced)
    return result


def _default_config_dict() -> dict[str, Any]:
    return {
        "api": {
            "host": "127.0.0.1",
            "port": 7860,
        },
        "llama_cpp": {
            "source_dir": "llama.cpp",
            "binary_path": "",
            "auto_start": True,
            "startup_timeout_seconds": 240,
            "host": "127.0.0.1",
            "port": 8012,
            "model_path": "models/Qwen3.5-35B-A3B-UD-IQ3_S.gguf",
            "mmproj_path": "",
            "model_alias": "Qwen3.5-35B-A3B-UD-IQ3_S",
            "ctx_size": 8192,
            "n_predict": 1536,
            "n_gpu_layers": "auto",
            "parallel": 1,
            "n_cpu_moe_layers": 0,
            "threads_http": 8,
            "flash_attn": "auto",
            "reasoning": "off",
            "reasoning_format": "none",
            "reasoning_budget": -1,
            "extra_args": ["--metrics", "--slots", "--no-webui"],
            "log_path": "backend/data/llama-server.log",
        },
        "embedding": {
            "model_path": "models/all-MiniLM-L6-v2",
            "device": "cuda",
            "batch_size": 16,
            "max_length": 256,
        },
        "rag": {
            "vector_store_dir": "backend/data/vector_store",
            "uploads_dir": "backend/data/uploads",
            "seed_knowledge_dir": "backend/data/knowledge_base",
            "chunk_size": 900,
            "chunk_overlap": 140,
            "top_k": 6,
            "score_threshold": 0.16,
            "lexical_weight": 0.12,
            "max_context_chars": 4200,
            "max_upload_mb": 25,
        },
        "conversations": {
            "database_path": "backend/data/app.db",
            "recent_message_limit": 8,
            "summary_trigger_messages": 12,
            "summary_max_chars": 1500,
            "summary_source_chars": 4200,
            "prompt_safety_margin_tokens": 640,
        },
    }


def ensure_default_config(config_path: Path = DEFAULT_CONFIG_PATH) -> None:
    if config_path.exists():
        return

    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(_default_config_dict(), ensure_ascii=False, indent=2), encoding="utf-8")


def load_app_config(config_path: Path = DEFAULT_CONFIG_PATH) -> AppConfig:
    data = _default_config_dict()
    env_values = _load_env_values()
    config_env_values = {key: value for key, value in env_values.items() if key in ENV_FIELD_SPECS}

    if config_path.exists():
        override = json.loads(config_path.read_text(encoding="utf-8"))
        data = _deep_merge(data, override)
    elif not config_env_values:
        ensure_default_config(config_path)
        override = json.loads(config_path.read_text(encoding="utf-8"))
        data = _deep_merge(data, override)

    merged = _apply_env_overrides(data, env_values)

    api = ApiConfig(**merged["api"])

    llama_data = merged["llama_cpp"]
    llama_cpp = LlamaCppConfig(
        source_dir=_resolve_path(llama_data["source_dir"]) or PROJECT_ROOT / "llama.cpp",
        binary_path=_resolve_path(llama_data.get("binary_path")),
        auto_start=bool(llama_data.get("auto_start", True)),
        startup_timeout_seconds=int(llama_data.get("startup_timeout_seconds", 240)),
        host=str(llama_data.get("host", "127.0.0.1")),
        port=int(llama_data.get("port", 8012)),
        model_path=_resolve_path(llama_data["model_path"]) or PROJECT_ROOT / "models" / "Qwen3.5-35B-A3B-UD-IQ3_S.gguf",
        mmproj_path=_resolve_path(llama_data.get("mmproj_path")),
        model_alias=str(llama_data.get("model_alias", "Qwen3.5-35B-A3B-UD-IQ3_S")),
        ctx_size=int(llama_data.get("ctx_size", 8192)),
        n_predict=int(llama_data.get("n_predict", 1536)),
        n_gpu_layers=str(llama_data.get("n_gpu_layers", "auto")),
        parallel=int(llama_data.get("parallel", 1)),
        n_cpu_moe_layers=int(llama_data.get("n_cpu_moe_layers", 0)),
        threads_http=int(llama_data.get("threads_http", 8)),
        flash_attn=str(llama_data.get("flash_attn", "auto")),
        reasoning=str(llama_data.get("reasoning", "off")),
        reasoning_format=str(llama_data.get("reasoning_format", "none")),
        reasoning_budget=int(llama_data.get("reasoning_budget", -1)),
        extra_args=list(llama_data.get("extra_args", ["--metrics", "--slots", "--no-webui"])),
        log_path=_resolve_path(llama_data.get("log_path")) or PROJECT_ROOT / "backend" / "data" / "llama-server.log",
    )

    embedding_data = merged["embedding"]
    embedding = EmbeddingConfig(
        model_path=_resolve_path(embedding_data["model_path"]) or PROJECT_ROOT / "models" / "all-MiniLM-L6-v2",
        device=str(embedding_data.get("device", "cuda")),
        batch_size=int(embedding_data.get("batch_size", 16)),
        max_length=int(embedding_data.get("max_length", 256)),
    )

    rag_data = merged["rag"]
    rag = RagConfig(
        vector_store_dir=_resolve_path(rag_data["vector_store_dir"]) or PROJECT_ROOT / "backend" / "data" / "vector_store",
        uploads_dir=_resolve_path(rag_data["uploads_dir"]) or PROJECT_ROOT / "backend" / "data" / "uploads",
        seed_knowledge_dir=_resolve_path(rag_data["seed_knowledge_dir"]) or PROJECT_ROOT / "backend" / "data" / "knowledge_base",
        chunk_size=int(rag_data.get("chunk_size", 900)),
        chunk_overlap=int(rag_data.get("chunk_overlap", 140)),
        top_k=int(rag_data.get("top_k", 6)),
        score_threshold=float(rag_data.get("score_threshold", 0.16)),
        lexical_weight=float(rag_data.get("lexical_weight", 0.12)),
        max_context_chars=int(rag_data.get("max_context_chars", 4200)),
        max_upload_mb=int(rag_data.get("max_upload_mb", 25)),
    )

    conversations_data = merged["conversations"]
    conversations = ConversationConfig(
        database_path=_resolve_path(conversations_data["database_path"]) or PROJECT_ROOT / "backend" / "data" / "app.db",
        recent_message_limit=int(conversations_data.get("recent_message_limit", 8)),
        summary_trigger_messages=int(conversations_data.get("summary_trigger_messages", 12)),
        summary_max_chars=int(conversations_data.get("summary_max_chars", 1500)),
        summary_source_chars=int(conversations_data.get("summary_source_chars", 4200)),
        prompt_safety_margin_tokens=int(conversations_data.get("prompt_safety_margin_tokens", 640)),
    )

    for directory in (
        rag.vector_store_dir,
        rag.uploads_dir,
        rag.seed_knowledge_dir,
        llama_cpp.log_path.parent,
        conversations.database_path.parent,
    ):
        directory.mkdir(parents=True, exist_ok=True)

    return AppConfig(
        api=api,
        llama_cpp=llama_cpp,
        embedding=embedding,
        rag=rag,
        conversations=conversations,
    )
