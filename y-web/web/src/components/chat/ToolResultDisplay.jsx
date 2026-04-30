import { useState } from "react";
import { CloudSun, Clock3, Droplets, Leaf, MapPin, Wind } from "lucide-react";

const RESULT_PANEL_STYLE = {
  display: "grid",
  gap: "10px",
  padding: "12px",
  borderRadius: "12px",
  border: "1px solid var(--border)",
  background: "var(--bg-2)",
};

const RESULT_LIST_STYLE = {
  display: "grid",
  gap: 0,
  borderRadius: "12px",
  border: "1px solid var(--border)",
  background: "var(--bg-2)",
  overflow: "hidden",
};

const RESULT_ITEM_STYLE = {
  borderRadius: "10px",
  border: "1px solid var(--border)",
  background: "var(--bg-2)",
};

function getHostLabel(rawUrl = "") {
  if (!rawUrl) return "";
  try {
    const value = new URL(rawUrl);
    return value.hostname.replace(/^www\./, "");
  } catch {
    return String(rawUrl).replace(/^https?:\/\//, "").split("/")[0];
  }
}

function LinkButton({ href, children, downloadName = "" }) {
  return (
    <a
      href={href}
      download={downloadName || undefined}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "8px 12px",
        borderRadius: "10px",
        textDecoration: "none",
        background: "var(--bg-3)",
        border: "1px solid var(--border)",
        color: "var(--text-2)",
        fontSize: "12px",
        fontWeight: 600,
      }}
    >
      {children}
    </a>
  );
}

