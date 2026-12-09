/**
 * SlideSOS — Interactive client-side PPTX / PPT slide viewer.
 *
 * Features:
 * - Renders slides at true aspect ratio with positioned text boxes, tables, and embedded images
 * - Collapsible slide outline drawer & speaker notes reveal
 * - Direct per-slide quick SOS buttons ("救急回答这一页" / "预测点名题")
 * - Full-resolution canvas rasterizer so Vision LLMs & Region Capture work identically on PPT slides
 */

import { el, icon, isEditableTarget } from "./dom.js";
import { t } from "./i18n.js";

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapCanvasText(ctx, text, maxWidth) {
  const lines = [];
  for (const rawLine of String(text || "").split("\n")) {
    let current = "";
    for (const ch of rawLine) {
      const next = current + ch;
      if (ctx.measureText(next).width > maxWidth && current) {
        lines.push(current);
        current = ch;
      } else {
        current = next;
      }
    }
    lines.push(current);
  }
  return lines;
}

export class PptViewer {
  constructor({ getUiLang, onSlideSOS, onSlidePredict, onPageChange, onOpenPdf }) {
    this.getUiLang = getUiLang;
    this.onSlideSOS = onSlideSOS;
    this.onSlidePredict = onSlidePredict;
    this.onPageChange = onPageChange;
    this.onOpenPdf = onOpenPdf;

    this.deck = null;
    this.currentPage = 1;
    this.zoom = 1;
    this.outlineOpen = false;
    this.root = null;
    this.observer = null;
    this.keyHandler = null;
  }

  isOpen() {
    return Boolean(this.deck && this.root && !this.root.hidden);
  }

  getDeck() {
    return this.deck;
  }

  getPageCount() {
    return this.deck?.slides?.length || 0;
  }

  getCurrentPage() {
    return this.currentPage || 1;
  }

  getSlide(pageNumber) {
    if (!this.deck) {
      return null;
    }
    return this.deck.slides[Math.max(0, Math.min(this.deck.slides.length - 1, pageNumber - 1))] || null;
  }

  getPageText(pageNumber) {
    const slide = this.getSlide(pageNumber);
    if (!slide) {
      return "";
    }
    const parts = [];
    if (slide.text) {
      parts.push(slide.text);
    }
    if (slide.notes) {
      parts.push(`[Teacher Speaker Notes]\n${slide.notes}`);
    }
    return parts.join("\n\n").trim();
  }

  getToolbarSlot() {
    return this.toolbarRightSlot || null;
  }

