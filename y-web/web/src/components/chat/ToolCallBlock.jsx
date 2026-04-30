/**
 * ToolCallBlock — 工具调用状态（高级 Agent 版）
 */
import { useState } from "react";
import { Check, ChevronRight, X, Loader2 } from "lucide-react";
import ToolResultDisplay from "./ToolResultDisplay";

export const SEARCH_TOOL_NAMES = new Set([
  "knowledge_search",
  "smart_search",
  "web_search",
  "web_fetch",
  "image_search",
]);

function summarizeGroupStatus(toolCalls) {
  if (toolCalls.some((item) => item.status === "running" || item.status === "pending_permission")) {
    return "running";
  }
  if (toolCalls.some((item) => item.status === "error")) {
    return "error";
  }
  return "done";
}

function shouldHideCompletedWeatherToolCall(toolCall) {
  return (
    toolCall?.name === "weather_fetch" &&
    toolCall?.status === "done" &&
    toolCall?.result?.success &&
    toolCall?.result?.display?.type === "widget" &&
    toolCall?.result?.display?.widget?.widget_type === "weather"
  );
}

function getTaskTone(phase) {
  if (phase === "done") {
    return { color: "var(--green)" };
  }
  if (phase === "error") {
    return { color: "var(--red)" };
  }
  return { color: "var(--accent-2)" };
}

function renderStatusIcon(phase, color) {
  if (phase === "thinking" || phase === "working" || phase === "finalizing") {
    return <Loader2 size={13} style={{ color, animation: "spin 0.9s linear infinite" }} />;
  }
  if (phase === "done") {
    return <Check size={13} style={{ color }} />;
  }
  return <X size={13} style={{ color }} />;
}

function getVisibleToolCalls(toolCalls = [], hideSearchActivity = false) {
  return (toolCalls || [])
    .filter((toolCall) => !shouldHideCompletedWeatherToolCall(toolCall))
    .filter((toolCall) => !(hideSearchActivity && SEARCH_TOOL_NAMES.has(toolCall?.name)));
}

export function countReferenceItems(result) {
  const display = result?.display;
  if (!display || typeof display !== "object") return 0;

  switch (display.type) {
    case "smart_search_results":
    case "search_results":
      return Array.isArray(display.results) ? display.results.length : 0;
    case "knowledge_results":
      return Array.isArray(display.sources) ? display.sources.length : 0;
    case "web_content":
      return display.url ? 1 : 0;
    default:
      return 0;
  }
}

function getTaskPhase({ toolCalls = [], mode = "final", hasContent = false }) {
  const status = summarizeGroupStatus(toolCalls);
  if (status === "error") return "error";
  if (status === "running") return "working";
  if (toolCalls.length > 0) return "done";
  if (mode === "streaming" && hasContent) return "finalizing";
  return "thinking";
}

function getTaskSummary({ phase, toolCalls = [] }) {
  if (phase === "thinking") return "正在理解你的需求";
  if (phase === "finalizing") return "正在整理最终结果";
  if (phase === "error") return "处理未完成";
  if (phase === "done") {
    const names = new Set(toolCalls.map((toolCall) => toolCall?.name));
    if (names.size === 1 && names.has("write_document")) return "已完成，点击查看文档结果";
    if (names.size === 1 && names.has("create_file")) return "已完成，点击查看文件结果";
    if (names.size === 1 && names.has("show_widget")) return "已完成，点击查看图表结果";
    if ([...names].every((name) => SEARCH_TOOL_NAMES.has(name))) return "已完成，点击查看参考内容";
    return "已完成，点击查看详情";
  }

  const names = new Set(toolCalls.map((toolCall) => toolCall?.name));
  if (names.size === 1 && names.has("write_document")) return "正在生成文档";
  if (names.size === 1 && names.has("create_file")) return "正在生成文件";
  if (names.size === 1 && names.has("show_widget")) return "正在生成图表";
  if ([...names].every((name) => SEARCH_TOOL_NAMES.has(name))) return "正在查询相关资料";
  return "正在处理中";
}

function getDetailTitle(toolCall, index) {
  return toolCall?.displayName || toolCall?.name || `步骤 ${index + 1}`;
}

function getDetailText(toolCall) {
  const result = toolCall?.result;
  if (!result) return "";
  if (!result.success) return result.error || result.output || "执行失败";
  if (result.display) return "";
  return result.output || "";
}

function DetailText({ text, success }) {
  if (!text) return null;
  return (
    <div
      style={{
        fontSize: "11px",
        lineHeight: 1.6,
        color: "var(--text-2)",
        background: success ? "var(--bg-3)" : "var(--red-bg)",
        border: "1px solid var(--border)",
        borderRadius: "10px",
        padding: "10px 12px",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
      }}
    >
      {text}
    </div>
  );
}

function TaskStatusBlock({ toolCalls = [], mode = "final", hasContent = false }) {
  const [open, setOpen] = useState(false);
  const phase = getTaskPhase({ toolCalls, mode, hasContent });
  const { color } = getTaskTone(phase);
  const compactSummary = getTaskSummary({ phase, toolCalls });
  const detailItems = toolCalls;
  const canExpand = detailItems.length > 0;

  return (
    <div style={{ marginBottom: open ? "8px" : "4px" }}>
      <div
        onClick={() => {
          if (!canExpand) return;
          setOpen((value) => !value);
        }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          padding: "2px 0",
          cursor: canExpand ? "pointer" : "default",
        }}
      >
        {renderStatusIcon(phase, color)}

        <div
          style={{
            minWidth: 0,
            fontSize: "12px",
            lineHeight: 1.5,
            color: "var(--text-3)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: open ? "normal" : "nowrap",
            display: "flex",
            alignItems: "center",
            gap: "4px",
          }}
        >
          <span>{compactSummary}</span>

          {canExpand && (
            <ChevronRight
              size={13}
              style={{
                color: "var(--text-3)",
                flexShrink: 0,
                transition: "transform 0.2s ease",
                transform: open ? "rotate(90deg)" : "none",
              }}
            />
          )}
        </div>
      </div>

      {open && canExpand && (
        <div
          style={{
            marginTop: "8px",
            padding: "10px 12px",
            borderRadius: "12px",
            border: "1px solid var(--border)",
            background: "var(--bg-2)",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          {detailItems.map((toolCall, index) => (
            <div
              key={toolCall.id || index}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                paddingTop: index === 0 ? 0 : "10px",
                borderTop: index === 0 ? "none" : "1px solid var(--border)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
                <strong style={{ fontSize: "12px", color: "var(--text-2)" }}>
                  {getDetailTitle(toolCall, index)}
                </strong>
                <span style={{ fontSize: "10px", color: "var(--text-3)" }}>
                  {toolCall?.status === "error" ? "失败" : toolCall?.status === "done" ? "完成" : "处理中"}
                </span>
              </div>

              {toolCall?.result?.display && <ToolResultDisplay display={toolCall.result.display} />}
              <DetailText text={getDetailText(toolCall)} success={toolCall?.result?.success !== false} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ToolCallList({ toolCalls = [], hideSearchActivity = false }) {
  const visibleToolCalls = getVisibleToolCalls(toolCalls, hideSearchActivity);

  if (!visibleToolCalls.length) return null;

  return <TaskStatusBlock toolCalls={visibleToolCalls} />;
}

export function StreamingTaskStatus({ toolCalls = [], hasContent = false }) {
  const visibleToolCalls = getVisibleToolCalls(toolCalls, false);
  return <TaskStatusBlock toolCalls={visibleToolCalls} mode="streaming" hasContent={hasContent} />;
}

export default TaskStatusBlock;
