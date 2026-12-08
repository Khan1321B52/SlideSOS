/**
 * Settings persistence.
 *
 * Inside the extension everything lives in storage.local (browser.storage on
 * Firefox, chrome.storage on Chromium). When the viewer page is opened from a
 * plain web server (handy while developing the UI) we transparently fall back
 * to localStorage.
 */

import { ext } from "./compat.js";
import { BUILTIN_PRESETS, DEFAULT_PRESET_ID, normalizePresets } from "./presets.js";

const STORAGE_KEY = "slidesosSettings";
const LEGACY_STORAGE_KEY = "pdfExplainerSettings";
const SUBSCRIBERS = new Set();

export const PLATFORMS = [
  {
    id: "deepseek",
    label: "DeepSeek（深度求索）",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    supportsVision: false,
    hintZh: "纯文本性价比极高（注意 DeepSeek 官方 API 暂不支持看图，框选时会自动回退用文字）",
    hintEn: "Great value for text; official DeepSeek API is text-only (auto-falls back to extracted text)",
  },
  {
    id: "zhipu",
    label: "智谱 BigModel（GLM · 推荐看图）",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4v-flash",
    supportsVision: true,
    hintZh: "glm-4v-flash 支持原生识图且免费/极低价，非常适合看流程图、架构图与公式截图",
    hintEn: "glm-4v-flash supports native vision at very low / free tier — great for diagrams",
  },
  {
    id: "dashscope",
    label: "通义千问 DashScope（阿里云）",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-vl-max",
    supportsVision: true,
    hintZh: "qwen-vl-max / qwen-vl-plus 识图精准，纯文本也可用 qwen-plus",
    hintEn: "Strong Chinese + vision support via OpenAI-compatible endpoint",
  },
  {
    id: "moonshot",
    label: "Kimi / Moonshot（月之暗面）",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
    supportsVision: true,
    hintZh: "长上下文课件表现优秀；如需识图可填 moonshot-v1-8k-vision-preview 或 kimi-k2.5",
    hintEn: "Strong long-context slides; use a vision model name for diagram images",
  },
  {
    id: "siliconflow",
    label: "硅基流动 SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-VL-72B-Instruct",
    supportsVision: true,
    hintZh: "一站聚合多款开源视觉与文本模型（支持 Qwen-VL、DeepSeek 等）",
    hintEn: "Multi-model OpenAI gateway with strong open vision models",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    supportsVision: true,
    hintZh: "支持原生识图与稳定流式输出",
    hintEn: "Native vision + streaming",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash",
    supportsVision: true,
    hintZh: "支持 Gemini / Claude / GPT 等多模型，视觉与长上下文友好",
    hintEn: "Access Gemini, Claude, GPT and vision models via one key",
  },
  {
    id: "ollama",
    label: "本地 Ollama（免 API Key）",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:7b",
    supportsVision: false,
    hintZh: "完全离线免 Key；请确保已启动 Ollama 并按需设置 OLLAMA_ORIGINS=*",
    hintEn: "Offline local LLM, no API key needed (set OLLAMA_ORIGINS=* if blocked)",
  },
  {
    id: "custom",
    label: "自定义 OpenAI 兼容接口",
    baseUrl: "",
    defaultModel: "",
    supportsVision: true,
    hintZh: "任意兼容 /v1/chat/completions 的中转或自建服务（如 vLLM、LM Studio）",
    hintEn: "Any OpenAI-compatible gateway or self-hosted server",
  },
];

export const DEFAULT_SETTINGS = {
  uiLanguage: "auto",
  aiLanguage: "zh-CN",
  translateLanguage: "zh-CN",
  aiPlatform: "deepseek",
  aiBaseUrl: "https://api.deepseek.com/v1",
  aiModel: "deepseek-chat",
  // Never ship a key: the user pastes their own in Settings.
  aiApiKey: "",
  aiVision: true,
  contextMode: "auto",
  selectionBar: true,
  activePresetId: DEFAULT_PRESET_ID,
  presets: BUILTIN_PRESETS,
  // Set once the first-run key prompt has been shown, so it does not nag.
  apiKeyPromptDismissed: false,
  shortcuts: {
    // Translate is bound to a lone modifier: it fires on release when no
    // other key was pressed while it was held.
    translate: { mods: ["shift"], code: null },
    explain: { mods: ["shift"], code: "KeyE" },
    answer: { mods: ["shift"], code: "KeyS" },
    explainPage: { mods: ["shift"], code: "KeyP" },
  },
};

export function storageAvailable() {
  return Boolean(ext?.storage?.local);
}

export function normalizeSettings(raw = {}) {
  const merged = {
    ...DEFAULT_SETTINGS,
    ...raw,
    shortcuts: {
      ...DEFAULT_SETTINGS.shortcuts,
      ...(raw.shortcuts || {}),
    },
  };
  merged.uiLanguage = ["auto", "zh-CN", "en"].includes(merged.uiLanguage) ? merged.uiLanguage : "auto";
  merged.aiBaseUrl = String(merged.aiBaseUrl || "").trim();
  // Auto-migrate broken legacy default model name `deepseek-flash` → `deepseek-chat`.
  const rawModel = String(merged.aiModel || "").trim();
  merged.aiModel = rawModel === "deepseek-flash" && merged.aiPlatform === "deepseek"
    ? "deepseek-chat"
    : rawModel;
  merged.aiApiKey = String(merged.aiApiKey || "").trim();
  merged.aiVision = merged.aiVision !== false;
  merged.selectionBar = merged.selectionBar !== false;
  merged.contextMode = ["auto", "nearby", "none"].includes(merged.contextMode) ? merged.contextMode : "auto";
  merged.presets = normalizePresets(raw.presets);
  if (!merged.presets.some((p) => p.id === merged.activePresetId)) {
    merged.activePresetId = merged.presets[0].id;
  }
  return merged;
}

export async function loadSettings() {
  try {
    if (storageAvailable()) {
      const stored = await ext.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY]);
      return normalizeSettings(stored?.[STORAGE_KEY] || stored?.[LEGACY_STORAGE_KEY] || {});
    }
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    return normalizeSettings(raw ? JSON.parse(raw) : {});
  } catch (error) {
    console.warn("[SlideSOS] could not read settings", error);
    return normalizeSettings();
  }
}

export async function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  if (storageAvailable()) {
    await ext.storage.local.set({ [STORAGE_KEY]: normalized });
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  }
  notify(normalized);
  return normalized;
}

export function subscribeToSettings(callback) {
  SUBSCRIBERS.add(callback);
  return () => SUBSCRIBERS.delete(callback);
}

function notify(settings) {
  for (const callback of SUBSCRIBERS) {
    try {
      callback(settings);
    } catch (error) {
      console.warn("[SlideSOS] settings subscriber failed", error);
    }
  }
}

if (storageAvailable() && ext.storage.onChanged) {
  ext.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[STORAGE_KEY]) {
      notify(normalizeSettings(changes[STORAGE_KEY].newValue || {}));
    }
  });
}

/** Intercept navigation injected by the background script. */
export function readViewerParams() {
  const params = new URLSearchParams(location.search);
  return {
    pdfUrl: params.get("url") || params.get("file") || "",
    openSettings: params.get("settings") === "1",
    settingsTab: params.get("tab") || "",
    openFile: params.get("openFile") === "1",
  };
}