  open(deck, onConvert) {
    this.close();
    this.deck = deck;
    this.currentPage = 1;
    this.zoom = 1;
    this.outlineOpen = window.innerWidth >= 1020;

    const lang = this.getUiLang();
    const total = deck.slides.length;

    this.outlineToggleBtn = el(
      "button",
      {
        class: "pe-toolbar-button",
        type: "button",
        title: t(lang, "pptOutlineToggle"),
        onclick: () => {
          this.outlineOpen = !this.outlineOpen;
          this.outlineEl.classList.toggle("pe-ppt-outline-open", this.outlineOpen);
        },
      },
      [icon("sidebar", { size: 16 })],
    );

    this.pageInput = el("input", {
      class: "pe-ppt-page-input",
      type: "number",
      min: "1",
      max: String(total),
      value: "1",
    });
    this.pageInput.addEventListener("change", () => {
      const target = Math.max(1, Math.min(total, Number(this.pageInput.value) || 1));
      this.scrollToPage(target);
    });

    this.zoomLabel = el("span", { class: "pe-ppt-zoom-label", text: "100%" });
    this.toolbarRightSlot = el("div", { class: "pe-ppt-toolbar-right" });

    const topbar = el("header", { class: "pe-ppt-topbar" }, [
      el("div", { class: "pe-ppt-top-left" }, [
        this.outlineToggleBtn,
        el("span", { class: "pe-ppt-format-badge", text: deck.format.toUpperCase() }),
        el("span", { class: "pe-ppt-doc-title", text: deck.title, title: deck.title }),
      ]),
      el("div", { class: "pe-ppt-top-center" }, [
        el(
          "button",
          {
            class: "pe-ppt-nav-btn",
            type: "button",
            title: t(lang, "pptPrev"),
            onclick: () => this.scrollToPage(this.currentPage - 1),
          },
          ["‹"],
        ),
        this.pageInput,
        el("span", { class: "pe-ppt-page-total", text: `/ ${total}` }),
        el(
          "button",
          {
            class: "pe-ppt-nav-btn",
            type: "button",
            title: t(lang, "pptNext"),
            onclick: () => this.scrollToPage(this.currentPage + 1),
          },
          ["›"],
        ),
        el("span", { class: "pe-ppt-sep" }),
        el(
          "button",
          {
            class: "pe-ppt-nav-btn",
            type: "button",
            title: "-",
            onclick: () => this.setZoom(this.zoom - 0.15),
          },
          ["−"],
        ),
        this.zoomLabel,
        el(
          "button",
          {
            class: "pe-ppt-nav-btn",
            type: "button",
            title: "+",
            onclick: () => this.setZoom(this.zoom + 0.15),
          },
          ["+"],
        ),
      ]),
      this.toolbarRightSlot,
    ]);

    // Slide outline drawer
    this.outlineItems = deck.slides.map((slide) => {
      const previewLine = (slide.text || "").split("\n")[0]?.slice(0, 38) || t(lang, "pptSlideEmpty");
      const item = el(
        "button",
        {
          class: `pe-ppt-outline-item${slide.pageNumber === 1 ? " pe-active" : ""}`,
          type: "button",
          dataset: { pageNumber: String(slide.pageNumber) },
          onclick: () => this.scrollToPage(slide.pageNumber),
        },
        [
          el("span", { class: "pe-ppt-outline-num", text: String(slide.pageNumber) }),
          el("span", { class: "pe-ppt-outline-text", text: previewLine }),
          slide.notes ? el("span", { class: "pe-ppt-outline-note-dot", title: t(lang, "pptHasNotes"), text: "注" }) : null,
        ],
      );
      return item;
    });

    this.outlineEl = el(
      "aside",
      { class: `pe-ppt-outline${this.outlineOpen ? " pe-ppt-outline-open" : ""}` },
      [
        el("div", { class: "pe-ppt-outline-head", text: t(lang, "pptOutlineTitle", { count: total }) }),
        el("div", { class: "pe-ppt-outline-list" }, this.outlineItems),
      ],
    );

    // Main slides scroll container
    this.viewerEl = el("div", { class: "pe-ppt-viewer", id: "pePptViewer" });

    const guide = el("details", {}, [
      el("summary", { text: t(lang, "pptLayoutGuide") }),
      el("p", { text: t(lang, "pptExportSteps") }),
      el("p", { text: t(lang, "pptPdfNotes") }),
      el("button", {
        class: "pe-btn pe-btn-ghost", type: "button", onclick: this.onOpenPdf,
        text: t(lang, "pptPickPdf"),
      }),
    ]);
    const status = el("p", { role: "status", text: t(lang, "pptConvertHint") });
    const convert = el("button", {
      class: "pe-btn pe-btn-primary", type: "button", text: t(lang, "pptConvert"),
      onclick: async () => {
        if (convert.disabled) return;
        convert.disabled = true;
        status.textContent = t(lang, "pptConverting");
        try {
          await onConvert();
          status.textContent = t(lang, "pptConvertHint");
        } catch (error) {
          status.textContent = t(lang, "pptConvertFailed", { message: error.message });
          guide.open = true;
        } finally {
          convert.disabled = false;
        }
      },
    });
    this.viewerEl.append(el("section", { class: "pe-ppt-layout-guide" }, [convert, status, guide]));

    for (const slide of deck.slides) {
      this.viewerEl.append(this.renderSlideCard(slide, deck, lang));
    }

    this.scrollerEl = el("div", { class: "pe-ppt-scroller" }, [this.viewerEl]);
    const body = el("div", { class: "pe-ppt-body" }, [this.outlineEl, this.scrollerEl]);
    this.root = el("div", { class: "pe-ppt-container", id: "pePptContainer" }, [topbar, body]);
    document.body.append(this.root);

    this.installObserver();
    this.installKeyNav();
    this.setZoom(1);
  }

