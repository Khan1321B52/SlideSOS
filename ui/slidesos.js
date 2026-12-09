/**
 * SlideSOS — viewer entry point (PDF + PPTX + PPT).
 *
 * Loaded by pdfjs/web/viewer.html after the stock PDF.js viewer has started.
 * Provides:
 *  - Unified support for PDF (via PDF.js) and PowerPoint (.pptx / legacy .ppt via PptViewer)
 *  - One-click classroom cold-call SOS answer (current slide + full deck context + speaker notes)
 *  - Advance cold-call question prediction & visual region capture for flowcharts/diagrams
 *  - Floating text selection toolbar (Translate / SOS Answer) across both PDF & PPT
 *  - Drag-and-drop & local file picker for .pdf, .pptx, .ppt
 */

import { el, icon, isEditableTarget } from "./dom.js";
import { ChatSidebar } from "./sidebar.js";
import { openSettingsPanel } from "./settings-panel.js";
import { createHotkeyManager, shortcutText } from "./shortcuts.js";
import { getTranslatePopup } from "./translate.js";
import { bindConvertedSlides, captureCurrentPage, startRegionCapture } from "./capture.js";
import { convertPresentation } from "./native-converter.js";
import { hasUsableCredentials } from "./ai.js";
import { extensionUrl } from "./compat.js";
import { resolveUiLang, t } from "./i18n.js";
import { getActivePreset } from "./presets.js";
import { parsePresentation } from "./ppt-parser.js";
import { PptViewer } from "./ppt-viewer.js";
import { loadSettings, readViewerParams, saveSettings, subscribeToSettings } from "./storage.js";

const params = readViewerParams();

let settings = null;
let sidebar = null;
let hotkeys = null;
let pptViewer = null;
let toolbarGroup = null;
let selectionBarEl = null;
let dropzoneOverlay = null;
let localFileInput = null;
let loadGeneration = 0;

function uiLang() {
  return resolveUiLang(settings?.uiLanguage);
}

function hasOpenDocument() {
  return Boolean(pptViewer?.isOpen() || window.PDFViewerApplication?.pdfDocument);
}

/* ------------------------------------------------------------------ utils */

function normalizeSelectionText(value) {
  return String(value || "")
    .replace(/\u00ad/g, "")
    .replace(/[ \t]*\n[ \t]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getSelectionInfo() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const text = normalizeSelectionText(selection.toString());
  if (!text) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return null;
  }
  const node = range.startContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;

  const inPdf = Boolean(element?.closest?.("#viewer"));
  const inPpt = Boolean(element?.closest?.("#pePptViewer"));
  if (!inPdf && !inPpt) {
    return null;
  }
  const page = element.closest(inPpt ? ".pe-ppt-page" : ".page");
  const pageNumber = Number(page?.dataset.pageNumber) || null;
  return {
    text,
    rect,
    pages: pageNumber ? [pageNumber] : [],
    isPpt: inPpt,
  };
}

let toastTimer = 0;