function DocumentArtifact({ document: doc }) {
  if (!doc) return null;

  const { openDocumentPanel } = (window.__chatStoreApi || {});

  const handleOpen = () => {
    if (openDocumentPanel) {
      openDocumentPanel(doc);
    }
  };

  const DOC_TYPE_LABELS = {
    report: "报告", proposal: "方案", summary: "总结",
    letter: "信函", article: "文章", specification: "规范",
    minutes: "纪要", other: "文档",
  };

  return (
    <div
      onClick={handleOpen}
      style={{
        display: "grid",
        gap: "4px",
        padding: "10px 12px",
        borderRadius: "12px",
        border: "1px solid var(--border)",
        background: "var(--bg-2)",
        overflow: "hidden",
        cursor: "pointer",
        transition: "border-color 0.2s ease, background 0.2s ease",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = "rgba(99, 102, 241, 0.25)";
        e.currentTarget.style.background = "var(--bg-3)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = "var(--border)";
        e.currentTarget.style.background = "var(--bg-2)";
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div style={{
            width: 24, height: 24, borderRadius: "7px",
            display: "flex", alignItems: "center", justifyContent: "center",
            flexShrink: 0, color: "var(--text-3)",
          }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6366f1" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14,2 14,8 20,8"/>
            <line x1="16" y1="13" x2="8" y2="13"/>
            <line x1="16" y1="17" x2="8" y2="17"/>
            <polyline points="10,9 9,9 8,9"/>
          </svg>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            fontSize: "11.5px", fontWeight: 600, color: "var(--text-2)",
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          }}>
            {doc.title}
          </div>
          <div style={{ fontSize: "10.5px", color: "var(--text-3)", marginTop: "2px", lineHeight: 1.5 }}>
            {DOC_TYPE_LABELS[doc.document_type] || "文档"}
            {doc.char_count ? ` · ${doc.char_count} 字` : ""}
            {doc.file_name ? ` · ${doc.file_name}` : ""}
          </div>
        </div>
        <div style={{
          fontSize: "10px", color: "var(--text-3)", whiteSpace: "nowrap", flexShrink: 0,
        }}>
          完成
        </div>
      </div>

      {doc.preview_text && (
        <div style={{
          fontSize: "10.5px",
          color: "var(--text-3)",
          lineHeight: 1.5,
          display: "-webkit-box",
          WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
        }}>
          {doc.preview_text}
        </div>
      )}
    </div>
  );
}

function SearchResults({ results = [] }) {
  if (!results.length) return null;
  return (
    <div
      style={RESULT_LIST_STYLE}
    >
      {results.map((item, index) => (
        <a
          key={`${item.url || item.source_url || index}-${index}`}
          href={item.url || item.source_url || "#"}
          target="_blank"
          rel="noreferrer"
          style={{
            display: "grid",
            gap: "4px",
            padding: "9px 10px",
            borderTop: index === 0 ? "none" : "1px solid var(--border)",
            color: "inherit",
            textDecoration: "none",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: "10px" }}>
            <strong
              style={{
                minWidth: 0,
                flex: 1,
                fontSize: "11.5px",
                lineHeight: 1.45,
                color: "var(--text-2)",
              }}
            >
              {item.title || `结果 ${index + 1}`}
            </strong>
            {(item.url || item.source_url) && (
              <span style={{ fontSize: "10px", color: "var(--text-3)", whiteSpace: "nowrap", flexShrink: 0 }}>
                {getHostLabel(item.url || item.source_url)}
              </span>
            )}
          </div>
          {item.snippet && (
            <span
              style={{
                fontSize: "10.5px",
                color: "var(--text-3)",
                lineHeight: 1.5,
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {item.snippet}
            </span>
          )}
        </a>
      ))}
    </div>
  );
}

function KnowledgeResults({ sources = [] }) {
  if (!sources.length) return null;
  return (
    <div
      style={RESULT_LIST_STYLE}
    >
      {sources.map((item, index) => (
        <div
          key={`${item.source_name}-${item.index}`}
          style={{
            display: "grid",
            gap: "4px",
            padding: "9px 10px",
            borderTop: index === 0 ? "none" : "1px solid var(--border)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <strong style={{ minWidth: 0, flex: 1, fontSize: "11.5px", color: "var(--text-2)" }}>
              {item.source_name}
            </strong>
            <span style={{ fontSize: "10px", color: "var(--text-3)", whiteSpace: "nowrap" }}>
              相关度 {item.score}
            </span>
          </div>
          <span
            style={{
              fontSize: "10.5px",
              color: "var(--text-3)",
              lineHeight: 1.5,
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {item.text_preview}
          </span>
        </div>
      ))}
    </div>
  );
}

function ImageResults({ results = [] }) {
  if (!results.length) return null;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
        gap: "8px",
      }}
    >
      {results.map((item, index) => (
        <a
          key={`${item.image_url}-${index}`}
          href={item.source_url || item.image_url}
          target="_blank"
          rel="noreferrer"
          style={{
            display: "grid",
            gap: "6px",
            padding: "8px",
            borderRadius: "12px",
            background: "var(--bg-2)",
            border: "1px solid var(--border)",
            textDecoration: "none",
            color: "inherit",
          }}
        >
          <div
            style={{
              borderRadius: "8px",
              overflow: "hidden",
              aspectRatio: "1 / 1",
              background: "#f1f5f9",
            }}
          >
            <img
              src={item.thumbnail_url || item.image_url}
              alt={item.title || `image-${index + 1}`}
              style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
            />
          </div>
          <span style={{ fontSize: "11px", color: "#334155", lineHeight: 1.5 }}>
            {item.title || `图片 ${index + 1}`}
          </span>
        </a>
      ))}
    </div>
  );
}

function ImageLightbox({ images, currentIndex, onClose, onNavigate }) {
  if (currentIndex === null || !images[currentIndex]) return null;
  const img = images[currentIndex];
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < images.length - 1;

  const navBtnStyle = (side) => ({
    position: "absolute",
    top: "50%",
    transform: "translateY(-50%)",
    [side === "left" ? "left" : "right"]: "16px",
    width: "40px",
    height: "40px",
    borderRadius: "50%",
    border: "none",
    background: "rgba(255,255,255,0.15)",
    color: "#fff",
    fontSize: "22px",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backdropFilter: "blur(4px)",
  });

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "rgba(0,0,0,0.88)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        backdropFilter: "blur(8px)",
        cursor: "zoom-out",
      }}
    >
      <img
        src={img.image_url || img.thumbnail_url}
        alt={img.title || ""}
        referrerPolicy="no-referrer"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: "88vw",
          maxHeight: "82vh",
          objectFit: "contain",
          borderRadius: "8px",
          boxShadow: "0 20px 60px rgba(0,0,0,0.5)",
          cursor: "default",
        }}
      />
      {hasPrev && (
        <button onClick={(e) => { e.stopPropagation(); onNavigate(currentIndex - 1); }} style={navBtnStyle("left")}>
          &#8249;
        </button>
      )}
      {hasNext && (
        <button onClick={(e) => { e.stopPropagation(); onNavigate(currentIndex + 1); }} style={navBtnStyle("right")}>
          &#8250;
        </button>
      )}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "absolute",
          bottom: "20px",
          left: "50%",
          transform: "translateX(-50%)",
          fontSize: "13px",
          color: "rgba(255,255,255,0.85)",
          background: "rgba(0,0,0,0.5)",
          padding: "6px 16px",
          borderRadius: "8px",
          maxWidth: "80vw",
          textAlign: "center",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          cursor: "default",
        }}
      >
        {currentIndex + 1} / {images.length}
        {img.title ? ` · ${img.title}` : ""}
      </div>
    </div>
  );
}

