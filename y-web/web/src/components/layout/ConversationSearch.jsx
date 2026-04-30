/**
 * ConversationSearch — 对话搜索（高级版）
 */
import { useState, useCallback, useRef } from "react";
import { Search, X, MessageSquare } from "lucide-react";
import { searchConversations } from "../../lib/api";

function useDebounce(fn, delay) {
  const t = useRef(null);
  return useCallback((...args) => {
    clearTimeout(t.current);
    t.current = setTimeout(() => fn(...args), delay);
  }, [fn, delay]);
}

export default function ConversationSearch({ onSelect }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [focused, setFocused] = useState(false);

  const doSearch = useCallback(async (q) => {
    if (!q.trim()) { setResults(null); return; }
    setLoading(true);
    try {
      const data = await searchConversations(q.trim(), 12);
      setResults(data.results || []);
    } catch { setResults([]); }
    finally { setLoading(false); }
  }, []);

  const debouncedSearch = useDebounce(doSearch, 320);

  const handleChange = (e) => {
    const v = e.target.value;
    setQuery(v);
    debouncedSearch(v);
  };

  const clear = () => { setQuery(""); setResults(null); };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
      <div style={{
        display: "flex", alignItems: "center", gap: "8px",
        padding: "8px 10px",
        borderRadius: "var(--radius)",
        border: `1px solid ${focused ? "rgba(99, 102, 241, 0.25)" : "var(--border)"}`,
        background: focused ? "var(--bg-3)" : "transparent",
        transition: "all 0.2s ease",
      }}>
        <Search size={13} style={{
          color: focused ? "var(--accent)" : "var(--text-3)",
          flexShrink: 0,
          animation: loading ? "spin 0.9s linear infinite" : "none",
          transition: "color 0.2s",
        }} />
        <input
          value={query}
          onChange={handleChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="搜索对话"
          style={{
            flex: 1, border: "none", background: "transparent",
            outline: "none", fontSize: "12px", color: "var(--text)",
            minWidth: 0,
          }}
        />
        {query && (
          <button onClick={clear} style={{
            border: "none", background: "transparent", color: "var(--text-3)",
            cursor: "pointer", display: "flex", padding: 0,
            transition: "color 0.15s",
          }}
            onMouseEnter={(e) => e.currentTarget.style.color = "var(--text-2)"}
            onMouseLeave={(e) => e.currentTarget.style.color = "var(--text-3)"}
          >
            <X size={12} />
          </button>
        )}
      </div>

      {results !== null && (
        <div style={{
          background: "var(--bg-2)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius)",
          overflow: "hidden",
          boxShadow: "var(--shadow-sm)",
          animation: "fade-in 0.15s ease",
        }}>
          {results.length === 0
            ? <div style={{ padding: "12px", fontSize: "12px", color: "var(--text-3)", textAlign: "center" }}>无结果</div>
            : results.map((r) => (
              <button
                key={r.id}
                onClick={() => { onSelect(r.id); clear(); }}
                style={{
                  display: "flex", alignItems: "center", gap: "8px",
                  width: "100%", padding: "10px 12px",
                  border: "none", background: "transparent",
                  cursor: "pointer", textAlign: "left",
                  borderBottom: "1px solid var(--border)",
                  color: "var(--text-2)", fontSize: "12px",
                  transition: "all 0.12s",
                }}
                onMouseEnter={(e) => e.currentTarget.style.background = "var(--bg-3)"}
                onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
              >
                <MessageSquare size={12} style={{ color: "var(--text-3)", flexShrink: 0 }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {r.title || "未命名对话"}
                </span>
              </button>
            ))
          }
        </div>
      )}
    </div>
  );
}