function showToast(message, { tone = "info" } = {}) {
  let toast = document.querySelector(".pe-toast");
  if (!toast) {
    toast = el("div", { class: "pe-toast", role: "status" });
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.classList.toggle("pe-toast-warn", tone === "warn");
  toast.classList.add("pe-toast-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("pe-toast-visible"), 3600);
}

/* ------------------------------------------------- local PDF / PPT opener */

function detectDeckKind(name = "", type = "") {
  const lower = String(name || "").toLowerCase();
  const mime = String(type || "").toLowerCase();
  if (mime === "application/pdf" || /\.pdf$/i.test(lower)) {
    return "pdf";
  }
  if (
    mime.includes("presentationml") ||
    /\.pptx$/i.test(lower)
  ) {
    return "pptx";
  }
  if (
    mime === "application/vnd.ms-powerpoint" ||
    /\.ppt$/i.test(lower)
  ) {
    return "ppt";
  }
  return "";
}

const COURSEWARE_TYPES = ".pdf,.pptx,.ppt,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint";

function ensureLocalFileInput() {
  if (localFileInput) {
    return localFileInput;
  }
  localFileInput = el("input", {
    type: "file",
    accept: COURSEWARE_TYPES,
    style: "display:none",
  });
  localFileInput.addEventListener("change", async () => {
    const file = localFileInput.files?.[0];
    localFileInput.value = "";
    if (file) {
      await openLocalFileObject(file);
    }
  });
  document.body.append(localFileInput);
  return localFileInput;
}

function pickLocalFile(event, pdfOnly = false) {
  const input = ensureLocalFileInput();
  input.accept = pdfOnly ? ".pdf,application/pdf" : COURSEWARE_TYPES;
  input.click();
}

async function convertOpenPresentation(deck, buffer) {
  const generation = loadGeneration;
  const isCurrent = () => generation === loadGeneration && pptViewer?.getDeck() === deck;
  if (!isCurrent()) return;
  const data = await convertPresentation(buffer, deck.format);
  if (!isCurrent()) return;
  const app = window.PDFViewerApplication;
  const filename = deck.title.replace(/\.(pptx?)$/i, "") + ".pdf";
  await app.open({ data, originalUrl: filename });
  if (!isCurrent() || !app.pdfDocument) return;
  const pdf = app.pdfDocument;
  const page = bindConvertedSlides(pdf, deck.slides, pptViewer.getCurrentPage());
  pptViewer.close();
  app.setTitleUsingUrl(filename);
  mountToolbarButtons();
  sidebar?.syncChrome();
  const restorePage = () => {
    if (page && generation === loadGeneration && app.pdfDocument === pdf) app.page = page;
  };
  if (app.isInitialViewSet) restorePage();
  else app.eventBus.on("documentinit", restorePage, { once: true });
}

function ensurePptViewer() {
  if (!pptViewer) {
    pptViewer = new PptViewer({
      getUiLang: () => uiLang(),
      onSlideSOS: (pageNumber) => runPageAction("explain", pageNumber).catch(() => {}),
      onSlidePredict: (pageNumber) => runPageAction("predict", pageNumber).catch(() => {}),
      onPageChange: () => sidebar?.syncChrome(),
      onOpenPdf: () => pickLocalFile(null, true),
    });
  }
  return pptViewer;
}

async function openPresentationBuffer(arrayBuffer, fileName, generation) {
  if (generation !== loadGeneration) return;
  const pill = showLoadingPill(t(uiLang(), "pptOpening"));
  try {
    const deck = await parsePresentation(arrayBuffer, fileName);
    const viewer = ensurePptViewer();
    if (generation !== loadGeneration) return;
    viewer.open(deck, () => convertOpenPresentation(deck, arrayBuffer));
    document.title = `${fileName} — SlideSOS`;
    hideEmptyDropzone();
    mountToolbarButtons();
    sidebar?.syncChrome();
    showToast(
      t(uiLang(), "toastPptOpened", {
        format: deck.format.toUpperCase(),
        pages: deck.slides.length,
        name: fileName,
      }),
    );
  } catch (error) {
    console.warn("[SlideSOS] could not parse presentation", error);
    showLoadError(fileName, error, { isPpt: true });
  } finally {
    pill.remove();
  }
}

async function openLocalFileObject(file) {
  if (!file) {
    return;
  }
  const kind = detectDeckKind(file.name, file.type);
  if (!kind) {
    showToast(t(uiLang(), "dropNotSupported"), { tone: "warn" });
    return;
  }

  const generation = ++loadGeneration;
  if (kind === "pptx" || kind === "ppt") {
    const buffer = await file.arrayBuffer();
    await openPresentationBuffer(buffer, file.name, generation);
    return;
  }

  // PDF mode — close PPT viewer if previously open
  if (pptViewer?.isOpen()) {
    pptViewer.close();
    mountToolbarButtons();
  }

  const app = window.PDFViewerApplication;
  if (!app) {
    return;
  }
  await app.initializedPromise;
  const pill = showLoadingPill();
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    if (generation !== loadGeneration) return;
    await app.open({ data, originalUrl: file.name });
    if (generation !== loadGeneration) return;
    document.title = `${file.name} — SlideSOS`;
    hideEmptyDropzone();
    mountToolbarButtons();
    sidebar?.syncChrome();
    showToast(t(uiLang(), "toastLocalOpened", { name: file.name }));
  } catch (error) {
    console.warn("[SlideSOS] could not open local PDF", error);
    showLoadError(file.name, error);
  } finally {
    pill.remove();
  }
}

function hideEmptyDropzone() {
  dropzoneOverlay?.remove();
  dropzoneOverlay = null;
}

function showEmptyDropzone() {
  if (hasOpenDocument()) {
    return;
  }
  hideEmptyDropzone();
  const lang = uiLang();
  const activePreset = getActivePreset(settings);

  const card = el("div", { class: "pe-drop-card" }, [
    el("div", { class: "pe-drop-mark" }, [icon("bolt", { size: 26 })]),
    el("div", { class: "pe-drop-brand", text: "SlideSOS" }),
    el("h1", { class: "pe-drop-title", text: t(lang, "dropTitle") }),
    el("p", { class: "pe-drop-sub", text: t(lang, "dropSub") }),
    el("div", { class: "pe-drop-preset-pill" }, [
      icon("sparkle", { size: 13 }),
      el("span", { text: t(lang, "popupStatusPreset", { name: activePreset.name }) }),
    ]),
    el("div", { class: "pe-drop-actions" }, [
      el(
        "button",
        { class: "pe-btn pe-btn-primary", type: "button", onclick: pickLocalFile },
        [icon("folder", { size: 15 }), el("span", { text: t(lang, "dropPickBtn") })],
      ),
      el(
        "button",
        {
          class: "pe-btn pe-btn-ghost",
          type: "button",
          onclick: () => {
            hideEmptyDropzone();
            const sample = extensionUrl("pdfjs/web/compressed.tracemonkey-pldi-09.pdf");
            loadSlideUrlIntoViewer(sample);
          },
        },
        [t(lang, "dropSampleBtn")],
      ),
      el(
        "button",
        {
          class: "pe-btn pe-btn-ghost",
          type: "button",
          onclick: () => openSettings({ initialTab: "general" }),
        },
        [t(lang, "dropSettingsBtn")],
      ),
    ]),
    el("p", { class: "pe-drop-hint", text: t(lang, "dropHint") }),
  ]);

  dropzoneOverlay = el("div", { class: "pe-dropzone" }, [card]);
  document.body.append(dropzoneOverlay);
}

function installGlobalDropHandler() {
  let dragDepth = 0;
  let banner = null;

  const showBanner = () => {
    if (!banner) {
      banner = el("div", { class: "pe-drop-banner" }, [
        icon("folder", { size: 18 }),
        el("span", { text: t(uiLang(), "dropActive") }),
      ]);
      document.body.append(banner);
    }
    banner.classList.add("pe-visible");
  };

  const hideBanner = () => {
    dragDepth = 0;
    banner?.classList.remove("pe-visible");
  };

  window.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) {
      return;
    }
    event.preventDefault();
    dragDepth += 1;
    showBanner();
  });

  window.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });

  window.addEventListener("dragleave", () => {
    if (dragDepth > 0) {
      dragDepth -= 1;
      if (dragDepth === 0) {
        hideBanner();
      }
    }
  });

  window.addEventListener("drop", async (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (!file) {
      hideBanner();
      return;
    }
    event.preventDefault();
    hideBanner();
    await openLocalFileObject(file);
  });
}

