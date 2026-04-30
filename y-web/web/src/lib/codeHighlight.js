const LANGUAGE_ALIASES = {
  vue: "markup",
  html: "markup",
  xml: "markup",
  svg: "markup",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "tsx",
  jsx: "jsx",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
};

const LANGUAGE_LABELS = {
  text: "代码",
  markup: "HTML",
  vue: "Vue",
  html: "HTML",
  xml: "XML",
  svg: "SVG",
  javascript: "JavaScript",
  js: "JavaScript",
  typescript: "TypeScript",
  ts: "TypeScript",
  jsx: "JSX",
  tsx: "TSX",
  css: "CSS",
  sql: "SQL",
  json: "JSON",
  bash: "Bash",
  shell: "Shell",
  yaml: "YAML",
  yml: "YAML",
 };

export function getCodeLanguageInfo(className = "") {
  const match = /language-([\w-]+)/.exec(className || "");
  const rawLanguage = (match?.[1] || "").toLowerCase();
  const displayLanguage = rawLanguage || "text";
  const highlightLanguage = LANGUAGE_ALIASES[rawLanguage] || rawLanguage || "text";
  return {
    displayLanguage,
    highlightLanguage,
    languageLabel: LANGUAGE_LABELS[displayLanguage] || displayLanguage || "代码",
  };
}
