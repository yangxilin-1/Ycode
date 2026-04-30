from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.content_sanitizer import sanitize_assistant_content
from app.providers.llama_cpp_provider import _StreamingThinkingParser, _extract_thinking_blocks


def test_extract_gemma_reasoning_block_from_complete_response() -> None:
    visible, thinking = _extract_thinking_blocks(
        "<|channel|>thought\n先分析问题\n再组织答案\n<channel|>\n最终答复"
    )

    assert visible == "最终答复"
    assert thinking == "先分析问题\n再组织答案"


def test_extract_gemma_empty_reasoning_block_keeps_only_visible_answer() -> None:
    visible, thinking = _extract_thinking_blocks("<|channel|>thought\n<channel|>\n最终答复")

    assert visible == "最终答复"
    assert thinking == ""


def test_streaming_parser_hides_gemma_reasoning_tokens_during_stream() -> None:
    parser = _StreamingThinkingParser()
    visible_parts: list[str] = []
    thinking_parts: list[str] = []

    for chunk in (
        "<|channel|>thought\n先分析",
        "问题\n<channel|>最终",
        "答复",
    ):
        visible, thinking = parser.push(chunk)
        visible_parts.extend(visible)
        thinking_parts.extend(thinking)

    trailing_visible, trailing_thinking = parser.finish()
    visible_parts.extend(trailing_visible)
    thinking_parts.extend(trailing_thinking)

    assert "".join(visible_parts) == "最终答复"
    assert "".join(thinking_parts) == "先分析问题\n"


def test_sanitizer_strips_leaked_gemma_reasoning_tags() -> None:
    sanitized = sanitize_assistant_content(
        "<|channel|>thought\n内部推理\n<channel|>\n最终答复",
        allow_inline_images=False,
    )

    assert sanitized == "最终答复"
