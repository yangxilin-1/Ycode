/**
 * Sidebar — 对话列表（高级版）
 */
import { useState } from "react";
import { Plus, MessageSquare, Trash2, Sparkles, PanelLeftClose } from "lucide-react";
import ConversationSearch from "./ConversationSearch";

function ConvItem({ conv, active, onClick, onDelete }) {
  const [hover, setHover] = useState(false);
  return (
    <div
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "10px 12px",
        borderRadius: "var(--radius)",
        background: active
            ? "linear-gradient(135deg, rgba(99, 102, 241, 0.1), rgba(99, 102, 241, 0.02))"
            : hover ? "var(--bg-3)" : "transparent",
          border: `1px solid ${active ? "rgba(99, 102, 241, 0.15)" : "transparent"}`,
          cursor: "pointer",
          transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
        }}
      >
        {/* Active Indicator Line */}
        <div style={{
          position: "absolute", left: -1, top: "20%", bottom: "20%", width: 3,
          borderRadius: "0 4px 4px 0",
          background: "var(--accent)",
          opacity: active ? 1 : 0,
          transform: active ? "scaleY(1)" : "scaleY(0.5)",
          transition: "all 0.3s cubic-bezier(0.16, 1, 0.3, 1)"
        }} />
        <div style={{
          width: 24, height: 24, borderRadius: "7px",
          background: active ? "rgba(99, 102, 241, 0.12)" : hover ? "var(--bg-4)" : "transparent",
          display: "flex", alignItems: "center", justifyContent: "center",
          flexShrink: 0, transition: "all 0.2s",
        }}>
          <MessageSquare size={12} style={{ color: active ? "var(--accent)" : "var(--text-3)" }} />
        </div>
      <span style={{
        flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        fontSize: "13px",
        color: active ? "var(--text)" : "var(--text-2)",
        fontWeight: active ? 500 : 400,
      }}>
        {conv.title || conv.last_message_preview || "新对话"}
      </span>
      {hover && (
        <button
          onClick={(e) => { e.stopPropagation(); onDelete(conv.id); }}
          style={{
            position: "absolute", right: "8px",
            width: "24px", height: "24px", borderRadius: "7px",
            border: "none", background: "var(--red-bg)",
            color: "var(--red)", display: "flex", alignItems: "center",
            justifyContent: "center", flexShrink: 0,
            transition: "all 0.15s",
          }}
        >
          <Trash2 size={11} />
        </button>
      )}
    </div>
  );
}

export default function Sidebar({ conversations, activeConvId, onNewChat, onSelectConversation, onDeleteConversation, open = true, onToggle }) {
  return (
    <div style={{
        height: "100%",
        width: 280, // 侧边栏内部宽度同步调整到 280px
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        borderRight: "1px solid var(--border)",
        background: "var(--bg-2)",
        transition: "margin-left 0.25s cubic-bezier(0.4,0,0.2,1)", 
        marginLeft: open ? 0 : -280, // 收起时的负边距也要同步
        gap: "4px",
      }}>
      {/* Logo 和 折叠按钮区域 */}
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "20px 24px 16px 24px", // 增加左右内边距
        }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div style={{
            width: 32, height: 32, borderRadius: "10px",
            background: "linear-gradient(135deg, var(--accent), var(--accent-3))",
            display: "flex", alignItems: "center", justifyContent: "center",
            boxShadow: "0 2px 8px rgba(99,102,241,0.25)"
          }}>
            <Sparkles size={18} color="#fff" />
          </div>
          <div style={{ fontWeight: 700, fontSize: "16px", color: "var(--text)", letterSpacing: "0.5px" }}>
            YANG <span style={{ fontWeight: 400, fontSize: "12px", color: "var(--text-3)", marginLeft: "4px" }}>STUDIO</span>
          </div>
        </div>

        {/* 侧边栏内部的折叠按钮 (类似 Claude) */}
        {onToggle && (
          <button
            onClick={onToggle}
            title="收起侧边栏"
            style={{
              width: 28, height: 28, borderRadius: "6px",
              border: "none", background: "transparent",
              color: "var(--text-3)", display: "flex", alignItems: "center",
              justifyContent: "center", cursor: "pointer",
              transition: "all 0.2s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-3)"; e.currentTarget.style.color = "var(--text-2)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-3)"; }}
          >
            <PanelLeftClose size={18} strokeWidth={1.5} />
          </button>
        )}
      </div>

      <div style={{ padding: "0 20px", display: "flex", flexDirection: "column", gap: "8px" }}>
        {/* 新对话 */}
        <button
          onClick={onNewChat}
          title="Ctrl+N"
          style={{
            display: "flex", alignItems: "center", gap: "8px", justifyContent: "center",
            width: "100%", padding: "12px",
            borderRadius: "var(--radius-lg)",
            border: "1px solid rgba(99, 102, 241, 0.2)",
            background: "linear-gradient(135deg, rgba(99, 102, 241, 0.06), rgba(99, 102, 241, 0.01))",
            color: "var(--accent)", fontSize: "14px", fontWeight: 600,
            transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
            boxShadow: "0 2px 6px rgba(99, 102, 241, 0.06)",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "var(--accent)";
            e.currentTarget.style.color = "#fff";
            e.currentTarget.style.boxShadow = "0 6px 16px rgba(99, 102, 241, 0.25)";
            e.currentTarget.style.transform = "translateY(-1px)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "linear-gradient(135deg, rgba(99, 102, 241, 0.06), rgba(99, 102, 241, 0.01))";
            e.currentTarget.style.color = "var(--accent)";
            e.currentTarget.style.boxShadow = "0 2px 6px rgba(99, 102, 241, 0.06)";
            e.currentTarget.style.transform = "none";
          }}
        >
          <Plus size={16} />
          新对话
        </button>

        {/* 搜索 */}
        <div style={{ padding: "4px 0" }}>
          <ConversationSearch onSelect={onSelectConversation} />
        </div>
      </div>

      {/* 分隔线 */}
      <div style={{ height: 1, background: "var(--border)", margin: "0 20px 8px" }} />

      {/* 标签 */}
      <div style={{
        padding: "0 24px 6px",
        fontSize: "10px", fontWeight: 600, color: "var(--text-3)",
        letterSpacing: "0.06em", textTransform: "uppercase",
      }}>
        最近对话
      </div>

      {/* 对话列表 */}
      <div style={{
        flex: 1, overflowY: "auto",
        display: "flex", flexDirection: "column", gap: "4px",
        padding: "8px 16px 20px 16px", // 增加左右 padding
      }}>
        {conversations.length === 0 && (
          <div style={{
            padding: "32px 10px", textAlign: "center", fontSize: "12px", color: "var(--text-3)",
            display: "flex", flexDirection: "column", alignItems: "center", gap: "8px",
          }}>
            <MessageSquare size={20} style={{ opacity: 0.3 }} />
            暂无对话
          </div>
        )}
        {conversations.map((conv) => (
          <ConvItem
            key={conv.id}
            conv={conv}
            active={conv.id === activeConvId}
            onClick={() => onSelectConversation(conv.id)}
            onDelete={onDeleteConversation}
          />
        ))}
      </div>
    </div>
  );
}
