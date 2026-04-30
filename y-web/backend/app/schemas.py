from __future__ import annotations

from typing import Any
from typing import Literal

from pydantic import BaseModel, Field


class ImageAttachment(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    media_type: str = Field(default="image/png")
    data_url: str = Field(min_length=8)


class ChatAttachment(BaseModel):
    kind: Literal["image", "document"]
    name: str = Field(min_length=1, max_length=255)
    media_type: str = Field(default="application/octet-stream")
    attachment_id: str | None = None
    content_url: str | None = None
    data_url: str | None = None
    extracted_text: str | None = None
    preview_text: str | None = None
    char_count: int = Field(default=0, ge=0)
    truncated: bool = False


class IngestTextRequest(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    text: str = Field(min_length=1)
    metadata: dict[str, Any] = Field(default_factory=dict)


class SourceChunk(BaseModel):
    id: str
    source_name: str
    source_type: str
    chunk_index: int
    score: float
    lexical_score: float
    semantic_score: float
    text: str
    metadata: dict[str, Any] = Field(default_factory=dict)


class ConversationCreateRequest(BaseModel):
    id: str | None = Field(default=None, min_length=8, max_length=128)
    mode: Literal["direct", "rag"] = "direct"


class ConversationMessage(BaseModel):
    id: str
    role: Literal["user", "assistant", "system"]
    title: str
    text: str = ""
    mode: Literal["direct", "rag"] | None = None
    attachments: list[ChatAttachment] = Field(default_factory=list)
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    stats: dict[str, Any] = Field(default_factory=dict)
    sources: list[SourceChunk] = Field(default_factory=list)
    error: bool = False
    created_at: str


class ConversationMemory(BaseModel):
    id: str
    memory_key: str
    memory_type: str
    value: str = ""
    content: str = ""
    priority: int = 0
    source: str = ""
    created_at: str = ""
    updated_at: str = ""


class WorkspaceMemory(BaseModel):
    id: str
    memory_key: str
    memory_type: str
    content: str = ""
    priority: int = 0
    source: str = ""
    created_at: str = ""
    updated_at: str = ""


class ConversationState(BaseModel):
    workspace_id: str = "default"
    active_artifact_id: str | None = None
    current_goal: str = ""
    active_route: str = ""
    last_user_request: str = ""
    notes: dict[str, Any] = Field(default_factory=dict)
    updated_at: str = ""


class AgentRun(BaseModel):
    id: str
    conversation_id: str
    workspace_id: str = "default"
    route: str = "chat"
    mode: str = "direct"
    question: str = ""
    status: str = "completed"
    prompt_preview: str = ""
    response_preview: str = ""
    artifact_id: str | None = None
    attachment_ids: list[str] = Field(default_factory=list)
    source_count: int = 0
    validations: list[dict[str, Any]] = Field(default_factory=list)
    stats: dict[str, Any] = Field(default_factory=dict)
    error_text: str = ""
    created_at: str
    completed_at: str | None = None


class ArtifactVersion(BaseModel):
    id: str
    version_number: int
    content: str = ""
    metadata: dict[str, Any] = Field(default_factory=dict)
    validations: list[dict[str, Any]] = Field(default_factory=list)
    created_at: str


class ArtifactRecord(BaseModel):
    id: str
    workspace_id: str = "default"
    conversation_id: str
    kind: str
    title: str
    status: str = "active"
    current_version_number: int = 0
    metadata: dict[str, Any] = Field(default_factory=dict)
    latest_validation: list[dict[str, Any]] = Field(default_factory=list)
    latest_content: str = ""
    latest_content_excerpt: str = ""
    versions: list[ArtifactVersion] = Field(default_factory=list)
    created_at: str
    updated_at: str


class ConversationSummary(BaseModel):
    id: str
    title: str
    mode: Literal["direct", "rag"]
    summary: str = ""
    summary_message_count: int = 0
    memory: str = ""
    message_count: int = 0
    created_at: str
    updated_at: str
    last_message_at: str | None = None
    last_message_preview: str = ""


class ConversationDetail(ConversationSummary):
    messages: list[ConversationMessage] = Field(default_factory=list)
    memories: list[ConversationMemory] = Field(default_factory=list)
    workspace_memories: list[WorkspaceMemory] = Field(default_factory=list)
    state: ConversationState = Field(default_factory=ConversationState)
    artifacts: list[ArtifactRecord] = Field(default_factory=list)
    runs: list[AgentRun] = Field(default_factory=list)