function GalleryImageCell({ image, index, onClick }) {
  const [loaded, setLoaded] = useState(false);

  return (
    <>
      {!loaded && (
        <div style={{
          position: "absolute", inset: 0,
          background: "linear-gradient(110deg, #f0f0f5 30%, #e8e8ee 50%, #f0f0f5 70%)",
          backgroundSize: "200% 100%",
          animation: "shimmer 1.5s ease-in-out infinite",
        }} />
      )}
      <img
        src={image.thumbnail_url || image.image_url}
        alt={image.title || `Image ${index + 1}`}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={(e) => { e.currentTarget.style.display = "none"; setLoaded(true); }}
        onClick={() => onClick(index)}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          display: "block",
          transition: "transform 0.2s ease, opacity 0.3s ease",
          opacity: loaded ? 1 : 0,
          cursor: "pointer",
        }}
        onMouseEnter={(e) => { e.currentTarget.style.transform = "scale(1.03)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.transform = "scale(1)"; }}
      />
      {image.source_url && loaded && (
        <span style={{
          position: "absolute", bottom: "6px", left: "6px",
          fontSize: "10px", color: "#fff",
          background: "rgba(0,0,0,0.55)", padding: "2px 8px",
          borderRadius: "4px", backdropFilter: "blur(4px)",
        }}>
          {getHostLabel(image.source_url)}
        </span>
      )}
    </>
  );
}