/* ----------------------------------------------------------- toolbar UI */

function mountToolbarButtons() {
  toolbarGroup?.remove();
  const lang = uiLang();

  const makeBtn = (id, iconName, title, onClick, { extraClass = "" } = {}) =>
    el(
      "button",
      {
        id,
        class: `pe-toolbar-button${extraClass ? ` ${extraClass}` : ""}`,
        type: "button",
        title,
        "aria-label": title,
        onclick: onClick,
      },
      [icon(iconName, { size: 16 })],
    );

  const openLocalBtn = makeBtn("peOpenLocalButton", "folder", t(lang, "tbOpenLocal"), pickLocalFile);
  const explainPageBtn = makeBtn(
    "peExplainPageButton",
    "bolt",
    t(lang, "tbExplainPage", { shortcut: shortcutText(settings.shortcuts.explainPage) }),
    actionExplainPage,
    { extraClass: "pe-toolbar-sos" },
  );
  const captureBtn = makeBtn(
    "peCaptureButton",
    "crop",
    t(lang, "tbCapture", { shortcut: shortcutText(settings.shortcuts.answer) }),
    actionAnswer,
  );
  const sidebarBtn = makeBtn("peSidebarButton", "sidebar", t(lang, "tbSidebar"), toggleSidebar);
  const settingsBtn = makeBtn("peSettingsButton", "gear", t(lang, "tbSettings"), () => openSettings());

  toolbarGroup = el("div", { class: "pe-toolbar-group", id: "peToolbarGroup" }, [
    openLocalBtn,
    explainPageBtn,
    captureBtn,
    sidebarBtn,
    settingsBtn,
  ]);

  if (pptViewer?.isOpen() && pptViewer.getToolbarSlot()) {
    toolbarGroup.classList.add("pe-toolbar-group-ppt");
    pptViewer.getToolbarSlot().replaceChildren(toolbarGroup);
    return;
  }

  const right = document.getElementById("toolbarViewerRight");
  if (right) {
    right.prepend(toolbarGroup);
  } else {
    toolbarGroup.classList.add("pe-toolbar-group-floating");
    document.body.append(toolbarGroup);
  }
}

