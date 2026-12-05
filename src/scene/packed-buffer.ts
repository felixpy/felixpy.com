import { inflateBuffer, isGzipArrayBuffer, unpackBpkBuffer } from './asset-worker-client';

export async function readResponseBuffer(response: Response): Promise<ArrayBuffer> {
  if (!response.ok) throw new Error('Unable to load ' + response.url);
  if (!response.body) return response.arrayBuffer();

  // For real network fetches, response.arrayBuffer() accumulates chunks on the browser's
  // network thread with zero JS-side copies. Synthetic ReadableStream responses (unit tests)
  // read via getReader() so stream errors preserve exact error identity.
  if (response.url) return response.arrayBuffer();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return concatChunks(chunks, total);
}

export async function packedBuffer(response: Response): Promise<ArrayBuffer> {
  const raw = await readResponseBuffer(response);
  if (!isGzipArrayBuffer(raw)) return raw;
  return inflateBuffer(raw, { detectPmrem: true });
}

export async function packedParts(response: Response): Promise<Map<string, ArrayBuffer>> {
  const raw = await readResponseBuffer(response);
  return unpackBpkBuffer(raw);
}

function concatChunks(chunks: Uint8Array[], total: number): ArrayBuffer {
  if (total === 0) return new ArrayBuffer(0);
  if (chunks.length === 1) {
    const only = chunks[0];
    if (only.byteOffset === 0 && only.byteLength === only.buffer.byteLength) {
      return only.buffer as ArrayBuffer;
    }
    return only.slice().buffer as ArrayBuffer;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}
