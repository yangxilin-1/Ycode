/**
 * Zustand 聊天状态管理
 * 改进: 错误分类 (error_type)、重试支持、lastUserInput 记录、文档流式写入
 */
import { create } from "zustand";

const useChatStore = create((set, get) => ({
  messages: [],
  isStreaming: false,
  streamBuffer: "",
  thinkingBuffer: "",
  activeToolCalls: [],
  attachments: [],
  conversationId: null,
  wsConnected: true,  // SSE 模式始终可用，无需持久连接
  error: null,
  errorType: null,       // 'rate_limit' | 'network' | 'timeout' | 'auth' | 'context_overflow' | 'busy' | 'unknown'
  lastUserInput: null,   // 最后一次用户输入（用于重试）

  // ── 文档面板状态 ──
  activeDocument: null,       // { title, html_content, document_type, file_name, content_url, ... }
  documentPanelOpen: false,
  documentEditing: false,
  documentStreaming: false,    // 文档内容是否正在流式生成中

  openDocumentPanel: (doc) => set({ activeDocument: doc, documentPanelOpen: true, documentEditing: false }),
  closeDocumentPanel: () => set({ documentPanelOpen: false }),
  toggleDocumentEditing: () => set((s) => ({ documentEditing: !s.documentEditing })),
  updateDocumentContent: (html) => set((s) => ({
    activeDocument: s.activeDocument ? { ...s.activeDocument, html_content: html } : null,
  })),

  setConversationId: (id) => set({ conversationId: id }),
  setWsConnected: (v) => set({ wsConnected: v }),

  addUserMessage: (content, attachments = []) => {
    const msg = {
      id: `user-${Date.now()}`,
      role: "user",
      content,
      attachments,
      timestamp: Date.now(),
    };
    set((s) => ({
      messages: [...s.messages, msg],
      lastUserInput: { content, attachments },
    }));
  },

  addAttachment: (attachment) => set((s) => ({ attachments: [...s.attachments, attachment] })),
  addAttachments: (list) => set((s) => ({ attachments: [...s.attachments, ...list] })),
  removeAttachment: (id) => set((s) => ({ attachments: s.attachments.filter((a) => a.id !== id) })),
  clearAttachments: () => set({ attachments: [] }),

  startStreaming: () =>
    set({ isStreaming: true, streamBuffer: "", thinkingBuffer: "", activeToolCalls: [], error: null, errorType: null }),

  appendTextDelta: (delta) => set((s) => ({ streamBuffer: s.streamBuffer + delta })),
  appendThinkingDelta: (delta) => set((s) => ({ thinkingBuffer: s.thinkingBuffer + delta })),

  addToolStart: (toolCall) =>
    set((s) => ({
      activeToolCalls: [
        ...s.activeToolCalls,
        {
          id: toolCall.tool_call_id,
          name: toolCall.tool_name,
          displayName: toolCall.display_name || toolCall.tool_name,
          icon: toolCall.icon || "tool",
          arguments: toolCall.arguments,
          status: "running",
          result: null,
        },
      ],
    })),

  updateToolResult: (toolCallId, result) =>
    set((s) => ({
      activeToolCalls: s.activeToolCalls.map((tc) =>
        tc.id === toolCallId
          ? { ...tc, status: result.success ? "done" : "error", result }
          : tc
      ),
    })),

  finishStreaming: (stats, finalContent = "") => {
    const state = get();
    const assistantMsg = {
      id: `assistant-${Date.now()}`,
      role: "assistant",
      content: finalContent || state.streamBuffer,
      thinking: state.thinkingBuffer || null,
      toolCalls: [...state.activeToolCalls],
      stats: stats || {},
      timestamp: Date.now(),
    };
    set({
      messages: [...state.messages, assistantMsg],
      isStreaming: false,
      streamBuffer: "",
      thinkingBuffer: "",
      activeToolCalls: [],
    });
  },

  setError: (error, errorType = "unknown") =>
    set({ error, errorType, isStreaming: false }),

  clearError: () => set({ error: null, errorType: null }),

  clearMessages: () =>
    set({ messages: [], streamBuffer: "", thinkingBuffer: "", activeToolCalls: [], error: null, errorType: null }),

  loadMessages: (msgs) => set({ messages: msgs }),

  handleWsEvent: (event) => {
    const { type } = event;
    const actions = get();
    switch (type) {
      case "conversation_assigned":
        if (event.conversation_id) {
          set({ conversationId: event.conversation_id });
        }
        break;
      case "iteration_start":
        break;
      case "text_delta":
        actions.appendTextDelta(event.content || "");
        break;
      case "content_replace":
        set({ streamBuffer: event.content || "" });
        break;
      case "image_inject": {
        // ★ 图片注入：在已流式输出的文字中，按段落标题位置插入图片（无闪烁）
        const heading = event.heading || "";
        const images = event.images || [];
        if (!heading || !images.length) break;
        set((s) => {
          const buf = s.streamBuffer;
          const idx = buf.indexOf(heading);
          if (idx === -1) return {};
          // 找到当前段落的末尾（下一个编号标题 or 结尾）
          const afterIdx = idx + heading.length;
          const rest = buf.slice(afterIdx);
          const nextHeading = rest.match(/\n\s*\d+[.)、]\s|\n[^\n]*\*\*[^\n*]+\*\*/);
          const insertPos = nextHeading
            ? afterIdx + nextHeading.index
            : buf.length;
          const imgMd = images
            .map((img) => `\n\n![${img.alt}](${img.url})`)
            .join("");
          return {
            streamBuffer:
              buf.slice(0, insertPos) + imgMd + buf.slice(insertPos),
          };
        });
        break;
      }
      case "thinking_delta":
        actions.appendThinkingDelta(event.content || "");
        break;
      case "tool_start":
        actions.addToolStart(event);
        break;
      case "tool_result":
        actions.updateToolResult(event.tool_call_id, {
          success: event.success,
          output: event.output,
          display: event.display,
          denied: event.denied,
        });
        // 如果是 document_artifact 类型的工具结果，更新文档面板的最终数据
        if (event.display?.type === "document_artifact" && event.display?.document) {
          const doc = event.display.document;
          set({
            activeDocument: doc,
            documentPanelOpen: true,
            documentStreaming: false,
            documentEditing: false,
          });
        }
        break;

      // ── 文档流式事件 ──
      case "document_start":
        // 文档开始生成 → 立刻打开面板
        set({
          activeDocument: {
            title: event.title || "生成中...",
            document_type: event.document_type || "other",
            html_content: "",
            file_name: "",
            content_url: "",
            char_count: 0,
          },
          documentPanelOpen: true,
          documentStreaming: true,
          documentEditing: false,
        });
        break;
      case "document_delta":
        // 文档内容增量 → 追加到面板
        set((s) => ({
          activeDocument: s.activeDocument
            ? {
                ...s.activeDocument,
                html_content: s.activeDocument.html_content + (event.content || ""),
              }
            : null,
        }));
        break;
      case "document_done":
        // 文档流式生成完成（后续 tool_result 会带最终数据）
        set((s) => ({
          documentStreaming: false,
          activeDocument: s.activeDocument
            ? {
                ...s.activeDocument,
                title: event.title || s.activeDocument.title,
                document_type: event.document_type || s.activeDocument.document_type,
              }
            : null,
        }));
        break;

      case "done":
        actions.finishStreaming(event.stats, event.content || "");
        break;
      case "error":
        actions.setError(event.error || "未知错误", event.error_type || "unknown");
        break;
      case "cancelled":
        set({ isStreaming: false, documentStreaming: false });
        break;
    }
  },
}));

export default useChatStore;