function openSettings({ focusApiKey = false, initialTab = "general" } = {}) {
  openSettingsPanel({
    settings,
    focusApiKey: focusApiKey || (!hasUsableCredentials(settings) && initialTab === "general"),
    initialTab,
    onToast: (msg) => showToast(msg),
    onSave: async (next) => {
      settings = await saveSettings({
        ...next,
        apiKeyPromptDismissed: next.aiApiKey ? false : settings.apiKeyPromptDismissed,
      });
      showToast(t(uiLang(), "toastSaved"));
      mountToolbarButtons();
      sidebar?.syncChrome();
      if (dropzoneOverlay) {
        showEmptyDropzone();
      }
    },
  });
}

/* ------------------------------------------------- selection floating bar */

function hideSelectionBar() {
  selectionBarEl?.classList.remove("pe-open");
}

function ensureSelectionBar() {
  if (selectionBarEl) {
    return selectionBarEl;
  }
  const translateBtn = el(
    "button",
    {
      class: "pe-selbar-btn",
      type: "button",
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => {
        hideSelectionBar();
        actionTranslate();
      },
    },
    [icon("translate", { size: 13 }), el("span", { class: "pe-selbar-translate-lbl" })],
  );

  const explainBtn = el(
    "button",
    {
      class: "pe-selbar-btn pe-selbar-primary",
      type: "button",
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => {
        hideSelectionBar();
        actionExplain();
      },
    },
    [icon("bolt", { size: 13 }), el("span", { class: "pe-selbar-explain-lbl" })],
  );

  selectionBarEl = el("div", { class: "pe-selbar", role: "toolbar" }, [translateBtn, explainBtn]);
  document.body.append(selectionBarEl);
  return selectionBarEl;
}

