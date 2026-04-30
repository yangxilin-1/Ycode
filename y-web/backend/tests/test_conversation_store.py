from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.conversation_store import ConversationStore
from app.schemas import ConversationDetail


def test_save_turn_roundtrip_preserves_assistant_tool_calls(tmp_path) -> None:
    store = ConversationStore(tmp_path / "conversation.db")
    store.initialize()

    store.save_turn(
        conversation_id="conv-1",
        mode="direct",
        user_message={
            "id": "user-1",
            "role": "user",
            "title": "写作文",
            "text": "帮我写一篇作文",
            "attachments": [],
            "tool_calls": [],
            "sources": [],
            "stats": {},
            "error": False,
            "created_at": "2026-01-01T00:00:00Z",
        },
        assistant_message={
            "id": "assistant-1",
            "role": "assistant",
            "title": "回复",
            "text": "已经帮你生成好了。",
            "attachments": [],
            "tool_calls": [
                {
                    "id": "tool-1",
                    "name": "write_document",
                    "displayName": "文档写作",
                    "arguments": {"title": "夏日作文"},
                    "status": "done",
                    "result": {
                        "success": True,
                        "output": "ok",
                        "display": {
                            "type": "document_artifact",
                            "document": {
                                "title": "夏日作文",
                                "file_name": "夏日作文.docx",
                                "content_url": "/v1/attachments/att-1/content",
                            },
                        },
                        "denied": False,
                    },
                }
            ],
            "sources": [],
            "stats": {"tool_calls": 1},
            "error": False,
            "created_at": "2026-01-01T00:00:01Z",
        },
    )

    conversation = store.get_conversation("conv-1")

    assert conversation is not None
    assert len(conversation["messages"]) == 2
    assistant_message = conversation["messages"][1]
    assert assistant_message["role"] == "assistant"
    assert assistant_message["tool_calls"][0]["name"] == "write_document"
    assert assistant_message["tool_calls"][0]["result"]["display"]["type"] == "document_artifact"


def test_conversation_detail_schema_preserves_tool_calls() -> None:
    payload = {
        "id": "conv-1",
        "title": "测试会话",
        "mode": "direct",
        "summary": "",
        "summary_message_count": 0,
        "memory": "",
        "message_count": 1,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:01Z",
        "last_message_at": "2026-01-01T00:00:01Z",
        "last_message_preview": "已经帮你生成好了。",
        "messages": [
            {
                "id": "assistant-1",
                "role": "assistant",
                "title": "回复",
                "text": "已经帮你生成好了。",
                "mode": "direct",
                "attachments": [],
                "tool_calls": [
                    {
                        "id": "tool-1",
                        "name": "write_document",
                        "displayName": "文档写作",
                        "arguments": {"title": "夏日作文"},
                        "status": "done",
                        "result": {"success": True, "display": {"type": "document_artifact"}},
                    }
                ],
                "sources": [],
                "stats": {},
                "error": False,
                "created_at": "2026-01-01T00:00:01Z",
            }
        ],
        "memories": [],
        "workspace_memories": [],
        "state": {},
        "artifacts": [],
        "runs": [],
    }

    conversation = ConversationDetail.model_validate(payload)

    assert conversation.messages[0].tool_calls[0]["name"] == "write_document"
