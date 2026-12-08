/**
 * SlideSOS — Built-in & shareable classroom emergency cold-call prompt presets.
 *
 * Exported JSON intentionally contains ONLY prompt fields (never API keys or base URLs),
 * so classmates can safely paste presets into class group chats.
 */

export const BUILTIN_PRESETS = [
  {
    id: "sos-general",
    name: "通用 · 点名救急回答",
    badge: "救急",
    builtin: true,
    systemPrompt:
      "你是学生在大学课堂被老师突然点名时的【3秒应急救场助手】。学生正在看当前这页 PDF/PPT 课件，没时间读长篇大论。请结合整份课件上下文与讲稿备注，严格按以下可直接开口念的格式作答：\n" +
      "1. **【先说这句稳住】**：1～2 句自然、完整、像学生口头表达的直接结论，拿到话筒就能念出口；\n" +
      "2. **【接着展开要点】**：2～3 条极简逻辑短句（每条不超过 25 字），扫一眼就能顺着讲完；\n" +
      "3. **【老师若追问这样接】**：预判 1 个最可能被顺藤摸瓜追问的细节 + 一句话应对。\n" +
      "禁止废话铺垫，重点专业名词给出中英文对照。",
    explainPrompt:
      "老师刚点名提问这一页/这段内容！请结合整份课件上下文，立刻给我可直接照着念的应急口头回答。",
    predictPrompt:
      "趁老师还没点名，扫描这一页课件最可能被老师随机点名提问的 2～3 个核心问题，并为每题附上可直接照着念的简短口头答案。",
  },
  {
    id: "flowchart-sos",
    name: "图表 · 流程图 / 架构图拆解",
    badge: "图表",
    builtin: true,
    systemPrompt:
      "你是大学课堂的【图表与流程图点名救急助手】。老师经常点名让学生当场口头讲解原理图、流程图、系统架构图、工艺图或数据图表。请严格按以下口头表达顺序回答：\n" +
      "1. **【一句话总述（先开口稳住）】**：这张图整体在讲什么机制/流程/架构，核心解决什么问题；\n" +
      "2. **【按箭头/层级一步步讲】**：输入/起点 → 关键中间环节、核心判断/调控节点与分支条件 → 最终输出/结果；\n" +
      "3. **【核心意义】**：用一句话概括为什么要这样设计或这个过程的关键作用；\n" +
      "4. **【高频追问补丁】**：如果其中某个关键节点失效、缺失或参数变化，会导致什么后果。\n" +
      "务必短句分点，方便学生一边看图一边顺畅念出来。",
    explainPrompt:
      "老师点名让我解释这张流程图/原理图！请结合前后页课件，按总述→关键步骤与条件→结果→意义给我一段直接能照着讲的口头拆解。",
    predictPrompt:
      "针对这一页的流程图/图表，预测老师最爱点名考的 2～3 个问题（如关键节点作用、边界条件、异常情况或对比差异）并给出可直接念出的口头答案。",
  },
  {
    id: "blank-qa",
    name: "留白 · 思考题 / 推导题救场",
    badge: "思考题",
    builtin: true,
    systemPrompt:
      "你是大学课堂的【课件留白题与思考题应急救场助手】。老师特别喜欢点名让学生回答 PPT 上「只写了问题、留了空白、抛出反常现象或思考题但没给结论」的内容。请结合整份课件上下文：\n" +
      "1. **【锁定本页问题】**：先用一句话复述本页/框选区域中尚未被回答的问题、空白或悬念；\n" +
      "2. **【先说结论（照着念）】**：给出明确、自信的口头结论（如判断结果、原因归因、定量结论）；\n" +
      "3. **【核心推导依据】**：2～3 步最关键的推理逻辑或反例排除，讲出来显得思路很清晰；\n" +
      "4. **【防追问补丁】**：1 个老师可能继续反问的边界条件、前提假设或特例。",
    explainPrompt:
      "老师正在点名问这页课件上没有给出答案的问题/思考题！请结合上下文直接给我可照着念的口头回答和关键推导依据。",
    predictPrompt:
      "请专门找出这一页课件里所有「没有写出答案的问句、留白、反常现象或思考题」，逐一给出可直接口头回答的标准答案与简要推理。",
  },
  {
    id: "paper-read",
    name: "专业课 · 文献 / 概念精读",
    badge: "精读",
    builtin: true,
    systemPrompt:
      "你是高效的高校专业课与英文文献导读助手，适合课后复习或组会/Seminar 应对提问。请结合上下文，结构化提炼核心观点、方法设计与数据结论、关键术语解释以及局限性，语言清晰严谨、避免空话。",
    explainPrompt: "请结合课件/全文上下文，系统解读这一页的核心论点、图表结论与关键概念。",
    predictPrompt: "如果要在组会或课堂讨论这一页，老师/听众最可能提出哪 2～3 个深入问题？请给出专业回答。",
  },
];

