/**
 * MessageBubble — 单条消息（高级版）
 */
import { Children, isValidElement, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { oneLight } from "react-syntax-highlighter/dist/esm/styles/prism";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkBreaks from "remark-breaks";
import rehypeKatex from "rehype-katex";
import { Copy, Check, Bot, FileText, Layers, Zap } from "lucide-react";
import ThinkingBlock from "./ThinkingBlock";
import { ToolCallList } from "./ToolCallBlock";
import { InlineFinalToolDisplays } from "./ToolResultDisplay";
import { MarkdownImage, MarkdownLink, ParagraphBlock } from "./markdownRenderers";
import { getCodeLanguageInfo } from "../../lib/codeHighlight";

const lightCodeTheme = {
  ...oneLight,
  "code[class*=\"language-\"]": {
    ...oneLight["code[class*=\"language-\"]"],
    background: "transparent",
  },
  "pre[class*=\"language-\"]": {
    ...oneLight["pre[class*=\"language-\"]"],
    background: "transparent",
  },
};

function CodeBlock({ inline, className, children, ...props }) {
  const [copied, setCopied] = useState(false);
  const { languageLabel, highlightLanguage } = getCodeLanguageInfo(className);
  const code = String(children).replace(/\n$/, "");
  const compactCode = code.trim();
  const isCompact = !code.includes("\n") && compactCode.length > 0 && compactCode.length <= 24;

  if (inline) {
    return <code style={{
      fontFamily: "monospace", fontSize: "0.86em",
      background: "rgba(99, 102, 241, 0.08)",
      border: "1px solid rgba(99, 102, 241, 0.15)",
      padding: "3px 6px", borderRadius: "6px", color: "var(--accent)",
    }} {...props}>{children}</code>;
  }

  const copy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (isCompact) {
    return <code data-compact-code="true" className="compact-inline-code">{compactCode}</code>;
  }

  return (
    <div className="code-shell" style={{ margin: "10px 0" }}>
      <div className="code-head">
        <span className="code-head-lang">{languageLabel}</span>
        <button className="code-copy-btn" onClick={copy}>
          {copied ? <><Check size={11} /> 已复制</> : <><Copy size={11} /> 复制</>}
        </button>
      </div>
      <SyntaxHighlighter
        style={lightCodeTheme}
        language={highlightLanguage}
        PreTag="div"
        customStyle={{ margin: 0, borderRadius: 0, fontSize: "12.5px", background: "var(--bg-4)", padding: "14px 16px" }}
        codeTagProps={{ style: { background: "transparent" } }}
        {...props}
      >
        {code}
      </SyntaxHighlighter>
    </div>
  );
}

function PreBlock({ children, ...props }) {
  const child = Children.count(children) === 1 ? Children.only(children) : null;
  if (isValidElement(child) && child.props?.["data-compact-code"]) {
    return child;
  }
  return <pre {...props}>{children}</pre>;
}

export default function MessageBubble({ message }) {
  const { role, content, thinking, toolCalls, stats, attachments } = message;
  const isUser = role === "user";

  return (
    <div className={`message-row ${isUser ? "message-row-user" : "message-row-assistant"}`}>
      {/* 头像 (仅助手显示) */}
      {!isUser && (
        <div className="message-avatar message-avatar-assistant">
          <Bot size={18} style={{ color: "var(--accent)" }} />
        </div>
      )}

      {/* 内容 */}
      <div className={`message-body ${isUser ? "message-body-user" : "message-body-assistant"}`}>
        {isUser ? (
          <>
            {/* 附件（用户消息） */}
            {attachments?.length > 0 && (
              <div className="user-attachments">
                {attachments.map((a, i) => (
                  <div key={a.id || i} className="user-attachment-chip">
                    {a.kind === "image" && a.data_url
                      ? <img src={a.data_url} alt={a.name} className="user-attachment-thumb" />
                      : <FileText size={14} style={{ color: "var(--text-3)" }} />
                    }
                    <span className="user-attachment-name">
                      {a.name}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {content && (
              <div className="user-message-text">
                {content}
              </div>
            )}
          </>
        ) : (
          <>
            {/* 思考过程 */}
            {thinking && <ThinkingBlock content={thinking} />}

            {/* 工具调用 */}
            {toolCalls?.length > 0 && (
              <div style={{ marginBottom: "12px" }}>
                <ToolCallList toolCalls={toolCalls} />
              </div>
            )}

            <InlineFinalToolDisplays toolCalls={toolCalls} />

            {/* 文字内容 */}
            {content && (
              <div className="msg-md">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkMath, remarkBreaks]}
                  rehypePlugins={[rehypeKatex]}
                  components={{ code: CodeBlock, pre: PreBlock, p: ParagraphBlock, img: MarkdownImage, a: MarkdownLink }}
                >
                  {content}
                </ReactMarkdown>
              </div>
            )}

            {/* token 统计 */}
            {stats && stats.total_tokens > 0 && (
              <div className="token-stats">
                <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <Layers size={14} style={{ color: "var(--accent)" }} />
                  {stats.total_tokens.toLocaleString()} tokens
                </span>
                {stats.tokens_per_second > 0 && (
                  <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <Zap size={14} style={{ color: "var(--amber)" }} />
                    {stats.tokens_per_second.toFixed(1)} t/s
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