function ImageGalleryPreview({ images = [], onImageClick }) {
  if (!images.length) return null;
  const previews = images.slice(0, 3);
  const totalCount = images.length;

  const isSingle = previews.length === 1;
  const isDouble = previews.length === 2;

  const gridStyle = isSingle
    ? { display: "grid", gridTemplateColumns: "1fr", borderRadius: "14px", overflow: "hidden", position: "relative" }
    : isDouble
      ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "3px", borderRadius: "14px", overflow: "hidden", position: "relative" }
      : { display: "grid", gridTemplateColumns: "1.2fr 1fr", gridTemplateRows: "1fr 1fr", gap: "3px", borderRadius: "14px", overflow: "hidden", position: "relative" };

  const cellStyle = (extra = {}) => ({
    overflow: "hidden",
    background: "#f1f5f9",
    position: "relative",
    ...extra,
  });

  return (
    <div style={gridStyle}>
      {previews[0] && (
        <div style={cellStyle({
          gridRow: !isSingle && !isDouble ? "1 / 3" : undefined,
          minHeight: !isSingle && !isDouble ? "200px" : "180px",
        })}>
          <GalleryImageCell image={previews[0]} index={0} onClick={onImageClick} />
        </div>
      )}

      {previews[1] && (
        <div style={cellStyle()}>
          <GalleryImageCell image={previews[1]} index={1} onClick={onImageClick} />
        </div>
      )}

      {previews[2] && (
        <div style={cellStyle()}>
          <GalleryImageCell image={previews[2]} index={2} onClick={onImageClick} />
        </div>
      )}

      {totalCount > 3 && (
        <div
          onClick={() => onImageClick(0)}
          style={{
            position: "absolute",
            bottom: "8px",
            right: "8px",
            background: "rgba(0,0,0,0.6)",
            color: "#fff",
            padding: "4px 10px",
            borderRadius: "8px",
            fontSize: "12px",
            fontWeight: 600,
            display: "flex",
            alignItems: "center",
            gap: "5px",
            backdropFilter: "blur(4px)",
            cursor: "pointer",
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21,15 16,10 5,21" />
          </svg>
          {totalCount}
        </div>
      )}
    </div>
  );
}

export function SearchImageGallery({ toolCalls = [] }) {
  const [lightboxIdx, setLightboxIdx] = useState(null);

  const images = [];
  for (const tc of (toolCalls || [])) {
    if (tc?.name !== "smart_search") continue;
    const display = tc?.result?.display;
    if (
      display?.type === "smart_search_results" &&
      Array.isArray(display.images) &&
      display.images.length > 0
    ) {
      images.push(...display.images);
      break;
    }
  }

  if (!images.length) return null;

  return (
    <div style={{ marginBottom: "12px" }}>
      <ImageGalleryPreview
        images={images}
        onImageClick={(idx) => setLightboxIdx(idx)}
      />
      {lightboxIdx !== null && (
        <ImageLightbox
          images={images}
          currentIndex={lightboxIdx}
          onClose={() => setLightboxIdx(null)}
          onNavigate={setLightboxIdx}
        />
      )}
    </div>
  );
}

function SmartSearchResults({ query = "", results = [] }) {
  if (!results.length) return null;

  return (
    <div style={{ display: "grid", gap: "10px" }}>
      <SearchResults results={results} />
    </div>
  );
}

function FileArtifact({ artifact }) {
  if (!artifact) return null;
  return (
    <div
      style={RESULT_PANEL_STYLE}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
        <div style={{ display: "grid", gap: "4px" }}>
          <strong style={{ fontSize: "13px", color: "var(--text-2)" }}>{artifact.title}</strong>
          <span style={{ fontSize: "11px", color: "var(--text-3)" }}>
            {artifact.file_name} · {String(artifact.file_type || "").toUpperCase()}
          </span>
        </div>
        {artifact.content_url && <LinkButton href={artifact.content_url} downloadName={artifact.file_name}>下载文件</LinkButton>}
      </div>
      {artifact.preview_text && (
        <pre
          style={{
            margin: 0,
            fontSize: "11px",
            lineHeight: 1.6,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            color: "var(--text-2)",
            background: "var(--bg-3)",
            border: "1px solid var(--border)",
            borderRadius: "10px",
            padding: "10px 12px",
          }}
        >
          {artifact.preview_text}
        </pre>
      )}
    </div>
  );
}

function MetricWidget({ widget }) {
  return (
    <div style={{ ...RESULT_ITEM_STYLE, display: "grid", gap: "6px", padding: "14px" }}>
      <span style={{ fontSize: "12px", color: "var(--text-3)" }}>{widget.title}</span>
      <strong style={{ fontSize: "30px", color: "var(--text-2)", lineHeight: 1 }}>
        {widget.value || "-"}
        <span style={{ fontSize: "14px", marginLeft: "4px", color: "var(--text-3)" }}>{widget.unit || ""}</span>
      </strong>
      {widget.description && <span style={{ fontSize: "11px", color: "var(--text-3)" }}>{widget.description}</span>}
    </div>
  );
}

function TableWidget({ widget }) {
  const rows = Array.isArray(widget.items) ? widget.items : [];
  const columns = widget.columns?.length ? widget.columns : Object.keys(rows[0] || {});
  if (!rows.length || !columns.length) return null;

  return (
    <div style={{ overflowX: "auto", borderRadius: "12px", border: "1px solid var(--border)", background: "var(--bg-2)" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }}>
        <thead style={{ background: "var(--bg-3)" }}>
          <tr>
            {columns.map((column) => (
              <th key={column} style={{ textAlign: "left", padding: "10px 12px", borderBottom: "1px solid var(--border)", color: "var(--text-2)" }}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((column) => (
                <td key={column} style={{ padding: "10px 12px", borderBottom: "1px solid var(--border)", color: "var(--text-2)" }}>
                  {String(row[column] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BarChartWidget({ widget }) {
  const items = Array.isArray(widget.items) ? widget.items : [];
  const maxValue = Math.max(...items.map((item) => Number(item.value || 0)), 1);
  if (!items.length) return null;

  return (
    <div style={{ display: "grid", gap: "8px" }}>
      {items.map((item, index) => {
        const value = Number(item.value || 0);
        const width = `${Math.max((value / maxValue) * 100, 6)}%`;
        return (
          <div key={`${item.label || index}-${index}`} style={{ ...RESULT_ITEM_STYLE, display: "grid", gap: "8px", padding: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-3)" }}>
              <span>{item.label || `项目 ${index + 1}`}</span>
              <strong style={{ color: "var(--text-2)" }}>{value}</strong>
            </div>
            <div style={{ height: "10px", borderRadius: "999px", background: "var(--bg-3)", overflow: "hidden" }}>
              <div
                style={{
                  width,
                  height: "100%",
                  borderRadius: "999px",
                  background: "var(--accent)",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TimelineWidget({ widget }) {
  const items = Array.isArray(widget.items) ? widget.items : [];
  if (!items.length) return null;
  return (
    <div style={{ display: "grid", gap: "8px" }}>
      {items.map((item, index) => (
        <div
          key={`${item.time || item.label || index}-${index}`}
          style={{
            ...RESULT_ITEM_STYLE,
            display: "grid",
            gridTemplateColumns: "84px minmax(0, 1fr)",
            gap: "10px",
            padding: "10px 12px",
          }}
        >
          <strong style={{ fontSize: "11px", color: "var(--text-2)" }}>{item.time || item.label || `节点 ${index + 1}`}</strong>
          <div style={{ display: "grid", gap: "3px" }}>
            <span style={{ fontSize: "11px", color: "var(--text-2)" }}>{item.title || item.note || item.value || ""}</span>
            {item.note && <span style={{ fontSize: "11px", color: "var(--text-3)" }}>{item.note}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function ListWidget({ widget }) {
  const items = Array.isArray(widget.items) ? widget.items : [];
  if (!items.length) return null;
  return (
    <div style={{ display: "grid", gap: "8px" }}>
      {items.map((item, index) => (
        <div
          key={`${item.label || item.title || index}-${index}`}
          style={{
            ...RESULT_ITEM_STYLE,
            display: "grid",
            gap: "3px",
            padding: "10px 12px",
          }}
        >
          <strong style={{ fontSize: "12px", color: "var(--text-2)" }}>{item.title || item.label || `项目 ${index + 1}`}</strong>
          {(item.note || item.value) && (
            <span style={{ fontSize: "11px", color: "var(--text-3)" }}>{item.note || item.value}</span>
          )}
        </div>
      ))}
    </div>
  );
}

function getAirQualityTone(category = "") {
  if (["优", "良"].includes(category)) {
    return {
      color: "var(--text-2)",
      border: "var(--border)",
      background: "var(--bg-3)",
    };
  }
  if (["轻度污染", "中度污染"].includes(category)) {
    return {
      color: "var(--text-2)",
      border: "var(--border)",
      background: "var(--bg-3)",
    };
  }
  if (["重度污染", "严重污染"].includes(category)) {
    return {
      color: "var(--text-2)",
      border: "var(--border)",
      background: "var(--bg-3)",
    };
  }
  return {
    color: "var(--text-2)",
    border: "var(--border)",
    background: "var(--bg-3)",
  };
}

function WeatherMetricPill({ icon, label, value }) {
  if (!value) return null;
  const Icon = icon;
  return (
    <div
      style={{
        display: "grid",
        gap: "4px",
        padding: "10px 12px",
        borderRadius: "14px",
        background: "var(--bg-3)",
        border: "1px solid var(--border)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "var(--text-3)" }}>
        <Icon size={13} />
        <span>{label}</span>
      </div>
      <strong style={{ fontSize: "13px", color: "var(--text-2)" }}>{value}</strong>
    </div>
  );
}

function WeatherForecastCard({ item }) {
  if (!item) return null;
  return (
    <div
      style={{
        ...RESULT_ITEM_STYLE,
        display: "grid",
        gap: "6px",
        padding: "12px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
        <strong style={{ fontSize: "12px", color: "var(--text-2)" }}>{item.label || "-"}</strong>
        <span style={{ fontSize: "11px", color: "var(--text-3)", fontWeight: 600 }}>{item.temperature || "-"}</span>
      </div>
      <div style={{ fontSize: "12px", color: "var(--text-2)", fontWeight: 600 }}>{item.weather || "-"}</div>
      {item.wind && <div style={{ fontSize: "11px", color: "var(--text-3)" }}>{item.wind}</div>}
      {item.note && <div style={{ fontSize: "11px", color: "var(--text-3)", lineHeight: 1.55 }}>{item.note}</div>}
    </div>
  );
}

function WeatherWidget({ widget }) {
  if (!widget) return null;

  const current = widget.current || {};
  const forecast = Array.isArray(widget.forecast) ? widget.forecast : [];
  const airQuality = widget.air_quality || null;
  const airTone = getAirQualityTone(airQuality?.category || "");

  return (
    <div style={{ ...RESULT_PANEL_STYLE, gap: "14px", padding: "16px", borderRadius: "14px" }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "16px", flexWrap: "wrap" }}>
        <div style={{ display: "grid", gap: "8px", minWidth: 0 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "var(--text-3)", fontWeight: 600 }}>
            <MapPin size={13} />
            <span>{widget.location_name || widget.title || "当前位置"}</span>
          </div>
          <strong style={{ fontSize: "20px", color: "var(--text-2)", lineHeight: 1.2 }}>{widget.title || "天气概览"}</strong>
          <span style={{ fontSize: "12px", color: "var(--text-3)", lineHeight: 1.6 }}>
            {widget.advice || widget.description || ""}
          </span>
        </div>

        <div style={{ display: "grid", justifyItems: "end", gap: "4px", minWidth: "110px" }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", color: "var(--text-3)" }}>
            <CloudSun size={18} />
            <span style={{ fontSize: "14px", fontWeight: 700 }}>{current.weather || "-"}</span>
          </div>
          <strong style={{ fontSize: "40px", color: "var(--text-2)", lineHeight: 1 }}>{current.temperature_text || "-"}</strong>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: "10px" }}>
        <WeatherMetricPill icon={Droplets} label="湿度" value={current.humidity ? `${current.humidity}%` : ""} />
        <WeatherMetricPill icon={Wind} label="风力" value={current.wind || ""} />
        <WeatherMetricPill icon={Clock3} label="更新" value={widget.updated_at || ""} />
        {airQuality && (
          <div
            style={{
              display: "grid",
              gap: "4px",
              padding: "10px 12px",
              borderRadius: "14px",
              border: `1px solid ${airTone.border}`,
              background: airTone.background,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: airTone.color }}>
              <Leaf size={13} />
              <span>空气质量</span>
            </div>
            <strong style={{ fontSize: "13px", color: airTone.color }}>
              {airQuality.category || "-"}
              {airQuality.aqi ? ` · AQI ${airQuality.aqi}` : ""}
            </strong>
          </div>
        )}
      </div>

      {forecast.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px" }}>
          {forecast.map((item, index) => (
            <WeatherForecastCard key={`${item.label || index}-${index}`} item={item} />
          ))}
        </div>
      )}

      <div
        style={{
            ...RESULT_ITEM_STYLE,
          display: "grid",
          gap: "5px",
          padding: "12px 14px",
        }}
      >
        <span style={{ fontSize: "11px", color: "var(--text-3)", fontWeight: 600 }}>天气提示</span>
        <span style={{ fontSize: "13px", color: "var(--text-2)", lineHeight: 1.7 }}>
          {widget.advice || "天气平稳，按日常安排出行即可。"}
        </span>
        <span style={{ fontSize: "10px", color: "var(--text-3)" }}>
          {widget.description || ""}
        </span>
      </div>
    </div>
  );
}

function WidgetDisplay({ widget }) {
  if (!widget) return null;
  if (widget.widget_type === "weather") {
    return <WeatherWidget widget={widget} />;
  }

  let body = null;
  switch (widget.widget_type) {
    case "metric":
      body = <MetricWidget widget={widget} />;
      break;
    case "table":
      body = <TableWidget widget={widget} />;
      break;
    case "bar_chart":
      body = <BarChartWidget widget={widget} />;
      break;
    case "timeline":
      body = <TimelineWidget widget={widget} />;
      break;
    default:
      body = <ListWidget widget={widget} />;
      break;
  }

  if (!body) return null;
  return (
    <div style={RESULT_PANEL_STYLE}>
      <div style={{ display: "grid", gap: "4px" }}>
        <strong style={{ fontSize: "13px", color: "var(--text-2)" }}>{widget.title}</strong>
        {widget.description && <span style={{ fontSize: "11px", color: "var(--text-3)" }}>{widget.description}</span>}
      </div>
      {body}
    </div>
  );
}

export function InlineFinalToolDisplays({ toolCalls = [] }) {
  const displays = (toolCalls || [])
    .map((toolCall, index) => ({
      key: toolCall?.id || `inline-display-${index}`,
      display: toolCall?.result?.display,
      success: toolCall?.result?.success,
    }))
    .filter((item) => item.success && (item.display?.type === "widget" || item.display?.type === "document_artifact"));

  if (!displays.length) return null;

  return (
    <div style={{ marginTop: "12px", display: "grid", gap: "10px" }}>
      {displays.map((item) => (
        <ToolResultDisplay key={item.key} display={item.display} />
      ))}
    </div>
  );
}

export default function ToolResultDisplay({ display }) {
  if (!display || typeof display !== "object") return null;

  switch (display.type) {
    case "smart_search_results":
      return <SmartSearchResults query={display.query} results={display.results} imageQuery={display.image_query} images={display.images} />;
    case "search_results":
      return <SearchResults results={display.results} />;
    case "knowledge_results":
      return <KnowledgeResults sources={display.sources} />;
    case "web_content":
      return display.url ? <LinkButton href={display.url}>打开网页</LinkButton> : null;
    case "image_search_results":
      return <ImageResults results={display.results} />;
    case "file_artifact":
      return <FileArtifact artifact={display.artifact} />;
    case "document_artifact":
      return <DocumentArtifact document={display.document} />;
    case "widget":
      return <WidgetDisplay widget={display.widget} />;
    default:
      return null;
  }
}
