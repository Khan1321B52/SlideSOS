/**
 * SlideSOS — Region capture & whole-slide capture for PDF.js AND PPTX/PPT slides.
 *
 * - startRegionCapture(): drag a rectangle over any diagram/formula/question;
 *   confirm with ⚡ (immediate SOS answer with active preset) or ✓ (send to sidebar
 *   composer to type a custom question).
 * - captureCurrentPage(): one-click capture of the current PDF page or PPT slide
 *   (image + text + speaker notes) with zero manual dragging.
 */

import { el, icon } from "./dom.js";
import { t } from "./i18n.js";

// PDFDocumentProxy identity prevents notes from following a filename into a different PDF.
const convertedNotes = new WeakMap();

export function bindConvertedSlides(pdf, slides, currentSlide) {
  const originals = slides.filter(slide => !slide.isMediaGallery);
  const pages = originals.length === pdf.numPages ? originals : originals.filter(slide => !slide.isHidden);
  if (pages.length !== pdf.numPages) return null;
  convertedNotes.set(pdf, pages.map(slide => slide.notes || ""));
  const index = pages.findIndex(slide => slide.pageNumber >= currentSlide);
  return index < 0 ? pages.length : index + 1;
}

export function getConvertedNotes(pdf, page) {
  return convertedNotes.get(pdf)?.[page - 1] || "";
}

function normalizeRect(x1, y1, x2, y2) {
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    right: Math.max(x1, x2),
    bottom: Math.max(y1, y2),
  };
}

function isVisible(element) {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function pageCanvas(page) {
  return page.querySelector(".canvasWrapper canvas") || page.querySelector("canvas");
}

function pageHits(rect, pptStages = null) {
  const hits = [];

  if (pptStages && pptStages.length) {
    for (const stage of pptStages) {
      const box = stage.box;
      const left = Math.max(rect.left, box.left);
      const top = Math.max(rect.top, box.top);
      const right = Math.min(rect.right, box.right);
      const bottom = Math.min(rect.bottom, box.bottom);
      if (right - left < 1 || bottom - top < 1) {
        continue;
      }
      hits.push({
        pageNumber: stage.pageNumber,
        canvas: stage.canvas,
        box,
        left,
        top,
        right,
        bottom,
      });
    }
    return hits;
  }

  const viewer = document.getElementById("viewer");
  if (!viewer) {
    return [];
  }
  for (const page of viewer.querySelectorAll(".page")) {
    const canvas = pageCanvas(page);
    if (!canvas || !isVisible(canvas)) {
      continue;
    }
    const box = canvas.getBoundingClientRect();
    const left = Math.max(rect.left, box.left);
    const top = Math.max(rect.top, box.top);
    const right = Math.min(rect.right, box.right);
    const bottom = Math.min(rect.bottom, box.bottom);
    if (right - left < 1 || bottom - top < 1) {
      continue;
    }
    hits.push({
      pageNumber: Number(page.dataset.pageNumber) || 1,
      canvas,
      box,
      left,
      top,
      right,
      bottom,
    });
  }
  return hits;
}

/**
 * Draws the page/slide pixels under `rect` into `target` and returns the page numbers
 * that contributed to the image.
 */
function drawRegion(target, rect, { maxWidth = 0, pptStages = null } = {}) {
  const hits = pageHits(rect, pptStages);
  if (!hits.length) {
    return null;
  }

  const width = Math.max(1, rect.right - rect.left);
  const height = Math.max(1, rect.bottom - rect.top);
  const first = hits[0];
  let ratio = first.canvas.width / Math.max(1, first.box.width);
  ratio = Math.min(3, Math.max(0.5, ratio));
  if (maxWidth && width * ratio > maxWidth) {
    ratio = maxWidth / width;
  }

  target.width = Math.max(1, Math.round(width * ratio));
  target.height = Math.max(1, Math.round(height * ratio));
  const ctx = target.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, target.width, target.height);

  for (const hit of hits) {
    const scaleX = hit.canvas.width / hit.box.width;
    const scaleY = hit.canvas.height / hit.box.height;
    ctx.drawImage(
      hit.canvas,
      (hit.left - hit.box.left) * scaleX,
      (hit.top - hit.box.top) * scaleY,
      (hit.right - hit.left) * scaleX,
      (hit.bottom - hit.top) * scaleY,
      (hit.left - rect.left) * ratio,
      (hit.top - rect.top) * ratio,
      (hit.right - hit.left) * ratio,
      (hit.bottom - hit.top) * ratio,
    );
  }

  return [...new Set(hits.map((hit) => hit.pageNumber).filter((v) => Number.isFinite(v) && v > 0))];
}

