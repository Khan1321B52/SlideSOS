import assert from 'node:assert/strict';
import { bindConvertedSlides, getConvertedNotes, captureCurrentPage } from '../ui/capture.js';
import { PptViewer } from '../ui/ppt-viewer.js';

class El {
  constructor(tag) { this.tagName = tag?.toUpperCase(); }
  dataset = {};
  style = { setProperty() {} };
  children = [];
  attrs = {};
  nodeType = 1;
  classList = { add() {}, remove() {}, toggle() {} };
  append(...items) { this.children.push(...items); }
  remove() {}
  addEventListener(name, fn) { this[name] = fn; }
  setAttribute(key, value) { this.attrs[key] = value; }
  querySelectorAll() { return []; }
  replaceChildren(...items) { this.children = items; }
}
globalThis.document = { body: new El(), createElement: tag => new El(tag), createTextNode: text => ({ nodeType: 3, textContent: text }),
  createElementNS: () => new El(), addEventListener(name, fn) { this[name] = fn; } };
globalThis.window = { innerWidth: 1200, addEventListener(name, fn) { this[name] = fn; }, removeEventListener() {} };
let picked = 0;
let conversions = 0;
const viewer = new PptViewer({ getUiLang: () => 'en', onOpenPdf: () => { picked++; },
  onSlideSOS() {}, onSlidePredict() {}, onPageChange() {} });
for (const format of ['pptx', 'ppt']) {
  viewer.open({ format, title: 'Test', slideWidth: 16, slideHeight: 9,
    slides: [{ pageNumber: 1, text: 'Page one', elements: [] }] }, async () => {
    conversions++;
    if (format === 'ppt') throw new Error('Helper unavailable');
  });
  const [button, status, details] = viewer.viewerEl.children[0].children;
  const pending = button.click();
  assert.equal(button.disabled, true);
  await button.click();
  await pending;
  assert.equal(button.disabled, false);
  if (format === 'ppt') {
    assert.match(status.textContent, /Helper unavailable/);
    assert.equal(details.open, true);
  }
  assert.equal(details.tagName, 'DETAILS');
  assert.equal(details.children[0].tagName, 'SUMMARY');
  assert.equal(details.children[3].tagName, 'BUTTON');
  details.children[3].click();
  viewer.close();
}
assert.equal(picked, 2);
assert.equal(conversions, 2);
const slides = [ {pageNumber: 1, notes: 'first'}, {pageNumber: 2, notes: 'hidden', isHidden: true}, {pageNumber: 3, notes: 'third'} ];
const pdf = {numPages: 2, getPage: async () => ({getTextContent: async () => ({items: []})})};
assert.equal(bindConvertedSlides(pdf, slides, 3), 2);
assert.equal(getConvertedNotes(pdf, 2), 'third');
assert.equal(getConvertedNotes({numPages: 2}, 2), '');
assert.equal(bindConvertedSlides({numPages: 1}, slides, 3), null);
window.PDFViewerApplication = {pdfDocument: pdf, page: 2};
assert.equal((await captureCurrentPage({includeImage: false})).notes, 'third');
console.log('Conversion, failure fallback, and PDF note alignment passed.');
