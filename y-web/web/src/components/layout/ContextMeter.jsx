/**
 * ContextMeter — Token 用量指示（高级版）
 */
import useChatStore from "../../stores/chatStore";
import useSettingsStore from "../../stores/settingsStore";

const CTX = {
  "claude-sonnet-4": 200000, "claude-3-5-sonnet": 200000,
  "claude-3-5-haiku": 200000, "claude-3-opus": 200000,
  "gpt-4o": 128000, "gpt-4-turbo": 128000,
  "deepseek": 64000, "default": 128000,
};

function getCtx(modelId) {
  if (!modelId) return CTX.default;
  for (const [k, v] of Object.entries(CTX)) {
    if (modelId.includes(k)) return v;
  }
  return CTX.default;
}

function fmt(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(n);
}

export default function ContextMeter() {
  const messages = useChatStore((s) => s.messages);
  const activeModel = useSettingsStore((s) => s.activeModel);

  const stats = messages.slice().reverse().find((m) => m.role === "assistant" && m.stats?.total_tokens > 0)?.stats;
  if (!stats) return null;

  const used = stats.prompt_tokens || 0;
  const max = getCtx(activeModel);
  const pct = Math.min((used / max) * 100, 100);
  const color = pct > 80 ? "var(--red)" : pct > 55 ? "var(--amber)" : "var(--accent)";

  return (
    <div
      title={`${used.toLocaleString()} / ${max.toLocaleString()} tokens (${pct.toFixed(0)}%)`}
      style={{
        display: "flex", alignItems: "center", gap: "8px",
        padding: "6px 12px", borderRadius: "9px",
        border: "1px solid var(--border)",
        background: "var(--bg-3)",
        cursor: "default", userSelect: "none",
        transition: "all 0.2s",
      }}
    >
      <div style={{
        width: 44, height: 4, borderRadius: 99,
        background: "var(--bg-4)", overflow: "hidden",
      }}>
        <div style={{
          width: `${pct}%`, height: "100%",
          background: `linear-gradient(90deg, ${color}, ${color}88)`,
          borderRadius: 99,
          transition: "width 0.5s ease, background 0.3s",
        }} />
      </div>
      <span style={{ fontSize: "11px", color: "var(--text-3)", fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>
        {fmt(used)}
      </span>
    </div>
  );
}