  renderSlideCard(slide, deck, lang) {
    const positioned = slide.elements.filter((item) => item.box);
    const unpositioned = slide.elements.filter((item) => !item.box);

    const stage = el("div", {
      class: `pe-ppt-stage${slide.isDark ? " pe-ppt-stage-dark" : ""}`,
      style: `aspect-ratio:${deck.slideWidth}/${deck.slideHeight};background:${slide.background || "#ffffff"};`,
    });

    if (positioned.length) {
      const absLayer = el("div", { class: "pe-ppt-abs-layer" });
      for (const item of positioned) {
        absLayer.append(this.renderPositionedElement(item, slide.isDark));
      }
      stage.append(absLayer);
    }

    if (unpositioned.length) {
      const flowLayer = el(
        "div",
        {
          class: `pe-ppt-flow-layer${positioned.length ? " pe-ppt-flow-overlay" : ""}`,
        },
        unpositioned.map((item) => this.renderFlowElement(item, slide.isDark)),
      );
      stage.append(flowLayer);
    }

    if (!positioned.length && !unpositioned.length) {
      stage.append(el("div", { class: "pe-ppt-empty-slide", text: t(lang, "pptSlideEmpty") }));
    }

    const head = el("div", { class: "pe-ppt-slide-head" }, [
      el("span", {
        class: "pe-ppt-slide-label",
        text: slide.isMediaGallery
          ? t(lang, "pptMediaGalleryLabel", { count: slide.images.length })
          : t(lang, "pptSlideLabel", { page: slide.pageNumber, total: deck.slides.length }),
      }),
      el("div", { class: "pe-ppt-slide-actions" }, [
        el(
          "button",
          {
            class: "pe-ppt-slide-btn pe-ppt-slide-btn-sos",
            type: "button",
            onclick: () => {
              this.setCurrentPage(slide.pageNumber);
              this.onSlideSOS?.(slide.pageNumber);
            },
          },
          [icon("bolt", { size: 12 }), el("span", { text: t(lang, "pptSlideSosBtn") })],
        ),
        el(
          "button",
          {
            class: "pe-ppt-slide-btn",
            type: "button",
            onclick: () => {
              this.setCurrentPage(slide.pageNumber);
              this.onSlidePredict?.(slide.pageNumber);
            },
          },
          [icon("target", { size: 12 }), el("span", { text: t(lang, "pptSlidePredictBtn") })],
        ),
      ]),
    ]);

    let notesEl = null;
    if (slide.notes) {
      notesEl = el("details", { class: "pe-ppt-notes" }, [
        el("summary", { class: "pe-ppt-notes-summary", text: t(lang, "pptNotesSummary") }),
        el("div", { class: "pe-ppt-notes-body pe-ppt-text-node", text: slide.notes }),
      ]);
    }

    return el(
      "section",
      {
        class: "pe-ppt-page",
        dataset: { pageNumber: String(slide.pageNumber) },
      },
      [head, stage, notesEl],
    );
  }

  renderPositionedElement(item, slideIsDark) {
    const { x, y, w, h } = item.box;
    const style = `left:${x.toFixed(2)}%;top:${y.toFixed(2)}%;width:${w.toFixed(2)}%;height:${h.toFixed(2)}%;`;

    if (item.type === "image") {
      return el("div", { class: "pe-ppt-el pe-ppt-el-img", style }, [
        el("img", { src: item.dataUrl, alt: item.name || "Slide image", draggable: "false" }),
      ]);
    }

    if (item.type === "table") {
      return el("div", { class: "pe-ppt-el pe-ppt-el-table", style }, [this.renderTable(item)]);
    }

    const bgStyle = item.fill ? `background:${item.fill};padding:0.4em 0.55em;border-radius:4px;` : "";
    return el(
      "div",
      {
        class: `pe-ppt-el pe-ppt-el-text pe-ppt-text-node${item.placeholderType === "title" || item.placeholderType === "ctrTitle" ? " pe-ppt-title-box" : ""}`,
        style: `${style}${bgStyle}`,
      },
      this.renderParagraphNodes(item.paragraphs, item.placeholderType, slideIsDark),
    );
  }

