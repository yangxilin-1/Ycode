import { Children, isValidElement } from "react";
import { apiUrl } from "../../lib/api";

function isWhitespaceNode(node) {
  return typeof node === "string" && node.trim() === "";
}

function isBreakNode(node) {
  return isValidElement(node) && node.type === "br";
}

function isMarkdownImageNode(node) {
  return isValidElement(node) && node.props?.["data-md-image"] === "true";
}

function flattenText(node) {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(flattenText).join("");
  }
  if (isValidElement(node)) {
    return flattenText(node.props?.children);
  }
  return "";
}

function isAttachmentDownloadHref(href = "") {
  return /^\/v1\/attachments\/[^/]+\/content(?:\?.*)?$/i.test(String(href || "").trim());
}

function getDownloadNameFromHref(href = "", fallback = "") {
  const cleanFallback = String(fallback || "").trim();
  if (cleanFallback) {
    return cleanFallback
      .replace(/^点击下载[:：]?\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  try {
    const value = new URL(href, window.location.origin);
    const lastPart = value.pathname.split("/").filter(Boolean).pop();
    return lastPart || "download";
  } catch {
    return "download";
  }
}

async function triggerAttachmentDownload(href, fallbackName) {
  const response = await fetch(apiUrl(href.replace(/^\/v1\//, "/")), { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`download failed: ${response.status}`);
  }

  const blob = await response.blob();
  const objectUrl = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = getDownloadNameFromHref(href, fallbackName);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(objectUrl);
}

export function MarkdownImage({ node, src, alt = "", ...props }) {
  void node;
  if (!src) return null;
  return (
    <img
      {...props}
      src={src}
      alt={alt}
      className={`md-chat-image ${props.className || ""}`.trim()}
      data-md-image="true"
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  );
}

export function MarkdownLink({ node, href = "", children, ...props }) {
  void node;
  const linkText = flattenText(children);

  if (isAttachmentDownloadHref(href)) {
    return (
      <a
        {...props}
        href={href}
        download={getDownloadNameFromHref(href, linkText)}
        onClick={async (event) => {
          event.preventDefault();
          try {
            await triggerAttachmentDownload(href, linkText);
          } catch {
            window.open(href, "_blank", "noopener,noreferrer");
          }
        }}
      >
        {children}
      </a>
    );
  }

  const isExternal = /^https?:\/\//i.test(href);
  return (
    <a
      {...props}
      href={href}
      target={isExternal ? "_blank" : undefined}
      rel={isExternal ? "noreferrer" : undefined}
    >
      {children}
    </a>
  );
}

export function ParagraphBlock({ node, children, ...props }) {
  void node;
  const nodes = Children.toArray(children);
  const contentNodes = nodes.filter((node) => !isWhitespaceNode(node) && !isBreakNode(node));
  const isImageGallery = contentNodes.length > 0 && contentNodes.every(isMarkdownImageNode);

  if (isImageGallery) {
    return <div className="md-image-gallery">{contentNodes}</div>;
  }

  return <p {...props}>{children}</p>;
}
