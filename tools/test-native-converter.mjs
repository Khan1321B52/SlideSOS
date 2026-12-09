import assert from 'node:assert/strict';

const input = new Uint8Array(500_000).map((_, index) => index % 251);
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(input)]);
let granted = true;
let injectFailure = false;
let connections = 0;
let disconnected = false;

function event() {
  const listeners = new Set();
  return {
    addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    emit: value => { for (const listener of listeners) listener(value); },
  };
}

globalThis.chrome = {
  permissions: { request: async query => {
    assert.deepEqual(query.permissions, ['nativeMessaging']);
    return granted;
  } },
  runtime: { connectNative: name => {
    assert.equal(name, 'org.slidesos.converter');
    connections++;
    disconnected = false;
    const chunks = [];
    let offset = 0;
    const port = {
      onMessage: event(), onDisconnect: event(), disconnect() { disconnected = true; },
      postMessage(message) {
        let response = { ok: true };
        switch (message.op) {
          case 'start':
            assert.equal(message.format, 'pptx');
            assert.equal(message.size, input.length);
            break;
          case 'write': {
            const bytes = Buffer.from(message.data, 'base64');
            assert.ok(bytes.length <= 192 * 1024);
            chunks.push(bytes);
            break;
          }
          case 'convert':
            assert.deepEqual(Buffer.concat(chunks), Buffer.from(input));
            response = injectFailure ? { ok: false, error: 'Engine failed' } : { ok: true, size: pdf.length };
            break;
          case 'read': {
            const chunk = pdf.subarray(offset, offset + 192 * 1024);
            response.data = chunk.toString('base64');
            offset += chunk.length;
            break;
          }
          default: throw new Error('Unexpected operation');
        }
        queueMicrotask(() => port.onMessage.emit(response));
      },
    };
    return port;
  } },
};
const { convertPresentation } = await import('../ui/native-converter.js');
assert.deepEqual(Buffer.from(await convertPresentation(input.buffer, 'pptx')), pdf);
assert.ok(disconnected);
injectFailure = true;
await assert.rejects(convertPresentation(input, 'pptx'), /Engine failed/);
assert.ok(disconnected);
granted = false;
await assert.rejects(convertPresentation(input, 'pptx'), /permission/i);
await assert.rejects(convertPresentation(input, 'pdf'), /format/i);
assert.equal(connections, 2);
console.log('Native transport passed: multi-chunk upload/download, permission denial, engine errors and disconnection.');
