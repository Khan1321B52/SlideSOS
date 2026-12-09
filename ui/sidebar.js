/**
 * Right-hand chat sidebar with:
 * - One-click classroom / teacher preset switcher
 * - Cached, non-duplicating document context injection
 * - Zero-typing quick actions (Explain Current Page, Predict Teacher Questions, Capture Region)
 */

import { getConvertedNotes } from "./capture.js";
import { parseSources, sourceInstructions } from "./citations.js";
import { copyText, el, icon, renderMarkdown } from "./dom.js";
import {
  AIError,
  buildSystemPrompt,
  defaultExplainPrompt,
  defaultPredictPrompt,
  streamChat,
} from "./ai.js";
import { resolveUiLang, t } from "./i18n.js";
import { getActivePreset, normalizePresets } from "./presets.js";

/** WeakMap<PDFDocumentProxy, Map<number, string>> for fast cached page text extraction. */
const pageTextCache = new WeakMap();

async function getPageText(doc, pageNum) {
  let cache = pageTextCache.get(doc);
  if (!cache) {
    cache = new Map();
    pageTextCache.set(doc, cache);
  }
  if (cache.has(pageNum)) {
    return cache.get(pageNum);
  }
  try {
    const page = await doc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const text = textContent.items
      .map((item) => item.str || "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    cache.set(pageNum, text);
    return text;
  } catch {
    cache.set(pageNum, "");
    return "";
  }
}

async function extractDocumentContext(settings, activePages, pptViewer) {
  const mode = settings.contextMode || "auto";
  if (mode === "none") {
    return { text: "", chars: 0, pages: 0, mode: "none" };
  }

  const isPpt = Boolean(pptViewer?.isOpen());
  const doc = isPpt ? null : window.PDFViewerApplication?.pdfDocument;
  const totalPages = isPpt ? pptViewer.getPageCount() : doc?.numPages || 0;
  if (!totalPages) {
    return { text: "", chars: 0, pages: 0, mode: "none" };
  }

  const centerPage = activePages?.length
    ? activePages[0]
    : isPpt
      ? pptViewer.getCurrentPage()
      : Number(window.PDFViewerApplication?.page) || 1;

  const readOnePage = async (pageNum) => {
    if (isPpt) return pptViewer.getPageText(pageNum);
    const text = await getPageText(doc, pageNum);
    const notes = getConvertedNotes(doc, pageNum);
    return notes ? `${text}\n\n[Teacher Speaker Notes]\n${notes}`.trim() : text;
  };

  const extractPages = async (pages, limit) => {
    let text = "";
    let chars = 0;
    let nonEmptyPages = 0;
    const sources = new Map();
    for (const pageNum of pages) {
      const pageText = await readOnePage(pageNum);
      if (pageText) {
        const label = isPpt ? `Slide ${pageNum}` : `Page ${pageNum}`;
        text += `\n\n--- ${label} ---\n${pageText}`;
        chars += pageText.length;
        nonEmptyPages += 1;
        sources.set(pageNum, [pageText]);
      }
      if (limit && chars > limit) {
        return null;
      }
    }
    return { text: text.trim(), chars, pages: nonEmptyPages, sources };
  };

  if (mode === "auto") {
    const allPages = [];
    for (let i = 1; i <= totalPages; i += 1) {
      allPages.push(i);
    }
    const full = await extractPages(allPages, 60000);
    if (full) {
      return { ...full, mode: "auto" };
    }
  }

  const nearbyPages = [];
  const start = Math.max(1, centerPage - 5);
  const end = Math.min(totalPages, centerPage + 5);
  for (let i = start; i <= end; i += 1) {
    nearbyPages.push(i);
  }
  const nearby = await extractPages(nearbyPages, 0);
  return { ...nearby, mode: "nearby" };
}

function quoteSummary(quote, uiLang) {
  const bits = [];
  if (quote.isFullPage) {
    bits.push(t(uiLang, "sbQuotePageImage"));
  } else if (quote.image) {
    bits.push(t(uiLang, "sbQuoteImage"));
  }
  if (quote.text && !quote.isFullPage) {
    bits.push(t(uiLang, "sbQuoteText"));
  }
  if (quote.pages?.length) {
    bits.push(
      quote.pages.length === 1
        ? t(uiLang, "sbQuotePage", { page: quote.pages[0] })
        : t(uiLang, "sbQuotePages", { pages: quote.pages.join(", ") }),
    );
  }
  return bits.join(" · ");
}

export class ChatSidebar {
  constructor({
    getSettings,
    getPptViewer,
    onSelectPreset,
    onOpenPresets,
    onExplainPage,
    onPredictPage,
    onStartCapture,
  }) {
    this.getSettings = getSettings;
    this.getPptViewer = getPptViewer;
    this.onSelectPreset = onSelectPreset;
    this.onOpenPresets = onOpenPresets;
    this.onExplainPage = onExplainPage;
    this.onPredictPage = onPredictPage;
    this.onStartCapture = onStartCapture;

    /** Stores ONLY user/assistant conversation turns; system prompt + context are assembled per request. */
    this.conversation = [];
    this.pendingQuote = null;
    this.lastActivePages = [];
    this.streaming = false;
    this.abortController = null;
    this.mounted = false;
  }

  uiLang() {
    return resolveUiLang(this.getSettings()?.uiLanguage);
  }

  mount() {
    if (this.mounted) {
      return;
    }
    this.mounted = true;

    this.closeButton = el(
      "button",
      { class: "pe-icon-btn", type: "button", onclick: () => this.close() },
      [icon("close", { size: 16 })],
    );
    this.clearButton = el(
      "button",
      { class: "pe-icon-btn", type: "button", onclick: () => this.reset() },
      [icon("trash", { size: 15 })],
    );
    this.managePresetsButton = el(
      "button",
      {
        class: "pe-icon-btn pe-preset-edit-btn",
        type: "button",
        onclick: () => this.onOpenPresets?.(),
      },
      [icon("sliders", { size: 14 })],
    );

    this.subtitle = el("div", { class: "pe-sidebar-subtitle", text: "AI" });
    this.contextBadge = el("span", { class: "pe-context-badge" });

    this.presetSelect = el("select", { class: "pe-preset-select" });
    this.presetSelect.addEventListener("change", () => {
      this.onSelectPreset?.(this.presetSelect.value);
    });
    this.presetLabelEl = el("span", { class: "pe-preset-label" });

    this.presetBar = el("div", { class: "pe-preset-bar" }, [
      this.presetLabelEl,
      this.presetSelect,
      this.managePresetsButton,
    ]);

    this.quickExplainBtn = el(
      "button",
      {
        class: "pe-quick-chip pe-quick-chip-sos",
        type: "button",
        onclick: () => this.onExplainPage?.(),
      },
      [icon("bolt", { size: 13 }), el("span", { class: "pe-quick-label" })],
    );
    this.quickPredictBtn = el(
      "button",
      {
        class: "pe-quick-chip",
        type: "button",
        onclick: () => this.onPredictPage?.(),
      },
      [icon("target", { size: 13 }), el("span", { class: "pe-quick-label" })],
    );
    this.quickCaptureBtn = el(
      "button",
      {
        class: "pe-quick-chip",
        type: "button",
        onclick: () => this.onStartCapture?.(),
      },
      [icon("crop", { size: 13 }), el("span", { class: "pe-quick-label" })],
    );
    this.quickBar = el("div", { class: "pe-quick-bar" }, [
      this.quickExplainBtn,
      this.quickPredictBtn,
      this.quickCaptureBtn,
    ]);

    this.messagesEl = el("div", { class: "pe-messages" });

    this.textarea = el("textarea", {
      class: "pe-composer-input",
      rows: "1",
    });
    this.textarea.addEventListener("input", () => this.autoResize());
    this.textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.send(this.textarea.value);
      }
    });

    this.sendButton = el(
      "button",
      { class: "pe-send-btn", type: "button", onclick: () => this.onSendClick() },
      [icon("arrowUp", { size: 16 })],
    );
    this.composerHintEl = el("div", { class: "pe-composer-hint" });

    this.composer = el("div", { class: "pe-composer" }, [
      this.quickBar,
      el("div", { class: "pe-composer-box" }, [this.textarea, this.sendButton]),
      this.composerHintEl,
    ]);

    this.aside = el("aside", { class: "pe-sidebar", "aria-label": "SlideSOS assistant" }, [
      el("header", { class: "pe-sidebar-header" }, [
        el("div", { class: "pe-sidebar-heading" }, [
          el("span", { class: "pe-status-dot" }),
          el("div", { class: "pe-sidebar-titles" }, [
            el("div", { class: "pe-sidebar-title", text: "SlideSOS" }),
            el("div", { class: "pe-sidebar-meta-line" }, [this.subtitle, this.contextBadge]),
          ]),
        ]),
        el("div", { class: "pe-sidebar-actions" }, [this.clearButton, this.closeButton]),
      ]),
      this.presetBar,
      this.messagesEl,
      this.composer,
    ]);

    this.aside.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        this.close();
      }
    });

    document.body.append(this.aside);
    this.syncChrome();
    this.renderEmptyState();
  }

  syncChrome() {
    if (!this.mounted) {
      return;
    }
    const settings = this.getSettings();
    const lang = this.uiLang();
    const presets = normalizePresets(settings.presets);
    const active = getActivePreset(settings);

    this.subtitle.textContent = settings.aiModel || "AI";
    this.presetLabelEl.textContent = t(lang, "sbPresetLabel");
    this.managePresetsButton.title = t(lang, "sbManagePresets");
    this.clearButton.title = t(lang, "sbClear");
    this.closeButton.title = t(lang, "sbClose");
    this.textarea.placeholder = t(lang, "sbComposerPlaceholder");
    this.composerHintEl.textContent = t(lang, "sbComposerHint");

    this.quickExplainBtn.querySelector(".pe-quick-label").textContent = t(lang, "sbQuickExplainPage");
    this.quickPredictBtn.querySelector(".pe-quick-label").textContent = t(lang, "sbQuickPredict");
    this.quickCaptureBtn.querySelector(".pe-quick-label").textContent = t(lang, "sbQuickCapture");

    this.presetSelect.replaceChildren(
      ...presets.map((preset) =>
        el("option", { value: preset.id, selected: preset.id === active.id }, [preset.name]),
      ),
    );

    // Update context badge text based on current setting (PDF or PPT).
    const pptViewer = this.getPptViewer?.();
    const totalPages = pptViewer?.isOpen()
      ? pptViewer.getPageCount()
      : window.PDFViewerApplication?.pdfDocument?.numPages || 0;
    if (settings.contextMode === "none") {
      this.contextBadge.textContent = t(lang, "sbContextNone");
    } else if (settings.contextMode === "nearby") {
      this.contextBadge.textContent = t(lang, "sbContextNearby");
    } else if (totalPages > 0) {
      this.contextBadge.textContent = t(lang, "sbContextAuto", { pages: totalPages });
    } else {
      this.contextBadge.textContent = "";
    }

    if (this.conversation.length === 0 && !this.pendingQuote) {
      this.renderEmptyState();
    }
    this.updateSendButton();
  }

  renderEmptyState() {
    if (!this.mounted) {
      return;
    }
    const lang = this.uiLang();
    const active = getActivePreset(this.getSettings());
    this.messagesEl.replaceChildren(
      el("div", { class: "pe-empty-state" }, [
        el("div", { class: "pe-empty-icon" }, [icon("sparkle", { size: 22 })]),
        el("div", { class: "pe-empty-title", text: t(lang, "sbEmptyTitle") }),
        el("p", {
          class: "pe-empty-desc",
          text: t(lang, "sbEmptyDesc", { preset: active.name }),
        }),
      ]),
    );
  }

  onSendClick() {
    if (this.streaming) {
      this.abortController?.abort();
      return;
    }
    this.send(this.textarea.value);
  }

  autoResize() {
    this.textarea.style.height = "auto";
    this.textarea.style.height = `${Math.min(this.textarea.scrollHeight, 132)}px`;
  }

  open() {
    this.mount();
    this.syncChrome();
    this.aside.classList.add("pe-open");
    document.documentElement.classList.add("pe-sidebar-open");
  }

  close() {
    if (!this.mounted) {
      return;
    }
    this.abortController?.abort();
    this.abortController = null;
    this.streaming = false;
    this.aside.classList.remove("pe-open");
    document.documentElement.classList.remove("pe-sidebar-open");
  }

  isOpen() {
    return Boolean(this.mounted && this.aside.classList.contains("pe-open"));
  }

  /** Clears the conversation, optionally priming a fresh quote card. */
  reset({ quote = null } = {}) {
    this.mount();
    this.abortController?.abort();
    this.abortController = null;
    this.streaming = false;
    this.conversation = [];
    this.pendingQuote = quote;
    this.lastActivePages = quote?.pages || [];
    this.messagesEl.replaceChildren();

    if (quote) {
      this.messagesEl.append(this.renderQuote(quote));
    } else {
      this.renderEmptyState();
    }
    this.syncChrome();
    this.textarea.value = "";
    this.autoResize();
    this.textarea.focus();
  }

  renderQuote(quote) {
    const lang = this.uiLang();
    const parts = [
      el("div", { class: "pe-quote-meta", text: quoteSummary(quote, lang) }),
    ];
    if (quote.image) {
      parts.push(
        el("img", {
          class: "pe-quote-image",
          src: quote.image,
          alt: "Selected PDF region",
        }),
      );
    }
    if (quote.text) {
      parts.push(el("div", { class: "pe-quote-body", text: quote.text }));
    }
    return el("div", { class: "pe-quote-card" }, parts);
  }

  appendNotice(text) {
    this.messagesEl.append(el("div", { class: "pe-notice", text }));
  }

  appendUserBubble(text) {
    this.messagesEl.querySelector(".pe-empty-state")?.remove();
    this.messagesEl.append(
      el("div", { class: "pe-msg pe-msg-user" }, [
        el("div", { class: "pe-bubble", text }),
      ]),
    );
  }

  appendAssistantBubble() {
    const lang = this.uiLang();
    const settings = this.getSettings();
    const preset = getActivePreset(settings);
    const body = el("div", { class: "pe-bubble pe-markdown" });
    const author = el("div", {
      class: "pe-author",
      text: `${preset.badge} · ${settings.aiModel || "AI"}`,
    });

    const copyButton = el(
      "button",
      {
        class: "pe-copy-btn",
        type: "button",
        title: t(lang, "sbCopy"),
        onclick: async () => {
          const copied = await copyText(body.textContent || "");
          copyButton.replaceChildren(icon(copied ? "check" : "copy", { size: 13 }));
          copyButton.title = copied ? t(lang, "sbCopied") : t(lang, "sbCopy");
          setTimeout(() => {
            copyButton.replaceChildren(icon("copy", { size: 13 }));
            copyButton.title = t(lang, "sbCopy");
          }, 1400);
        },
      },
      [icon("copy", { size: 13 })],
    );

    const head = el("div", { class: "pe-msg-head" }, [author, copyButton]);
    const wrapper = el("div", { class: "pe-msg pe-msg-ai" }, [head, body]);
    this.messagesEl.append(wrapper);
    return { wrapper, body, author };
  }

  /** Builds OpenAI-style content for a user turn with optional slide quote/image/notes. */
  buildUserContent(quote, question, includeVision) {
    const parts = [];
    const textPieces = [];
    if (quote?.isFullPage && quote?.pages?.length) {
      const kind = quote.isPpt ? "PowerPoint Slide" : "PDF Slide";
      textPieces.push(`Current ${kind} (Page ${quote.pages[0]}):`);
    }
    if (quote?.text) {
      const label = quote.isFullPage ? "Slide text" : quote.pages?.length === 1
        ? `Selected passage (Page ${quote.pages[0]})` : "Selected slide passage";
      textPieces.push(`${label}:\n"""\n${quote.text.slice(0, 6000)}\n"""`);
    } else if (quote?.image) {
      textPieces.push("The user attached a screenshot from the current classroom slide.");
    }
    if (quote?.notes && !String(quote.text || "").includes(quote.notes)) {
      textPieces.push(`Teacher speaker notes for this slide:\n"""\n${quote.notes.slice(0, 2000)}\n"""`);
    }
    textPieces.push(question);
    parts.push({ type: "text", text: textPieces.join("\n\n") });

    if (quote?.image && includeVision) {
      parts.push({ type: "image_url", image_url: { url: quote.image } });
    }
    return parts.length === 1 ? parts[0].text : parts;
  }

  async send(rawText, { mode = "explain" } = {}) {
    if (this.streaming) {
      return;
    }
    const settings = this.getSettings();
    const preset = getActivePreset(settings);
    const trimmed = String(rawText || "").trim();
    const question =
      trimmed ||
      (mode === "predict"
        ? defaultPredictPrompt(settings, preset)
        : defaultExplainPrompt(settings, preset));

    const quote = this.pendingQuote;
    this.pendingQuote = null;
    if (quote?.pages?.length) {
      this.lastActivePages = quote.pages;
    }

    const userContent = this.buildUserContent(quote, question, settings.aiVision !== false);
    this.conversation.push({ role: "user", content: userContent });
    this.appendUserBubble(question);

    this.textarea.value = "";
    this.autoResize();

    await this.runCompletion(quote?.pages || this.lastActivePages, quote);
  }

  async runCompletion(activePages, quote) {
    const settings = this.getSettings();
    const preset = getActivePreset(settings);
    const lang = this.uiLang();

    const { wrapper, body } = this.appendAssistantBubble();
    const controller = new AbortController();
    this.abortController = controller;
    this.streaming = true;
    this.updateSendButton();
    body.classList.add("pe-streaming");
    body.append(el("div", { class: "pe-typing" }, [el("i"), el("i"), el("i")]));

    // Build fresh system message per request — never mutates or duplicates across follow-ups!
    let systemContent = buildSystemPrompt(settings, preset);
    const pptViewer = this.getPptViewer?.();
    const app = window.PDFViewerApplication;
    const deck = pptViewer?.isOpen() ? pptViewer.getDeck() : null;
    const pdf = deck ? null : app?.pdfDocument;
    const hasDoc = Boolean(deck || pdf);
    const sources = new Map();
    if (hasDoc) systemContent += "\n\n" + sourceInstructions;
    const page = quote?.pages?.[0];
    if (hasDoc && quote?.pages?.length === 1 && Number.isInteger(page) && page >= 1 &&
        page <= (deck ? pptViewer.getPageCount() : pdf.numPages)) {
      sources.set(page, [quote.text?.slice(0, 6000), quote.notes?.slice(0, 2000)].filter(Boolean));
    }
    try {
      const ctxResult = await extractDocumentContext(settings, activePages, pptViewer);
      if (ctxResult && ctxResult.chars > 0) {
        for (const [number, passages] of ctxResult.sources) {
          sources.set(number, [...(sources.get(number) || []), ...passages]);
        }
        systemContent += `\n\n--- Courseware Context (${ctxResult.mode}, ${ctxResult.pages} slides, ${ctxResult.chars} chars) ---\n${ctxResult.text}`;
        this.contextBadge.textContent =
          ctxResult.mode === "nearby"
            ? t(lang, "sbContextNearby")
            : t(lang, "sbContextAuto", { pages: ctxResult.pages });
      } else if (settings.contextMode !== "none" && hasDoc) {
        this.contextBadge.textContent = t(lang, "sbContextEmpty");
      }
    } catch (error) {
      console.warn("[SlideSOS] Context extraction failed", error);
    }

    const requestMessages = [
      { role: "system", content: systemContent },
      ...this.conversation,
    ];

    let answer = "";
    let frame = 0;

    const paint = () => {
      frame = 0;
      body.innerHTML = renderMarkdown(parseSources(answer, sources).body);
    };

    const finish = () => {
      const parsed = parseSources(answer, sources);
      body.innerHTML = renderMarkdown(parsed.body);
      if (parsed.body) this.conversation.push({ role: "assistant", content: parsed.body });
      if (!hasDoc || !parsed.body) return;
      const footer = el("div", { class: "pe-sources" }, [
        el("div", { text: t(lang, parsed.references.length ? "sbSourceTitle" : "sbSourceNone") }),
      ]);
      for (const ref of parsed.references) {
        const button = el("button", {
          type: "button", class: "pe-source-link", text: t(lang, "sbQuotePage", { page: ref.page }),
          onclick: () => {
            if (deck && pptViewer.isOpen() && pptViewer.getDeck() === deck) {
              pptViewer.scrollToPage(ref.page);
            } else if (pdf && !pptViewer?.isOpen() && app.pdfDocument === pdf) {
              app.page = ref.page;
            } else {
              button.disabled = true;
              button.textContent = t(lang, "sbSourceClosed");
            }
          },
        });
        footer.append(el("div", { class: "pe-source-row" }, [button, el("q", { text: ref.quote })]));
      }
      wrapper.append(footer);
    };

    try {
      const result = await streamChat({
        settings,
        messages: requestMessages,
        signal: controller.signal,
        onDelta: (chunk) => {
          if (!answer) {
            body.replaceChildren();
          }
          answer += chunk;
          if (!frame) {
            frame = requestAnimationFrame(paint);
          }
        },
        onNotice: (notice) => this.appendNotice(notice),
      });
      answer = result;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      body.classList.remove("pe-streaming");
      finish();
    } catch (error) {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      body.classList.remove("pe-streaming");
      if (error?.name === "AbortError") {
        if (answer) {
          finish();
        } else {
          wrapper.remove();
        }
      } else {
        const message =
          error instanceof AIError
            ? error.message
            : `Error: ${error?.message || error}`;
        body.innerHTML = "";
        body.append(el("div", { class: "pe-error", text: message }));
      }
    } finally {
      this.streaming = false;
      this.abortController = null;
      this.updateSendButton();
    }
  }

  updateSendButton() {
    if (!this.sendButton) {
      return;
    }
    const lang = this.uiLang();
    this.sendButton.replaceChildren(icon(this.streaming ? "stop" : "arrowUp", { size: 16 }));
    this.sendButton.title = this.streaming ? t(lang, "sbStop") : t(lang, "sbSend");
    this.sendButton.classList.toggle("pe-stopping", this.streaming);
    this.textarea.disabled = this.streaming;
  }

}
