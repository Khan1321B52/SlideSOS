/**
 * SlideSOS — Pure client-side PowerPoint parser (.pptx & legacy .ppt).
 *
 * Zero external dependencies:
 * - .pptx: ZIP Central Directory reader + native DecompressionStream("deflate-raw")
 *          + OpenXML slide/shape/table/image/speaker-notes extractor.
 * - .ppt : OLE2 Compound File Binary Format (CFBF) reader extracting PowerPoint
 *          Document text records (UTF-16LE / Latin-1) and embedded PNG/JPEG pictures.
 */

const TEXT_DECODER_UTF8 = new TextDecoder("utf-8", { fatal: false });
const TEXT_DECODER_UTF16LE = new TextDecoder("utf-16le", { fatal: false });

function readU16(view, offset) {
  return view.getUint16(offset, true);
}

function readU32(view, offset) {
  return view.getUint32(offset, true);
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function mimeFromExt(path) {
  const ext = String(path || "").toLowerCase().split(".").pop();
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "bmp":
      return "image/bmp";
    default:
      return "";
  }
}

/* ============================================================================
   1. Zero-dependency ZIP reader (STORE + DEFLATE via DecompressionStream)
   ============================================================================ */

async function inflateRaw(compressed) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Browser does not support DecompressionStream for PPTX decompression.");
  }
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  writer.write(compressed).catch(() => {});
  writer.close().catch(() => {});

  const reader = stream.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/**
 * Indexes all entries in a ZIP archive using its Central Directory.
 * Returns a Map<normalizedPath, { readBytes(), readText() }>.
 */
