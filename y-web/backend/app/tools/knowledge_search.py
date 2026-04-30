"""知识库检索工具 — 复用现有 RAG 向量检索能力"""
from __future__ import annotations

from typing import Any

from .base import BaseTool, PermissionLevel, ToolContext, ToolResult


class KnowledgeSearchTool(BaseTool):
    def __init__(self, vector_store: Any = None) -> None:
        self._vector_store = vector_store

    @property
    def name(self) -> str:
        return "knowledge_search"

    @property
    def description(self) -> str:
        return (
            "搜索本地知识库（已上传的内部文档、政策、手册、API 文档等）。\n"
            "**应该调用的场景：**\n"
            "- 用户提到「知识库」「内部文档」「公司制度」「产品文档」「操作手册」等\n"
            "- 用户问的问题可能在之前上传的文档里有答案\n"
            "**不需要调用的场景：**\n"
            "- 用户问的是通用知识或实时信息（用 smart_search）\n"
            "- 知识库为空或没有相关文档\n"
            "返回命中的文本片段和来源文档。"
        )

    @property
    def parameters(self) -> dict[str, Any]:
        return {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "The search query to find relevant knowledge base content",
                },
                "top_k": {
                    "type": "integer",
                    "description": "Number of results to return (default: 6)",
                    "default": 6,
                },
                "score_threshold": {
                    "type": "number",
                    "description": "Minimum score threshold for matched chunks (default: 0.16)",
                    "default": 0.16,
                },
            },
            "required": ["query"],
        }

    @property
    def permission_level(self) -> PermissionLevel:
        return PermissionLevel.AUTO

    def get_display_name(self) -> str:
        return "知识库检索"

    def get_icon(self) -> str:
        return "search"

    def set_vector_store(self, store: Any) -> None:
        self._vector_store = store

    async def execute(self, arguments: dict[str, Any], context: ToolContext) -> ToolResult:
        if self._vector_store is None:
            return ToolResult(success=False, error="Knowledge base not initialized")

        query = arguments.get("query", "")
        top_k = arguments.get("top_k", 6)
        score_threshold = float(arguments.get("score_threshold", 0.16))

        if not query.strip():
            return ToolResult(success=False, error="Empty search query")

        try:
            results = self._vector_store.search(
                query,
                top_k=int(top_k),
                score_threshold=score_threshold,
            )
            if not results:
                return ToolResult(
                    success=True,
                    output="No relevant results found in the knowledge base.",
                    data={"chunks": [], "total": 0},
                )

            chunks_text: list[str] = []
            sources: list[dict[str, Any]] = []
            for i, chunk in enumerate(results, 1):
                text = chunk.get("text", "")
                source = chunk.get("source_name", "unknown")
                score = chunk.get("score", 0)
                chunks_text.append(f"[{i}] (source: {source}, relevance: {score:.2f})\n{text}")
                sources.append({
                    "index": i,
                    "source_name": source,
                    "score": round(score, 3),
                    "text_preview": text[:200],
                })

            output = f"Found {len(results)} relevant results:\n\n" + "\n\n---\n\n".join(chunks_text)

            return ToolResult(
                success=True,
                output=output,
                data={"chunks": sources, "total": len(results)},
                display={"type": "knowledge_results", "sources": sources},
            )
        except Exception as exc:
            return ToolResult(success=False, error=f"Knowledge search failed: {exc}")
