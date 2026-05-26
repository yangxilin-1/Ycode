import { apiUrl } from "./api";

/**
 * SSE 流式聊天客户端
 *
 * 替代 WebSocket，使用 fetch + ReadableStream 消费 Server-Sent Events。
 * 真正的逐字流式输出，无缓冲延迟。
 *
 * 优势：
 * - 无需维护长连接、心跳、重连逻辑
 * - 每次请求独立，天然无状态
 * - 支持 AbortController 精确取消
 * - 兼容所有 HTTP 基础设施（CDN / 反代 / 负载均衡）
 */

// ── 地理定位配置 ──
const LOCATION_WAIT_TIMEOUT_MS = 1200;
const GEOLOCATION_TIMEOUT_MS = 2500;
const WEATHER_GEOLOCATION_TIMEOUT_MS = 12000;
const WEATHER_LOCATION_WAIT_TIMEOUT_MS = WEATHER_GEOLOCATION_TIMEOUT_MS + 500;
const GEOLOCATION_MAX_AGE_MS = 5 * 60 * 1000;
const GEOLOCATION_STORAGE_KEY = "mode_b.browser_geolocation";
const GEOLOCATION_STORAGE_TTL_MS = 24 * 60 * 60 * 1000;
const LOCATION_SENSITIVE_PATTERN =
  /(天气|气温|温度|下雨|下雪|降雨|降雪|空气质量|湿度|风力|带伞|附近|周边|离我|我这里|本地|当地|当前位置|所在城市|周围|weather|forecast|temperature|rain|snow|nearby|local)/i;
const WEATHER_QUERY_PATTERN =
  /(天气|气温|温度|下雨|下雪|降雨|降雪|空气质量|湿度|风力|带伞|weather|forecast|temperature|rain|snow)/i;

let eventHandler = null;
let abortController = null;
let cachedGeoContext = null;
let geoContextPromise = null;

// ── 地理定位工具函数（从 websocket.js 迁移） ──

function getBaseClientContext() {
  let timezone = "";
  let locale = "";
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    timezone = "";
  }
  try {
    locale = navigator.language || "";
  } catch {
    locale = "";
  }
  return {
    timezone: timezone || undefined,
    locale: locale || undefined,
  };
}

function mergeClientContext(base, extra) {
  const merged = { ...(base || {}) };
  for (const [key, value] of Object.entries(extra || {})) {
    if (value === undefined || value === null || value === "") continue;
    merged[key] = value;
  }
  return merged;
}

function shouldResolvePreciseLocation(content) {
  return LOCATION_SENSITIVE_PATTERN.test(String(content || ""));
}

function isWeatherQuery(content) {
  return WEATHER_QUERY_PATTERN.test(String(content || ""));
}

function buildLocationContext(extra = {}) {
  return { location_source: "browser_geolocation", ...extra };
}

function buildLocationFailureContext(status, errorMessage) {
  return buildLocationContext({
    location_status: status,
    location_error: errorMessage || undefined,
  });
}

function isResolvedGeoContext(value) {
  return (
    value &&
    Number.isFinite(Number(value.latitude)) &&
    Number.isFinite(Number(value.longitude))
  );
}

function normalizeStoredGeoContext(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!isResolvedGeoContext(raw)) return null;
  const latitude = Number(raw.latitude);
  const longitude = Number(raw.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180)
    return null;
  return buildLocationContext({
    latitude: Number(latitude.toFixed(6)),
    longitude: Number(longitude.toFixed(6)),
    location_accuracy_m: Number.isFinite(Number(raw.location_accuracy_m))
      ? Math.round(Number(raw.location_accuracy_m))
      : undefined,
    location_status: "resolved",
    current_city: String(raw.current_city || "").trim() || undefined,
    location_updated_at: Number(raw.location_updated_at) || undefined,
  });
}

function readStoredGeoContext() {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(GEOLOCATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const normalized = normalizeStoredGeoContext(parsed);
    if (!normalized) {
      window.localStorage.removeItem(GEOLOCATION_STORAGE_KEY);
      return null;
    }
    const updatedAt = Number(normalized.location_updated_at) || 0;
    if (updatedAt > 0 && Date.now() - updatedAt > GEOLOCATION_STORAGE_TTL_MS) {
      window.localStorage.removeItem(GEOLOCATION_STORAGE_KEY);
      return null;
    }
    return normalized;
  } catch {
    try {
      window.localStorage.removeItem(GEOLOCATION_STORAGE_KEY);
    } catch {}
    return null;
  }
}

