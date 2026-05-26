/**
 * App.jsx — 主布局（高级 Agent 版 + 文档面板）
 */
import { useEffect, useRef, useCallback, useState } from "react";
import "katex/dist/katex.min.css";
import { init as initSSE, sendChat, cancelChat, warmupBrowserLocation, isReady } from "./lib/sse";
import { apiUrl, fetchConversations, createConversation, fetchConversation } from "./lib/api";
import useChatStore from "./stores/chatStore";
import useSettingsStore from "./stores/settingsStore";

import Sidebar from "./components/layout/Sidebar";
import WelcomeScreen from "./components/layout/WelcomeScreen";
import DocumentPanel from "./components/layout/DocumentPanel";
import MessageBubble from "./components/chat/MessageBubble";
import StreamingMessage from "./components/chat/StreamingMessage";
import ChatInput from "./components/input/ChatInput";

import { Menu, RefreshCw, AlertTriangle } from "lucide-react";

const ERR_CFG = {
  rate_limit:       { label: "请求频率超限", hint: "稍等片刻后重试", color: "var(--amber)", canRetry: true },
  network:          { label: "网络错误",     hint: "请检查网络连接", color: "var(--red)", canRetry: true },
  timeout:          { label: "请求超时",     hint: "可以重试",       color: "var(--amber)", canRetry: true },
  auth:             { label: "认证失败",     hint: "请检查 API Key", color: "var(--red)", canRetry: false },
  context_overflow: { label: "上下文过长",   hint: "建议开始新对话", color: "var(--amber)", canRetry: false },
  busy:             { label: "处理中",       hint: "上一请求未完成", color: "var(--text-3)", canRetry: false },
  unknown:          { label: "发生错误",     hint: "请稍后重试",     color: "var(--red)", canRetry: true },
};

function ErrorBanner({ error, errorType, onRetry, onDismiss }) {
  if (!error) return null;
  const cfg = ERR_CFG[errorType] || ERR_CFG.unknown;
  return (
    <div style={{
      margin: "10px 0", padding: "12px 16px",
      borderRadius: "var(--radius-lg)", border: "1px solid var(--border-2)",
      background: "var(--bg-2)",
      boxShadow: "var(--shadow-sm)",
      display: "flex", alignItems: "flex-start", gap: "12px",
      animation: "fade-in 0.25s ease",
    }}>
      <div style={{
        width: 28, height: 28, borderRadius: "8px",
        background: `${cfg.color}12`,
        display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
      }}>
        <AlertTriangle size={14} style={{ color: cfg.color }} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: "13px", fontWeight: 600, color: cfg.color }}>{cfg.label}</div>
        <div style={{ fontSize: "12px", color: "var(--text-3)", marginTop: "3px" }}>{error}</div>
        {cfg.hint && <div style={{ fontSize: "11px", color: "var(--text-3)", marginTop: "2px", opacity: 0.7 }}>{cfg.hint}</div>}
      </div>
      <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
        {cfg.canRetry && onRetry && (
          <button onClick={onRetry} style={{
            display: "flex", alignItems: "center", gap: "5px",
            padding: "5px 12px", borderRadius: "8px",
            border: "1px solid var(--border-2)",
            background: "var(--bg-3)",
            color: cfg.color, fontSize: "12px", fontWeight: 600, cursor: "pointer",
            transition: "all 0.15s",
          }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-4)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "var(--bg-3)"; }}
          >
            <RefreshCw size={11} />重试
          </button>
        )}
        <button onClick={onDismiss} style={{
          padding: "5px 10px", borderRadius: "8px",
          border: "1px solid var(--border)",
          background: "transparent", color: "var(--text-3)",
          fontSize: "12px", cursor: "pointer",
          transition: "all 0.15s",
        }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-3)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
        >×</button>
      </div>
    </div>
  );
}

