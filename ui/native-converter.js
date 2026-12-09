import { ext } from "./compat.js";

export const CONVERTER_HOST = "org.slidesos.converter";
export const CONVERTER_PERMISSION = "nativeMessaging";
export const NATIVE_CHUNK_BYTES = 192 * 1024;
export const MAX_PRESENTATION_BYTES = 128 * 1024 * 1024;

function call(port, message) {
  return new Promise((resolve, reject) => {
    const onMessage = response => {
      cleanup();
      if (response?.ok) resolve(response);
      else reject(new Error(response?.error || "The local converter returned an error."));
    };
    const onDisconnect = () => {
      const reason = ext?.runtime?.lastError?.message;
      cleanup();
      reject(new Error(reason || "The local converter disconnected."));
    };
    const cleanup = () => {
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
    };
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    try { port.postMessage(message); }
    catch (error) { cleanup(); reject(error); }
  });
}

async function requestConverterPermission() {
  if (!ext?.permissions?.request) return false;
  // Request directly in the click handler to preserve the browser user gesture.
  return Boolean(await ext.permissions.request({ permissions: [CONVERTER_PERMISSION] }));
}

export async function convertPresentation(buffer, format) {
  const input = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  if (!(input instanceof Uint8Array) || !input.length || input.length > MAX_PRESENTATION_BYTES) {
    throw new Error("Presentation must be a non-empty file no larger than 128 MiB.");
  }
  if (format !== "ppt" && format !== "pptx") throw new Error("Unsupported presentation format.");
  if (!await requestConverterPermission()) throw new Error("Local conversion permission was not granted.");
  if (!ext?.runtime?.connectNative) throw new Error("Native messaging is not available in this browser.");
  const port = ext.runtime.connectNative(CONVERTER_HOST);
  try {
    await call(port, { op: "start", format, size: input.length });
    for (let offset = 0; offset < input.length; offset += NATIVE_CHUNK_BYTES) {
      const chunk = input.subarray(offset, Math.min(input.length, offset + NATIVE_CHUNK_BYTES));
      let binary = "";
      for (let start = 0; start < chunk.length; start += 0x8000) {
        binary += String.fromCharCode(...chunk.subarray(start, Math.min(chunk.length, start + 0x8000)));
      }
      await call(port, { op: "write", data: btoa(binary) });
    }
    const converted = await call(port, { op: "convert" });
    if (!Number.isSafeInteger(converted.size) || converted.size <= 0 || converted.size > MAX_PRESENTATION_BYTES) {
      throw new Error("Converted PDF exceeds the 128 MiB safety limit.");
    }
    const output = new Uint8Array(converted.size);
    let offset = 0;
    while (offset < output.length) {
      const response = await call(port, { op: "read" });
      const binary = atob(response.data || "");
      if (!binary.length || offset + binary.length > output.length) throw new Error("Invalid PDF data from local converter.");
      for (let i = 0; i < binary.length; i++) output[offset + i] = binary.charCodeAt(i);
      offset += binary.length;
    }
    if (new TextDecoder().decode(output.subarray(0, 5)) !== "%PDF-") {
      throw new Error("The local converter did not return a valid PDF.");
    }
    return output;
  } finally {
    try { port.disconnect(); } catch { /* already disconnected */ }
  }
}
