import { ext, extensionUrl } from "../ui/compat.js";
import { el, icon } from "../ui/dom.js";
import { hasUsableCredentials } from "../ui/ai.js";
import { resolveUiLang, t } from "../ui/i18n.js";
import { getActivePreset } from "../ui/presets.js";
import { loadSettings } from "../ui/storage.js";

const VIEWER = "pdfjs/web/viewer.html";

const urlInput = document.getElementById("peUrlInput");
const hint = document.getElementById("peHint");
const openButton = document.getElementById("peOpenUrl");
const openFileButton = document.getElementById("peOpenFile");
const openSettingsButton = document.getElementById("peOpenSettings");
const openSampleButton = document.getElementById("peOpenSample");

document.getElementById("pePopupMark").append(icon("bolt", { size: 15 }));

let lang = resolveUiLang("auto");

function viewerUrl(params = {}) {
  const url = new URL(extensionUrl(VIEWER));
  url.searchParams.set("file", "");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function normalizeUrl(raw) {
  const value = raw.trim();
  if (!value) {
    return "";
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return value;
  }
  return `https://${value}`;
}

async function openInViewer(url) {
  await ext.tabs.create({ url });
  window.close();
}

async function initPopup() {
  const settings = await loadSettings();
  lang = resolveUiLang(settings.uiLanguage);
  const preset = getActivePreset(settings);

  document.getElementById("pePopupSub").textContent = t(lang, "popupSub");
  openFileButton.replaceChildren(
    icon("folder", { size: 15 }),
    el("span", { text: t(lang, "popupOpenLocal") }),
  );
  document.getElementById("peUrlLabel").textContent = t(lang, "popupUrlLabel");
  urlInput.placeholder = t(lang, "popupUrlPlaceholder");
  openButton.textContent = t(lang, "popupOpenBtn");
  openSettingsButton.textContent = t(lang, "popupSettings");
  openSampleButton.textContent = t(lang, "popupSample");
  document.getElementById("pePopupNote").textContent = t(lang, "popupNote");

  document.getElementById("peStatusPreset").textContent = t(lang, "popupStatusPreset", {
    name: preset.name,
  });

  const aiRow = document.getElementById("peStatusAiRow");
  if (hasUsableCredentials(settings)) {
    aiRow.replaceChildren(
      el("span", {
        class: "pe-popup-badge",
        text: t(lang, "popupStatusReady", { model: settings.aiModel || "AI" }),
      }),
    );
  } else {
    aiRow.replaceChildren(
      el(
        "button",
        {
          class: "pe-popup-warn-link",
          type: "button",
          onclick: () => openInViewer(viewerUrl({ settings: "1" })),
        },
        [t(lang, "popupStatusNoKey")],
      ),
    );
  }
}

openFileButton.addEventListener("click", () => {
  openInViewer(viewerUrl({ openFile: "1" }));
});

openButton.addEventListener("click", () => {
  const target = normalizeUrl(urlInput.value);
  if (!target) {
    hint.textContent = t(lang, "popupNeedLink");
    urlInput.focus();
    return;
  }
  if (!/^https?:|^file:/i.test(target)) {
    hint.textContent = t(lang, "popupOnlyHttp");
    return;
  }
  hint.textContent = "";
  openInViewer(viewerUrl({ url: target }));
});

urlInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    openButton.click();
  }
});

openSettingsButton.addEventListener("click", () => {
  openInViewer(viewerUrl({ settings: "1" }));
});

openSampleButton.addEventListener("click", () => {
  const sample = extensionUrl("pdfjs/web/compressed.tracemonkey-pldi-09.pdf");
  openInViewer(viewerUrl({ url: sample }));
});

/** Offers the current tab when it already points at a PDF. */
async function prefillFromActiveTab() {
  try {
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url || "";
    if (/^(https?|file):/i.test(url) && /\.(pdf|pptx|ppt)($|[?#])/i.test(url)) {
      urlInput.value = url;
      urlInput.select();
    }
  } catch {
    // Reading the active tab is optional.
  }
}

initPopup().catch(() => {});
prefillFromActiveTab();