export default function App() {
  const [conversations, setConversations] = useState([]);
  const [activeConvId, setActiveConvId] = useState(null);
  const [isMobile, setIsMobile] = useState(() => (
    typeof window !== "undefined" ? window.matchMedia("(max-width: 760px)").matches : false
  ));
  const [sidebarOpen, setSidebarOpen] = useState(() => (
    typeof window !== "undefined" ? !window.matchMedia("(max-width: 760px)").matches : true
  ));
  const endRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const instantScrollRef = useRef(false);

  const {
    messages, isStreaming, error, errorType, lastUserInput,
    handleWsEvent, loadMessages, setConversationId, clearMessages, clearError,
    addUserMessage, startStreaming, clearAttachments, conversationId, attachments,
    documentPanelOpen, openDocumentPanel, streamBuffer, thinkingBuffer, activeToolCalls,
  } = useChatStore();
  const { loadAll, activeModel } = useSettingsStore();

  // 暴露 openDocumentPanel 给 ToolResultDisplay 使用
  useEffect(() => {
    window.__chatStoreApi = { openDocumentPanel };
    return () => { delete window.__chatStoreApi; };
  }, [openDocumentPanel]);

  useEffect(() => {
    initSSE(handleWsEvent);
    warmupBrowserLocation().catch(() => {});
    loadAll();
    loadConvList();
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const applyViewport = () => {
      const visualHeight = window.visualViewport?.height || window.innerHeight;
      document.documentElement.style.setProperty("--app-height", `${Math.round(visualHeight)}px`);
    };
    const onMediaChange = (event) => {
      setIsMobile(event.matches);
      setSidebarOpen(!event.matches);
      applyViewport();
    };

    setIsMobile(media.matches);
    setSidebarOpen(!media.matches);
    applyViewport();

    media.addEventListener?.("change", onMediaChange);
    window.addEventListener("resize", applyViewport);
    window.addEventListener("orientationchange", applyViewport);
    window.visualViewport?.addEventListener("resize", applyViewport);
    window.visualViewport?.addEventListener("scroll", applyViewport);

    return () => {
      media.removeEventListener?.("change", onMediaChange);
      window.removeEventListener("resize", applyViewport);
      window.removeEventListener("orientationchange", applyViewport);
      window.visualViewport?.removeEventListener("resize", applyViewport);
      window.visualViewport?.removeEventListener("scroll", applyViewport);
    };
  }, []);

  useEffect(() => {
    if (!conversationId || conversationId === activeConvId) return;
    setActiveConvId(conversationId);
    loadConvList();
  }, [conversationId, activeConvId]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const behavior = instantScrollRef.current || isStreaming ? "auto" : "smooth";

    const frameId = window.requestAnimationFrame(() => {
      container.scrollTo({
        top: container.scrollHeight,
        behavior,
      });
      endRef.current?.scrollIntoView({ behavior, block: "end" });
      instantScrollRef.current = false;
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [messages.length, isStreaming, streamBuffer, thinkingBuffer, activeToolCalls.length, error]);

  useEffect(() => {
    const fn = (e) => {
      if (e.ctrlKey && e.key === "n") { e.preventDefault(); handleNewChat(); }
      if (e.ctrlKey && e.key === "\\") { e.preventDefault(); setSidebarOpen((v) => !v); }
      if (e.key === "Escape" && isStreaming) cancelChat();
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [isStreaming]);

  const loadConvList = async () => {
    try { setConversations(await fetchConversations(30)); }
    catch (e) { console.error(e); }
  };

  const handleNewChat = useCallback(async () => {
    clearMessages(); setActiveConvId(null); setConversationId(null);
    try {
      const c = await createConversation("direct");
      setActiveConvId(c.id); setConversationId(c.id);
      await loadConvList();
    } catch (e) { console.error(e); }
  }, [clearMessages, setConversationId]);

  const handleSelect = async (id) => {
    if (id === activeConvId) return;
    try {
      instantScrollRef.current = true;
      const data = await fetchConversation(id);
      setActiveConvId(id); setConversationId(id);
      loadMessages((data.messages || []).map((m) => ({
        id: m.id, role: m.role, content: m.text || "",
        timestamp: new Date(m.created_at).getTime(),
        stats: m.stats,
        sources: m.sources,
        attachments: m.attachments || [],
        toolCalls: m.tool_calls || [],
      })));
      if (isMobile) setSidebarOpen(false);
    } catch (e) { console.error(e); }
  };

  const handleDelete = async (id) => {
    try {
      await fetch(apiUrl(`/conversations/${id}`), { method: "DELETE" });
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (id === activeConvId) { clearMessages(); setActiveConvId(null); setConversationId(null); }
    } catch (e) { console.error(e); }
  };

  const handleQuickSend = useCallback((text) => {
    if (!text.trim() || isStreaming) return;
    addUserMessage(text, []);
    startStreaming();
    sendChat({ content: text, conversationId, model: activeModel || undefined, temperature: 0.7, attachments: [] });
  }, [isStreaming, conversationId, activeModel, addUserMessage, startStreaming]);

  const handleRetry = useCallback(() => {
    if (!lastUserInput || isStreaming) return;
    clearError();
    const msgs = useChatStore.getState().messages;
    if (msgs.length > 0 && msgs[msgs.length - 1].role === "user") {
      useChatStore.setState({ messages: msgs.slice(0, -1) });
    }
    addUserMessage(lastUserInput.content, lastUserInput.attachments || []);
    startStreaming();
    sendChat({ content: lastUserInput.content, conversationId, model: activeModel || undefined, temperature: 0.7, attachments: lastUserInput.attachments || [] });
  }, [lastUserInput, isStreaming, conversationId, activeModel, clearError, addUserMessage, startStreaming]);

  return (
    <div className="app-shell" style={{
      display: "flex", height: "var(--app-height, 100dvh)",
      minHeight: "var(--app-height, 100dvh)",
      background: "var(--bg)", 
      backgroundImage: "radial-gradient(at 0% 0%, rgba(99, 102, 241, 0.05) 0px, transparent 40%), radial-gradient(at 100% 100%, rgba(16, 185, 129, 0.03) 0px, transparent 40%)",
      backgroundAttachment: "fixed",
      overflow: "hidden" 
    }}>
      {/* 侧边栏 */}
      {isMobile && sidebarOpen && (
        <button
          className="mobile-sidebar-backdrop"
          aria-label="关闭侧边栏"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <div className={isMobile ? "sidebar-mobile-shell" : ""} style={{
        width: isMobile ? 300 : (sidebarOpen ? 280 : 0),
        flexShrink: 0,
        overflow: "hidden",
        transition: isMobile
          ? "transform 0.24s cubic-bezier(0.16,1,0.3,1)"
          : "width 0.25s cubic-bezier(0.4,0,0.2,1)",
        transform: isMobile && !sidebarOpen ? "translateX(-104%)" : "translateX(0)",
      }}>
        <div style={{ width: 280, height: "100%" }}>
          <Sidebar 
            open={sidebarOpen}
            onToggle={() => setSidebarOpen((v) => !v)}
            conversations={conversations} activeConvId={activeConvId}
            onNewChat={handleNewChat}
            onSelectConversation={handleSelect} onDeleteConversation={handleDelete}
          />
        </div>
      </div>

      {/* 主区域 */}
      <main style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden", position: "relative" }}>
        {/* 悬浮的顶部工具栏 (透明，不破坏全屏感) */}
        <div style={{
          position: "absolute", top: isMobile ? "max(10px, env(safe-area-inset-top))" : 16, left: isMobile ? 12 : 16, right: isMobile ? 12 : 24,
          display: "flex", alignItems: "center", justifyContent: "space-between",
          zIndex: 20, pointerEvents: "none", // 让容器本身不阻挡点击
        }}>
          {/* 左侧：当侧边栏收起时，显示展开按钮 */}
          <div>
            {!sidebarOpen && (
              <button
                onClick={() => setSidebarOpen(true)}
                title={isMobile ? "打开侧边栏" : "展开侧边栏 (Ctrl+\\)"}
                aria-label={isMobile ? "打开侧边栏" : "展开侧边栏"}
                style={{
                  pointerEvents: "auto",
                  width: isMobile ? 42 : 40, height: isMobile ? 42 : 40, borderRadius: "12px",
                  border: "1px solid rgba(226, 232, 240, 0.8)",
                  background: "rgba(255, 255, 255, 0.9)",
                  color: "var(--text-2)", display: "flex", alignItems: "center",
                  justifyContent: "center", cursor: "pointer",
                  boxShadow: "0 2px 10px rgba(15, 23, 42, 0.05)",
                  backdropFilter: "blur(10px)",
                  transition: "all 0.2s cubic-bezier(0.16, 1, 0.3, 1)",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "#ffffff"; e.currentTarget.style.color = "var(--accent)"; e.currentTarget.style.transform = "translateY(-1px)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(255, 255, 255, 0.9)"; e.currentTarget.style.color = "var(--text-2)"; e.currentTarget.style.transform = "translateY(0)"; }}
              >
                {isMobile ? <Menu size={20} /> : <Menu size={20} />}
              </button>
            )}
          </div>

        </div>

        {/* 消息流 / 初始内容 */}
        <div
          ref={scrollContainerRef}
          className="chat-scroll"
          style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", position: "relative" }}
        >
          
          {messages.length === 0 && !isStreaming ? (
            /* 空状态下：内容区占据全部空间并居中，输入框紧贴下方 */
            <div style={{ 
              flex: 1, display: "flex", flexDirection: "column", 
              alignItems: "center", justifyContent: "center", 
              padding: isMobile ? "72px 14px max(14px, env(safe-area-inset-bottom))" : "0 0 10vh",
              width: "100%", maxWidth: "800px", margin: "0 auto",
              animation: "fade-in 0.5s cubic-bezier(0.16, 1, 0.3, 1)",
            }}>
              <WelcomeScreen onSendMessage={handleQuickSend} />
              <div style={{ width: "100%", marginTop: "32px" }}>
                <ChatInput />
              </div>
            </div>
          ) : (
            /* 对话状态下：显示聊天记录 */
            <div className="chat-stage" style={{ flex: 1 }}>
              {messages.map((msg) => <MessageBubble key={msg.id} message={msg} />)}
              <StreamingMessage />
              <ErrorBanner error={error} errorType={errorType} onRetry={handleRetry} onDismiss={clearError} />
              <div ref={endRef} />
            </div>
          )}

        </div>

        {/* 对话状态下的底部输入框 */}
        {(messages.length > 0 || isStreaming) && (
          <div className="chat-input-dock" style={{
            animation: "slide-up 0.4s cubic-bezier(0.16, 1, 0.3, 1)",
            background: "linear-gradient(to bottom, rgba(248,250,252,0) 0%, rgba(248,250,252,0.8) 30%, var(--bg) 100%)",
            paddingTop: isMobile ? "10px" : "20px",
            flexShrink: 0
          }}>
            <ChatInput />
          </div>
        )}
      </main>

      {/* 文档面板 */}
      {documentPanelOpen && (
        <DocumentPanel isMobile={isMobile} />
      )}
    </div>
  );
}