function persistGeoContext(context) {
  const normalized = normalizeStoredGeoContext({
    ...(context || {}),
    location_updated_at: Date.now(),
  });
  if (!normalized) return null;
  cachedGeoContext = normalized;
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.setItem(
        GEOLOCATION_STORAGE_KEY,
        JSON.stringify(normalized)
      );
    } catch {}
  }
  return normalized;
}

function hydrateCachedGeoContext() {
  if (cachedGeoContext) return cachedGeoContext;
  const stored = readStoredGeoContext();
  if (stored) cachedGeoContext = stored;
  return stored;
}

function requestPreciseLocation({ timeoutMs = GEOLOCATION_TIMEOUT_MS } = {}) {
  if (typeof window === "undefined")
    return Promise.resolve(
      buildLocationFailureContext("error", "window unavailable")
    );
  if (typeof navigator === "undefined")
    return Promise.resolve(
      buildLocationFailureContext("unsupported", "navigator unavailable")
    );
  if (!window.isSecureContext)
    return Promise.resolve(
      buildLocationFailureContext(
        "insecure_context",
        "browser geolocation requires a secure context"
      )
    );
  if (!navigator.geolocation)
    return Promise.resolve(
      buildLocationFailureContext(
        "unsupported",
        "browser geolocation is unavailable"
      )
    );

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve(
          buildLocationContext({
            latitude: Number(position.coords.latitude.toFixed(6)),
            longitude: Number(position.coords.longitude.toFixed(6)),
            location_accuracy_m:
              Math.round(position.coords.accuracy || 0) || undefined,
            location_status: "resolved",
            location_updated_at: Date.now(),
          })
        );
      },
      (error) => {
        const status =
          { 1: "permission_denied", 2: "position_unavailable", 3: "timeout" }[
            Number(error?.code)
          ] || "error";
        resolve(buildLocationFailureContext(status, error?.message || ""));
      },
      {
        enableHighAccuracy: false,
        timeout: timeoutMs,
        maximumAge: GEOLOCATION_MAX_AGE_MS,
      }
    );
  });
}

function ensureGeoContext({ preferStored = true, timeoutMs = GEOLOCATION_TIMEOUT_MS } = {}) {
  const stored = hydrateCachedGeoContext();
  if (preferStored && stored) return Promise.resolve(stored);
  if (geoContextPromise) return geoContextPromise;

  geoContextPromise = requestPreciseLocation({ timeoutMs })
    .then((resolved) => {
      if (isResolvedGeoContext(resolved))
        return persistGeoContext(resolved) || resolved;
      return resolved;
    })
    .catch(() =>
      buildLocationFailureContext("error", "browser geolocation failed")
    )
    .finally(() => {
      geoContextPromise = null;
    });

  return geoContextPromise;
}

function getLocationWaitTimeoutMs(content) {
  return isWeatherQuery(content)
    ? WEATHER_LOCATION_WAIT_TIMEOUT_MS
    : LOCATION_WAIT_TIMEOUT_MS;
}

async function getClientContext(content) {
  const baseContext = getBaseClientContext();
  if (!shouldResolvePreciseLocation(content)) return baseContext;

  const isWeather = isWeatherQuery(content);
  const pendingGeo = ensureGeoContext({
    preferStored: !isWeather,
    timeoutMs: isWeather ? WEATHER_GEOLOCATION_TIMEOUT_MS : GEOLOCATION_TIMEOUT_MS,
  });
  const resolvedGeo = await Promise.race([
    pendingGeo,
    new Promise((resolve) =>
      setTimeout(
        () =>
          resolve(
            hydrateCachedGeoContext() ||
              buildLocationFailureContext(
                "timeout_waiting",
                "waiting for browser geolocation timed out"
              )
          ),
        getLocationWaitTimeoutMs(content)
      )
    ),
  ]);

  return mergeClientContext(baseContext, resolvedGeo);
}