export function indexZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (signature 0x06054b50) within the last 64 KB.
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (readU32(view, i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error("Not a valid ZIP / PPTX archive.");
  }

  const totalEntries = readU16(view, eocdPos + 10);
  const cdOffset = readU32(view, eocdPos + 16);
  const entries = new Map();

  let cursor = cdOffset;
  for (let idx = 0; idx < totalEntries && cursor + 46 <= bytes.length; idx += 1) {
    if (readU32(view, cursor) !== 0x02014b50) {
      break;
    }
    const method = readU16(view, cursor + 10);
    const compressedSize = readU32(view, cursor + 20);
    const nameLen = readU16(view, cursor + 28);
    const extraLen = readU16(view, cursor + 30);
    const commentLen = readU16(view, cursor + 32);
    const localHeaderOffset = readU32(view, cursor + 42);

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = TEXT_DECODER_UTF8.decode(nameBytes).replace(/\\/g, "/");

    let cachedBytes = null;
    const readBytes = async () => {
      if (cachedBytes) {
        return cachedBytes;
      }
      if (localHeaderOffset + 30 > bytes.length || readU32(view, localHeaderOffset) !== 0x04034b50) {
        throw new Error(`Corrupt local header for ${name}`);
      }
      const localNameLen = readU16(view, localHeaderOffset + 26);
      const localExtraLen = readU16(view, localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const slice = bytes.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) {
        cachedBytes = slice;
      } else if (method === 8) {
        cachedBytes = await inflateRaw(slice);
      } else {
        throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
      }
      return cachedBytes;
    };

    entries.set(name, {
      name,
      readBytes,
      readText: async () => TEXT_DECODER_UTF8.decode(await readBytes()),
    });

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  const lowerIndex = new Map();
  for (const [k, v] of entries) {
    lowerIndex.set(k.toLowerCase(), v);
  }
  entries.lookup = (p) => entries.get(p) || lowerIndex.get(String(p || "").toLowerCase()) || null;
  return entries;
}

/* ============================================================================
   2. Lightweight XML helpers (works in Browser DOMParser & pure-JS fallback)
   ============================================================================ */

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

/**
 * Tiny XML tree parser for environments without DOMParser (e.g. Node tests)
 * and consistent namespace-agnostic querying in browsers.
 */
function parseXmlTree(xml) {
  const root = { tag: "#root", local: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const tokenRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g;

  let match;
  while ((match = tokenRe.exec(xml)) !== null) {
    const [, cdata, closing, rawTag, rawAttrs, selfClose, textChunk] = match;
    const parent = stack[stack.length - 1];
    if (cdata !== undefined) {
      parent.text += cdata;
      continue;
    }
    if (textChunk !== undefined) {
      parent.text += decodeXmlEntities(textChunk);
      continue;
    }
    if (!rawTag) {
      continue;
    }
    if (closing === "/") {
      if (stack.length > 1) {
        stack.pop();
      }
      continue;
    }

    const attrs = {};
    if (rawAttrs) {
      const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let am;
      while ((am = attrRe.exec(rawAttrs)) !== null) {
        const key = am[1];
        const val = decodeXmlEntities(am[2] ?? am[3] ?? "");
        attrs[key] = val;
        const colon = key.indexOf(":");
        if (colon >= 0) {
          attrs[key.slice(colon + 1)] = val;
        }
      }
    }

    const colon = rawTag.indexOf(":");
    const node = {
      tag: rawTag,
      local: colon >= 0 ? rawTag.slice(colon + 1) : rawTag,
      attrs,
      children: [],
      text: "",
    };
    parent.children.push(node);
    if (selfClose !== "/") {
      stack.push(node);
    }
  }
  return root;
}

function findFirst(node, localName) {
  if (!node) {
    return null;
  }
  for (const child of node.children) {
    if (child.local === localName) {
      return child;
    }
    const nested = findFirst(child, localName);
    if (nested) {
      return nested;
    }
  }
  return null;
}

function findAll(node, localName, out = []) {
  if (!node) {
    return out;
  }
  for (const child of node.children) {
    if (child.local === localName) {
      out.push(child);
    }
    findAll(child, localName, out);
  }
  return out;
}

function directChildren(node, localName) {
  return (node?.children || []).filter((c) => c.local === localName);
}

function directChild(node, localName) {
  return (node?.children || []).find((c) => c.local === localName) || null;
}

function collectText(node) {
  if (!node) {
    return "";
  }
  let out = node.text || "";
  for (const child of node.children) {
    out += collectText(child);
  }
  return out;
}

function resolvePosixPath(baseFile, relative) {
  if (!relative) {
    return "";
  }
  if (relative.startsWith("/")) {
    return relative.slice(1);
  }
  const baseParts = baseFile.split("/").slice(0, -1);
  for (const part of relative.split("/")) {
    if (!part || part === ".") {
      continue;
    }
    if (part === "..") {
      baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join("/");
}

function parseRels(xml) {
  const map = new Map();
  if (!xml) {
    return map;
  }
  const tree = parseXmlTree(xml);
  for (const rel of findAll(tree, "Relationship")) {
    const id = rel.attrs.Id;
    const target = rel.attrs.Target;
    const type = rel.attrs.Type || "";
    if (id && target) {
      map.set(id, { target, type });
    }
  }
  return map;
}

/* ============================================================================
   3. PPTX Parser (OpenXML)
   ============================================================================ */

function extractColorHex(containerNode) {
  if (!containerNode) {
    return "";
  }
  const solid = directChild(containerNode, "solidFill") || findFirst(containerNode, "solidFill");
  if (!solid) {
    return "";
  }
  const srgb = findFirst(solid, "srgbClr");
  if (srgb?.attrs?.val && /^[0-9a-fA-F]{6}$/.test(srgb.attrs.val)) {
    return `#${srgb.attrs.val}`;
  }
  return "";
}

function extractTransform(node, slideCx, slideCy, groupTransform = null) {
  const xfrm = directChild(node, "xfrm") || findFirst(node, "xfrm");
  if (!xfrm) {
    return null;
  }
  const off = directChild(xfrm, "off");
  const ext = directChild(xfrm, "ext");
  if (!off || !ext) {
    return null;
  }
  let x = Number(off.attrs.x);
  let y = Number(off.attrs.y);
  let w = Number(ext.attrs.cx);
  let h = Number(ext.attrs.cy);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
    return null;
  }

  if (groupTransform) {
    x = groupTransform.x + (x - groupTransform.chX) * groupTransform.scaleX;
    y = groupTransform.y + (y - groupTransform.chY) * groupTransform.scaleY;
    w = w * groupTransform.scaleX;
    h = h * groupTransform.scaleY;
  }

  return {
    x: Math.max(-5, Math.min(100, (x / slideCx) * 100)),
    y: Math.max(-5, Math.min(100, (y / slideCy) * 100)),
    w: Math.max(1, Math.min(105, (w / slideCx) * 100)),
    h: Math.max(1, Math.min(105, (h / slideCy) * 100)),
  };
}

function extractParagraphs(txBody) {
  if (!txBody) {
    return [];
  }
  const paragraphs = [];
  for (const p of directChildren(txBody, "p")) {
    const pPr = directChild(p, "pPr");
    const level = Number(pPr?.attrs?.lvl) || 0;
    const align = pPr?.attrs?.algn || "l";
    const hasBullet =
      Boolean(pPr && (findFirst(pPr, "buChar") || findFirst(pPr, "buAutoNum"))) &&
      !findFirst(pPr, "buNone");

    const runs = [];
    for (const child of p.children) {
      if (child.local === "r" || child.local === "fld") {
        const tNode = directChild(child, "t");
        const text = tNode ? collectText(tNode) : "";
        if (!text) {
          continue;
        }
        const rPr = directChild(child, "rPr");
        const sz = Number(rPr?.attrs?.sz);
        runs.push({
          text,
          bold: rPr?.attrs?.b === "1" || rPr?.attrs?.b === "true",
          italic: rPr?.attrs?.i === "1" || rPr?.attrs?.i === "true",
          fontSizePt: Number.isFinite(sz) && sz > 0 ? sz / 100 : null,
          color: extractColorHex(rPr),
        });
      } else if (child.local === "br") {
        runs.push({ text: "\n", bold: false, italic: false, fontSizePt: null, color: "" });
      }
    }

    const plain = runs.map((r) => r.text).join("").trim();
    if (plain) {
      paragraphs.push({ level, align, hasBullet, runs, text: plain });
    }
  }
  return paragraphs;
}

function parseTableElement(tblNode, box) {
  const rows = [];
  for (const tr of directChildren(tblNode, "tr")) {
    const cells = [];
    for (const tc of directChildren(tr, "tc")) {
      const txBody = directChild(tc, "txBody");
      const paras = extractParagraphs(txBody);
      cells.push(paras.map((p) => p.text).join("\n").trim());
    }
    if (cells.length) {
      rows.push(cells);
    }
  }
  if (!rows.length) {
    return null;
  }
  const text = rows.map((r) => r.join(" | ")).join("\n");
  return { type: "table", box, rows, text };
}

function isDarkHex(hex) {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return false;
  }
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 115;
}

export async function parsePptx(buffer, fileName = "slides.pptx") {
  const zip = indexZip(buffer);
  const getEntry = (p) => (zip.lookup ? zip.lookup(p) : zip.get(p));
  const presEntry = getEntry("ppt/presentation.xml");
  if (!presEntry) {
    throw new Error("Invalid PPTX file: missing ppt/presentation.xml");
  }

  const presTree = parseXmlTree(await presEntry.readText());
  const sldSz = findFirst(presTree, "sldSz");
  const slideCx = Number(sldSz?.attrs?.cx) || 12192000; // 16:9 default (13.33 in)
  const slideCy = Number(sldSz?.attrs?.cy) || 6858000;

  const presRelsEntry = getEntry("ppt/_rels/presentation.xml.rels");
  const presRels = parseRels(presRelsEntry ? await presRelsEntry.readText() : "");

  const slidePaths = [];
  const sldIdLst = findFirst(presTree, "sldIdLst");
  if (sldIdLst) {
    for (const sldId of directChildren(sldIdLst, "sldId")) {
      const rid = sldId.attrs["r:id"] || sldId.attrs.id;
      const rel = presRels.get(rid);
      if (rel?.target) {
        const path = resolvePosixPath("ppt/presentation.xml", rel.target);
        const foundEntry = getEntry(path);
        if (foundEntry) {
          slidePaths.push(foundEntry.name);
        }
      }
    }
  }

  // Fallback if sldIdLst wasn't resolved
  if (!slidePaths.length) {
    const found = [...zip.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(/slide(\d+)\.xml/i.exec(a)?.[1] || 0);
        const nb = Number(/slide(\d+)\.xml/i.exec(b)?.[1] || 0);
        return na - nb;
      });
    slidePaths.push(...found);
  }

  if (!slidePaths.length) {
    throw new Error("No slides found inside this PPTX file.");
  }

  const mediaCache = new Map();
  const loadMediaDataUrl = async (mediaPath) => {
    const key = mediaPath.toLowerCase();
    if (mediaCache.has(key)) {
      return mediaCache.get(key);
    }
    const mime = mimeFromExt(mediaPath);
    const entry = getEntry(mediaPath);
    if (!mime || !entry) {
      mediaCache.set(key, "");
      return "";
    }
    const raw = await entry.readBytes();
    const dataUrl = `data:${mime};base64,${bytesToBase64(raw)}`;
    mediaCache.set(key, dataUrl);
    return dataUrl;
  };

  const slides = [];
  const baseWidth = 960;
  const baseHeight = Math.max(360, Math.round((baseWidth * slideCy) / slideCx));

  for (let i = 0; i < slidePaths.length; i += 1) {
    const slidePath = slidePaths[i];
    const slideXml = await zip.get(slidePath).readText();
    const slideTree = parseXmlTree(slideXml);

    const fileBase = slidePath.split("/").pop();
    const relsPath = `ppt/slides/_rels/${fileBase}.rels`;
    const relsEntry = getEntry(relsPath);
    const slideRels = parseRels(relsEntry ? await relsEntry.readText() : "");

    // Slide background color
    const bgNode = findFirst(slideTree, "bg");
    const bgHex = extractColorHex(bgNode) || "#ffffff";

    const elements = [];
    const images = [];
    const textChunks = [];

    const walkContainer = async (container, groupTransform = null) => {
      if (!container) {
        return;
      }
      for (const node of container.children) {
        if (node.local === "sp") {
          const spPr = directChild(node, "spPr");
          const txBody = directChild(node, "txBody");
          const paragraphs = extractParagraphs(txBody);
          if (!paragraphs.length) {
            continue;
          }
          const ph = findFirst(directChild(node, "nvSpPr"), "ph");
          const placeholderType = ph?.attrs?.type || "";
          const box = extractTransform(spPr, slideCx, slideCy, groupTransform);
          const fill = extractColorHex(spPr);
          const plain = paragraphs.map((p) => p.text).join("\n");
          textChunks.push(plain);
          elements.push({
            type: "text",
            placeholderType,
            box,
            fill,
            paragraphs,
            text: plain,
          });
        } else if (node.local === "pic") {
          const blip = findFirst(node, "blip");
          const rid = blip?.attrs?.["r:embed"] || blip?.attrs?.embed;
          const rel = rid ? slideRels.get(rid) : null;
          if (!rel?.target) {
            continue;
          }
          const mediaPath = resolvePosixPath(slidePath, rel.target);
          const dataUrl = await loadMediaDataUrl(mediaPath);
          if (!dataUrl) {
            continue;
          }
          const spPr = directChild(node, "spPr");
          const box = extractTransform(spPr, slideCx, slideCy, groupTransform);
          const item = { type: "image", box, dataUrl, name: mediaPath.split("/").pop() };
          elements.push(item);
          images.push(item);
        } else if (node.local === "graphicFrame") {
          const tbl = findFirst(node, "tbl");
          if (tbl) {
            const box = extractTransform(node, slideCx, slideCy, groupTransform);
            const tableEl = parseTableElement(tbl, box);
            if (tableEl) {
              elements.push(tableEl);
              textChunks.push(tableEl.text);
            }
          } else {
            // SmartArt / Diagram nodes (e.g. flowcharts built in PowerPoint SmartArt)
            const relIds = findFirst(node, "relIds");
            const dmRid = relIds?.attrs?.["r:dm"] || relIds?.attrs?.dm;
            const dmRel = dmRid ? slideRels.get(dmRid) : null;
            if (dmRel?.target) {
              const dmPath = resolvePosixPath(slidePath, dmRel.target);
              const dmEntry = getEntry(dmPath);
              if (dmEntry) {
                const dmTree = parseXmlTree(await dmEntry.readText());
                const labels = findAll(dmTree, "t")
                  .map((tNode) => collectText(tNode).trim())
                  .filter(Boolean);
                if (labels.length) {
                  const box = extractTransform(node, slideCx, slideCy, groupTransform);
                  const flowText = labels.join(" → ");
                  textChunks.push(flowText);
                  elements.push({
                    type: "text",
                    placeholderType: "diagram",
                    box,
                    fill: "#f5f5f3",
                    paragraphs: labels.map((lbl) => ({
                      level: 0,
                      align: "l",
                      hasBullet: true,
                      runs: [{ text: lbl, bold: false, italic: false, fontSizePt: 15, color: "" }],
                      text: lbl,
                    })),
                    text: flowText,
                  });
                }
              }
            }
          }
        } else if (node.local === "grpSp") {
          const grpSpPr = directChild(node, "grpSpPr");
          const xfrm = grpSpPr ? directChild(grpSpPr, "xfrm") : null;
          let nextGroup = groupTransform;
          if (xfrm) {
            const off = directChild(xfrm, "off");
            const ext = directChild(xfrm, "ext");
            const chOff = directChild(xfrm, "chOff");
            const chExt = directChild(xfrm, "chExt");
            const gx = Number(off?.attrs?.x);
            const gy = Number(off?.attrs?.y);
            const gw = Number(ext?.attrs?.cx);
            const gh = Number(ext?.attrs?.cy);
            const chX = Number(chOff?.attrs?.x);
            const chY = Number(chOff?.attrs?.y);
            const chW = Number(chExt?.attrs?.cx);
            const chH = Number(chExt?.attrs?.cy);
            if ([gx, gy, gw, gh, chX, chY, chW, chH].every(Number.isFinite) && chW > 0 && chH > 0) {
              const parentScaleX = groupTransform ? groupTransform.scaleX : 1;
              const parentScaleY = groupTransform ? groupTransform.scaleY : 1;
              const mappedX = groupTransform ? groupTransform.x + (gx - groupTransform.chX) * parentScaleX : gx;
              const mappedY = groupTransform ? groupTransform.y + (gy - groupTransform.chY) * parentScaleY : gy;
              nextGroup = {
                x: mappedX,
                y: mappedY,
                chX,
                chY,
                scaleX: (gw / chW) * parentScaleX,
                scaleY: (gh / chH) * parentScaleY,
              };
            }
          }
          await walkContainer(node, nextGroup);
        }
      }
    };

    const spTree = findFirst(slideTree, "spTree");
    await walkContainer(spTree, null);

    // Speaker notes (notesSlide)
    let notes = "";
    for (const rel of slideRels.values()) {
      if (/notesSlide/i.test(rel.type) || /notesSlides\//i.test(rel.target)) {
        const notesPath = resolvePosixPath(slidePath, rel.target);
        const notesEntry = getEntry(notesPath);
        if (notesEntry) {
          const notesTree = parseXmlTree(await notesEntry.readText());
          const noteLines = [];
          for (const sp of findAll(notesTree, "sp")) {
            const ph = findFirst(directChild(sp, "nvSpPr"), "ph");
            if (ph?.attrs?.type === "sldNum") {
              continue;
            }
            const paras = extractParagraphs(directChild(sp, "txBody"));
            for (const p of paras) {
              noteLines.push(p.text);
            }
          }
          notes = noteLines.join("\n").trim();
        }
        break;
      }
    }

    slides.push({
      pageNumber: i + 1,
      isHidden: /^(0|false)$/i.test(findFirst(slideTree, "sld")?.attrs.show || ""),
      background: bgHex,
      isDark: isDarkHex(bgHex),
      elements,
      images,
      text: textChunks.join("\n").trim(),
      notes,
    });
  }

  return {
    format: "pptx",
    title: fileName,
    slideWidth: baseWidth,
    slideHeight: baseHeight,
    slides,
    warnings: [],
  };
}

/* ============================================================================
   4. Legacy Binary .ppt Parser (OLE2 Compound File Binary Format)
   ============================================================================ */

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function readOle2Streams(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 512) {
    throw new Error("File is too small to be a legacy .ppt document.");
  }
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== magic[i]) {
      throw new Error("Not a valid OLE2 .ppt binary file.");
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = readU16(view, 30);
  const miniSectorShift = readU16(view, 32);
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const firstDirSector = readU32(view, 48);
  const miniStreamCutoff = readU32(view, 56);
  const firstMiniFatSector = readU32(view, 60);
  const firstDifatSector = readU32(view, 68);
  const numDifatSectors = readU32(view, 72);

  const sectorOffset = (secId) => (secId + 1) * sectorSize;

  // Collect FAT sector IDs from header DIFAT (109 entries) + DIFAT chain.
  const fatSectorIds = [];
  for (let i = 0; i < 109; i += 1) {
    const id = readU32(view, 76 + i * 4);
    if (id !== FREESECT && id !== ENDOFCHAIN) {
      fatSectorIds.push(id);
    }
  }
  let difatSec = firstDifatSector;
  for (let d = 0; d < numDifatSectors && difatSec !== ENDOFCHAIN && difatSec !== FREESECT; d += 1) {
    const off = sectorOffset(difatSec);
    if (off + sectorSize > bytes.length) {
      break;
    }
    const perSector = sectorSize / 4 - 1;
    for (let i = 0; i < perSector; i += 1) {
      const id = readU32(view, off + i * 4);
      if (id !== FREESECT && id !== ENDOFCHAIN) {
        fatSectorIds.push(id);
      }
    }
    difatSec = readU32(view, off + perSector * 4);
  }

  // Build FAT table.
  const entriesPerSector = sectorSize / 4;
  const fat = new Uint32Array(fatSectorIds.length * entriesPerSector);
  for (let i = 0; i < fatSectorIds.length; i += 1) {
    const off = sectorOffset(fatSectorIds[i]);
    if (off + sectorSize > bytes.length) {
      continue;
    }
    for (let j = 0; j < entriesPerSector; j += 1) {
      fat[i * entriesPerSector + j] = readU32(view, off + j * 4);
    }
  }

  const readChain = (startSec, size = -1) => {
    const chunks = [];
    const seen = new Set();
    let sec = startSec;
    let total = 0;
    while (sec !== ENDOFCHAIN && sec !== FREESECT && sec < fat.length && !seen.has(sec)) {
      seen.add(sec);
      const off = sectorOffset(sec);
      if (off >= bytes.length) {
        break;
      }
      const end = Math.min(bytes.length, off + sectorSize);
      chunks.push(bytes.subarray(off, end));
      total += end - off;
      if (size >= 0 && total >= size) {
        break;
      }
      sec = fat[sec];
    }
    const finalSize = size >= 0 ? Math.min(size, total) : total;
    const out = new Uint8Array(finalSize);
    let pos = 0;
    for (const chunk of chunks) {
      const copyLen = Math.min(chunk.length, finalSize - pos);
      if (copyLen <= 0) {
        break;
      }
      out.set(chunk.subarray(0, copyLen), pos);
      pos += copyLen;
    }
    return out;
  };

  // Read directory entries.
  const dirBytes = readChain(firstDirSector);
  const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  const dirs = [];
  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const nameLen = readU16(dirView, off + 64);
    const objType = dirBytes[off + 66];
    if (objType === 0 || nameLen < 2 || nameLen > 64) {
      continue;
    }
    const name = TEXT_DECODER_UTF16LE.decode(dirBytes.subarray(off, off + nameLen - 2));
    const startSec = readU32(dirView, off + 116);
    const streamSize = readU32(dirView, off + 120);
    dirs.push({ name, objType, startSec, streamSize });
  }

  const rootEntry = dirs.find((d) => d.objType === 5);
  const miniStream = rootEntry ? readChain(rootEntry.startSec, rootEntry.streamSize) : new Uint8Array(0);
  const miniFatBytes =
    firstMiniFatSector !== ENDOFCHAIN && firstMiniFatSector !== FREESECT
      ? readChain(firstMiniFatSector)
      : new Uint8Array(0);
  const miniFatView = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
  const miniFatLen = Math.floor(miniFatBytes.length / 4);

  const readMiniChain = (startSec, size) => {
    const out = new Uint8Array(size);
    const seen = new Set();
    let sec = startSec;
    let pos = 0;
    while (sec !== ENDOFCHAIN && sec !== FREESECT && sec < miniFatLen && !seen.has(sec) && pos < size) {
      seen.add(sec);
      const off = sec * miniSectorSize;
      const copyLen = Math.min(miniSectorSize, size - pos, Math.max(0, miniStream.length - off));
      if (copyLen > 0) {
        out.set(miniStream.subarray(off, off + copyLen), pos);
        pos += copyLen;
      }
      sec = readU32(miniFatView, sec * 4);
    }
    return out;
  };

  const streams = new Map();
  for (const entry of dirs) {
    if (entry.objType !== 2) {
      continue;
    }
    const data =
      entry.streamSize < miniStreamCutoff && miniStream.length > 0
        ? readMiniChain(entry.startSec, entry.streamSize)
        : readChain(entry.startSec, entry.streamSize);
    streams.set(entry.name, data);
  }
  return streams;
}

