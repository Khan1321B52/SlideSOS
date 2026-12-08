/**
 * Minimal OpenAI-compatible chat client (DeepSeek, BigModel/GLM, DashScope,
 * Moonshot/Kimi, SiliconFlow, OpenAI, OpenRouter, Ollama, or any compatible
 * endpoint). Supports streaming responses, vision input, preset prompts,
 * and quick connection testing.
 */

import { languageNameForPrompt } from "./languages.js";
import { resolveUiLang, t } from "./i18n.js";
import { getActivePreset } from "./presets.js";

export class AIError extends Error {
  constructor(message, { status = 0, detail = "" } = {}) {
    super(message);
    this.name = "AIError";
    this.status = status;
    this.detail = detail;
  }
}

export function isLocalEndpoint(baseUrl) {
  const value = String(baseUrl || "").trim();
  if (!value) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "0.0.0.0" ||
      parsed.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function hasUsableCredentials(settings) {
  if (!settings?.aiBaseUrl) {
    return false;
  }
  return Boolean(settings.aiApiKey) || isLocalEndpoint(settings.aiBaseUrl);
}

export function chatEndpoint(baseUrl, uiLang = "zh") {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) {
    throw new AIError(t(uiLang, "errNoUrl"));
  }
  if (/\/chat\/completions$/i.test(base)) {
    return base;
  }
  return `${base}/chat/completions`;
}

export function buildSystemPrompt(settings, preset = null) {
  const active = preset || getActivePreset(settings);
  const language = languageNameForPrompt(settings.aiLanguage);
  const parts = [
    `Always answer in ${language}.`,
    active?.systemPrompt ||
      "You are SlideSOS, an emergency classroom cold-call AI copilot inside a PDF/PPT slide viewer. Give concise, speak-out-loud answers grounded in the slide context.",
    "Never invent facts unsupported by the selection or slide context.",
  ];
  return parts.filter(Boolean).join("\n\n");
}

const EXPLAIN_PROMPTS = {
  zh: "解释这段内容：它是什么意思，有哪些关键术语，在课件里起什么作用。",
  en: "Explain this content: what it means, any key terms, and its role in the document.",
  ja: "この内容を説明してください。意味、重要な用語、文書内での役割を含めてください。",
  ko: "이 내용을 설명해 주세요. 의미, 핵심 용어, 문서에서의 역할을 포함해 주세요.",
  fr: "Explique ce contenu : son sens, les termes clés et son rôle dans le document.",
  de: "Erkläre diesen Inhalt: Bedeutung, Schlüsselbegriffe und seine Rolle im Dokument.",
  es: "Explica este contenido: qué significa, los términos clave y su función en el documento.",
};

export function defaultExplainPrompt(settings, preset = null) {
  const active = preset || getActivePreset(settings);
  if (active?.explainPrompt) {
    return active.explainPrompt;
  }
  const base = String(settings?.aiLanguage || "zh").split("-")[0];
  return EXPLAIN_PROMPTS[base] || EXPLAIN_PROMPTS.en;
}

export function defaultPredictPrompt(settings, preset = null) {
  const active = preset || getActivePreset(settings);
  if (active?.predictPrompt) {
    return active.predictPrompt;
  }
  const base = String(settings?.aiLanguage || "zh").split("-")[0];
  if (base === "zh") {
    return "结合当前页和课件上下文，预测老师讲到这一页最可能点名提问的 3 个问题，并为每个问题给出 20 秒内可口头回答的要点。";
  }
  return "Based on this slide and surrounding context, predict the 3 most likely questions a professor would cold-call students on, with concise spoken answers.";
}

function extractErrorDetail(bodyText) {
  if (!bodyText) {
    return "";
  }
  try {
    const json = JSON.parse(bodyText);
    const message = json?.error?.message || json?.message || json?.detail;
    if (typeof message === "string") {
      return message;
    }
  } catch {
    // not JSON
  }
  return bodyText.slice(0, 300);
}

function friendlyError(uiLang, status, detail) {
  const suffix = detail ? ` (${detail})` : "";
  if (status === 401 || status === 403) {
    return t(uiLang, "errAuth", { status, detail: suffix });
  }
  if (status === 404) {
    return t(uiLang, "errNotFound", { status, detail: suffix });
  }
  if (status === 429) {
    return t(uiLang, "errRateLimit");
  }
  if (status >= 500) {
    return t(uiLang, "errServer", { status, detail: suffix });
  }
  return t(uiLang, "errFailed", { status, detail: suffix });
}

function messagesContainImage(messages) {
  return messages.some(
    (message) =>
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === "image_url"),
  );
}

function stripImages(messages) {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) {
      return message;
    }
    const text = message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n");
    return { ...message, content: text };
  });
}

