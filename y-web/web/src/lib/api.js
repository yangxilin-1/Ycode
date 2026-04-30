/**
 * API 请求封装 — 用于非实时请求（Provider管理、模型列表等）
 */
const API_ORIGIN = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
const API_BASE = `${API_ORIGIN}/v1`;

export function apiUrl(path) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${normalizedPath}`;
}

async function request(path, options = {}) {
  const resp = await fetch(apiUrl(path), {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`API ${resp.status}: ${text}`);
  }
  return resp.json();
}

// Provider / Model API
export const fetchProviders = () => request("/providers");
export const fetchProviderRuntimeConfig = () => request("/providers/runtime-config");
export const switchProvider = (providerId, modelId) =>
  request("/providers/switch", { method: "POST", body: JSON.stringify({ provider_id: providerId, model_id: modelId }) });
export const fetchModels = () => request("/models");
export const fetchProviderHealth = () => request("/providers/health");
export const fetchTools = () => request("/tools");
export const fetchStatus = () => request("/ui/status");

// Conversation API
export const fetchConversations = (limit = 30) => request(`/conversations?limit=${limit}`);
export const createConversation = (mode = "direct", id) =>
  request("/conversations", { method: "POST", body: JSON.stringify({ mode, id }) });
export const fetchConversation = (id) => request(`/conversations/${id}`);
export const deleteConversation = (id) => request(`/conversations/${id}`, { method: "DELETE" });
export const searchConversations = (q, limit = 20) =>
  request(`/conversations/search?q=${encodeURIComponent(q)}&limit=${limit}`);

// Knowledge base
export const fetchKbStats = () => request("/kb/stats");
export const fetchKbDocuments = () => request("/kb/documents");
export const resetKb = () => request("/kb/reset", { method: "DELETE" });
export const rebuildKb = () => request("/kb/rebuild", { method: "POST" });
