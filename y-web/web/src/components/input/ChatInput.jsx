/**
 * ChatInput — 输入框（高级版，含附件上传）
 */
import { useRef, useState, useCallback, useEffect } from "react";
import { Send, Paperclip, Square, X, FileText, ArrowUp } from "lucide-react";
import { sendChat, cancelChat } from "../../lib/sse";
import { apiUrl } from "../../lib/api";
import useChatStore from "../../stores/chatStore";
import useSettingsStore from "../../stores/settingsStore";

const MAX_ATTACHMENTS = 8;
const MAX_IMAGES = 4;
const MAX_FILE_SIZE = 8 * 1024 * 1024;
const DOC_EXTS = new Set(".txt,.md,.pdf,.docx,.json,.csv,.tsv,.xlsx,.xlsm,.log,.py,.js,.ts,.tsx,.jsx,.html,.css".split(",").map(s => s.replace(".", "").toLowerCase()));
const IMG_EXTS = new Set(["png","jpg","jpeg","gif","webp","bmp","svg","avif"]);

const ext = (name) => { const i = name.lastIndexOf("."); return i >= 0 ? name.slice(i + 1).toLowerCase() : ""; };
const isImg = (f) => f.type?.startsWith("image/") || IMG_EXTS.has(ext(f.name));
const isDoc = (f) => DOC_EXTS.has(ext(f.name));
const readDataUrl = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(); r.readAsDataURL(f); });

