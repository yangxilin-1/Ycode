/**
 * 设置状态管理
 * 管理 Provider、模型选择、工具开关
 */
import { create } from "zustand";
import * as api from "../lib/api";

const useSettingsStore = create((set, get) => ({
  // 模型列表
  models: [],
  // 活跃的 provider / model
  activeProvider: "",
  activeModel: "",
  // 工具列表
  tools: [],
  toolGroups: [],
  // Agent Profile
  agentLabel: "Claude Web",
  agentDescription: "适合网页端，优先直接回答，只在需要外部信息时检索。",
  // 加载状态
  loading: false,

  // 加载所有设置
  loadAll: async () => {
    set({ loading: true });
    try {
      const [modelData, toolData] = await Promise.all([
        api.fetchModels().catch(() => ({ models: [] })),
        api.fetchTools().catch(() => ({ tools: [] })),
      ]);
      const localModels = (modelData.models || []).filter((m) => m.provider === "llama_cpp");
      const preferredLocalModel = localModels[0]?.id || "";
      const nextActiveProvider = modelData.active_provider || "";
      const nextActiveModel = modelData.active_model || preferredLocalModel;
      set({
        models: modelData.models || [],
        activeProvider: nextActiveProvider,
        activeModel: nextActiveModel,
        tools: toolData.tools || [],
        toolGroups: toolData.groups || [],
        agentLabel: toolData.profile?.label || "Claude Web",
        agentDescription: toolData.profile?.description || "适合网页端，优先直接回答，只在需要外部信息时检索。",
        loading: false,
      });

      if (localModels.length > 0 && nextActiveProvider !== "llama_cpp") {
        await get().switchProvider("llama_cpp", preferredLocalModel);
      }
    } catch (err) {
      console.error("Failed to load settings:", err);
      set({ loading: false });
    }
  },

  // 切换 Provider
  switchProvider: async (providerId, modelId) => {
    try {
      const result = await api.switchProvider(providerId, modelId);
      set({
        activeProvider: result.provider || providerId,
        activeModel: result.model || modelId || "",
      });
      // 刷新模型列表
      const modelData = await api.fetchModels().catch(() => ({ models: [] }));
      set({
        models: modelData.models || [],
        activeModel: modelData.active_model || result.model || "",
      });
      return true;
    } catch (err) {
      console.error("Failed to switch provider:", err);
      return false;
    }
  },

  // 选择模型
  selectModel: async (modelId) => {
    const state = get();
    // 找到该模型的 provider
    const model = state.models.find((m) => m.id === modelId);
    if (model) {
      return await get().switchProvider(model.provider, modelId);
    }
    return false;
  },

}));

export default useSettingsStore;