function cleanPptText(str) {
  return String(str || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .trim();
}

function extractLegacyPictures(picBytes) {
  if (!picBytes || picBytes.length < 25) {
    return [];
  }
  const view = new DataView(picBytes.buffer, picBytes.byteOffset, picBytes.byteLength);
  const images = [];
  let pos = 0;
  while (pos + 8 <= picBytes.length && images.length < 80) {
    const verInst = readU16(view, pos);
    const recType = readU16(view, pos + 2);
    const recLen = readU32(view, pos + 4);
    const bodyStart = pos + 8;
    const bodyEnd = bodyStart + recLen;
    if (bodyEnd > picBytes.length) {
      break;
    }
    const recInst = verInst >> 4;
    let mime = "";
    let headerSkip = 0;
    if (recType === 0xf01d || recType === 0xf02a) {
      mime = "image/jpeg";
      headerSkip = recInst === 0x46b || recInst === 0x6e3 ? 33 : 17;
    } else if (recType === 0xf01e) {
      mime = "image/png";
      headerSkip = recInst === 0x6e1 ? 33 : 17;
    }
    if (mime && recLen > headerSkip + 16) {
      const payload = picBytes.subarray(bodyStart + headerSkip, bodyEnd);
      images.push({
        type: "image",
        box: null,
        dataUrl: `data:${mime};base64,${bytesToBase64(payload)}`,
        name: `picture-${images.length + 1}.${mime === "image/png" ? "png" : "jpg"}`,
      });
    }
    pos = bodyEnd;
  }
  return images;
}

export async function parseLegacyPpt(buffer, fileName = "slides.ppt") {
  const streams = readOle2Streams(buffer);
  const docBytes = streams.get("PowerPoint Document");
  if (!docBytes || docBytes.length < 8) {
    throw new Error("Could not find PowerPoint Document stream (file may be encrypted or corrupted).");
  }

  const view = new DataView(docBytes.buffer, docBytes.byteOffset, docBytes.byteLength);
  const slideBuckets = [];
  const looseTexts = [];

  const collectTextRecords = (start, end, out) => {
    let pos = start;
    while (pos + 8 <= end) {
      const verInst = readU16(view, pos);
      const recVer = verInst & 0x0f;
      const recType = readU16(view, pos + 2);
      const recLen = readU32(view, pos + 4);
      const bodyStart = pos + 8;
      const bodyEnd = bodyStart + recLen;
      if (bodyEnd > end) {
        break;
      }
      if (recType === 0x0fa0) {
        // TextCharsAtom (UTF-16LE)
        const text = cleanPptText(TEXT_DECODER_UTF16LE.decode(docBytes.subarray(bodyStart, bodyEnd)));
        if (text) {
          out.push(text);
        }
      } else if (recType === 0x0fa8) {
        // TextBytesAtom (Latin-1 / ASCII)
        let str = "";
        for (let i = bodyStart; i < bodyEnd; i += 1) {
          str += String.fromCharCode(docBytes[i]);
        }
        const text = cleanPptText(str);
        if (text) {
          out.push(text);
        }
      } else if (recVer === 0x0f) {
        collectTextRecords(bodyStart, bodyEnd, out);
      }
      pos = bodyEnd;
    }
  };

  // Walk top-level records looking for Slide containers (0x03EE).
  const walkTop = (start, end) => {
    let pos = start;
    while (pos + 8 <= end) {
      const verInst = readU16(view, pos);
      const recVer = verInst & 0x0f;
      const recType = readU16(view, pos + 2);
      const recLen = readU32(view, pos + 4);
      const bodyStart = pos + 8;
      const bodyEnd = bodyStart + recLen;
      if (bodyEnd > end) {
        break;
      }
      if (recType === 0x03ee && recVer === 0x0f) {
        const texts = [];
        collectTextRecords(bodyStart, bodyEnd, texts);
        slideBuckets.push(texts);
      } else if (recType === 0x03e8 && recVer === 0x0f) {
        // DocumentContainer — skip master/template text inside DocumentContainer unless fallback needed
      } else if (recType === 0x03f8 && recVer === 0x0f) {
        // MainMaster — skip master boilerplate
      } else if (recVer === 0x0f) {
        walkTop(bodyStart, bodyEnd);
      } else if (recType === 0x0fa0 || recType === 0x0fa8) {
        collectTextRecords(pos, bodyEnd, looseTexts);
      }
      pos = bodyEnd;
    }
  };

  walkTop(0, docBytes.length);

  // Fallback if no explicit 0x03EE Slide containers were detected.
  if (!slideBuckets.length) {
    const allTexts = [];
    collectTextRecords(0, docBytes.length, allTexts);
    if (allTexts.length) {
      slideBuckets.push(allTexts);
    } else if (looseTexts.length) {
      slideBuckets.push(looseTexts);
    }
  }

  const extractedImages = extractLegacyPictures(streams.get("Pictures"));

  if (!slideBuckets.length && !extractedImages.length) {
    throw new Error("No readable text or images found in this legacy .ppt file.");
  }

  const slides = slideBuckets.map((texts, idx) => {
    const elements = texts.map((chunk, cIdx) => ({
      type: "text",
      placeholderType: cIdx === 0 ? "title" : "body",
      box: null,
      fill: "",
      paragraphs: chunk.split("\n").map((line) => ({
        level: 0,
        align: "l",
        hasBullet: cIdx > 0,
        runs: [{ text: line, bold: cIdx === 0, italic: false, fontSizePt: cIdx === 0 ? 24 : 16, color: "" }],
        text: line,
      })),
      text: chunk,
    }));
    return {
      pageNumber: idx + 1,
      background: "#ffffff",
      isDark: false,
      elements,
      images: [],
      text: texts.join("\n").trim(),
      notes: "",
    };
  });

  // Attach extracted embedded pictures as an extra visual slide (or onto slide 1 if only 1 slide)
  // because legacy .ppt stores images in a separate Pictures stream without trivial per-slide mapping.
  if (extractedImages.length) {
    slides.push({
      pageNumber: slides.length + 1,
      background: "#ffffff",
      isDark: false,
      elements: extractedImages,
      images: extractedImages,
      text: `[从旧版 .ppt 提取的 ${extractedImages.length} 张课件图片 / 流程图]`,
      notes: "",
      isMediaGallery: true,
    });
  }

  return {
    format: "ppt",
    title: fileName,
    slideWidth: 960,
    slideHeight: 540,
    slides,
    warnings: ["legacy-ppt"],
  };
}

/**
 * Auto-detects format by magic bytes + extension and parses .pptx or .ppt.
 */
export async function parsePresentation(buffer, fileName = "slides.pptx") {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  const isOle2 = bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;

  if (isZip) {
    return parsePptx(bytes, fileName);
  }
  if (isOle2) {
    return parseLegacyPpt(bytes, fileName);
  }
  if (/\.pptx$/i.test(fileName)) {
    return parsePptx(bytes, fileName);
  }
  if (/\.ppt$/i.test(fileName)) {
    return parseLegacyPpt(bytes, fileName);
  }
  throw new Error("Unsupported presentation format. Please use .pptx, .ppt, or .pdf.");
}