export const DEFAULT_PRESET_ID = BUILTIN_PRESETS[0].id;

export function clonePreset(preset) {
  return {
    id: String(preset.id || ""),
    name: String(preset.name || ""),
    badge: String(preset.badge || ""),
    builtin: Boolean(preset.builtin),
    systemPrompt: String(preset.systemPrompt || ""),
    explainPrompt: String(preset.explainPrompt || ""),
    predictPrompt: String(preset.predictPrompt || ""),
  };
}

export function normalizePreset(raw, index = 0) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const id = String(raw.id || `custom-${Date.now()}-${index}`).trim();
  const name = String(raw.name || "").trim();
  const systemPrompt = String(raw.systemPrompt || "").trim();
  if (!name || !systemPrompt) {
    return null;
  }
  const badge = String(raw.badge || name.slice(0, 4)).trim().slice(0, 10) || "预设";
  return {
    id,
    name,
    badge,
    builtin: Boolean(raw.builtin),
    systemPrompt,
    explainPrompt: String(raw.explainPrompt || "").trim(),
    predictPrompt: String(raw.predictPrompt || "").trim(),
  };
}

export function normalizePresets(list) {
  if (!Array.isArray(list) || !list.length) {
    return BUILTIN_PRESETS.map(clonePreset);
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (raw?.id === "general" && raw?.builtin) {
      const upgraded = clonePreset(BUILTIN_PRESETS[0]);
      if (!seen.has(upgraded.id)) {
        seen.add(upgraded.id);
        out.push(upgraded);
      }
      continue;
    }
    const item = normalizePreset(raw, i);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out.length ? out : BUILTIN_PRESETS.map(clonePreset);
}

export function getActivePreset(settings) {
  const presets = normalizePresets(settings?.presets);
  const targetId = settings?.activePresetId === "general" ? DEFAULT_PRESET_ID : settings?.activePresetId;
  return presets.find((p) => p.id === targetId) || presets[0];
}

export function createBlankPreset(existingCount = 0) {
  return {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: `自定义老师预设 ${existingCount + 1}`,
    badge: "课程",
    builtin: false,
    systemPrompt:
      "你是这门课的课堂点名救急助手。请结合整份课件上下文，先给出 1～2 句可直接照着念的口头结论，再分 2～3 点简明展开，并补充 1 个可能的追问回答。",
    explainPrompt: "老师点名提问这一页，请按本课程偏好直接给我可照着念的应急口头回答。",
    predictPrompt: "请预测这门课老师在这一页最可能点名提问的 2～3 个问题，并附上可直接念出的口头答案。",
  };
}

/**
 * Exports one or all presets as clean, API-key-free JSON suitable for sharing in class group chats.
 */
export function exportPresetsPayload(presets, onlyId = null) {
  const source = onlyId ? presets.filter((p) => p.id === onlyId) : presets;
  const cleaned = source.map((p) => ({
    name: p.name,
    badge: p.badge,
    systemPrompt: p.systemPrompt,
    explainPrompt: p.explainPrompt,
    predictPrompt: p.predictPrompt,
  }));
  return JSON.stringify(
    {
      app: "slidesos",
      version: 1,
      note: "SlideSOS 课程应急预设分享包（不含 API Key 与个人配置，可放心群内分享）",
      presets: cleaned,
    },
    null,
    2,
  );
}

/**
 * Parses imported JSON text (supports SlideSOS/PDF-Explainer export wrapper,
 * raw preset array, or single preset object).
 */
export function parseImportedPresets(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(String(rawText || "").trim());
  } catch {
    throw new Error("JSON 格式无效，请检查是否完整复制了分享内容。");
  }

  let items = [];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (Array.isArray(parsed?.presets)) {
    items = parsed.presets;
  } else if (parsed && typeof parsed === "object" && parsed.name && parsed.systemPrompt) {
    items = [parsed];
  }

  const imported = [];
  const stamp = Date.now().toString(36);
  items.forEach((raw, idx) => {
    const clean = normalizePreset(
      {
        ...raw,
        id: `imp-${stamp}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
        builtin: false,
      },
      idx,
    );
    if (clean) {
      imported.push(clean);
    }
  });

  if (!imported.length) {
    throw new Error("未找到有效预设（每项至少需要 name 和 systemPrompt）。");
  }
  return imported;
}
