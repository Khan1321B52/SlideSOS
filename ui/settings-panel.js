/**
 * Tabbed Settings dialog:
 *  1) General & AI (languages, platform presets, context mode, API key + Test Connection, vision)
 *  2) Course / Teacher Presets (edit, add, delete, share JSON without API key, import JSON)
 *  3) Shortcuts & Interaction (floating selection bar toggle, 4 customizable shortcuts)
 */

import { copyText, el, icon } from "./dom.js";
import { LANGUAGES } from "./languages.js";
import { DEFAULT_SETTINGS, PLATFORMS } from "./storage.js";
import { testConnection } from "./ai.js";
import { resolveUiLang, t } from "./i18n.js";
import {
  BUILTIN_PRESETS,
  clonePreset,
  createBlankPreset,
  exportPresetsPayload,
  normalizePresets,
  parseImportedPresets,
} from "./presets.js";
import {
  modifierLabel,
  normalizeShortcut,
  shortcutFromEvent,
  shortcutParts,
  shortcutsEqual,
} from "./shortcuts.js";

function cloneSettings(settings) {
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    presets: normalizePresets(settings?.presets).map(clonePreset),
    shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...(settings?.shortcuts || {}) },
  };
}

function select(options, value, onChange, className = "pe-select") {
  const node = el(
    "select",
    { class: className },
    options.map((option) =>
      el("option", { value: option.value, selected: option.value === value }, [option.label]),
    ),
  );
  node.addEventListener("change", () => onChange(node.value));
  return node;
}

function shortcutChips(shortcut, lang) {
  const parts = shortcutParts(shortcut);
  if (!parts.length) {
    return [el("span", { class: "pe-shortcut-empty", text: t(lang, "setScNotSet") })];
  }
  return parts.map((part) => el("kbd", { class: "pe-chip", text: part }));
}

