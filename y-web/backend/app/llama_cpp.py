from __future__ import annotations

import json
import os
import re
import subprocess
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx

from .config import LlamaCppConfig


PROMPT_TIMING_PATTERN = re.compile(
    r"prompt eval time =\s+([0-9.]+) ms /\s+(\d+) tokens .*? ([0-9.]+) tokens per second\)"
)
EVAL_TIMING_PATTERN = re.compile(
    r"eval time =\s+([0-9.]+) ms /\s+(\d+) tokens .*? ([0-9.]+) tokens per second\)"
)
TOTAL_TIMING_PATTERN = re.compile(
    r"total time =\s+([0-9.]+) ms /\s+(\d+) tokens"
)


class LlamaCppServerManager:
    def __init__(self, config: LlamaCppConfig) -> None:
        self.config = config
        self._process: subprocess.Popen[str] | None = None
        self._log_handle = None
        self._started_by_manager = False

    @property
    def base_url(self) -> str:
        return f"http://{self.config.host}:{self.config.port}"

    def resolve_binary_path(self) -> Path | None:
        candidates = []
        if self.config.binary_path:
            candidates.append(self.config.binary_path)

        candidates.extend(
            [
                self.config.source_dir / "build" / "bin" / "Release" / "llama-server.exe",
                self.config.source_dir / "build" / "bin" / "llama-server.exe",
                self.config.source_dir / "bin" / "Release" / "llama-server.exe",
                self.config.source_dir / "bin" / "llama-server.exe",
            ]
        )

        for candidate in candidates:
            if candidate.exists():
                return candidate.resolve()
        return None

    def build_command(self) -> list[str]:
        binary = self.resolve_binary_path()
        if binary is None:
            raise FileNotFoundError("未找到 llama-server 可执行文件，请先运行 scripts/build-llama-cpp.ps1")

        gpu_layers = self._resolve_gpu_layers()

        command = [
            str(binary),
            "-m",
            str(self.config.model_path),
            "--host",
            self.config.host,
            "--port",
            str(self.config.port),
            "-a",
            self.config.model_alias,
            "-c",
            str(self.config.ctx_size),
            "-n",
            str(self.config.n_predict),
            "-ngl",
            gpu_layers,
            "-np",
            str(self.config.parallel),
            "--threads-http",
            str(self.config.threads_http),
            "-fa",
            self.config.flash_attn,
            "--reasoning",
            self.config.reasoning,
            "--reasoning-format",
            self.config.reasoning_format,
            "--reasoning-budget",
            str(self.config.reasoning_budget),
        ]
        if self.config.mmproj_path:
            command.extend(["--mmproj", str(self.config.mmproj_path)])
        if self.config.n_cpu_moe_layers > 0:
            command.extend(["-ncmoe", str(self.config.n_cpu_moe_layers)])
        command.extend(self.config.extra_args)
        return command

    def is_healthy(self) -> bool:
        try:
            response = httpx.get(f"{self.base_url}/health", timeout=4.0)
            return response.is_success
        except Exception:
            return False

    def ensure_ready(self) -> bool:
        if self.is_healthy():
            return True
        if not self.config.auto_start:
            return False
        return self.start()

    def start(self) -> bool:
        if self.is_healthy():
            return True

        command = self.build_command()
        self.config.log_path.parent.mkdir(parents=True, exist_ok=True)
        self._log_handle = open(self.config.log_path, "a", encoding="utf-8")

        creationflags = 0
        if os.name == "nt":
            creationflags = subprocess.CREATE_NEW_PROCESS_GROUP

        self._process = subprocess.Popen(
            command,
            cwd=self.config.source_dir,
            stdout=self._log_handle,
            stderr=subprocess.STDOUT,
            text=True,
            creationflags=creationflags,
        )
        self._started_by_manager = True
        return self._wait_until_ready(self.config.startup_timeout_seconds)

    def stop(self) -> None:
        process = self._process
        if process is not None and process.poll() is None and self._started_by_manager:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
        self._process = None
        if self._log_handle is not None:
            self._log_handle.close()
            self._log_handle = None

    def chat_completion(self, messages: list[dict[str, Any]], temperature: float, max_tokens: int) -> tuple[str, dict[str, Any]]:
        if not self.ensure_ready():
            raise RuntimeError("llama.cpp 服务未就绪，且未能自动启动。")

        payload = {
            "model": self.config.model_alias,
            "messages": messages,
            "temperature": temperature,
            "stream": False,
            "repeat_penalty": 1.08,
            "repeat_last_n": 192,
            "presence_penalty": 0.08,
            "frequency_penalty": 0.12,
            "min_p": 0.05,
            "chat_template_kwargs": {
                "enable_thinking": False,
            },
        }
        if max_tokens and max_tokens > 0:
            payload["max_tokens"] = max_tokens
        response = httpx.post(f"{self.base_url}/v1/chat/completions", json=payload, timeout=120.0)
        response.raise_for_status()
        data = response.json()
        message = data["choices"][0]["message"]
        usage = data.get("usage", {})
        timings = data.get("timings", {})
        completion_tokens = int(usage.get("completion_tokens", 0) or 0)
        tokens_per_second = timings.get("predicted_per_second")
        stats = {
            "prompt_tokens": int(usage.get("prompt_tokens", 0) or 0),
            "completion_tokens": completion_tokens,
            "total_tokens": int(usage.get("total_tokens", 0) or 0),
            "tokens_per_second": tokens_per_second,
            "generation_seconds": self._resolve_generation_seconds(timings, completion_tokens, tokens_per_second),
        }
        return str(message.get("content", "")).strip(), stats

    def stream_chat_completion(self, messages: list[dict[str, Any]], temperature: float, max_tokens: int) -> Iterator[dict[str, Any]]:
        if not self.ensure_ready():
            raise RuntimeError("llama.cpp 服务未就绪，且未能自动启动。")

        payload = {
            "model": self.config.model_alias,
            "messages": messages,
            "temperature": temperature,
            "stream": True,
            "repeat_penalty": 1.08,
            "repeat_last_n": 192,
            "presence_penalty": 0.08,
            "frequency_penalty": 0.12,
            "min_p": 0.05,
            "chat_template_kwargs": {
                "enable_thinking": False,
            },
        }
        if max_tokens and max_tokens > 0:
            payload["max_tokens"] = max_tokens

        chunks: list[str] = []
        usage: dict[str, Any] = {}
        timings: dict[str, Any] = {}

        with httpx.stream("POST", f"{self.base_url}/v1/chat/completions", json=payload, timeout=600.0) as response:
            response.raise_for_status()

            for raw_line in response.iter_lines():
                line = str(raw_line or "").strip()
                if not line or not line.startswith("data:"):
                    continue

                payload_text = line[5:].strip()
                if not payload_text:
                    continue

                if payload_text == "[DONE]":
                    break

                data = json.loads(payload_text)
                if isinstance(data.get("usage"), dict):
                    usage = data["usage"]
                if isinstance(data.get("timings"), dict):
                    timings = data["timings"]

                choice = (data.get("choices") or [{}])[0]
                delta = choice.get("delta") or {}
                text = self._extract_stream_text(delta.get("content"))
                if text:
                    chunks.append(text)
                    yield {"type": "delta", "delta": text}

        completion_tokens = int(usage.get("completion_tokens", 0) or 0)
        tokens_per_second = timings.get("predicted_per_second")
        stats = {
            "prompt_tokens": int(usage.get("prompt_tokens", 0) or 0),
            "completion_tokens": completion_tokens,
            "total_tokens": int(usage.get("total_tokens", 0) or 0),
            "tokens_per_second": tokens_per_second,
            "generation_seconds": self._resolve_generation_seconds(timings, completion_tokens, tokens_per_second),
        }
        yield {
            "type": "final",
            "answer": "".join(chunks).strip(),
            "stats": stats,
        }

    def status(self) -> dict[str, Any]:
        binary = self.resolve_binary_path()
        status: dict[str, Any] = {
            "ok": False,
            "endpoint": self.base_url,
            "binary_path": str(binary) if binary else None,
            "model_path": str(self.config.model_path),
            "mmproj_path": str(self.config.mmproj_path) if self.config.mmproj_path else None,
            "model_alias": self.config.model_alias,
            "gpu_layers": self.config.n_gpu_layers,
            "gpu_layers_resolved": self._resolve_gpu_layers(),
            "n_cpu_moe_layers": self.config.n_cpu_moe_layers,
            "chat_template_source": "model_metadata",
            "started_by_api": self._started_by_manager,
        }

        if self._process is not None and self._process.poll() is None:
            status["pid"] = self._process.pid

        if not self.is_healthy():
            return status

        props = self.server_props()

        try:
            models = httpx.get(f"{self.base_url}/v1/models", timeout=8.0).json().get("data", [])
        except Exception:
            models = []

        props_summary = {
            "total_slots": props.get("total_slots"),
            "n_ctx": props.get("default_generation_settings", {}).get("n_ctx"),
            "modalities": props.get("modalities", {}),
            "chat_format": props.get("default_generation_settings", {}).get("params", {}).get("chat_format"),
            "has_chat_template": bool(props.get("chat_template")),
        }

        status.update(
            {
                "ok": True,
                "props": props_summary,
                "models": models,
                "current_model_id": models[0].get("id") if models else self.config.model_alias,
                "recent_timings": self.last_timing_stats(),
            }
        )
        return status

    def supports_vision(self) -> bool:
        props = self.server_props(ensure_ready=True)
        modalities = props.get("modalities", {})
        return bool(modalities.get("vision"))

    def _wait_until_ready(self, timeout_seconds: int) -> bool:
        deadline = time.time() + timeout_seconds
        while time.time() < deadline:
            if self._process is not None and self._process.poll() is not None:
                return False
            if self.is_healthy():
                return True
            time.sleep(1.2)
        return False

    def _resolve_gpu_layers(self) -> str:
        value = str(self.config.n_gpu_layers).strip().lower()
        if value in {"", "auto"}:
            return "auto"
        if value == "all":
            return "all"
        return str(int(value))

    def server_props(self, ensure_ready: bool = False) -> dict[str, Any]:
        if ensure_ready and not self.ensure_ready():
            return {}
        if not self.is_healthy():
            return {}

        try:
            return httpx.get(f"{self.base_url}/props", timeout=8.0).json()
        except Exception:
            return {}

    def last_timing_stats(self) -> dict[str, Any] | None:
        try:
            tail = self._read_log_tail_bytes()
        except Exception:
            return None

        if not tail:
            return None

        prompt_matches = PROMPT_TIMING_PATTERN.findall(tail)
        eval_matches = EVAL_TIMING_PATTERN.findall(tail)
        total_matches = TOTAL_TIMING_PATTERN.findall(tail)
        if not eval_matches:
            return None

        eval_ms, completion_tokens, tokens_per_second = eval_matches[-1]
        prompt_tokens = 0
        prompt_seconds = None
        if prompt_matches:
            prompt_ms, prompt_tokens, _ = prompt_matches[-1]
            prompt_seconds = float(prompt_ms) / 1000.0

        total_tokens = 0
        total_seconds = None
        if total_matches:
            total_ms, total_tokens = total_matches[-1]
            total_seconds = float(total_ms) / 1000.0

        generation_seconds = float(eval_ms) / 1000.0

        return {
            "prompt_tokens": int(prompt_tokens),
            "completion_tokens": int(completion_tokens),
            "total_tokens": int(total_tokens),
            "tokens_per_second": float(tokens_per_second),
            "prompt_seconds": prompt_seconds,
            "generation_seconds": generation_seconds,
            "total_seconds": total_seconds,
        }

    def _read_log_tail_bytes(self, max_bytes: int = 262144) -> str:
        path = self.config.log_path
        if not path.exists():
            return ""

        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(size - max_bytes, 0))
            return handle.read().decode("utf-8", errors="ignore")

    def _resolve_generation_seconds(self, timings: dict[str, Any], completion_tokens: int, tokens_per_second: Any) -> float | None:
        for key in ("predicted_ms", "generation_ms", "eval_ms"):
            value = timings.get(key)
            if value is not None:
                return float(value) / 1000.0

        try:
            if completion_tokens > 0 and tokens_per_second:
                return float(completion_tokens) / float(tokens_per_second)
        except Exception:
            return None

        return None

    def _extract_stream_text(self, content: Any) -> str:
        if isinstance(content, str):
            return content

        if isinstance(content, dict):
            text = content.get("text")
            return text if isinstance(text, str) else ""

        if isinstance(content, list):
            parts: list[str] = []
            for item in content:
                if isinstance(item, str):
                    parts.append(item)
                    continue
                if not isinstance(item, dict):
                    continue
                text = item.get("text")
                if isinstance(text, str):
                    parts.append(text)
            return "".join(parts)

        return ""
