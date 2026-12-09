// Run from the repository root: node tools/test-citations.mjs
// Exercise the sidebar's normal completion/renderer with deterministic model replies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ChatSidebar } from '../ui/sidebar.js';

class Element {
  children = [];
  nodeType = 1;
  classList = { add() {}, remove() {} };
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  addEventListener(name, listener) { this[name] = listener; }
  setAttribute(name, value) { this[name] = value; }
}
globalThis.document = { createElement: () => new Element() };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};

async function complete({ pages, answer, active = 1, ppt = false, contextMode = 'auto', quote }) {
  const pdfDocument = { numPages: pages.length, getPage: async n => ({
    getTextContent: async () => ({ items: [{ str: pages[n - 1] }] }),
  }) };
  const app = { page: active, pdfDocument };
  globalThis.window = { PDFViewerApplication: app };
  const viewer = { isOpen: () => ppt, getDeck: () => pages, getPageCount: () => pages.length,
    getPageText: n => pages[n - 1], scrollToPage: n => { viewer.page = n; } };
  let request;
  globalThis.fetch = async (_, init) => {
    request = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { content: answer } }] });
  };
  const sidebar = new ChatSidebar({ getSettings: () => ({ aiBaseUrl: 'http://localhost',
    uiLanguage: 'en', contextMode }), getPptViewer: () => viewer });
  const wrapper = new Element();
  const body = new Element();
  sidebar.appendAssistantBubble = () => ({ wrapper, body });
  sidebar.contextBadge = new Element();
  await sidebar.runCompletion([active], quote);
  assert.ok(request.messages[0].content.includes('[[source:'));
  assert.ok(!body.innerHTML.includes('[[source:'));
  const footer = wrapper.children[0];
  assert.ok(footer, body.innerHTML);
  const buttons = footer.children.slice(1).map(row => row.children[0]);
  return { buttons, app, viewer, request };
}

// The checked-in sample PDF uses uncompressed text streams, one per page.
const pdf = readFileSync(new URL('../sample/sample.pdf', import.meta.url), 'latin1');
const pages = Array.from(pdf.matchAll(/\bstream\r?\n([\s\S]*?)endstream/g), stream =>
  Array.from(stream[1].matchAll(/\((.*?)\) Tj/g), line => line[1]).join(' '));
assert.equal(pages.length, 2);
const phrase = '1024 CSS pixels';
assert.ok(pages[1].includes(phrase));
const result = await complete({ pages, answer: `1024 CSS pixels.\n[[source:2|${phrase}]]\n[[source:1|${phrase}]]\n[[source:99|${phrase}]]\n[[source:2|invented text]]` });
assert.equal(result.buttons.length, 1);
result.buttons[0].click();
assert.equal(result.app.page, 2);
result.app.pdfDocument = {};
result.app.page = 1;
result.buttons[0].click();
assert.equal(result.app.page, 1);
assert.equal(result.buttons[0].disabled, true);

const slideText = 'Speaker note: refresh once per minute.';
const slides = await complete({ ppt: true, pages: ['Overview', slideText], answer: 'Once per minute.\n[[source:2|refresh once per minute]]' });
assert.equal(slides.buttons.length, 1);
slides.buttons[0].click();
assert.equal(slides.viewer.page, 2);

const missing = await complete({ pages, answer: 'The document gives no recommended CPU speed.' });
assert.equal(missing.buttons.length, 0);
const selected = await complete({ pages, contextMode: 'none', quote: { pages: [2], text: phrase }, answer: `1024.\n[[source:2|${phrase}]]` });
assert.equal(selected.buttons.length, 1);
assert.ok(!selected.request.messages[0].content.includes('Courseware Context'));
const long = await complete({ pages: ['Distant definition', ...Array(12).fill('x'.repeat(5500))], active: 13, answer: 'Unknown.\n[[source:1|Distant definition]]' });
assert.equal(long.buttons.length, 0);
assert.ok(!long.request.messages[0].content.includes('Distant definition'));
console.log('Passed PDF and PPT navigation, stale document, wrong page, absent quote, context-off selection and long-deck fallback.');