function buildAuthHeaders(settings) {
  const headers = { "Content-Type": "application/json" };
  if (settings.aiApiKey) {
    headers.Authorization = `Bearer ${settings.aiApiKey}`;
  }
  return headers;
}

/**
 * Lightweight probe to verify Base URL, API key, and model name from Settings.
 */
export async function testConnection(settings) {
  const uiLang = resolveUiLang(settings.uiLanguage);
  if (!hasUsableCredentials(settings)) {
    throw new AIError(t(uiLang, "errNoKey"));
  }
  const endpoint = chatEndpoint(settings.aiBaseUrl, uiLang);
  const started = performance.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 18000);

  try {
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: buildAuthHeaders(settings),
        body: JSON.stringify({
          model: settings.aiModel || "deepseek-chat",
          messages: [{ role: "user", content: "Reply with OK only." }],
          max_tokens: 16,
          stream: false,
          temperature: 0,
        }),
      });
    } catch (error) {
      throw new AIError(t(uiLang, "errReach", { endpoint }), {
        detail: String(error?.message || error),
      });
    }

    if (!response.ok) {
      const detail = extractErrorDetail(await response.text().catch(() => ""));
      throw new AIError(friendlyError(uiLang, response.status, detail), {
        status: response.status,
        detail,
      });
    }

    const raw = await response.text();
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch {
      // ignore
    }
    const reply = json?.choices?.[0]?.message?.content ?? "";
    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    return { ok: true, latencyMs, reply: String(reply).trim() };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Sends a chat request and streams the answer back.
 */
export async function streamChat({ settings, messages, signal, onDelta, onNotice }) {
  const uiLang = resolveUiLang(settings.uiLanguage);
  if (!hasUsableCredentials(settings)) {
    throw new AIError(t(uiLang, "errNoKey"));
  }

  const attempt = async (payloadMessages) =>
    requestCompletion({
      settings,
      uiLang,
      messages: payloadMessages,
      signal,
      onDelta,
    });

  try {
    return await attempt(messages);
  } catch (error) {
    const imageFailure =
      error instanceof AIError &&
      error.status >= 400 &&
      error.status < 500 &&
      messagesContainImage(messages) &&
      /image|vision|media|multimodal|unsupported|invalid|content/i.test(
        `${error.detail || ""} ${error.message || ""}`,
      );

    if (imageFailure) {
      onNotice?.(t(uiLang, "errVisionFallback"));
      return attempt(stripImages(messages));
    }
    throw error;
  }
}

async function requestCompletion({ settings, uiLang, messages, signal, onDelta }) {
  const endpoint = chatEndpoint(settings.aiBaseUrl, uiLang);
  const body = {
    model: settings.aiModel || "deepseek-chat",
    messages,
    stream: Boolean(onDelta),
    temperature: 0.3,
  };

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      signal,
      headers: buildAuthHeaders(settings),
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw error;
    }
    throw new AIError(t(uiLang, "errReach", { endpoint }), {
      detail: String(error?.message || error),
    });
  }

  if (!response.ok) {
    const detail = extractErrorDetail(await response.text().catch(() => ""));
    throw new AIError(friendlyError(uiLang, response.status, detail), {
      status: response.status,
      detail,
    });
  }

  const contentType = response.headers.get("content-type") || "";
  if (response.body && contentType.includes("text/event-stream")) {
    return readEventStream(response, onDelta, uiLang);
  }

  // Gateways occasionally mislabel SSE payloads, so sniff the body.
  const raw = await response.text();
  if (/^\s*data:/.test(raw.trimStart())) {
    const parser = createSseParser(onDelta, uiLang);
    parser.push(raw);
    parser.flush();
    return parser.result();
  }

  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // fall through
  }
  const text = json?.choices?.[0]?.message?.content;
  if (typeof text !== "string") {
    throw new AIError(t(uiLang, "errEmpty"), {
      detail: raw.slice(0, 300),
    });
  }
  onDelta?.(text);
  return text;
}

function createSseParser(onDelta, uiLang) {
  let buffer = "";
  let full = "";

  const handleLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith("data:")) {
      return;
    }
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") {
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    if (parsed.error) {
      throw new AIError(parsed.error.message || t(uiLang, "errEmpty"));
    }
    const delta = parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.text ?? "";
    if (delta) {
      full += delta;
      onDelta?.(delta);
    }
  };

  return {
    push(chunk) {
      buffer += chunk;
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        handleLine(line);
      }
    },
    flush() {
      if (buffer) {
        handleLine(buffer);
        buffer = "";
      }
    },
    result() {
      if (!full.trim()) {
        throw new AIError(t(uiLang, "errEmpty"));
      }
      return full;
    },
  };
}

async function readEventStream(response, onDelta, uiLang) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onDelta, uiLang);

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    parser.push(decoder.decode(value, { stream: true }));
  }
  parser.push(decoder.decode());
  parser.flush();
  return parser.result();
}
