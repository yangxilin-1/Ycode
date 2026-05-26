/**
 * DocumentPanel — 文档预览/编辑侧面板（支持流式写入）
 */
import { useState, useRef, useCallback, useEffect } from "react";
import { X, Download, FileText, Edit3, Eye, FileDown, Loader2 } from "lucide-react";
import { apiUrl } from "../../lib/api";
import useChatStore from "../../stores/chatStore";

export default function DocumentPanel({ isMobile = false }) {
  const {
    activeDocument, documentPanelOpen, documentEditing, documentStreaming,
    closeDocumentPanel, toggleDocumentEditing, updateDocumentContent,
  } = useChatStore();
  const [exporting, setExporting] = useState(null); // 'docx' | 'pdf' | null
  const editorRef = useRef(null);
  const scrollRef = useRef(null);

  // 流式写入时自动滚动到底部
  useEffect(() => {
    if (documentStreaming && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [activeDocument?.html_content, documentStreaming]);

  const handleExport = useCallback(async (format) => {
    if (!activeDocument || exporting || documentStreaming) return;
    setExporting(format);
    try {
      const resp = await fetch(apiUrl("/documents/export"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: activeDocument.title,
          html_content: activeDocument.html_content,
          format,
        }),
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        throw new Error(`Export failed: ${resp.status} ${text}`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${activeDocument.title || "document"}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Export error:", err);
      alert(`导出失败: ${err.message}`);
    } finally {
      setExporting(null);
    }
  }, [activeDocument, exporting, documentStreaming]);

  const handleContentChange = useCallback(() => {
    if (editorRef.current) {
      updateDocumentContent(editorRef.current.innerHTML);
    }
  }, [updateDocumentContent]);

  if (!documentPanelOpen || !activeDocument) return null;

  const DOC_TYPE_LABELS = {
    report: "报告", proposal: "方案", summary: "总结",
    letter: "信函", article: "文章", specification: "规范",
    minutes: "纪要", other: "文档",
  };

  return (
    <div style={{
      width: isMobile ? "100%" : 520,
      flexShrink: 0,
      height: isMobile ? "var(--app-height, 100dvh)" : "100%",
      position: isMobile ? "fixed" : "relative",
      inset: isMobile ? 0 : "auto",
      zIndex: isMobile ? 80 : "auto",
      display: "flex", flexDirection: "column",
      background: "var(--bg-2)",
      borderLeft: "1px solid var(--border)",
      animation: "slide-in-right 0.25s ease",
      overflow: "hidden",
    }}>
      {/* 顶栏 */}
      <div style={{
        display: "flex", alignItems: "center", gap: "10px",
        padding: isMobile ? "max(12px, env(safe-area-inset-top)) 12px 12px" : "12px 16px",
        borderBottom: "1px solid var(--border)",
        background: "var(--bg-float)",
        backdropFilter: "blur(16px)",
        flexShrink: 0,
      }}>
        <div style={{
          width: 28, height: 28, borderRadius: "8px",
          background: documentStreaming
            ? "linear-gradient(135deg, rgba(99, 102, 241, 0.2), rgba(99, 102, 241, 0.1))"
            : "linear-gradient(135deg, rgba(99, 102, 241, 0.12), rgba(99, 102, 241, 0.06))",
          display: "flex", alignItems: "center", justifyContent: "center",
          flexShrink: 0,
          animation: documentStreaming ? "glow-breathe 2s ease-in-out infinite" : "none",
        }}>
          {documentStreaming
            ? <Loader2 size={14} style={{ color: "var(--accent)", animation: "spin 0.9s linear infinite" }} />
            : <FileText size={14} style={{ color: "var(--accent)" }} />
          }
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            fontSize: "13px", fontWeight: 600, color: "var(--text)",
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            display: "flex", alignItems: "center", gap: "8px",
          }}>
            {activeDocument.title || "生成中..."}
            {documentStreaming && (
              <span style={{
                fontSize: "10px", fontWeight: 500,
                padding: "1px 6px", borderRadius: "4px",
                background: "var(--accent-glow)", color: "var(--accent)",
                animation: "pulse-dot 1.5s ease-in-out infinite",
              }}>
                写入中
              </span>
            )}
          </div>
          <div style={{ fontSize: "10px", color: "var(--text-3)", marginTop: "1px" }}>
            {DOC_TYPE_LABELS[activeDocument.document_type] || "文档"}
            {activeDocument.char_count ? ` · ${activeDocument.char_count} 字` : ""}
          </div>
        </div>

        {/* 编辑/预览切换 — 流式时禁用 */}
        {!documentStreaming && (
          <button
            onClick={toggleDocumentEditing}
            title={documentEditing ? "预览模式" : "编辑模式"}
            style={{
              width: 30, height: 30, borderRadius: "8px",
              border: "1px solid var(--border)",
              background: documentEditing ? "var(--accent-glow)" : "transparent",
              color: documentEditing ? "var(--accent)" : "var(--text-3)",
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer", transition: "all 0.15s",
            }}
          >
            {documentEditing ? <Eye size={14} /> : <Edit3 size={14} />}
          </button>
        )}

        {/* 导出按钮 — 流式完成后才可用 */}
        <div style={{ display: "flex", gap: "4px", flexShrink: 0 }}>
          <button
            onClick={() => handleExport("docx")}
            disabled={!!exporting || documentStreaming}
            title="下载 Word"
            style={{
              display: "flex", alignItems: "center", gap: "5px",
              padding: "5px 10px", borderRadius: "8px",
              border: "1px solid var(--border)",
              background: "var(--bg-3)", color: "var(--text-2)",
              fontSize: "11px", fontWeight: 600, cursor: "pointer",
              transition: "all 0.15s", whiteSpace: "nowrap",
              opacity: documentStreaming ? 0.4 : 1,
            }}
            onMouseEnter={(e) => { if (!documentStreaming) { e.currentTarget.style.background = "var(--bg-4)"; e.currentTarget.style.borderColor = "var(--accent)"; } }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-3)"; e.currentTarget.style.borderColor = "var(--border)"; }}
          >
            {exporting === "docx"
              ? <Loader2 size={12} style={{ animation: "spin 0.9s linear infinite" }} />
              : <Download size={12} />
            }
            Word
          </button>
          <button
            onClick={() => handleExport("pdf")}
            disabled={!!exporting || documentStreaming}
            title="下载 PDF"
            style={{
              display: "flex", alignItems: "center", gap: "5px",
              padding: "5px 10px", borderRadius: "8px",
              border: "1px solid var(--border)",
              background: "var(--bg-3)", color: "var(--text-2)",
              fontSize: "11px", fontWeight: 600, cursor: "pointer",
              transition: "all 0.15s", whiteSpace: "nowrap",
              opacity: documentStreaming ? 0.4 : 1,
            }}
            onMouseEnter={(e) => { if (!documentStreaming) { e.currentTarget.style.background = "var(--bg-4)"; e.currentTarget.style.borderColor = "var(--red)"; } }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-3)"; e.currentTarget.style.borderColor = "var(--border)"; }}
          >
            {exporting === "pdf"
              ? <Loader2 size={12} style={{ animation: "spin 0.9s linear infinite" }} />
              : <FileDown size={12} />
            }
            PDF
          </button>
        </div>

        {/* 关闭 */}
        <button
          onClick={closeDocumentPanel}
          style={{
            width: 30, height: 30, borderRadius: "8px",
            border: "1px solid var(--border)", background: "transparent",
            color: "var(--text-3)", display: "flex", alignItems: "center",
            justifyContent: "center", cursor: "pointer", transition: "all 0.15s",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-3)"; e.currentTarget.style.color = "var(--text-2)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-3)"; }}
        >
          <X size={14} />
        </button>
      </div>

      {/* 文档内容 */}
      <div ref={scrollRef} style={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        padding: isMobile ? "18px 16px" : "28px 32px",
      }}>
        <div style={{
          maxWidth: 600, margin: "0 auto",
          background: "var(--bg-2)",
          borderRadius: "var(--radius-lg)",
        }}>
          {/* 文档标题 */}
          <h1 style={{
            fontSize: "22px", fontWeight: 700, color: "var(--text)",
            lineHeight: 1.3, marginBottom: "6px",
            paddingBottom: "12px",
            borderBottom: "2px solid var(--accent)",
          }}>
            {activeDocument.title || "生成中..."}
          </h1>

          {/* 元信息 */}
          <div style={{
            display: "flex", gap: "12px", marginBottom: "24px",
            paddingTop: "8px",
          }}>
            <span style={{
              padding: "2px 8px", borderRadius: "6px",
              background: "var(--accent-glow)", color: "var(--accent)",
              fontSize: "10px", fontWeight: 600,
            }}>
              {DOC_TYPE_LABELS[activeDocument.document_type] || "文档"}
            </span>
            {documentStreaming && (
              <span style={{
                fontSize: "11px", color: "var(--accent-2)",
                display: "flex", alignItems: "center", gap: "4px",
              }}>
                <Loader2 size={10} style={{ animation: "spin 0.9s linear infinite" }} />
                正在生成...
              </span>
            )}
            {!documentStreaming && activeDocument.html_content && (
              <span style={{ fontSize: "11px", color: "var(--text-3)" }}>
                约 {activeDocument.html_content.replace(/<[^>]+>/g, "").length} 字
              </span>
            )}
          </div>

          {/* HTML 内容 */}
          {documentStreaming ? (
            // 流式模式：用 dangerouslySetInnerHTML 实时渲染，不可编辑
            <div
              className="doc-content"
              dangerouslySetInnerHTML={{ __html: activeDocument.html_content }}
              style={{ minHeight: 200 }}
            />
          ) : (
            // 完成模式：可切换编辑
            <div
              ref={editorRef}
              className="doc-content"
              contentEditable={documentEditing}
              suppressContentEditableWarning
              onInput={handleContentChange}
              dangerouslySetInnerHTML={{ __html: activeDocument.html_content }}
              style={{
                outline: "none",
                minHeight: 200,
                border: documentEditing ? "1px dashed var(--accent-3)" : "none",
                borderRadius: documentEditing ? "var(--radius)" : 0,
                padding: documentEditing ? "16px" : 0,
                transition: "all 0.2s",
              }}
            />
          )}

          {/* 流式写入时的光标动画 */}
          {documentStreaming && (
            <span className="streaming-cursor" style={{ marginTop: "4px" }} />
          )}
        </div>
      </div>

      {/* 底部下载栏（流式完成后，且有附件 URL 时显示） */}
      {!documentStreaming && activeDocument.content_url && (
        <div style={{
          padding: isMobile ? "10px 16px max(12px, env(safe-area-inset-bottom))" : "10px 16px",
          borderTop: "1px solid var(--border)",
          background: "var(--bg-3)",
          display: "flex", alignItems: "center", justifyContent: "center", gap: "8px",
          flexShrink: 0,
        }}>
          <a
            href={activeDocument.content_url}
            download={activeDocument.file_name}
            style={{
              display: "flex", alignItems: "center", gap: "6px",
              padding: "6px 16px", borderRadius: "8px",
              background: "linear-gradient(135deg, var(--accent), var(--accent-3))",
              color: "#fff", fontSize: "12px", fontWeight: 600,
              textDecoration: "none",
              boxShadow: "0 4px 14px rgba(99, 102, 241, 0.25)",
              transition: "all 0.2s",
            }}
          >
            <Download size={13} />
            下载原始文件 (.docx)
          </a>
        </div>
      )}
    </div>
  );
}