export function openSettingsPanel({
  settings,
  onSave,
  onToast,
  focusApiKey = false,
  initialTab = "general",
}) {
  const draft = cloneSettings(settings);
  let activeTab = ["general", "presets", "shortcuts"].includes(initialTab)
    ? initialTab
    : "general";
  let editingPresetId = draft.activePresetId || draft.presets[0].id;
  let importOpen = false;
  let recorderCleanup = null;
  let keyInputRef = null;
  let keyRowRef = null;
  let testStatus = null; // { ok: boolean, text: string }

  const lang = () => resolveUiLang(draft.uiLanguage);

  const warning = el("div", { class: "pe-warn", hidden: true });
  const modalBody = el("div", { class: "pe-modal-body" });
  const tabsBar = el("div", { class: "pe-tabs", role: "tablist" });
  const titleEl = el("h2", { class: "pe-modal-title" });
  const subtitleEl = el("p", { class: "pe-modal-subtitle" });

  const close = () => {
    recorderCleanup?.();
    overlay.remove();
    document.removeEventListener("keydown", onOverlayKeyDown, true);
    document.documentElement.removeAttribute("data-pe-hotkeys-paused");
  };

  const showWarning = (message) => {
    warning.textContent = message;
    warning.hidden = !message;
  };

  const row = (label, control, hint) =>
    el("div", { class: "pe-row" }, [
      el("div", { class: "pe-row-label" }, [
        el("span", { text: label }),
        hint ? el("span", { class: "pe-row-hint", text: hint }) : null,
      ]),
      control,
    ]);

  const makeSwitch = (checked, onToggle, title = "") => {
    const btn = el("button", {
      class: `pe-switch${checked ? " pe-on" : ""}`,
      type: "button",
      role: "switch",
      "aria-checked": String(checked),
      title,
    });
    btn.append(el("span", { class: "pe-switch-knob" }));
    btn.addEventListener("click", () => {
      const next = !btn.classList.contains("pe-on");
      btn.classList.toggle("pe-on", next);
      btn.setAttribute("aria-checked", String(next));
      onToggle(next);
    });
    return btn;
  };

  const shortcutRowsConfig = () => {
    const l = lang();
    return [
      { action: "translate", label: t(l, "setScTranslate") },
      { action: "explain", label: t(l, "setScExplain") },
      { action: "answer", label: t(l, "setScAnswer") },
      { action: "explainPage", label: t(l, "setScExplainPage") },
    ];
  };

  const shortcutButton = (item) => {
    const l = lang();
    const button = el("button", {
      class: "pe-shortcut-btn",
      type: "button",
      title: t(l, "setScNote"),
    });
    const paint = () => button.replaceChildren(...shortcutChips(draft.shortcuts[item.action], lang()));

    const startRecording = () => {
      recorderCleanup?.();
      showWarning("");
      button.classList.add("pe-recording");
      button.replaceChildren(el("span", { class: "pe-recording-text", text: t(lang(), "setScPress") }));

      let pressedOther = false;
      let pendingModifier = null;

      const onKeyDown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          stop();
          paint();
          return;
        }
        event.preventDefault();
        event.stopPropagation();

        const candidate = shortcutFromEvent(event);
        if (!candidate) {
          return;
        }
        if (!candidate.code) {
          pendingModifier = candidate;
          button.replaceChildren(
            ...candidate.mods.map((mod) => el("kbd", { class: "pe-chip", text: modifierLabel(mod) })),
          );
          return;
        }
        pressedOther = true;
        apply(candidate);
      };

      const onKeyUp = (event) => {
        if (!pendingModifier || pressedOther) {
          return;
        }
        const modCode = event.code;
        const mod = modCode.startsWith("Shift")
          ? "shift"
          : modCode.startsWith("Control")
            ? "ctrl"
            : modCode.startsWith("Alt")
              ? "alt"
              : modCode.startsWith("Meta")
                ? "meta"
                : null;
        if (mod && pendingModifier.mods.includes(mod)) {
          event.preventDefault();
          event.stopPropagation();
          apply(pendingModifier);
        }
      };

      const apply = (candidate) => {
        const rows = shortcutRowsConfig();
        const conflict = rows.find(
          (other) => other.action !== item.action && shortcutsEqual(draft.shortcuts[other.action], candidate),
        );
        if (conflict) {
          showWarning(t(lang(), "setScConflict", { label: conflict.label }));
          stop();
          paint();
          return;
        }
        draft.shortcuts[item.action] = normalizeShortcut(candidate);
        stop();
        paint();
      };

      const stop = () => {
        document.removeEventListener("keydown", onKeyDown, true);
        document.removeEventListener("keyup", onKeyUp, true);
        button.classList.remove("pe-recording");
        recorderCleanup = null;
      };

      document.addEventListener("keydown", onKeyDown, true);
      document.addEventListener("keyup", onKeyUp, true);
      recorderCleanup = () => {
        stop();
        paint();
      };
    };

    button.addEventListener("click", () => {
      if (recorderCleanup) {
        recorderCleanup();
        return;
      }
      startRecording();
    });

    paint();
    return button;
  };

  const buildGeneralTab = () => {
    const l = lang();
    const uiLangRow = row(
      t(l, "setUiLang"),
      select(
        [
          { value: "auto", label: t(l, "setUiLangAuto") },
          { value: "zh-CN", label: "中文（简体）" },
          { value: "en", label: "English" },
        ],
        draft.uiLanguage,
        (value) => {
          draft.uiLanguage = value;
          refreshAll();
        },
      ),
    );

    const languageRow = row(
      t(l, "setAiLang"),
      select(
        LANGUAGES.map((language) => ({ value: language.code, label: language.label })),
        draft.aiLanguage,
        (value) => {
          draft.aiLanguage = value;
        },
      ),
    );

    const translationRow = row(
      t(l, "setTransLang"),
      select(
        LANGUAGES.map((language) => ({ value: language.code, label: language.label })),
        draft.translateLanguage,
        (value) => {
          draft.translateLanguage = value;
        },
      ),
    );

    const activePlatform = PLATFORMS.find((p) => p.id === draft.aiPlatform) || PLATFORMS[0];
    const platformHintEl = el("p", {
      class: "pe-platform-hint",
      text: l === "en" ? activePlatform.hintEn : activePlatform.hintZh,
    });

    const baseUrlInput = el("input", {
      class: "pe-input",
      type: "url",
      spellcheck: "false",
      placeholder: "https://api.deepseek.com/v1",
      value: draft.aiBaseUrl,
    });
    baseUrlInput.addEventListener("input", () => {
      draft.aiBaseUrl = baseUrlInput.value;
    });

    const modelInput = el("input", {
      class: "pe-input",
      type: "text",
      spellcheck: "false",
      placeholder: "deepseek-chat",
      value: draft.aiModel,
    });
    modelInput.addEventListener("input", () => {
      draft.aiModel = modelInput.value;
    });

    const platformSelect = select(
      PLATFORMS.map((platform) => ({ value: platform.id, label: platform.label })),
      draft.aiPlatform,
      (value) => {
        draft.aiPlatform = value;
        const preset = PLATFORMS.find((platform) => platform.id === value);
        if (preset) {
          if (preset.baseUrl) {
            draft.aiBaseUrl = preset.baseUrl;
          }
          if (preset.defaultModel) {
            draft.aiModel = preset.defaultModel;
          }
          baseUrlInput.value = draft.aiBaseUrl;
          modelInput.value = draft.aiModel;
          platformHintEl.textContent = l === "en" ? preset.hintEn : preset.hintZh;
        }
        testStatus = null;
        testResultEl.hidden = true;
      },
    );

    const keyInput = el("input", {
      class: "pe-input",
      type: "password",
      spellcheck: "false",
      autocomplete: "off",
      placeholder: "sk-…",
      value: draft.aiApiKey,
    });
    keyInput.addEventListener("input", () => {
      draft.aiApiKey = keyInput.value;
      keyInput.classList.remove("pe-attention");
    });
    keyInputRef = keyInput;

    const revealButton = el(
      "button",
      {
        class: "pe-input-addon",
        type: "button",
        onclick: () => {
          const revealed = keyInput.type === "text";
          keyInput.type = revealed ? "password" : "text";
          revealButton.textContent = revealed ? t(l, "setShow") : t(l, "setHide");
        },
      },
      [t(l, "setShow")],
    );

    const testResultEl = el("div", {
      class: `pe-test-result${testStatus ? (testStatus.ok ? " pe-test-ok" : " pe-test-err") : ""}`,
      text: testStatus?.text || "",
      hidden: !testStatus,
    });

    const testButton = el(
      "button",
      {
        class: "pe-btn pe-btn-ghost pe-btn-sm",
        type: "button",
        onclick: async () => {
          testButton.disabled = true;
          testButton.textContent = t(l, "setTesting");
          testResultEl.hidden = true;
          try {
            const res = await testConnection(draft);
            testStatus = { ok: true, text: t(l, "setTestOk", { ms: res.latencyMs }) };
          } catch (error) {
            testStatus = { ok: false, text: String(error?.message || error) };
          } finally {
            testButton.disabled = false;
            testButton.textContent = t(l, "setTestBtn");
            testResultEl.textContent = testStatus.text;
            testResultEl.className = `pe-test-result ${testStatus.ok ? "pe-test-ok" : "pe-test-err"}`;
            testResultEl.hidden = false;
          }
        },
      },
      [t(l, "setTestBtn")],
    );

    const apiKeyRow = row(
      t(l, "setApiKey"),
      el("div", { class: "pe-key-controls" }, [
        el("div", { class: "pe-input-group" }, [keyInput, revealButton]),
        testButton,
      ]),
      draft.aiApiKey ? t(l, "setApiKeyHintSaved") : t(l, "setApiKeyHintEmpty"),
    );
    keyRowRef = apiKeyRow;

    const contextModeRow = row(
      t(l, "setContextMode"),
      select(
        [
          { value: "auto", label: t(l, "setCtxAuto") },
          { value: "nearby", label: t(l, "setCtxNearby") },
          { value: "none", label: t(l, "setCtxNone") },
        ],
        draft.contextMode,
        (value) => {
          draft.contextMode = value;
        },
      ),
      t(l, "setContextHint"),
    );

    const visionToggle = makeSwitch(
      draft.aiVision,
      (value) => {
        draft.aiVision = value;
      },
      t(l, "setVisionHint"),
    );

    return [
      el("section", { class: "pe-section" }, [
        el("div", { class: "pe-section-title", text: t(l, "setSecAi") }),
        row(t(l, "setPlatform"), platformSelect),
        platformHintEl,
        row(t(l, "setBaseUrl"), baseUrlInput, t(l, "setBaseUrlHint")),
        row(t(l, "setModel"), modelInput),
        apiKeyRow,
        testResultEl,
        contextModeRow,
        row(t(l, "setVision"), visionToggle, t(l, "setVisionHint")),
      ]),
      el("section", { class: "pe-section" }, [
        el("div", { class: "pe-section-title", text: t(l, "setSecLang") }),
        uiLangRow,
        languageRow,
        translationRow,
      ]),
    ];
  };

  const buildPresetsTab = () => {
    const l = lang();
    let current = draft.presets.find((p) => p.id === editingPresetId) || draft.presets[0];
    editingPresetId = current.id;

    const presetSelector = select(
      draft.presets.map((p) => ({
        value: p.id,
        label: p.id === draft.activePresetId ? `★ ${p.name}` : p.name,
      })),
      current.id,
      (value) => {
        editingPresetId = value;
        draft.activePresetId = value;
        refreshAll();
      },
      "pe-select pe-select-wide",
    );

    const addBtn = el(
      "button",
      {
        class: "pe-btn pe-btn-ghost pe-btn-sm",
        type: "button",
        onclick: () => {
          const created = createBlankPreset(draft.presets.length);
          draft.presets.push(created);
          editingPresetId = created.id;
          draft.activePresetId = created.id;
          refreshAll();
        },
      },
      [t(l, "setPresetNew")],
    );

    const deleteBtn = el(
      "button",
      {
        class: "pe-btn pe-btn-ghost pe-btn-sm",
        type: "button",
        disabled: draft.presets.length <= 1,
        onclick: () => {
          if (draft.presets.length <= 1) {
            return;
          }
          draft.presets = draft.presets.filter((p) => p.id !== current.id);
          editingPresetId = draft.presets[0].id;
          if (draft.activePresetId === current.id) {
            draft.activePresetId = draft.presets[0].id;
          }
          refreshAll();
        },
      },
      [t(l, "setPresetDelete")],
    );

    const exportBtn = el(
      "button",
      {
        class: "pe-btn pe-btn-ghost pe-btn-sm",
        type: "button",
        onclick: async () => {
          const payload = exportPresetsPayload(draft.presets, current.id);
          const ok = await copyText(payload);
          if (ok) {
            onToast?.(t(l, "toastPresetCopied"));
          }
        },
      },
      [t(l, "setPresetExport")],
    );

    const importBtn = el(
      "button",
      {
        class: "pe-btn pe-btn-ghost pe-btn-sm",
        type: "button",
        onclick: () => {
          importOpen = !importOpen;
          refreshAll();
        },
      },
      [t(l, "setPresetImport")],
    );

    const resetBuiltinBtn = el(
      "button",
      {
        class: "pe-btn pe-btn-ghost pe-btn-sm",
        type: "button",
        onclick: () => {
          const customOnly = draft.presets.filter((p) => !p.builtin);
          draft.presets = [...BUILTIN_PRESETS.map(clonePreset), ...customOnly];
          editingPresetId = draft.presets[0].id;
          draft.activePresetId = draft.presets[0].id;
          refreshAll();
        },
      },
      [t(l, "setPresetReset")],
    );

    const nameInput = el("input", {
      class: "pe-input pe-input-full",
      type: "text",
      value: current.name,
    });
    nameInput.addEventListener("input", () => {
      current.name = nameInput.value;
    });

    const badgeInput = el("input", {
      class: "pe-input",
      type: "text",
      maxlength: "10",
      value: current.badge,
    });
    badgeInput.addEventListener("input", () => {
      current.badge = badgeInput.value;
    });

    const systemArea = el("textarea", {
      class: "pe-textarea",
      rows: "6",
    });
    systemArea.value = current.systemPrompt;
    systemArea.addEventListener("input", () => {
      current.systemPrompt = systemArea.value;
    });

    const explainArea = el("textarea", {
      class: "pe-textarea",
      rows: "2",
    });
    explainArea.value = current.explainPrompt;
    explainArea.addEventListener("input", () => {
      current.explainPrompt = explainArea.value;
    });

    const predictArea = el("textarea", {
      class: "pe-textarea",
      rows: "2",
    });
    predictArea.value = current.predictPrompt;
    predictArea.addEventListener("input", () => {
      current.predictPrompt = predictArea.value;
    });

    let importPanel = null;
    if (importOpen) {
      const importArea = el("textarea", {
        class: "pe-textarea",
        rows: "4",
        placeholder: t(l, "setImportPlaceholder"),
      });
      importPanel = el("div", { class: "pe-import-box" }, [
        el("div", { class: "pe-field-label", text: t(l, "setImportTitle") }),
        importArea,
        el("div", { class: "pe-import-actions" }, [
          el(
            "button",
            {
              class: "pe-btn pe-btn-primary pe-btn-sm",
              type: "button",
              onclick: () => {
                try {
                  const imported = parseImportedPresets(importArea.value);
                  draft.presets.push(...imported);
                  editingPresetId = imported[0].id;
                  draft.activePresetId = imported[0].id;
                  importOpen = false;
                  showWarning("");
                  onToast?.(t(l, "toastPresetImported", { count: imported.length }));
                  refreshAll();
                } catch (error) {
                  showWarning(t(l, "toastPresetImportFail", { reason: error.message }));
                }
              },
            },
            [t(l, "setImportConfirm")],
          ),
          el(
            "button",
            {
              class: "pe-btn pe-btn-ghost pe-btn-sm",
              type: "button",
              onclick: () => {
                importOpen = false;
                refreshAll();
              },
            },
            [t(l, "setImportCancel")],
          ),
        ]),
      ]);
    }

    return [
      el("section", { class: "pe-section" }, [
        el("div", { class: "pe-section-title", text: t(l, "setSecPresets") }),
        el("p", { class: "pe-section-note pe-mt-0", text: t(l, "setPresetDesc") }),
        el("div", { class: "pe-preset-toolbar" }, [presetSelector, addBtn, deleteBtn]),
        el("div", { class: "pe-preset-share-bar" }, [exportBtn, importBtn, resetBuiltinBtn]),
        importPanel,
        el("div", { class: "pe-field-grid" }, [
          el("div", { class: "pe-field" }, [
            el("label", { class: "pe-field-label", text: t(l, "setPresetName") }),
            nameInput,
          ]),
          el("div", { class: "pe-field pe-field-sm" }, [
            el("label", { class: "pe-field-label", text: t(l, "setPresetBadge") }),
            badgeInput,
          ]),
        ]),
        el("div", { class: "pe-field" }, [
          el("label", { class: "pe-field-label", text: t(l, "setPresetSystem") }),
          systemArea,
        ]),
        el("div", { class: "pe-field" }, [
          el("label", { class: "pe-field-label", text: t(l, "setPresetExplain") }),
          explainArea,
        ]),
        el("div", { class: "pe-field" }, [
          el("label", { class: "pe-field-label", text: t(l, "setPresetPredict") }),
          predictArea,
        ]),
        warning,
      ]),
    ];
  };

  const buildShortcutsTab = () => {
    const l = lang();
    const selBarToggle = makeSwitch(draft.selectionBar, (value) => {
      draft.selectionBar = value;
    });

    const shortcutRows = shortcutRowsConfig().map((item) =>
      row(item.label, shortcutButton(item)),
    );

    return [
      el("section", { class: "pe-section" }, [
        el("div", { class: "pe-section-title", text: t(l, "setSecInteraction") }),
        row(t(l, "setSelectionBar"), selBarToggle, t(l, "setSelectionBarHint")),
      ]),
      el("section", { class: "pe-section" }, [
        el("div", { class: "pe-section-title", text: t(l, "setSecShortcuts") }),
        ...shortcutRows,
        el("p", { class: "pe-section-note", text: t(l, "setScNote") }),
        warning,
      ]),
    ];
  };

  const renderTabs = () => {
    const l = lang();
    const items = [
      { id: "general", label: t(l, "setTabGeneral") },
      { id: "presets", label: t(l, "setTabPresets") },
      { id: "shortcuts", label: t(l, "setTabShortcuts") },
    ];
    tabsBar.replaceChildren(
      ...items.map((tab) =>
        el(
          "button",
          {
            class: `pe-tab${activeTab === tab.id ? " pe-tab-active" : ""}`,
            type: "button",
            role: "tab",
            "aria-selected": String(activeTab === tab.id),
            onclick: () => {
              activeTab = tab.id;
              showWarning("");
              refreshAll();
            },
          },
          [tab.label],
        ),
      ),
    );
  };

  const resetBtn = el("button", {
    class: "pe-btn pe-btn-ghost",
    type: "button",
    onclick: () => {
      Object.assign(draft, cloneSettings(DEFAULT_SETTINGS));
      editingPresetId = draft.activePresetId;
      testStatus = null;
      showWarning("");
      refreshAll();
    },
  });

  const cancelBtn = el("button", {
    class: "pe-btn pe-btn-ghost",
    type: "button",
    onclick: () => close(),
  });

  const saveButton = el("button", {
    class: "pe-btn pe-btn-primary",
    type: "button",
    onclick: async () => {
      saveButton.disabled = true;
      try {
        await onSave(cloneSettings(draft));
        close();
      } catch (error) {
        showWarning(String(error?.message || error));
        saveButton.disabled = false;
      }
    },
  });

  const refreshAll = () => {
    recorderCleanup?.();
    const l = lang();
    titleEl.textContent = t(l, "setTitle");
    subtitleEl.textContent = t(l, "setSubtitle");
    resetBtn.textContent = t(l, "setResetDefaults");
    cancelBtn.textContent = t(l, "setCancel");
    saveButton.textContent = t(l, "setSave");
    renderTabs();

    if (activeTab === "general") {
      modalBody.replaceChildren(...buildGeneralTab());
    } else if (activeTab === "presets") {
      modalBody.replaceChildren(...buildPresetsTab());
    } else {
      modalBody.replaceChildren(...buildShortcutsTab());
    }
  };

  const modal = el("div", { class: "pe-modal pe-modal-wide", role: "dialog", "aria-modal": "true" }, [
    el("header", { class: "pe-modal-header" }, [
      el("div", {}, [titleEl, subtitleEl]),
      el(
        "button",
        { class: "pe-icon-btn", type: "button", title: "Close", onclick: () => close() },
        [icon("close", { size: 16 })],
      ),
    ]),
    tabsBar,
    modalBody,
    el("footer", { class: "pe-modal-footer" }, [
      resetBtn,
      el("div", { class: "pe-spacer" }),
      cancelBtn,
      saveButton,
    ]),
  ]);

  const overlay = el("div", { class: "pe-overlay" }, [modal]);
  overlay.addEventListener("pointerdown", (event) => {
    if (event.target === overlay) {
      close();
    }
  });

  function onOverlayKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (recorderCleanup) {
        recorderCleanup();
      } else {
        close();
      }
    }
  }

  refreshAll();
  document.body.append(overlay);
  document.documentElement.setAttribute("data-pe-hotkeys-paused", "");
  document.addEventListener("keydown", onOverlayKeyDown, true);

  if (activeTab === "general" && (focusApiKey || !draft.aiApiKey)) {
    requestAnimationFrame(() => {
      keyInputRef?.classList.add("pe-attention");
      keyRowRef?.scrollIntoView({ block: "center" });
      keyInputRef?.focus({ preventScroll: true });
      keyInputRef?.select();
    });
  } else {
    saveButton.focus();
  }

  return { close };
}
