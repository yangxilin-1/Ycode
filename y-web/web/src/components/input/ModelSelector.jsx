/**
 * ModelSelector — 本地模型切换
 */
import { useState, useEffect, useMemo, useRef } from "react";
import { ChevronDown, Check } from "lucide-react";
import useSettingsStore from "../../stores/settingsStore";

export default function ModelSelector() {
  const {
    models,
    activeModel,
    selectModel,
  } = useSettingsStore();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    const fn = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", fn);
    return () => document.removeEventListener("mousedown", fn);
  }, []);

  const localModels = useMemo(() => models.filter((m) => m.provider === "llama_cpp"), [models]);
  const activeLocalModel = localModels.find((m) => m.id === activeModel) || localModels[0];
  const displayLabel = activeLocalModel?.name || activeModel || "本地模型";

  const handleSelectLocal = async (modelId) => {
    await selectModel(modelId);
    setOpen(false);
  };

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen(!open)}
        style={{
          display: "flex", alignItems: "center", gap: "8px",
          padding: "4px 2px",
          borderRadius: "0",
          border: "none",
          borderBottom: `1px solid ${open ? "var(--border-2)" : "transparent"}`,
          background: "transparent",
          color: "var(--text)", fontSize: "12px", fontWeight: 500,
          minWidth: 180,
          transition: "border-color 0.15s ease",
          cursor: "pointer",
        }}
        onMouseEnter={(e) => e.currentTarget.style.borderBottomColor = "var(--border-2)"}
        onMouseLeave={(e) => { if (!open) e.currentTarget.style.borderBottomColor = "transparent"; }}
      >
        <span style={{ fontSize: "12px", color: "var(--text-3)", flexShrink: 0 }}>
          本地
        </span>
        <span style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {displayLabel}
        </span>
        <ChevronDown size={13} style={{
          color: "var(--text-3)", transition: "transform 0.2s ease",
          transform: open ? "rotate(180deg)" : "none", flexShrink: 0,
        }} />
      </button>

      {open && (
        <div style={{
          position: "absolute", top: "calc(100% + 8px)", right: 0,
          width: 300,
          background: "var(--bg-2)",
          border: "1px solid var(--border-2)",
          borderRadius: "14px",
          boxShadow: "var(--shadow-lg)",
          zIndex: 200, padding: "10px 12px",
          animation: "fade-in-scale 0.18s ease",
        }}>
          <div style={{ display: "grid", gap: "4px" }}>
            {localModels.map((m) => (
              <button
                key={m.id}
                onClick={() => handleSelectLocal(m.id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  width: "100%",
                  padding: "8px 0",
                  border: "none",
                  borderBottom: "1px solid var(--border)",
                  background: "transparent",
                  color: m.id === activeModel ? "var(--text)" : "var(--text-2)",
                  fontSize: "12px",
                  fontWeight: m.id === activeModel ? 600 : 400,
                  cursor: "pointer",
                }}
              >
                <span style={{ flex: 1, textAlign: "left" }}>{m.name || m.id}</span>
                {m.id === activeModel && <Check size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />}
              </button>
            ))}
            {localModels.length === 0 && (
              <div style={{ fontSize: "11px", color: "var(--text-3)", lineHeight: 1.5, padding: "6px 0" }}>
                未检测到本地模型
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