/** Text nodes whose centre falls inside the rectangle, in reading order. */
function extractText(rect, isPpt = false) {
  const selector = isPpt
    ? "#pePptViewer .pe-ppt-para span, #pePptViewer .pe-ppt-table td, #pePptViewer .pe-ppt-table th"
    : "#viewer .textLayer span";
  const nodes = document.querySelectorAll(selector);
  const items = [];
  for (const node of nodes) {
    const text = node.textContent;
    if (!text || !text.trim()) {
      continue;
    }
    const box = node.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) {
      continue;
    }
    const cx = (box.left + box.right) / 2;
    const cy = (box.top + box.bottom) / 2;
    if (cx < rect.left || cx > rect.right || cy < rect.top || cy > rect.bottom) {
      continue;
    }
    items.push({ text: text.trim(), x: box.left, y: cy, height: box.height });
  }

  items.sort((a, b) => a.y - b.y || a.x - b.x);
  let output = "";
  let lastY = null;
  for (const item of items) {
    const tolerance = Math.max(6, item.height * 0.6);
    if (lastY === null) {
      output += item.text;
    } else if (Math.abs(item.y - lastY) > tolerance) {
      output += `\n${item.text}`;
    } else {
      output += ` ${item.text}`;
    }
    lastY = item.y;
  }
  return output.trim();
}

/**
 * Captures the currently active PDF page or PPT slide (image + text + speaker notes)
 * with zero manual dragging — built for instant classroom cold-call rescue.
 */
