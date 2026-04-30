/**
 * ThinkingBlock — 思考过程（高级可折叠版）
 */
import { useState } from "react";
import { Brain, ChevronDown } from "lucide-react";

export default function ThinkingBlock({ content }) {
  const [open, setOpen] = useState(false);
  if (!content) return null;

  return (
    <div className="thinking-block">
      <button
        onClick={() => setOpen(!open)}
        style={{
          width: "100%", display: "flex", alignItems: "center", gap: "12px",
          padding: "12px 16px",
          border: "none", background: "transparent",
          color: "var(--accent-2)", cursor: "pointer", fontSize: "13px", fontWeight: 500,
          textAlign: "left",
          transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
        }}
      >
        <div style={{
          width: 28, height: 28, borderRadius: "8px",
          background: "rgba(99, 102, 241, 0.1)",
          display: "flex", alignItems: "center", justifyContent: "center",
          flexShrink: 0,
        }}>
          <Brain size={14} style={{ color: "var(--accent)" }} />
        </div>
        <span style={{ fontWeight: 600 }}>思考过程</span>
        <span style={{
          flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          color: "var(--text-3)", fontSize: "12px", fontWeight: 400,
        }}>
          {!open && content.substring(0, 80)}
        </span>
        <ChevronDown size={14} style={{
          flexShrink: 0, transition: "transform 0.3s cubic-bezier(0.16, 1, 0.3, 1)",
          transform: open ? "rotate(180deg)" : "none",
          color: "var(--text-3)",
        }} />
      </button>
      {open && (
        <div style={{
          padding: "0 16px 16px",
          fontSize: "13px", lineHeight: 1.7,
          color: "var(--text-3)", whiteSpace: "pre-wrap",
          wordBreak: "break-word", maxHeight: 400, overflow: "auto",
          borderTop: "1px solid rgba(99, 102, 241, 0.1)",
          paddingTop: "14px",
        }}>
          {content}
        </div>
      )}
    </div>
  );
}
