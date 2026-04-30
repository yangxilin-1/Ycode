from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any
from uuid import uuid4


DEFAULT_CONVERSATION_TITLE = "未命名会话"
DEFAULT_WORKSPACE_ID = "default"
DEFAULT_RUN_LIMIT = 20
DEFAULT_ARTIFACT_VERSION_LIMIT = 5


def _compact_text(value: str, max_length: int = 120) -> str:
    normalized = " ".join(str(value or "").split()).strip()
    if not normalized:
        return ""
    if len(normalized) <= max_length:
        return normalized
    return f"{normalized[:max_length].rstrip()}..."


class ConversationStore:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = None

    def initialize(self) -> None:
        connection = self._get_conn()
        connection.execute("PRAGMA journal_mode=WAL")
        connection.executescript(
            """
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL DEFAULT '未命名会话',
                    mode TEXT NOT NULL DEFAULT 'direct',
                    summary TEXT NOT NULL DEFAULT '',
                    summary_message_count INTEGER NOT NULL DEFAULT 0,
                    memory TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    last_message_at TEXT,
                    last_message_preview TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    title TEXT NOT NULL,
                    text TEXT NOT NULL DEFAULT '',
                    mode TEXT,
                    attachments_json TEXT NOT NULL DEFAULT '[]',
                    tool_calls_json TEXT NOT NULL DEFAULT '[]',
                    sources_json TEXT NOT NULL DEFAULT '[]',
                    stats_json TEXT NOT NULL DEFAULT '{}',
                    error INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
                    ON messages(conversation_id, created_at);

                CREATE TABLE IF NOT EXISTS conversation_memories (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL,
                    memory_key TEXT NOT NULL,
                    memory_type TEXT NOT NULL,
                    value TEXT NOT NULL DEFAULT '',
                    content TEXT NOT NULL DEFAULT '',
                    priority INTEGER NOT NULL DEFAULT 0,
                    source TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(conversation_id, memory_key),
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_conversation_memories_conversation_priority
                    ON conversation_memories(conversation_id, priority DESC, updated_at DESC);

                CREATE TABLE IF NOT EXISTS workspace_memories (
                    id TEXT PRIMARY KEY,
                    workspace_id TEXT NOT NULL,
                    memory_key TEXT NOT NULL,
                    memory_type TEXT NOT NULL,
                    content TEXT NOT NULL DEFAULT '',
                    priority INTEGER NOT NULL DEFAULT 0,
                    source TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(workspace_id, memory_key)
                );

                CREATE INDEX IF NOT EXISTS idx_workspace_memories_workspace_priority
                    ON workspace_memories(workspace_id, priority DESC, updated_at DESC);

                CREATE TABLE IF NOT EXISTS conversation_state (
                    conversation_id TEXT PRIMARY KEY,
                    workspace_id TEXT NOT NULL DEFAULT 'default',
                    active_artifact_id TEXT,
                    current_goal TEXT NOT NULL DEFAULT '',
                    active_route TEXT NOT NULL DEFAULT '',
                    last_user_request TEXT NOT NULL DEFAULT '',
                    notes_json TEXT NOT NULL DEFAULT '{}',
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS attachments (
                    id TEXT PRIMARY KEY,
                    workspace_id TEXT NOT NULL DEFAULT 'default',
                    conversation_id TEXT,
                    kind TEXT NOT NULL,
                    name TEXT NOT NULL,
                    media_type TEXT NOT NULL,
                    storage_path TEXT NOT NULL DEFAULT '',
                    source_hash TEXT NOT NULL DEFAULT '',
                    extracted_text TEXT NOT NULL DEFAULT '',
                    preview_text TEXT NOT NULL DEFAULT '',
                    char_count INTEGER NOT NULL DEFAULT 0,
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_attachments_conversation_created
                    ON attachments(conversation_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS attachment_chunks (
                    id TEXT PRIMARY KEY,
                    attachment_id TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL,
                    text TEXT NOT NULL DEFAULT '',
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_attachment_chunks_attachment
                    ON attachment_chunks(attachment_id, chunk_index);

                CREATE TABLE IF NOT EXISTS artifacts (
                    id TEXT PRIMARY KEY,
                    workspace_id TEXT NOT NULL DEFAULT 'default',
                    conversation_id TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active',
                    current_version_number INTEGER NOT NULL DEFAULT 0,
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    latest_validation_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_artifacts_conversation_updated
                    ON artifacts(conversation_id, updated_at DESC);

                CREATE TABLE IF NOT EXISTS artifact_versions (
                    id TEXT PRIMARY KEY,
                    artifact_id TEXT NOT NULL,
                    version_number INTEGER NOT NULL,
                    content TEXT NOT NULL DEFAULT '',
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
                );

                CREATE UNIQUE INDEX IF NOT EXISTS idx_artifact_versions_unique
                    ON artifact_versions(artifact_id, version_number);

                CREATE TABLE IF NOT EXISTS agent_runs (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL,
                    workspace_id TEXT NOT NULL DEFAULT 'default',
                    route TEXT NOT NULL,
                    mode TEXT NOT NULL DEFAULT 'direct',
                    question TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'completed',
                    prompt_preview TEXT NOT NULL DEFAULT '',
                    response_preview TEXT NOT NULL DEFAULT '',
                    artifact_id TEXT,
                    attachment_ids_json TEXT NOT NULL DEFAULT '[]',
                    source_count INTEGER NOT NULL DEFAULT 0,
                    validations_json TEXT NOT NULL DEFAULT '[]',
                    stats_json TEXT NOT NULL DEFAULT '{}',
                    error_text TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    completed_at TEXT,
                    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_agent_runs_conversation_created
                    ON agent_runs(conversation_id, created_at DESC);
                """
        )
        self._ensure_column("messages", "tool_calls_json", "TEXT NOT NULL DEFAULT '[]'")
        connection.commit()

    def close(self) -> None:
        """Close the persistent connection (called on shutdown)."""
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    def list_conversations(self, limit: int = 30) -> list[dict[str, Any]]:
        connection = self._get_conn()
        rows = connection.execute(
            """
            SELECT
                c.*,
                COALESCE(m.message_count, 0) AS message_count
            FROM conversations AS c
            LEFT JOIN (
                SELECT conversation_id, COUNT(*) AS message_count
                FROM messages
                GROUP BY conversation_id
            ) AS m
                ON m.conversation_id = c.id
            ORDER BY COALESCE(c.last_message_at, c.updated_at, c.created_at) DESC, c.created_at DESC
            LIMIT ?
            """,
            (max(int(limit), 1),),
        ).fetchall()
        return [self._conversation_row_to_dict(row) for row in rows]

    def get_conversation(self, conversation_id: str) -> dict[str, Any] | None:
        connection = self._get_conn()
        row = connection.execute(
            """
            SELECT
                c.*,
                COALESCE(m.message_count, 0) AS message_count
            FROM conversations AS c
            LEFT JOIN (
                SELECT conversation_id, COUNT(*) AS message_count
                FROM messages
                GROUP BY conversation_id
            ) AS m
                ON m.conversation_id = c.id
            WHERE c.id = ?
            """,
            (conversation_id,),
        ).fetchone()
        if row is None:
            return None

        messages = connection.execute(
            """
            SELECT *
            FROM messages
            WHERE conversation_id = ?
            ORDER BY created_at ASC, rowid ASC
            """,
            (conversation_id,),
        ).fetchall()
        memories = connection.execute(
            """
            SELECT *
            FROM conversation_memories
            WHERE conversation_id = ?
            ORDER BY priority DESC, updated_at DESC, rowid ASC
            """,
            (conversation_id,),
        ).fetchall()

        payload = self._conversation_row_to_dict(row)
        payload["messages"] = [self._message_row_to_dict(item) for item in messages]
        payload["memories"] = (
            [self._memory_row_to_dict(item) for item in memories]
            if memories
            else self._legacy_memory_to_records(payload.get("memory", ""))
        )
        state = self.get_conversation_state(conversation_id)
        workspace_id = state.get("workspace_id") or DEFAULT_WORKSPACE_ID
        payload["state"] = state
        payload["artifacts"] = self.list_artifacts(conversation_id)
        payload["runs"] = self.list_runs(conversation_id)
        payload["workspace_memories"] = self.list_workspace_memories(workspace_id)
        return payload

    def ensure_conversation(self, conversation_id: str, mode: str, created_at: str | None = None) -> dict[str, Any]:
        timestamp = created_at or self._now()
        connection = self._get_conn()
        connection.execute(
            """
            INSERT INTO conversations (id, title, mode, summary, summary_message_count, memory, created_at, updated_at, last_message_at, last_message_preview)
            VALUES (?, ?, ?, '', 0, '', ?, ?, NULL, '')
            ON CONFLICT(id) DO UPDATE SET
                mode = excluded.mode,
                updated_at = CASE
                    WHEN conversations.updated_at > excluded.updated_at THEN conversations.updated_at
                    ELSE excluded.updated_at
                END
            """,
            (
                conversation_id,
                DEFAULT_CONVERSATION_TITLE,
                mode,
                timestamp,
                timestamp,
            ),
        )
        connection.commit()
        return self.get_conversation(conversation_id) or self.create_conversation(mode=mode, conversation_id=conversation_id, created_at=timestamp)

    def create_conversation(
        self,
        mode: str = "direct",
        conversation_id: str | None = None,
        created_at: str | None = None,
    ) -> dict[str, Any]:
        resolved_id = conversation_id or uuid4().hex
        timestamp = created_at or self._now()
        connection = self._get_conn()
        connection.execute(
            """
            INSERT OR IGNORE INTO conversations (
                id, title, mode, summary, summary_message_count, memory, created_at, updated_at, last_message_at, last_message_preview
            )
            VALUES (?, ?, ?, '', 0, '', ?, ?, NULL, '')
            """,
            (
                resolved_id,
                DEFAULT_CONVERSATION_TITLE,
                mode,
                timestamp,
                timestamp,
            ),
        )
        connection.commit()
        return self.get_conversation(resolved_id) or {
            "id": resolved_id,
            "title": DEFAULT_CONVERSATION_TITLE,
            "mode": mode,
            "summary": "",
            "summary_message_count": 0,
            "memory": "",
            "memories": [],
            "message_count": 0,
            "created_at": timestamp,
            "updated_at": timestamp,
            "last_message_at": None,
            "last_message_preview": "",
            "messages": [],
            "state": self._empty_state(),
            "artifacts": [],
            "runs": [],
            "workspace_memories": [],
        }

    def save_turn(
        self,
        conversation_id: str,
        mode: str,
        user_message: dict[str, Any],
        assistant_message: dict[str, Any],
    ) -> dict[str, Any]:
        timestamp = assistant_message.get("created_at") or user_message.get("created_at") or self._now()
        first_user_text = _compact_text(user_message.get("text", ""), 36) or self._attachment_title_hint(user_message.get("attachments"))
        last_preview = _compact_text(assistant_message.get("text", ""), 120) or _compact_text(user_message.get("text", ""), 120)

        connection = self._get_conn()
        connection.execute(
            """
            INSERT INTO conversations (
                id, title, mode, summary, summary_message_count, memory, created_at, updated_at, last_message_at, last_message_preview
            )
            VALUES (?, ?, ?, '', 0, '', ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                mode = excluded.mode,
                title = CASE
                    WHEN conversations.title = ? OR conversations.title = '' THEN excluded.title
                    ELSE conversations.title
                END,
                updated_at = excluded.updated_at,
                last_message_at = excluded.last_message_at,
                last_message_preview = excluded.last_message_preview
            """,
            (
                conversation_id,
                first_user_text or DEFAULT_CONVERSATION_TITLE,
                mode,
                user_message.get("created_at") or timestamp,
                timestamp,
                timestamp,
                last_preview,
                DEFAULT_CONVERSATION_TITLE,
            ),
        )
        connection.execute(
            """
            INSERT INTO messages (
                id, conversation_id, role, title, text, mode, attachments_json, tool_calls_json, sources_json, stats_json, error, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            self._message_insert_tuple(conversation_id, user_message),
        )
        connection.execute(
            """
            INSERT INTO messages (
                id, conversation_id, role, title, text, mode, attachments_json, tool_calls_json, sources_json, stats_json, error, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            self._message_insert_tuple(conversation_id, assistant_message),
        )
        connection.commit()

        return self.get_conversation(conversation_id) or self.create_conversation(mode=mode, conversation_id=conversation_id)

    def update_summary(self, conversation_id: str, summary: str, summary_message_count: int) -> None:
        connection = self._get_conn()
        connection.execute(
            """
            UPDATE conversations
            SET summary = ?,
                summary_message_count = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (summary, int(summary_message_count), self._now(), conversation_id),
        )
        connection.commit()

    def update_memory(self, conversation_id: str, memory: str) -> None:
        connection = self._get_conn()
        connection.execute(
            """
            UPDATE conversations
            SET memory = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (memory, self._now(), conversation_id),
        )
        connection.commit()

    def replace_memories(self, conversation_id: str, memories: list[dict[str, Any]]) -> None:
        timestamp = self._now()
        normalized: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        for item in memories:
            memory_key = str(item.get("memory_key") or "").strip()
            if not memory_key or memory_key in seen_keys:
                continue
            seen_keys.add(memory_key)
            normalized.append(
                {
                    "id": str(item.get("id") or uuid4().hex),
                    "memory_key": memory_key,
                    "memory_type": str(item.get("memory_type") or "fact").strip() or "fact",
                    "value": str(item.get("value") or "").strip(),
                    "content": str(item.get("content") or "").strip(),
                    "priority": int(item.get("priority") or 0),
                    "source": str(item.get("source") or "").strip(),
                }
            )

        connection = self._get_conn()
        existing_rows = connection.execute(
            """
            SELECT id, memory_key, created_at
            FROM conversation_memories
            WHERE conversation_id = ?
            """,
            (conversation_id,),
        ).fetchall()
        existing_map = {str(row["memory_key"]): row for row in existing_rows}

        keep_keys = {item["memory_key"] for item in normalized}
        for item in normalized:
            existing = existing_map.get(item["memory_key"])
            memory_id = str(existing["id"]) if existing else item["id"]
            created_at = str(existing["created_at"]) if existing else timestamp
            connection.execute(
                """
                INSERT INTO conversation_memories (
                    id, conversation_id, memory_key, memory_type, value, content, priority, source, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(conversation_id, memory_key) DO UPDATE SET
                    memory_type = excluded.memory_type,
                    value = excluded.value,
                    content = excluded.content,
                    priority = excluded.priority,
                    source = excluded.source,
                    updated_at = excluded.updated_at
                """,
                (
                    memory_id,
                    conversation_id,
                    item["memory_key"],
                    item["memory_type"],
                    item["value"],
                    item["content"],
                    item["priority"],
                    item["source"],
                    created_at,
                    timestamp,
                ),
            )

        if keep_keys:
            placeholders = ",".join("?" for _ in keep_keys)
            connection.execute(
                f"""
                DELETE FROM conversation_memories
                WHERE conversation_id = ?
                  AND memory_key NOT IN ({placeholders})
                """,
                (conversation_id, *sorted(keep_keys)),
            )
        else:
            connection.execute(
                "DELETE FROM conversation_memories WHERE conversation_id = ?",
                (conversation_id,),
            )
        connection.commit()

    def replace_workspace_memories(self, workspace_id: str, memories: list[dict[str, Any]]) -> None:
        timestamp = self._now()
        normalized: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        for item in memories:
            memory_key = str(item.get("memory_key") or "").strip()
            if not memory_key or memory_key in seen_keys:
                continue
            seen_keys.add(memory_key)
            normalized.append(
                {
                    "id": str(item.get("id") or uuid4().hex),
                    "memory_key": memory_key,
                    "memory_type": str(item.get("memory_type") or "fact").strip() or "fact",
                    "content": str(item.get("content") or item.get("value") or "").strip(),
                    "priority": int(item.get("priority") or 0),
                    "source": str(item.get("source") or "").strip(),
                }
            )

        connection = self._get_conn()
        existing_rows = connection.execute(
            """
            SELECT id, memory_key, created_at
            FROM workspace_memories
            WHERE workspace_id = ?
            """,
            (workspace_id,),
        ).fetchall()
        existing_map = {str(row["memory_key"]): row for row in existing_rows}

        keep_keys = {item["memory_key"] for item in normalized}
        for item in normalized:
            existing = existing_map.get(item["memory_key"])
            memory_id = str(existing["id"]) if existing else item["id"]
            created_at = str(existing["created_at"]) if existing else timestamp
            connection.execute(
                """
                INSERT INTO workspace_memories (
                    id, workspace_id, memory_key, memory_type, content, priority, source, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(workspace_id, memory_key) DO UPDATE SET
                    memory_type = excluded.memory_type,
                    content = excluded.content,
                    priority = excluded.priority,
                    source = excluded.source,
                    updated_at = excluded.updated_at
                """,
                (
                    memory_id,
                    workspace_id,
                    item["memory_key"],
                    item["memory_type"],
                    item["content"],
                    item["priority"],
                    item["source"],
                    created_at,
                    timestamp,
                ),
            )

        if keep_keys:
            placeholders = ",".join("?" for _ in keep_keys)
            connection.execute(
                f"""
                DELETE FROM workspace_memories
                WHERE workspace_id = ?
                  AND memory_key NOT IN ({placeholders})
                """,
                (workspace_id, *sorted(keep_keys)),
            )
        else:
            connection.execute(
                "DELETE FROM workspace_memories WHERE workspace_id = ?",
                (workspace_id,),
            )
        connection.commit()

    def list_workspace_memories(self, workspace_id: str = DEFAULT_WORKSPACE_ID) -> list[dict[str, Any]]:
        connection = self._get_conn()
        rows = connection.execute(
            """
            SELECT *
            FROM workspace_memories
            WHERE workspace_id = ?
            ORDER BY priority DESC, updated_at DESC, rowid ASC
            """,
            (workspace_id,),
        ).fetchall()
        return [self._workspace_memory_row_to_dict(row) for row in rows]

    def upsert_conversation_state(
        self,
        conversation_id: str,
        workspace_id: str = DEFAULT_WORKSPACE_ID,
        active_artifact_id: str | None = None,
        current_goal: str = "",
        active_route: str = "",
        last_user_request: str = "",
        notes: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        timestamp = self._now()
        connection = self._get_conn()
        current = connection.execute(
            "SELECT * FROM conversation_state WHERE conversation_id = ?",
            (conversation_id,),
        ).fetchone()
        merged_notes = dict(self._safe_json_loads(current["notes_json"], {}) if current else {})
        if notes:
            merged_notes.update(notes)
        connection.execute(
            """
            INSERT INTO conversation_state (
                conversation_id, workspace_id, active_artifact_id, current_goal, active_route, last_user_request, notes_json, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(conversation_id) DO UPDATE SET
                workspace_id = excluded.workspace_id,
                active_artifact_id = excluded.active_artifact_id,
                current_goal = excluded.current_goal,
                active_route = excluded.active_route,
                last_user_request = excluded.last_user_request,
                notes_json = excluded.notes_json,
                updated_at = excluded.updated_at
            """,
            (
                conversation_id,
                workspace_id,
                active_artifact_id,
                current_goal,
                active_route,
                last_user_request,
                json.dumps(merged_notes, ensure_ascii=False),
                timestamp,
            ),
        )
        connection.commit()
        return self.get_conversation_state(conversation_id)

    def get_conversation_state(self, conversation_id: str) -> dict[str, Any]:
        connection = self._get_conn()
        row = connection.execute(
            "SELECT * FROM conversation_state WHERE conversation_id = ?",
            (conversation_id,),
        ).fetchone()
        if row is None:
            return self._empty_state()
        return self._state_row_to_dict(row)

    def save_attachment(self, payload: dict[str, Any]) -> dict[str, Any]:
        attachment_id = str(payload.get("id") or uuid4().hex)
        timestamp = self._now()
        connection = self._get_conn()
        existing = connection.execute(
            "SELECT created_at FROM attachments WHERE id = ?",
            (attachment_id,),
        ).fetchone()
        created_at = str(existing["created_at"]) if existing else timestamp
        connection.execute(
            """
            INSERT INTO attachments (
                id, workspace_id, conversation_id, kind, name, media_type, storage_path, source_hash,
                extracted_text, preview_text, char_count, metadata_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                workspace_id = excluded.workspace_id,
                conversation_id = excluded.conversation_id,
                kind = excluded.kind,
                name = excluded.name,
                media_type = excluded.media_type,
                storage_path = excluded.storage_path,
                source_hash = excluded.source_hash,
                extracted_text = excluded.extracted_text,
                preview_text = excluded.preview_text,
                char_count = excluded.char_count,
                metadata_json = excluded.metadata_json,
                updated_at = excluded.updated_at
            """,
            (
                attachment_id,
                str(payload.get("workspace_id") or DEFAULT_WORKSPACE_ID),
                str(payload.get("conversation_id") or "") or None,
                str(payload.get("kind") or "document"),
                str(payload.get("name") or "attachment"),
                str(payload.get("media_type") or "application/octet-stream"),
                str(payload.get("storage_path") or ""),
                str(payload.get("source_hash") or ""),
                str(payload.get("extracted_text") or ""),
                str(payload.get("preview_text") or ""),
                int(payload.get("char_count") or 0),
                json.dumps(payload.get("metadata") or {}, ensure_ascii=False),
                created_at,
                timestamp,
            ),
        )
        connection.commit()
        return self.get_attachment(attachment_id) or {}

    def bind_attachment_to_conversation(self, attachment_id: str, conversation_id: str) -> None:
        connection = self._get_conn()
        connection.execute(
            """
            UPDATE attachments
            SET conversation_id = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (conversation_id, self._now(), attachment_id),
        )
        connection.commit()

    def save_attachment_chunks(self, attachment_id: str, chunks: list[dict[str, Any]]) -> None:
        connection = self._get_conn()
        connection.execute(
            "DELETE FROM attachment_chunks WHERE attachment_id = ?",
            (attachment_id,),
        )
        for index, item in enumerate(chunks):
            connection.execute(
                """
                INSERT INTO attachment_chunks (
                    id, attachment_id, chunk_index, text, metadata_json, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    str(item.get("id") or uuid4().hex),
                    attachment_id,
                    int(item.get("chunk_index") or index),
                    str(item.get("text") or ""),
                    json.dumps(item.get("metadata") or {}, ensure_ascii=False),
                    str(item.get("created_at") or self._now()),
                ),
            )
        connection.commit()

    def get_attachment(self, attachment_id: str) -> dict[str, Any] | None:
        connection = self._get_conn()
        row = connection.execute(
            "SELECT * FROM attachments WHERE id = ?",
            (attachment_id,),
        ).fetchone()
        if row is None:
            return None
        return self._attachment_row_to_dict(row)

    def list_attachments(self, conversation_id: str = "", workspace_id: str | None = None) -> list[dict[str, Any]]:
        connection = self._get_conn()
        if conversation_id:
            rows = connection.execute(
                """
                SELECT *
                FROM attachments
                WHERE conversation_id = ?
                ORDER BY created_at ASC, rowid ASC
                """,
                (conversation_id,),
            ).fetchall()
        elif workspace_id:
            rows = connection.execute(
                """
                SELECT *
                FROM attachments
                WHERE workspace_id = ?
                ORDER BY updated_at DESC, created_at DESC, rowid DESC
                """,
                (workspace_id,),
            ).fetchall()
        else:
            rows = connection.execute(
                """
                SELECT *
                FROM attachments
                ORDER BY updated_at DESC, created_at DESC, rowid DESC
                """
            ).fetchall()
        return [self._attachment_row_to_dict(row) for row in rows]

    def list_attachment_chunks(
        self,
        conversation_id: str | None = None,
        attachment_id: str | None = None,
        workspace_id: str | None = None,
    ) -> list[dict[str, Any]]:
        connection = self._get_conn()
        if attachment_id:
            rows = connection.execute(
                """
                SELECT c.*, a.name, a.kind, a.media_type, a.updated_at, a.conversation_id, a.workspace_id
                FROM attachment_chunks AS c
                JOIN attachments AS a
                  ON a.id = c.attachment_id
                WHERE c.attachment_id = ?
                ORDER BY c.chunk_index ASC
                """,
                (attachment_id,),
            ).fetchall()
        elif conversation_id:
            rows = connection.execute(
                """
                SELECT c.*, a.name, a.kind, a.media_type, a.updated_at, a.conversation_id, a.workspace_id
                FROM attachment_chunks AS c
                JOIN attachments AS a
                  ON a.id = c.attachment_id
                WHERE a.conversation_id = ?
                ORDER BY a.updated_at DESC, c.chunk_index ASC
                """,
                (conversation_id,),
            ).fetchall()
        elif workspace_id:
            rows = connection.execute(
                """
                SELECT c.*, a.name, a.kind, a.media_type, a.updated_at, a.conversation_id, a.workspace_id
                FROM attachment_chunks AS c
                JOIN attachments AS a
                  ON a.id = c.attachment_id
                WHERE a.workspace_id = ?
                ORDER BY a.updated_at DESC, c.chunk_index ASC
                """,
                (workspace_id,),
            ).fetchall()
        else:
            rows = connection.execute(
                """
                SELECT c.*, a.name, a.kind, a.media_type, a.updated_at, a.conversation_id, a.workspace_id
                FROM attachment_chunks AS c
                JOIN attachments AS a
                  ON a.id = c.attachment_id
                ORDER BY a.updated_at DESC, c.chunk_index ASC
                """
            ).fetchall()
        return [self._attachment_chunk_row_to_dict(row) for row in rows]

    def save_artifact(
        self,
        conversation_id: str,
        workspace_id: str,
        kind: str,
        title: str,
        status: str = "active",
        metadata: dict[str, Any] | None = None,
        artifact_id: str | None = None,
    ) -> dict[str, Any]:
        resolved_id = artifact_id or uuid4().hex
        timestamp = self._now()
        connection = self._get_conn()
        existing = connection.execute(
            "SELECT created_at, current_version_number, latest_validation_json FROM artifacts WHERE id = ?",
            (resolved_id,),
        ).fetchone()
        created_at = str(existing["created_at"]) if existing else timestamp
        current_version_number = int(existing["current_version_number"] or 0) if existing else 0
        latest_validation_json = str(existing["latest_validation_json"] or "[]") if existing else "[]"
        connection.execute(
            """
            INSERT INTO artifacts (
                id, workspace_id, conversation_id, kind, title, status, current_version_number,
                metadata_json, latest_validation_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                workspace_id = excluded.workspace_id,
                conversation_id = excluded.conversation_id,
                kind = excluded.kind,
                title = excluded.title,
                status = excluded.status,
                metadata_json = excluded.metadata_json,
                updated_at = excluded.updated_at
            """,
            (
                resolved_id,
                workspace_id or DEFAULT_WORKSPACE_ID,
                conversation_id,
                kind,
                title,
                status,
                current_version_number,
                json.dumps(metadata or {}, ensure_ascii=False),
                latest_validation_json,
                created_at,
                timestamp,
            ),
        )
        connection.commit()
        return self.get_artifact(resolved_id) or {}

    def save_artifact_version(
        self,
        artifact_id: str,
        content: str,
        metadata: dict[str, Any] | None = None,
        validations: list[dict[str, Any]] | None = None,
        status: str | None = None,
    ) -> dict[str, Any]:
        timestamp = self._now()
        connection = self._get_conn()
        current = connection.execute(
            """
            SELECT current_version_number
            FROM artifacts
            WHERE id = ?
            """,
            (artifact_id,),
        ).fetchone()
        if current is None:
            raise ValueError(f"artifact not found: {artifact_id}")
        next_version = int(current["current_version_number"] or 0) + 1
        version_metadata = dict(metadata or {})
        version_metadata["validations"] = validations or []
        connection.execute(
            """
            INSERT INTO artifact_versions (
                id, artifact_id, version_number, content, metadata_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                uuid4().hex,
                artifact_id,
                next_version,
                str(content or ""),
                json.dumps(version_metadata, ensure_ascii=False),
                timestamp,
            ),
        )
        connection.execute(
            """
            UPDATE artifacts
            SET current_version_number = ?,
                latest_validation_json = ?,
                status = COALESCE(?, status),
                updated_at = ?
            WHERE id = ?
            """,
            (
                next_version,
                json.dumps(validations or [], ensure_ascii=False),
                status,
                timestamp,
                artifact_id,
            ),
        )
        connection.commit()
        return self.get_artifact(artifact_id) or {}

    def update_artifact_validation(
        self,
        artifact_id: str,
        validations: list[dict[str, Any]],
        status: str | None = None,
    ) -> dict[str, Any]:
        connection = self._get_conn()
        connection.execute(
            """
            UPDATE artifacts
            SET latest_validation_json = ?,
                status = COALESCE(?, status),
                updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(validations or [], ensure_ascii=False),
                status,
                self._now(),
                artifact_id,
            ),
        )
        connection.commit()
        return self.get_artifact(artifact_id) or {}

    def get_artifact(self, artifact_id: str, version_limit: int = DEFAULT_ARTIFACT_VERSION_LIMIT) -> dict[str, Any] | None:
        connection = self._get_conn()
        row = connection.execute(
            "SELECT * FROM artifacts WHERE id = ?",
            (artifact_id,),
        ).fetchone()
        if row is None:
            return None
        versions = connection.execute(
            """
            SELECT *
            FROM artifact_versions
            WHERE artifact_id = ?
            ORDER BY version_number DESC
            LIMIT ?
            """,
            (artifact_id, max(int(version_limit), 1)),
        ).fetchall()
        payload = self._artifact_row_to_dict(row)
        payload["versions"] = [self._artifact_version_row_to_dict(item) for item in versions]
        latest = payload["versions"][0] if payload["versions"] else {}
        payload["latest_content"] = latest.get("content", "")
        payload["latest_content_excerpt"] = _compact_text(latest.get("content", ""), 240)
        return payload

    def list_artifacts(self, conversation_id: str, version_limit: int = DEFAULT_ARTIFACT_VERSION_LIMIT) -> list[dict[str, Any]]:
        connection = self._get_conn()
        rows = connection.execute(
            """
            SELECT *
            FROM artifacts
            WHERE conversation_id = ?
            ORDER BY updated_at DESC, created_at DESC
            """,
            (conversation_id,),
        ).fetchall()
        return [self.get_artifact(str(row["id"]), version_limit=version_limit) or self._artifact_row_to_dict(row) for row in rows]

    def save_agent_run(self, payload: dict[str, Any]) -> dict[str, Any]:
        run_id = str(payload.get("id") or uuid4().hex)
        timestamp = self._now()
        connection = self._get_conn()
        connection.execute(
            """
            INSERT INTO agent_runs (
                id, conversation_id, workspace_id, route, mode, question, status,
                prompt_preview, response_preview, artifact_id, attachment_ids_json, source_count,
                validations_json, stats_json, error_text, created_at, completed_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                conversation_id = excluded.conversation_id,
                workspace_id = excluded.workspace_id,
                route = excluded.route,
                mode = excluded.mode,
                question = excluded.question,
                status = excluded.status,
                prompt_preview = excluded.prompt_preview,
                response_preview = excluded.response_preview,
                artifact_id = excluded.artifact_id,
                attachment_ids_json = excluded.attachment_ids_json,
                source_count = excluded.source_count,
                validations_json = excluded.validations_json,
                stats_json = excluded.stats_json,
                error_text = excluded.error_text,
                completed_at = excluded.completed_at
            """,
            (
                run_id,
                str(payload.get("conversation_id") or ""),
                str(payload.get("workspace_id") or DEFAULT_WORKSPACE_ID),
                str(payload.get("route") or "chat"),
                str(payload.get("mode") or "direct"),
                str(payload.get("question") or ""),
                str(payload.get("status") or "completed"),
                str(payload.get("prompt_preview") or ""),
                str(payload.get("response_preview") or ""),
                str(payload.get("artifact_id") or "") or None,
                json.dumps(payload.get("attachment_ids") or [], ensure_ascii=False),
                int(payload.get("source_count") or 0),
                json.dumps(payload.get("validations") or [], ensure_ascii=False),
                json.dumps(payload.get("stats") or {}, ensure_ascii=False),
                str(payload.get("error_text") or ""),
                str(payload.get("created_at") or timestamp),
                str(payload.get("completed_at") or timestamp),
            ),
        )
        connection.commit()
        return self.get_run(run_id) or {}

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        connection = self._get_conn()
        row = connection.execute(
            "SELECT * FROM agent_runs WHERE id = ?",
            (run_id,),
        ).fetchone()
        if row is None:
            return None
        return self._run_row_to_dict(row)

    def list_runs(self, conversation_id: str, limit: int = DEFAULT_RUN_LIMIT) -> list[dict[str, Any]]:
        connection = self._get_conn()
        rows = connection.execute(
            """
            SELECT *
            FROM agent_runs
            WHERE conversation_id = ?
            ORDER BY created_at DESC
            LIMIT ?
            """,
            (conversation_id, max(int(limit), 1)),
        ).fetchall()
        return [self._run_row_to_dict(row) for row in rows]

    def search_conversations(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        """SQL 级别的会话搜索，替代 Python 层 O(N) 过滤。"""
        like_pattern = f"%{query}%"
        connection = self._get_conn()
        rows = connection.execute(
            """
            SELECT DISTINCT
                c.*,
                COALESCE(m_count.message_count, 0) AS message_count,
                CASE
                    WHEN c.title LIKE ? THEN 'title'
                    WHEN c.last_message_preview LIKE ? THEN 'content'
                    WHEN m_hit.id IS NOT NULL THEN 'content'
                    ELSE 'title'
                END AS match_type,
                CASE
                    WHEN m_hit.text IS NOT NULL THEN SUBSTR(m_hit.text, 1, 120)
                    ELSE ''
                END AS matched_preview
            FROM conversations AS c
            LEFT JOIN (
                SELECT conversation_id, COUNT(*) AS message_count
                FROM messages
                GROUP BY conversation_id
            ) AS m_count
                ON m_count.conversation_id = c.id
            LEFT JOIN messages AS m_hit
                ON m_hit.conversation_id = c.id
                AND m_hit.text LIKE ?
                AND c.title NOT LIKE ?
                AND c.last_message_preview NOT LIKE ?
            WHERE c.title LIKE ?
               OR c.last_message_preview LIKE ?
               OR m_hit.id IS NOT NULL
            ORDER BY COALESCE(c.last_message_at, c.updated_at, c.created_at) DESC
            LIMIT ?
            """,
            (like_pattern, like_pattern, like_pattern, like_pattern, like_pattern, like_pattern, like_pattern, max(int(limit), 1)),
        ).fetchall()

        results: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for row in rows:
            cid = row["id"]
            if cid in seen_ids:
                continue
            seen_ids.add(cid)
            title = row["title"] or row["last_message_preview"] or ""
            match_type = row["match_type"]
            preview = row["matched_preview"] or row["last_message_preview"] or title
            results.append({
                "id": cid,
                "title": title,
                "match_type": match_type,
                "preview": str(preview)[:120],
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
            })
        return results

    def delete_conversation(self, conversation_id: str) -> bool:
        connection = self._get_conn()
        cursor = connection.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))
        connection.commit()
        return cursor.rowcount > 0

    def _message_insert_tuple(self, conversation_id: str, message: dict[str, Any]) -> tuple[Any, ...]:
        return (
            message.get("id") or uuid4().hex,
            conversation_id,
            str(message.get("role") or "assistant"),
            str(message.get("title") or ""),
            str(message.get("text") or ""),
            str(message.get("mode") or ""),
            json.dumps(message.get("attachments") or [], ensure_ascii=False),
            json.dumps(message.get("tool_calls") or [], ensure_ascii=False),
            json.dumps(message.get("sources") or [], ensure_ascii=False),
            json.dumps(message.get("stats") or {}, ensure_ascii=False),
            1 if message.get("error") else 0,
            str(message.get("created_at") or self._now()),
        )

    def _conversation_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "title": row["title"],
            "mode": row["mode"],
            "summary": row["summary"],
            "summary_message_count": int(row["summary_message_count"] or 0),
            "memory": row["memory"],
            "message_count": int(row["message_count"] or 0),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "last_message_at": row["last_message_at"],
            "last_message_preview": row["last_message_preview"],
        }

    def _message_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        attachments = self._safe_json_loads(row["attachments_json"], [])
        normalized_attachments = [
            self._augment_attachment_payload(item)
            for item in attachments
            if isinstance(item, dict)
        ]
        return {
            "id": row["id"],
            "role": row["role"],
            "title": row["title"],
            "text": row["text"],
            "mode": row["mode"] or None,
            "attachments": normalized_attachments,
            "tool_calls": self._safe_json_loads(row["tool_calls_json"], []),
            "sources": self._safe_json_loads(row["sources_json"], []),
            "stats": self._safe_json_loads(row["stats_json"], {}),
            "error": bool(row["error"]),
            "created_at": row["created_at"],
        }

    def _memory_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "memory_key": row["memory_key"],
            "memory_type": row["memory_type"],
            "value": row["value"],
            "content": row["content"],
            "priority": int(row["priority"] or 0),
            "source": row["source"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def _workspace_memory_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "memory_key": row["memory_key"],
            "memory_type": row["memory_type"],
            "content": row["content"],
            "priority": int(row["priority"] or 0),
            "source": row["source"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def _state_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "workspace_id": row["workspace_id"] or DEFAULT_WORKSPACE_ID,
            "active_artifact_id": row["active_artifact_id"],
            "current_goal": row["current_goal"] or "",
            "active_route": row["active_route"] or "",
            "last_user_request": row["last_user_request"] or "",
            "notes": self._safe_json_loads(row["notes_json"], {}),
            "updated_at": row["updated_at"],
        }

    def _attachment_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "attachment_id": row["id"],
            "workspace_id": row["workspace_id"] or DEFAULT_WORKSPACE_ID,
            "conversation_id": row["conversation_id"],
            "kind": row["kind"],
            "name": row["name"],
            "media_type": row["media_type"],
            "storage_path": row["storage_path"],
            "source_hash": row["source_hash"],
            "extracted_text": row["extracted_text"] or "",
            "preview_text": row["preview_text"] or "",
            "char_count": int(row["char_count"] or 0),
            "metadata": self._safe_json_loads(row["metadata_json"], {}),
            "content_url": self.attachment_content_url(row["id"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def _attachment_chunk_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "attachment_id": row["attachment_id"],
            "chunk_index": int(row["chunk_index"] or 0),
            "text": row["text"] or "",
            "metadata": self._safe_json_loads(row["metadata_json"], {}),
            "name": row["name"] or "",
            "kind": row["kind"] or "document",
            "media_type": row["media_type"] or "application/octet-stream",
            "conversation_id": row["conversation_id"],
            "workspace_id": row["workspace_id"] if "workspace_id" in row.keys() else DEFAULT_WORKSPACE_ID,
            "updated_at": row["updated_at"] or "",
            "created_at": row["created_at"],
        }

    def _artifact_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "workspace_id": row["workspace_id"] or DEFAULT_WORKSPACE_ID,
            "conversation_id": row["conversation_id"],
            "kind": row["kind"],
            "title": row["title"],
            "status": row["status"] or "active",
            "current_version_number": int(row["current_version_number"] or 0),
            "metadata": self._safe_json_loads(row["metadata_json"], {}),
            "latest_validation": self._safe_json_loads(row["latest_validation_json"], []),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def _artifact_version_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        metadata = self._safe_json_loads(row["metadata_json"], {})
        return {
            "id": row["id"],
            "version_number": int(row["version_number"] or 0),
            "content": row["content"] or "",
            "metadata": metadata,
            "validations": metadata.get("validations") if isinstance(metadata, dict) else [],
            "created_at": row["created_at"],
        }

    def _run_row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "conversation_id": row["conversation_id"],
            "workspace_id": row["workspace_id"] or DEFAULT_WORKSPACE_ID,
            "route": row["route"] or "chat",
            "mode": row["mode"] or "direct",
            "question": row["question"] or "",
            "status": row["status"] or "completed",
            "prompt_preview": row["prompt_preview"] or "",
            "response_preview": row["response_preview"] or "",
            "artifact_id": row["artifact_id"],
            "attachment_ids": self._safe_json_loads(row["attachment_ids_json"], []),
            "source_count": int(row["source_count"] or 0),
            "validations": self._safe_json_loads(row["validations_json"], []),
            "stats": self._safe_json_loads(row["stats_json"], {}),
            "error_text": row["error_text"] or "",
            "created_at": row["created_at"],
            "completed_at": row["completed_at"],
        }

    def _legacy_memory_to_records(self, memory_text: str) -> list[dict[str, Any]]:
        records: list[dict[str, Any]] = []
        lines = [line.strip(" -\t") for line in str(memory_text or "").splitlines() if line.strip()]
        for index, line in enumerate(lines, start=1):
            records.append(
                {
                    "id": f"legacy-{index}",
                    "memory_key": f"legacy_{index}",
                    "memory_type": "legacy",
                    "value": line,
                    "content": line,
                    "priority": max(10 - index, 1),
                    "source": "legacy",
                    "created_at": "",
                    "updated_at": "",
                }
            )
        return records

    def _attachment_title_hint(self, attachments: Any) -> str:
        if not isinstance(attachments, list) or not attachments:
            return ""
        names = [str(item.get("name") or "").strip() for item in attachments if isinstance(item, dict)]
        names = [name for name in names if name]
        if not names:
            return ""
        if len(names) == 1:
            return f"围绕 {names[0]} 的对话"
        return f"围绕 {names[0]} 等附件的对话"

    def _augment_attachment_payload(self, item: dict[str, Any]) -> dict[str, Any]:
        normalized = dict(item)
        attachment_id = str(normalized.get("attachment_id") or normalized.get("id") or "").strip()
        if attachment_id and not normalized.get("content_url"):
            normalized["content_url"] = self.attachment_content_url(attachment_id)
        if attachment_id and "id" not in normalized:
            normalized["id"] = attachment_id
        if attachment_id and "attachment_id" not in normalized:
            normalized["attachment_id"] = attachment_id
        return normalized

    def _empty_state(self) -> dict[str, Any]:
        return {
            "workspace_id": DEFAULT_WORKSPACE_ID,
            "active_artifact_id": None,
            "current_goal": "",
            "active_route": "",
            "last_user_request": "",
            "notes": {},
            "updated_at": "",
        }

    def _ensure_column(self, table_name: str, column_name: str, column_definition: str) -> None:
        connection = self._get_conn()
        rows = connection.execute(f"PRAGMA table_info({table_name})").fetchall()
        existing_columns = {str(row["name"]) for row in rows}
        if column_name in existing_columns:
            return
        connection.execute(
            f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_definition}"
        )

    def _safe_json_loads(self, raw_value: str, default: Any) -> Any:
        try:
            return json.loads(raw_value or "")
        except Exception:
            return default

    def _get_conn(self) -> sqlite3.Connection:
        """Lazy-init persistent connection (PRAGMAs set once, not per-call)."""
        if self._conn is None:
            self._conn = sqlite3.connect(
                self.db_path,
                timeout=20,
                isolation_level=None,
                check_same_thread=False,
            )
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA foreign_keys=ON")
            self._conn.execute("PRAGMA busy_timeout=20000")
        return self._conn

    def _now(self) -> str:
        from datetime import datetime, timezone

        return datetime.now(timezone.utc).isoformat()

    @staticmethod
    def attachment_content_url(attachment_id: str) -> str:
        return f"/v1/attachments/{attachment_id}/content"