// ── 公开 API ──

/**
 * 页面加载时主动请求浏览器定位，天气查询会复用这份经纬度。
 */
export function warmupBrowserLocation({ forceRefresh = true } = {}) {
  return ensureGeoContext({ preferStored: !forceRefresh, timeoutMs: WEATHER_GEOLOCATION_TIMEOUT_MS }).catch(() =>
    buildLocationFailureContext("error", "browser geolocation warmup failed")
  );
}

export function warmupStoredLocation() {
  return warmupBrowserLocation({ forceRefresh: false });
}

/**
 * 初始化事件处理器
 */
export function init(onEvent) {
  eventHandler = onEvent;
}

/**
 * 发送聊天消息并消费 SSE 流式响应
 *
 * 内部使用 fetch + ReadableStream 解析 SSE，每收到一个事件立即回调 eventHandler。
 * 支持通过 cancelChat() 或 AbortController 取消。
 */
export async function sendChat({
  content,
  conversationId,
  model,
  temperature,
  images,
  attachments,
  enabledTools,
  attachmentsContext,
}) {
  // 取消上一个正在进行的请求
  cancelChat();

  abortController = new AbortController();

  // 处理附件
  const imageList = (attachments || [])
    .filter((a) => a.kind === "image")
    .map((a) => ({
      name: a.name,
      media_type: a.media_type,
      data_url: a.data_url,
    }));

  const docContext = (attachments || [])
    .filter((a) => a.kind === "document")
    .map((a) => {
      const text = a.extracted_text || a.preview_text || "";
      return text ? `[附件: ${a.name}]\n${text}` : "";
    })
    .filter(Boolean)
    .join("\n\n---\n\n");

  const finalAttachmentsContext = [attachmentsContext || "", docContext]
    .filter(Boolean)
    .join("\n\n");
  const allImages = [...(images || []), ...imageList];

  // 获取地理定位上下文
  const clientContext = await getClientContext(content);

  // 检查是否被取消（getClientContext 是异步的，期间可能已取消）
  if (!abortController) return;

  const body = {
    content,
    conversation_id: conversationId,
    model: model || undefined,
    temperature: temperature ?? 0.7,
    images: allImages.length > 0 ? allImages : undefined,
    enabled_tools: enabledTools || undefined,
    attachments_context: finalAttachmentsContext || "",
    client_context: clientContext,
  };

  try {
    const response = await fetch(apiUrl("/chat/stream"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: abortController.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      eventHandler?.({
        type: "error",
        error: `HTTP ${response.status}: ${text}`,
        error_type: response.status === 429 ? "rate_limit" : "network",
      });
      return;
    }

    // ── 解析 SSE 流 ──
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // 按 SSE 协议分割事件（双换行分隔）
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const eventBlock = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        for (const line of eventBlock.split("\n")) {
          if (line.startsWith("data: ")) {
            try {
              const data = JSON.parse(line.slice(6));
              eventHandler?.(data);
            } catch (e) {
              console.warn("[SSE] Parse error:", e);
            }
          }
        }
      }
    }

    // 处理缓冲区残余
    if (buffer.trim()) {
      for (const line of buffer.split("\n")) {
        if (line.startsWith("data: ")) {
          try {
            const data = JSON.parse(line.slice(6));
            eventHandler?.(data);
          } catch (e) {
            console.warn("[SSE] Parse error:", e);
          }
        }
      }
    }
  } catch (err) {
    if (err.name === "AbortError") {
      eventHandler?.({ type: "cancelled" });
      return;
    }
    eventHandler?.({
      type: "error",
      error: err.message || String(err),
      error_type: "network",
    });
  } finally {
    abortController = null;
  }
}

/**
 * 取消当前正在进行的流式请求
 */
export function cancelChat() {
  if (abortController) {
    abortController.abort();
    abortController = null;
  }
}

/**
 * 兼容旧接口 — SSE 模式下无需通知后端重置会话
 */
export function notifyNewConversation() {
  // No-op: SSE 每次请求独立，引擎自动从 DB 加载历史
}

/**
 * SSE 模式始终可用（无持久连接）
 */
export function isReady() {
  return true;
}
