from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.query_engine import QueryEngine, ToolExecutionOutcome
from app.core.tool_intent_router import ToolRouteMode, route_tools
from app.providers.base import ToolCall


def test_context_followup_uses_existing_answer_instead_of_search() -> None:
    result = route_tools(
        "那我穿什么",
        conversation_context="西安天气怎么样",
        recent_assistant_content="西安今天 14 到 18 度，阴天，早晚偏凉，白天体感一般。",
    )

    assert result.mode == ToolRouteMode.NONE
    assert result.context_only is True
    assert result.default_search is False
    assert result.must_search is False


def test_context_followup_without_assistant_answer_keeps_search_enabled() -> None:
    result = route_tools(
        "那我穿什么",
        conversation_context="西安天气怎么样",
        recent_assistant_content="",
    )

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is True
    assert result.context_only is False
    assert any(spec.tool_name == "smart_search" for spec in result.prefetch)


def test_realtime_question_defaults_to_search_and_must_search() -> None:
    result = route_tools("马斯克最近又做了什么")

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is True
    assert result.must_search is True
    assert any(spec.tool_name == "smart_search" for spec in result.prefetch)


def test_rewrite_task_stays_out_of_search() -> None:
    result = route_tools("帮我把这段话润色一下")

    assert result.mode == ToolRouteMode.NONE
    assert result.default_search is False
    assert result.prefetch == []


def test_document_followup_reuses_document_mode_for_short_edit_instruction() -> None:
    result = route_tools(
        "改成夏天的某次旅行",
        conversation_context="帮我写一篇作文",
        recent_document_title="盛夏的诗意：色彩、蝉鸣与冰镇西瓜",
        recent_document_type="作文",
    )

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is False
    assert result.must_search is False
    assert "write_document" in "".join(result.hints)


def test_document_followup_reuses_document_mode_for_style_adjustment() -> None:
    result = route_tools(
        "结尾再抒情一点，像初中生作文",
        conversation_context="帮我写一篇作文",
        recent_document_title="盛夏的诗意：色彩、蝉鸣与冰镇西瓜",
        recent_document_type="作文",
    )

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is False
    assert result.must_search is False


def test_word_document_request_enables_write_document_tool() -> None:
    result = route_tools("帮我生成一份关于夏天的作文 word")

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is False
    assert result.must_search is False
    assert "write_document" in "".join(result.hints)


def test_unrelated_new_topic_after_document_generation_keeps_normal_routing() -> None:
    result = route_tools(
        "今天天气怎么样",
        conversation_context="帮我写一篇作文",
        recent_document_title="盛夏的诗意：色彩、蝉鸣与冰镇西瓜",
        recent_document_type="作文",
    )

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is True
    assert result.must_search is True


def test_general_external_fact_defaults_to_search_without_prefetch() -> None:
    result = route_tools("介绍一下特斯拉 FSD 的核心能力")

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is False
    assert result.must_search is False
    assert result.prefetch == []


def test_default_question_keeps_tools_available_without_forcing_search() -> None:
    result = route_tools("帮我讲一下产品定位怎么写")

    assert result.mode == ToolRouteMode.ALL
    assert result.default_search is False
    assert result.must_search is False
    assert result.prefetch == []


def test_query_engine_prompt_emphasizes_default_search_but_allows_context_exception() -> None:
    prompt = QueryEngine._tool_guidance_prompt(  # type: ignore[attr-defined]
        [],
        default_search=True,
        must_search=False,
        hints=None,
        force_weather_tool=False,
    )

    assert "默认应先搜索再回答" in prompt
    assert "现有对话上下文" in prompt


def test_query_engine_prompt_tells_model_to_use_document_tool_for_docx() -> None:
    prompt = QueryEngine._tool_guidance_prompt(  # type: ignore[attr-defined]
        [],
        default_search=False,
        must_search=False,
        hints=["用户要求生成可下载 Word/docx/正式文档；必须调用 write_document。"],
        force_weather_tool=False,
    )

    assert "write_document" in prompt
    assert "Word" in prompt or "docx" in prompt


def test_query_engine_history_snapshot_keeps_display_payload() -> None:
    snapshot = QueryEngine._snapshot_tool_call_for_history(  # type: ignore[attr-defined]
        ToolCall(id="tool-1", name="smart_search", arguments={"query": "夏天景色"}),
        ToolExecutionOutcome(
            tool_call_id="tool-1",
            tool_name="smart_search",
            success=True,
            llm_text="ok",
            output="ok",
            display_name="智能搜索",
            display={
                "type": "smart_search_results",
                "results": [{"title": "夏天", "url": "https://example.com"}],
                "images": [{"url": "https://example.com/1.jpg", "alt": "夏天"}],
            },
        ),
    )

    assert snapshot["name"] == "smart_search"
    assert snapshot["arguments"]["query"] == "夏天景色"
    assert snapshot["result"]["display"]["type"] == "smart_search_results"
    assert len(snapshot["result"]["display"]["images"]) == 1