function showSelectionBar(rect) {
  if (!settings?.selectionBar) {
    return;
  }
  const bar = ensureSelectionBar();
  const lang = uiLang();
  const activePreset = getActivePreset(settings);
  bar.querySelector(".pe-selbar-translate-lbl").textContent = t(lang, "selTranslate");
  bar.querySelector(".pe-selbar-explain-lbl").textContent = `${t(lang, "selExplain")} · ${activePreset.badge}`;

  bar.style.left = "0px";
  bar.style.top = "0px";
  bar.classList.add("pe-open");
  const box = bar.getBoundingClientRect();

  const margin = 10;
  let left = rect.left + rect.width / 2 - box.width / 2;
  left = Math.max(margin, Math.min(window.innerWidth - box.width - margin, left));

  let top = rect.top - box.height - 10;
  if (top < 46) {
    top = Math.min(window.innerHeight - box.height - margin, rect.bottom + 10);
  }
  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(top)}px`;
}

function installSelectionBarListeners() {
  let timer = 0;

  const update = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (
        !settings?.selectionBar ||
        document.querySelector(".pe-overlay") ||
        document.querySelector(".pe-capture-layer")
      ) {
        hideSelectionBar();
        return;
      }
      const info = getSelectionInfo();
      if (info && info.text.length >= 2) {
        showSelectionBar(info.rect);
      } else {
        hideSelectionBar();
      }
    }, 90);
  };

  document.addEventListener("pointerup", (event) => {
    if (event.target?.closest?.(".pe-selbar")) {
      return;
    }
    update();
  });

  document.addEventListener("pointerdown", (event) => {
    if (!event.target?.closest?.(".pe-selbar")) {
      hideSelectionBar();
    }
  });

  document.addEventListener(
    "scroll",
    () => {
      hideSelectionBar();
    },
    true,
  );
}

/* ---------------------------------------------------------------- actions */

function hintMissingSelection(action) {
  const shortcut = shortcutText(settings.shortcuts[action]);
  showToast(t(uiLang(), "toastSelectFirst", { shortcut }), { tone: "warn" });
}

function actionTranslate() {
  const selection = getSelectionInfo();
  if (!selection) {
    hintMissingSelection("translate");
    return;
  }
  getTranslatePopup().show({
    anchorRect: selection.rect,
    text: selection.text,
    target: settings.translateLanguage,
  });
}

function requireCredentials() {
  if (hasUsableCredentials(settings)) {
    return true;
  }
  openSettings({ focusApiKey: true, initialTab: "general" });
  showToast(t(uiLang(), "toastNeedKey"), { tone: "warn" });
  return false;
}

function toggleSidebar() {
  const panel = ensureSidebar();
  if (panel.isOpen()) {
    panel.close();
  } else {
    panel.open();
  }
}

function actionExplain() {
  const selection = getSelectionInfo();
  if (!selection) {
    hintMissingSelection("explain");
    return;
  }
  if (!requireCredentials()) {
    return;
  }
  getTranslatePopup().hide();
  hideSelectionBar();
  ensureSidebar().reset({ quote: { text: selection.text, pages: selection.pages, isPpt: selection.isPpt } });
  sidebar.open();
  sidebar.send("", { mode: "explain" }).catch(() => {});
}

async function actionAnswer() {
  if (!requireCredentials()) {
    return;
  }
  if (!hasOpenDocument()) {
    showToast(t(uiLang(), "toastNoDoc"), { tone: "warn" });
    return;
  }
  getTranslatePopup().hide();
  hideSelectionBar();

  const pptStages = pptViewer?.isOpen() ? await pptViewer.buildVisibleStageCanvases() : null;
  startRegionCapture({
    uiLang: uiLang(),
    pptStages,
    onComplete: ({ image, text, pages, autoSend, isPpt }) => {
      ensureSidebar().reset({ quote: { text, image, pages, isPpt } });
      sidebar.open();
      if (autoSend) {
        sidebar.send("", { mode: "explain" }).catch(() => {});
      } else {
        sidebar.textarea?.focus();
      }
    },
    onCancel: () => showToast(t(uiLang(), "capCancelled")),
  });
}

async function runPageAction(mode = "explain", pageNumber = null) {
  if (!requireCredentials()) {
    return;
  }
  if (!hasOpenDocument()) {
    showToast(t(uiLang(), "toastNoDoc"), { tone: "warn" });
    return;
  }
  getTranslatePopup().hide();
  hideSelectionBar();
  const captured = await captureCurrentPage({
    includeImage: settings.aiVision !== false,
    pptViewer,
    pageNumber,
  });
  if (!captured) {
    showToast(t(uiLang(), "toastPageCaptureFail"), { tone: "warn" });
    return;
  }
  ensureSidebar().reset({ quote: captured });
  sidebar.open();
  sidebar.send("", { mode }).catch(() => {});
}

function actionExplainPage() {
  runPageAction("explain").catch(() => {});
}

function actionPredictPage() {
  runPageAction("predict").catch(() => {});
}

function ensureSidebar() {
  if (!sidebar) {
    sidebar = new ChatSidebar({
      getSettings: () => settings,
      getPptViewer: () => pptViewer,
      onSelectPreset: async (presetId) => {
        settings = await saveSettings({ ...settings, activePresetId: presetId });
        const active = getActivePreset(settings);
        showToast(t(uiLang(), "toastPresetSwitched", { name: active.name }));
        sidebar.syncChrome();
        if (dropzoneOverlay) {
          showEmptyDropzone();
        }
      },
      onOpenPresets: () => openSettings({ initialTab: "presets" }),
      onExplainPage: () => actionExplainPage(),
      onPredictPage: () => actionPredictPage(),
      onStartCapture: () => {
        actionAnswer().catch(() => {});
      },
    });
  }
  return sidebar;
}

/* ----------------------------------------------------------- slide loader */

function showLoadingPill(label = "") {
  document.getElementById("peLoading")?.remove();
  const text = label || (uiLang() === "zh" ? "正在打开课件…" : "Opening slides…");
  const pill = el("div", { class: "pe-loading", id: "peLoading" }, [
    el("span", { class: "pe-spinner" }),
    el("span", { text }),
  ]);
  document.body.append(pill);
  return pill;
}

function showLoadError(url, error, { isPpt = false } = {}) {
  document.getElementById("peLoading")?.remove();
  const message = String(error?.message || error || "Unknown error");
  const isZh = uiLang() === "zh";

  const close = () => overlay.remove();
  const retry = () => {
    close();
    if (!isPpt) {
      loadSlideUrlIntoViewer(url);
    }
  };

  const hintText = isPpt
    ? t(uiLang(), "pptExportSteps")
    : isZh
      ? "如果这是本地文件或需要登录的链接，建议先下载后直接把 .pdf / .pptx / .ppt 拖进本窗口即可立即打开。"
      : "If this requires sign-in or is a local file, download it and drag the .pdf / .pptx / .ppt straight into this window.";

  const overlay = el("div", { class: "pe-overlay pe-overlay-error" }, [
    el("div", { class: "pe-modal pe-modal-small", role: "alertdialog" }, [
      el("header", { class: "pe-modal-header" }, [
        el("div", {}, [
          el("h2", { class: "pe-modal-title", text: isZh ? "无法打开此课件" : "Could not open slides" }),
          el("p", {
            class: "pe-modal-subtitle",
            text: isZh ? "SlideSOS 未能加载该文件。" : "SlideSOS could not load the file.",
          }),
        ]),
      ]),
      el("div", { class: "pe-modal-body" }, [
        el("pre", { class: "pe-error-detail", text: message }),
        el("p", { class: "pe-section-note", text: hintText }),
      ]),
      el("footer", { class: "pe-modal-footer" }, [
        el(
          "button",
          {
            class: "pe-btn pe-btn-ghost",
            type: "button",
            onclick: () => {
              close();
              pickLocalFile();
            },
          },
          [t(uiLang(), "dropPickBtn")],
        ),
        el("div", { class: "pe-spacer" }),
        el("button", { class: "pe-btn pe-btn-ghost", type: "button", onclick: close }, [t(uiLang(), "setCancel")]),
        !isPpt
          ? el("button", { class: "pe-btn pe-btn-primary", type: "button", onclick: retry }, [isZh ? "重试" : "Retry"])
          : null,
      ]),
    ]),
  ]);
  document.body.append(overlay);
}

/** Loads a PDF or PPT/PPTX URL into the appropriate viewer. */
async function loadSlideUrlIntoViewer(url) {
  const generation = ++loadGeneration;
  const cleanPath = String(url || "").split("#")[0].split("?")[0];
  const isPptUrl = /\.(pptx|ppt)$/i.test(cleanPath);

  if (isPptUrl) {
    const pill = showLoadingPill(t(uiLang(), "pptOpening"));
    try {
      const response = await fetch(url, { credentials: "include" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }
      const buffer = await response.arrayBuffer();
      pill.remove();
      const fileName = decodeURIComponent(cleanPath.split("/").pop() || "slides.pptx");
      await openPresentationBuffer(buffer, fileName, generation);
    } catch (error) {
      pill.remove();
      console.warn("[SlideSOS] could not fetch PPT URL", error);
      showLoadError(url, error, { isPpt: true });
    }
    return;
  }

  if (pptViewer?.isOpen()) {
    pptViewer.close();
    mountToolbarButtons();
  }

  const app = window.PDFViewerApplication;
  if (!app) {
    return;
  }
  await app.initializedPromise;
  const pill = showLoadingPill();

  try {
    await app.open({ url, withCredentials: true, originalUrl: url });
    pill.remove();
    hideEmptyDropzone();
    sidebar?.syncChrome();
    return;
  } catch (firstError) {
    console.debug("[SlideSOS] direct load failed, retrying with fetch", firstError);
  }

  try {
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    const data = new Uint8Array(await response.arrayBuffer());
    await app.open({ data, originalUrl: url });
    pill.remove();
    hideEmptyDropzone();
    sidebar?.syncChrome();
  } catch (error) {
    console.warn("[SlideSOS] could not load PDF", error);
    showLoadError(url, error);
  }
}

/* ------------------------------------------------------------------ setup */

async function waitForViewer() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (window.PDFViewerApplication) {
      await window.PDFViewerApplication.initializedPromise;
      return window.PDFViewerApplication;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The PDF.js viewer did not start.");
}

async function boot() {
  settings = await loadSettings();
  subscribeToSettings((next) => {
    settings = next;
    mountToolbarButtons();
    sidebar?.syncChrome();
    if (dropzoneOverlay) {
      showEmptyDropzone();
    }
  });

  mountToolbarButtons();
  installSelectionBarListeners();
  installGlobalDropHandler();

  hotkeys = createHotkeyManager({
    getShortcuts: () => settings.shortcuts,
    handler: (action) => {
      try {
        if (action === "translate") {
          actionTranslate();
        } else if (action === "explain") {
          actionExplain();
        } else if (action === "answer") {
          actionAnswer().catch(() => {});
        } else if (action === "explainPage") {
          actionExplainPage();
        }
      } catch (error) {
        console.error("[SlideSOS] action failed", error);
        showToast(String(error?.message || error), { tone: "warn" });
      }
    },
  });

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") {
        return;
      }
      if (document.querySelector(".pe-overlay")) {
        return;
      }
      if (sidebar?.isOpen() && !document.documentElement.hasAttribute("data-pe-hotkeys-paused")) {
        sidebar.close();
      }
    },
    true,
  );

  const app = await waitForViewer();

  // Hide empty dropzone whenever the user opens a file via stock PDF.js UI too.
  app.eventBus?.on("fileinputchange", () => {
    ++loadGeneration;
    if (pptViewer?.isOpen()) {
      pptViewer.close();
      mountToolbarButtons();
    }
  });
  app.eventBus?.on("documentloaded", () => {
    hideEmptyDropzone();
    sidebar?.syncChrome();
  });

  if (params.pdfUrl) {
    await loadSlideUrlIntoViewer(params.pdfUrl);
  } else {
    showEmptyDropzone();
  }

  if (params.openSettings) {
    openSettings({ initialTab: params.settingsTab || "general" });
    return;
  }

  // First run: ask for the API key straight away, once.
  if (!hasUsableCredentials(settings) && !settings.apiKeyPromptDismissed) {
    try {
      settings = await saveSettings({ ...settings, apiKeyPromptDismissed: true });
    } catch (error) {
      console.warn("[SlideSOS] could not remember the key prompt", error);
    }
    openSettings({ focusApiKey: true, initialTab: "general" });
  }
}

boot().catch((error) => {
  console.error("[SlideSOS] boot failed", error);
});

export { sidebar, hotkeys, pptViewer, isEditableTarget };
