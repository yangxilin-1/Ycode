/**
 * StreamingMessage — 流式生成中的消息（高级版）
 */
import { Children, isValidElement, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { oneLight } from "react-syntax-highlighter/dist/esm/styles/prism";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Bot, Copy, Check } from "lucide-react";
import { StreamingTaskStatus } from "./ToolCallBlock";
import ThinkingBlock from "./ThinkingBlock";
import { InlineFinalToolDisplays } from "./ToolResultDisplay";
import { MarkdownImage, MarkdownLink, ParagraphBlock } from "./markdownRenderers";
import useChatStore from "../../stores/chatStore";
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

  if (inline) return (
    <code style={{
      fontFamily: "monospace", fontSize: "0.86em",
      background: "rgba(99, 102, 241, 0.08)",
      border: "1px solid rgba(99, 102, 241, 0.15)",
      padding: "2px 7px", borderRadius: "6px", color: "var(--accent)",
    }} {...props}>{children}</code>
  );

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
        style={lightCodeTheme} language={highlightLanguage} PreTag="div"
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

export default function StreamingMessage() {
  const streamBuffer = useChatStore((s) => s.streamBuffer);
  const thinkingBuffer = useChatStore((s) => s.thinkingBuffer);
  const activeToolCalls = useChatStore((s) => s.activeToolCalls);
  const isStreaming = useChatStore((s) => s.isStreaming);

  if (!isStreaming) return null;

  return (
    <div className="message-row message-row-assistant">
      <div className="message-avatar message-avatar-assistant" style={{
        animation: "glow-breathe 2s ease-in-out infinite",
      }}>
        <Bot size={14} style={{ color: "var(--accent)" }} />
      </div>

      <div className="message-body message-body-assistant">
        {thinkingBuffer && <ThinkingBlock content={thinkingBuffer} />}

        <div style={{ marginBottom: "12px" }}>
          <StreamingTaskStatus toolCalls={activeToolCalls} hasContent={Boolean(streamBuffer)} />
        </div>

        <InlineFinalToolDisplays toolCalls={activeToolCalls} />

        {streamBuffer ? (
          <>
            <div className="msg-md">
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[rehypeKatex]}
                components={{ code: CodeBlock, pre: PreBlock, p: ParagraphBlock, img: MarkdownImage, a: MarkdownLink }}
              >
                {streamBuffer}
              </ReactMarkdown>
              <span className="streaming-cursor" />
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