export async function captureCurrentPage({ includeImage = true, pptViewer = null, pageNumber = null } = {}) {
  if (pptViewer?.isOpen()) {
    const targetPage = Number(pageNumber) || pptViewer.getCurrentPage() || 1;
    const slide = pptViewer.getSlide(targetPage);
    if (!slide) {
      return null;
    }
    const text = pptViewer.getPageText(targetPage);
    let image = "";
    if (includeImage) {
      try {
        image = await pptViewer.renderSlideDataUrl(targetPage, 1280);
      } catch (error) {
        console.warn("[SlideSOS] could not rasterize PPT slide", error);
      }
    }
    if (!text && !image) {
      return null;
    }
    return {
      pageNumber: targetPage,
      pages: [targetPage],
      text,
      notes: slide.notes || "",
      image,
      isFullPage: true,
      isPpt: true,
    };
  }

  const app = window.PDFViewerApplication;
  const doc = app?.pdfDocument;
  if (!doc) {
    return null;
  }

  const targetPage = Number(pageNumber) || Number(app.page) || 1;
  let text = "";
  try {
    const page = await doc.getPage(targetPage);
    const textContent = await page.getTextContent();
    text = textContent.items
      .map((item) => item.str || "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  } catch (error) {
    console.warn("[SlideSOS] could not read current PDF page text", error);
  }

  let image = "";
  if (includeImage) {
    const pageEl = document.querySelector(`#viewer .page[data-page-number="${targetPage}"]`);
    const canvas = pageEl ? pageCanvas(pageEl) : null;
    if (canvas && canvas.width > 0 && canvas.height > 0) {
      const maxWidth = 1440;
      const scale = canvas.width > maxWidth ? maxWidth / canvas.width : 1;
      const out = document.createElement("canvas");
      out.width = Math.max(1, Math.round(canvas.width * scale));
      out.height = Math.max(1, Math.round(canvas.height * scale));
      const ctx = out.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(canvas, 0, 0, out.width, out.height);
      image = out.toDataURL("image/png");
    }
  }

  const notes = getConvertedNotes(doc, targetPage);
  if ((!text && !image && !notes) || app.pdfDocument !== doc) {
    return null;
  }

  return {
    pageNumber: targetPage,
    pages: [targetPage],
    text,
    notes,
    image,
    isFullPage: true,
    isPpt: false,
  };
}

/**
 * Starts interactive region capture mode (works on both PDF pages & PPT slides).
 */
export function startRegionCapture({ uiLang = "zh", pptStages = null, onComplete, onCancel }) {
  const isPpt = Boolean(pptStages && pptStages.length);
  document.documentElement.setAttribute("data-pe-hotkeys-paused", "");

  const hint = el("div", { class: "pe-capture-hint" }, [
    icon("crop", { size: 14 }),
    el("span", { text: t(uiLang, "capHint") }),
    el("span", { class: "pe-capture-hint-sep", text: "·" }),
    el("span", { text: t(uiLang, "capEnterHint") }),
  ]);

  const dim = el("div", { class: "pe-capture-dim" });
  const preview = el("canvas", { class: "pe-marquee-preview" });
  const marquee = el("div", { class: "pe-marquee" }, [preview]);
  marquee.hidden = true;

  const explainNowButton = el(
    "button",
    {
      class: "pe-capture-action pe-capture-confirm pe-capture-action-wide",
      type: "button",
      title: t(uiLang, "capConfirmExplain"),
    },
    [icon("bolt", { size: 14 }), el("span", { text: t(uiLang, "selExplain") })],
  );
  const confirmButton = el(
    "button",
    {
      class: "pe-capture-action pe-capture-secondary",
      type: "button",
      title: t(uiLang, "capConfirmAsk"),
    },
    [icon("check", { size: 15 })],
  );
  const cancelButton = el(
    "button",
    {
      class: "pe-capture-action pe-capture-cancel",
      type: "button",
      title: t(uiLang, "capCancel"),
    },
    [icon("close", { size: 15 })],
  );
  const actions = el("div", { class: "pe-capture-actions" }, [
    explainNowButton,
    confirmButton,
    cancelButton,
  ]);
  actions.hidden = true;

  const layer = el("div", { class: "pe-capture-layer" }, [dim, hint, marquee, actions]);
  document.body.append(layer);

  let startX = 0;
  let startY = 0;
  let dragging = false;
  let rect = null;
  let finished = false;
  let frame = 0;

  const clearSelection = () => {
    marquee.hidden = true;
    actions.hidden = true;
    preview.width = 1;
    preview.height = 1;
  };

  const paint = () => {
    frame = 0;
    if (!rect || rect.right - rect.left < 4 || rect.bottom - rect.top < 4) {
      clearSelection();
      return;
    }
    marquee.hidden = false;
    marquee.style.left = `${rect.left}px`;
    marquee.style.top = `${rect.top}px`;
    marquee.style.width = `${rect.right - rect.left}px`;
    marquee.style.height = `${rect.bottom - rect.top}px`;
    drawRegion(preview, rect, { maxWidth: 1200, pptStages });
  };

  const schedulePaint = () => {
    if (frame) {
      return;
    }
    frame = requestAnimationFrame(paint);
  };

  const placeActions = () => {
    if (!rect) {
      return;
    }
    const barWidth = 188;
    const top = Math.min(rect.bottom + 10, window.innerHeight - 52);
    const left = Math.min(rect.right, window.innerWidth - 12);
    actions.style.top = `${Math.max(8, top)}px`;
    actions.style.left = `${Math.max(8, left - barWidth)}px`;
  };

  const cleanup = () => {
    if (finished) {
      return;
    }
    finished = true;
    if (frame) {
      cancelAnimationFrame(frame);
    }
    document.documentElement.removeAttribute("data-pe-hotkeys-paused");
    document.removeEventListener("keydown", onKeyDown, true);
    layer.remove();
  };

  const cancel = () => {
    if (finished) {
      return;
    }
    cleanup();
    onCancel?.();
  };

  const confirm = ({ autoSend = false } = {}) => {
    if (finished || !rect) {
      return;
    }
    const selected = rect;
    const output = document.createElement("canvas");
    const pages = drawRegion(output, selected, { maxWidth: 1600, pptStages });
    if (!pages) {
      cancel();
      return;
    }
    const text = extractText(selected, isPpt);
    cleanup();
    onComplete?.({
      image: output.toDataURL("image/png"),
      pages,
      text,
      rect: selected,
      autoSend,
      isPpt,
    });
  };

  function onKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === "Enter" && rect) {
      event.preventDefault();
      event.stopPropagation();
      confirm({ autoSend: true });
    }
  }

  layer.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest(".pe-capture-actions")) {
      return;
    }
    startX = event.clientX;
    startY = event.clientY;
    dragging = true;
    rect = null;
    actions.hidden = true;
    clearSelection();
    layer.setPointerCapture(event.pointerId);
  });

  layer.addEventListener("pointermove", (event) => {
    if (!dragging) {
      return;
    }
    rect = normalizeRect(startX, startY, event.clientX, event.clientY);
    schedulePaint();
  });

  layer.addEventListener("pointerup", (event) => {
    if (!dragging) {
      return;
    }
    dragging = false;
    layer.releasePointerCapture?.(event.pointerId);
    rect = normalizeRect(startX, startY, event.clientX, event.clientY);
    if (rect.right - rect.left < 12 || rect.bottom - rect.top < 12) {
      rect = null;
      clearSelection();
      return;
    }
    paint();
    placeActions();
    actions.hidden = false;
  });

  explainNowButton.addEventListener("click", (event) => {
    event.stopPropagation();
    confirm({ autoSend: true });
  });
  confirmButton.addEventListener("click", (event) => {
    event.stopPropagation();
    confirm({ autoSend: false });
  });
  cancelButton.addEventListener("click", (event) => {
    event.stopPropagation();
    cancel();
  });

  document.addEventListener("keydown", onKeyDown, true);

  return { cancel };
}