export default function ChatInput() {
  const [input, setInput] = useState("");
  const [uploadErr, setUploadErr] = useState("");
  const [focused, setFocused] = useState(false);
  const taRef = useRef(null);
  const fileRef = useRef(null);

  const isStreaming = useChatStore((s) => s.isStreaming);
  const attachments = useChatStore((s) => s.attachments);
  const conversationId = useChatStore((s) => s.conversationId);
  const { addUserMessage, startStreaming, addAttachments, removeAttachment, clearAttachments } = useChatStore();
  const activeModel = useSettingsStore((s) => s.activeModel);

  const send = useCallback(() => {
    const txt = input.trim();
    if ((!txt && attachments.length === 0) || isStreaming) return;
    addUserMessage(txt, [...attachments]);
    startStreaming();
    sendChat({ content: txt, conversationId, model: activeModel || undefined, temperature: 0.7, attachments: [...attachments] });
    setInput("");
    clearAttachments();
    setUploadErr("");
    if (taRef.current) taRef.current.style.height = "auto";
  }, [input, isStreaming, conversationId, activeModel, attachments, addUserMessage, startStreaming, clearAttachments]);

  const onKey = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } };

  const onInput = (e) => {
    setInput(e.target.value);
    const ta = e.target;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 180) + "px";
  };

  // 监听来自 WelcomeScreen 的快捷输入事件
  useEffect(() => {
    const handleSetInput = (e) => {
      if (e.detail && typeof e.detail === "string") {
        setInput(e.detail);
        if (taRef.current) {
          taRef.current.focus();
          setTimeout(() => {
            taRef.current.style.height = "auto";
            taRef.current.style.height = Math.min(taRef.current.scrollHeight, 180) + "px";
          }, 0);
        }
      }
    };
    window.addEventListener("set-chat-input", handleSetInput);
    return () => window.removeEventListener("set-chat-input", handleSetInput);
  }, []);

  const onFiles = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setUploadErr("");
    try {
      const avail = MAX_ATTACHMENTS - attachments.length;
      if (avail <= 0) throw new Error(`最多 ${MAX_ATTACHMENTS} 个附件`);
      const next = files.slice(0, avail);
      const invalid = next.find((f) => !isImg(f) && !isDoc(f));
      if (invalid) throw new Error(`不支持: ${invalid.name}`);
      const imgs = next.filter(isImg);
      const curImgCount = attachments.filter((a) => a.kind === "image").length;
      if (curImgCount + imgs.length > MAX_IMAGES) throw new Error(`最多 ${MAX_IMAGES} 张图片`);
      const oversize = imgs.find((f) => f.size > MAX_FILE_SIZE);
      if (oversize) throw new Error(`${oversize.name} 超过 8MB`);

      const imgItems = await Promise.all(imgs.map(async (f) => ({
        id: crypto.randomUUID(), kind: "image",
        name: f.name, media_type: f.type || "image/png",
        data_url: await readDataUrl(f),
      })));

      const docs = next.filter((f) => !isImg(f));
      let docItems = [];
      if (docs.length) {
        const fd = new FormData();
        docs.forEach((f) => fd.append("files", f));
        const resp = await fetch(apiUrl("/chat/attachments/prepare"), { method: "POST", body: fd });
        if (!resp.ok) throw new Error(`上传失败: ${resp.status}`);
        const data = await resp.json();
        docItems = (data.prepared || []).map((item) => ({ id: crypto.randomUUID(), ...item }));
        if (data.rejected?.length) {
          setUploadErr(`部分文件上传失败: ${data.rejected.map((r) => r.name).join(", ")}`);
        }
      }
      addAttachments([...imgItems, ...docItems]);
    } catch (err) {
      setUploadErr(err.message || String(err));
    } finally {
      e.target.value = "";
    }
  };

  const canSend = (input.trim() || attachments.length > 0) && !isStreaming;

  return (
    <div style={{
      padding: "0 20px max(24px, env(safe-area-inset-bottom))",
      width: "100%",
      position: "relative",
      zIndex: 10,
    }} className="chat-input-wrap">
      <div style={{ maxWidth: 740, margin: "0 auto" }}>

        {/* 附件预览 */}
        {attachments.length > 0 && (
          <div style={{
            display: "flex", gap: "8px", flexWrap: "wrap", paddingBottom: "12px",
            animation: "fade-in 0.2s ease",
            background: "var(--bg-2)",
            borderRadius: "16px",
            padding: "12px 16px",
            marginBottom: "12px",
            boxShadow: "0 2px 12px rgba(15, 23, 42, 0.04)",
            border: "1px solid var(--border)",
          }}>
            {attachments.map((a) => (
              <div key={a.id} style={{
                display: "flex", alignItems: "center", gap: "8px",
                padding: "6px 12px 6px 8px",
                background: "var(--bg-2)", border: "1px solid var(--border)",
                borderRadius: "12px",
                boxShadow: "var(--shadow-sm)",
                transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
              }}>
                {a.kind === "image" && a.data_url
                  ? <img src={a.data_url} alt={a.name} style={{ width: 26, height: 26, objectFit: "cover", borderRadius: "6px" }} />
                  : <FileText size={14} style={{ color: "var(--text-3)" }} />
                }
                <span style={{ fontSize: "12px", fontWeight: 500, color: "var(--text-2)", maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {a.name}
                </span>
                <button onClick={() => removeAttachment(a.id)} style={{
                  border: "none", background: "transparent", color: "var(--text-3)",
                  cursor: "pointer", display: "flex", padding: "2px", marginLeft: "2px",
                  borderRadius: "4px",
                  transition: "all 0.2s",
                }}
                  onMouseEnter={(e) => { e.currentTarget.style.color = "var(--red)"; e.currentTarget.style.background = "var(--red-bg)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-3)"; e.currentTarget.style.background = "transparent"; }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* 错误提示 */}
        {uploadErr && (
          <div style={{
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "8px 14px", marginBottom: "10px",
            background: "var(--red-bg)", border: "1px solid rgba(239,68,68,0.15)",
            borderRadius: "var(--radius)", fontSize: "12px", color: "var(--red)",
            animation: "fade-in 0.2s ease",
          }}>
            <span>{uploadErr}</span>
            <button onClick={() => setUploadErr("")} style={{ border: "none", background: "transparent", color: "var(--red)", cursor: "pointer", padding: 0 }}><X size={12} /></button>
          </div>
        )}

        {/* 输入区 */}
        <div style={{
          display: "flex", alignItems: "flex-end", gap: "10px",
          padding: "14px 16px",
          borderRadius: "24px",
          border: `1px solid ${focused ? "rgba(99, 102, 241, 0.4)" : "rgba(255,255,255,0.8)"}`,
          background: "var(--bg-2)",
          boxShadow: focused
            ? "0 8px 32px rgba(99, 102, 241, 0.12), 0 0 0 3px rgba(99, 102, 241, 0.1)"
            : "0 8px 24px rgba(15, 23, 42, 0.06), 0 1px 3px rgba(15, 23, 42, 0.04)",
          transition: "all 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
        }} className="chat-input-box">
          {/* 附件按钮 */}
          <button
            onClick={() => fileRef.current?.click()}
            disabled={isStreaming || attachments.length >= MAX_ATTACHMENTS}
            title="上传附件"
            style={{
              width: 38, height: 38, borderRadius: "14px",
              border: "1px solid transparent", background: "transparent",
              display: "flex", alignItems: "center", justifyContent: "center",
              color: "var(--text-3)", flexShrink: 0,
              transition: "all 0.2s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-3)"; e.currentTarget.style.color = "var(--text-2)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-3)"; }}
          >
            <Paperclip size={18} />
          </button>

          {/* 文本输入 */}
          <textarea
            ref={taRef}
            value={input}
            onChange={onInput}
            onKeyDown={onKey}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder="输入消息，Shift+Enter 换行…"
            rows={1}
            style={{
              flex: 1, border: "none", outline: "none",
              background: "transparent", resize: "none",
              fontSize: "15px", lineHeight: 1.6,
              color: "var(--text)", maxHeight: "200px",
              minHeight: "24px",
              padding: "6px 0",
              fontFamily: "inherit",
              overflowY: "auto",
            }}
          />

          {/* 发送 / 停止 */}
          {isStreaming ? (
            <button
              onClick={cancelChat}
              title="停止 (Esc)"
              style={{
                width: 38, height: 38, borderRadius: "14px", flexShrink: 0,
                border: "none", background: "var(--red-bg)",
                color: "var(--red)", display: "flex", alignItems: "center", justifyContent: "center",
                transition: "all 0.2s",
              }}
              onMouseEnter={(e) => e.currentTarget.style.background = "rgba(239,68,68,0.15)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "var(--red-bg)"}
            >
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              onClick={send}
              disabled={!canSend}
              title="发送 (Enter)"
              style={{
                width: 38, height: 38, borderRadius: "14px", flexShrink: 0,
                border: "none",
                background: canSend
                  ? "linear-gradient(135deg, var(--accent), var(--accent-3))"
                  : "var(--bg-4)",
                color: canSend ? "#fff" : "var(--text-3)",
                display: "flex", alignItems: "center", justifyContent: "center",
                transition: "all 0.3s cubic-bezier(0.16, 1, 0.3, 1)",
                boxShadow: canSend ? "0 4px 14px rgba(99, 102, 241, 0.3)" : "none",
                transform: canSend ? "scale(1)" : "scale(0.95)",
              }}
            >
              <ArrowUp size={18} strokeWidth={2.5} />
            </button>
          )}
        </div>

      </div>

      <input ref={fileRef} type="file" accept="image/*,.txt,.md,.pdf,.docx,.json,.csv,.xlsx,.py,.js,.ts,.tsx,.jsx,.html,.css" multiple hidden onChange={onFiles} />
    </div>
  );
}