  renderFlowElement(item, slideIsDark) {
    if (item.type === "image") {
      return el("div", { class: "pe-ppt-flow-img" }, [
        el("img", { src: item.dataUrl, alt: item.name || "Slide image", draggable: "false" }),
      ]);
    }
    if (item.type === "table") {
      return el("div", { class: "pe-ppt-flow-table" }, [this.renderTable(item)]);
    }
    return el(
      "div",
      {
        class: `pe-ppt-flow-text pe-ppt-text-node${item.placeholderType === "title" || item.placeholderType === "ctrTitle" ? " pe-ppt-title-box" : ""}`,
      },
      this.renderParagraphNodes(item.paragraphs, item.placeholderType, slideIsDark),
    );
  }

  renderParagraphNodes(paragraphs, placeholderType, slideIsDark) {
    const isTitle = placeholderType === "title" || placeholderType === "ctrTitle";
    return paragraphs.map((p) => {
      const align = p.align === "ctr" ? "center" : p.align === "r" ? "right" : "left";
      const indent = p.level > 0 ? `padding-left:${(p.level * 1.1).toFixed(2)}em;` : "";
      const pNode = el("p", {
        class: `pe-ppt-para${p.hasBullet ? " pe-ppt-bullet" : ""}`,
        style: `text-align:${align};${indent}`,
      });
      for (const run of p.runs) {
        if (run.text === "\n") {
          pNode.append(document.createElement("br"));
          continue;
        }
        const pt = run.fontSizePt || (isTitle ? 28 : 16);
        // Scale relative to slide container width (960px nominal -> cqw)
        const cqw = Math.max(1.15, Math.min(4.8, (pt / 7.2))).toFixed(2);
        const styles = [`font-size:clamp(10px, ${cqw}cqw, 40px)`];
        if (run.bold || isTitle) {
          styles.push("font-weight:650");
        }
        if (run.italic) {
          styles.push("font-style:italic");
        }
        if (run.color) {
          // Ensure dark text isn't invisible on dark slides
          if (!(slideIsDark && run.color.toLowerCase() === "#000000")) {
            styles.push(`color:${run.color}`);
          }
        }
        pNode.append(el("span", { style: styles.join(";"), text: run.text }));
      }
      return pNode;
    });
  }

  renderTable(item) {
    const rows = item.rows.map((cells, rIdx) =>
      el(
        "tr",
        {},
        cells.map((cell) => el(rIdx === 0 ? "th" : "td", { class: "pe-ppt-text-node", text: cell })),
      ),
    );
    return el("table", { class: "pe-ppt-table" }, [el("tbody", {}, rows)]);
  }

  setZoom(next) {
    this.zoom = Math.max(0.55, Math.min(2.0, Math.round(next * 100) / 100));
    if (this.viewerEl) {
      const widthPx = Math.round(920 * this.zoom);
      this.viewerEl.style.setProperty("--pe-ppt-width", `${widthPx}px`);
    }
    if (this.zoomLabel) {
      this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    }
  }

  setCurrentPage(pageNumber) {
    const total = this.getPageCount();
    if (!total) {
      return;
    }
    const clamped = Math.max(1, Math.min(total, Number(pageNumber) || 1));
    if (this.currentPage === clamped) {
      return;
    }
    this.currentPage = clamped;
    if (this.pageInput) {
      this.pageInput.value = String(clamped);
    }
    for (const item of this.outlineItems || []) {
      item.classList.toggle("pe-active", Number(item.dataset.pageNumber) === clamped);
    }
    this.onPageChange?.(clamped);
  }

  scrollToPage(pageNumber) {
    const total = this.getPageCount();
    if (!total || !this.viewerEl) {
      return;
    }
    const clamped = Math.max(1, Math.min(total, Number(pageNumber) || 1));
    this.setCurrentPage(clamped);
    const target = this.viewerEl.querySelector(`.pe-ppt-page[data-page-number="${clamped}"]`);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  installObserver() {
    this.observer?.disconnect();
    if (!this.scrollerEl || typeof IntersectionObserver === "undefined") {
      return;
    }
    const ratios = new Map();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          ratios.set(entry.target, entry.intersectionRatio);
        }
        let bestPage = this.currentPage;
        let bestRatio = 0;
        for (const [node, ratio] of ratios) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestPage = Number(node.dataset.pageNumber) || bestPage;
          }
        }
        if (bestRatio > 0) {
          this.setCurrentPage(bestPage);
        }
      },
      { root: this.scrollerEl, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    for (const page of this.viewerEl.querySelectorAll(".pe-ppt-page")) {
      this.observer.observe(page);
    }
  }

  installKeyNav() {
    this.keyHandler = (event) => {
      if (!this.isOpen() || isEditableTarget(event.target)) {
        return;
      }
      if (document.querySelector(".pe-overlay") || document.querySelector(".pe-capture-layer")) {
        return;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        this.scrollToPage(this.currentPage + 1);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        this.scrollToPage(this.currentPage - 1);
      }
    };
    window.addEventListener("keydown", this.keyHandler);
  }

  /**
   * Renders a slide (background, embedded images, tables, and text) to a Canvas
   * so Vision models and Region Capture receive an exact high-resolution snapshot.
   */
  async renderSlideToCanvas(pageNumber, width = 1280) {
    const slide = this.getSlide(pageNumber);
    if (!slide || !this.deck) {
      return null;
    }
    const height = Math.max(480, Math.round((width * this.deck.slideHeight) / this.deck.slideWidth));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = slide.background || "#ffffff";
    ctx.fillRect(0, 0, width, height);

    const defaultFg = slide.isDark ? "#f4f4f1" : "#151515";
    const scaleFactor = width / this.deck.slideWidth;
    let flowY = Math.round(height * 0.08);
    const padX = Math.round(width * 0.06);

    for (const item of slide.elements) {
      if (item.type === "image" && item.dataUrl) {
        const img = await loadImage(item.dataUrl);
        if (!img) {
          continue;
        }
        if (item.box) {
          const x = (item.box.x / 100) * width;
          const y = (item.box.y / 100) * height;
          const w = (item.box.w / 100) * width;
          const h = (item.box.h / 100) * height;
          // Preserve aspect ratio within box
          const ar = img.naturalWidth / Math.max(1, img.naturalHeight);
          let dw = w;
          let dh = dw / ar;
          if (dh > h) {
            dh = h;
            dw = dh * ar;
          }
          ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
        } else {
          const maxW = width - padX * 2;
          const maxH = Math.min(height * 0.42, height - flowY - 24);
          if (maxH > 40) {
            const ar = img.naturalWidth / Math.max(1, img.naturalHeight);
            let dw = Math.min(maxW, img.naturalWidth);
            let dh = dw / ar;
            if (dh > maxH) {
              dh = maxH;
              dw = dh * ar;
            }
            ctx.drawImage(img, padX, flowY, dw, dh);
            flowY += dh + 16;
          }
        }
      } else if (item.type === "text") {
        const isTitle = item.placeholderType === "title" || item.placeholderType === "ctrTitle";
        const boxX = item.box ? (item.box.x / 100) * width : padX;
        let boxY = item.box ? (item.box.y / 100) * height : flowY;
        const boxW = item.box ? Math.max(80, (item.box.w / 100) * width) : width - padX * 2;
        const boxH = item.box ? (item.box.h / 100) * height : height - boxY - 24;

        if (item.fill && item.box) {
          ctx.fillStyle = item.fill;
          ctx.fillRect(boxX, boxY, boxW, boxH);
        }

        let cursorY = boxY + 6;
        for (const p of item.paragraphs) {
          const firstRun = p.runs[0];
          const pt = firstRun?.fontSizePt || (isTitle ? 26 : 16);
          const px = Math.max(13, Math.min(46, Math.round(pt * 1.18 * scaleFactor)));
          const bold = isTitle || firstRun?.bold ? "600 " : "";
          ctx.font = `${bold}${px}px "Microsoft YaHei", "PingFang SC", Inter, sans-serif`;
          ctx.fillStyle =
            firstRun?.color && !(slide.isDark && firstRun.color.toLowerCase() === "#000000")
              ? firstRun.color
              : defaultFg;
          const prefix = p.hasBullet ? "• " : "";
          const lines = wrapCanvasText(ctx, `${prefix}${p.text}`, boxW - 12);
          for (const line of lines) {
            cursorY += px * 1.28;
            if (cursorY > boxY + boxH + px) {
              break;
            }
            ctx.fillText(line, boxX + 6, cursorY);
          }
          cursorY += px * 0.25;
        }
        if (!item.box) {
          flowY = cursorY + 12;
        }
      } else if (item.type === "table") {
        const boxX = item.box ? (item.box.x / 100) * width : padX;
        const boxY = item.box ? (item.box.y / 100) * height : flowY;
        const boxW = item.box ? (item.box.w / 100) * width : width - padX * 2;
        const rowCount = Math.max(1, item.rows.length);
        const colCount = Math.max(1, ...item.rows.map((r) => r.length));
        const rowH = Math.max(28, item.box ? ((item.box.h / 100) * height) / rowCount : 34);
        const colW = boxW / colCount;
        ctx.font = `14px "Microsoft YaHei", "PingFang SC", sans-serif`;

        item.rows.forEach((row, rIdx) => {
          row.forEach((cell, cIdx) => {
            const cx = boxX + cIdx * colW;
            const cy = boxY + rIdx * rowH;
            ctx.fillStyle = rIdx === 0 ? "#f2f2ef" : "#ffffff";
            ctx.fillRect(cx, cy, colW, rowH);
            ctx.strokeStyle = "#d4d4ce";
            ctx.strokeRect(cx, cy, colW, rowH);
            ctx.fillStyle = "#151515";
            const text = String(cell || "").slice(0, 48);
            ctx.fillText(text, cx + 6, cy + Math.min(rowH - 8, 20));
          });
        });
        if (!item.box) {
          flowY = boxY + rowCount * rowH + 16;
        }
      }
    }

    return canvas;
  }

  async renderSlideDataUrl(pageNumber, width = 1280) {
    const canvas = await this.renderSlideToCanvas(pageNumber, width);
    return canvas ? canvas.toDataURL("image/png") : "";
  }

  /**
   * Builds backing canvases for visible PPT slides so Region Capture can crop
   * directly from PPTX/PPT stages just like PDF.js canvases.
   */
  async buildVisibleStageCanvases() {
    const list = [];
    if (!this.isOpen() || !this.viewerEl) {
      return list;
    }
    const vh = window.innerHeight;
    for (const pageEl of this.viewerEl.querySelectorAll(".pe-ppt-page")) {
      const stage = pageEl.querySelector(".pe-ppt-stage");
      if (!stage) {
        continue;
      }
      const box = stage.getBoundingClientRect();
      if (box.bottom < 0 || box.top > vh || box.width <= 0 || box.height <= 0) {
        continue;
      }
      const pageNumber = Number(pageEl.dataset.pageNumber) || 1;
      const canvas = await this.renderSlideToCanvas(pageNumber, 1440);
      if (canvas) {
        list.push({ pageNumber, box, canvas });
      }
    }
    return list;
  }

  close() {
    this.observer?.disconnect();
    this.observer = null;
    if (this.keyHandler) {
      window.removeEventListener("keydown", this.keyHandler);
      this.keyHandler = null;
    }
    this.root?.remove();
    this.root = null;
    this.deck = null;
    this.toolbarRightSlot = null;
  }
}
