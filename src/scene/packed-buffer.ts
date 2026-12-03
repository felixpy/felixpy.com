export async function packedBuffer(response: Response): Promise<ArrayBuffer> {
  if (!response.ok) throw new Error('Unable to load ' + response.url);
  if (!response.body) return response.arrayBuffer();

  const reader = response.body.getReader();
  const head: Uint8Array[] = [];
  let headBytes = 0;

  try {
    while (headBytes < 2) {
      const { value, done } = await reader.read();
      if (done) {
        reader.releaseLock();
        return concatChunks(head, headBytes);
      }
      if (value && value.byteLength > 0) {
        head.push(value);
        headBytes += value.byteLength;
      }
    }
  } catch (error) {
    reader.releaseLock();
    throw error;
  }

  const first = head[0][0];
  const second = head[0].byteLength >= 2 ? head[0][1] : head[1][0];
  const isGzip = first === 0x1f && second === 0x8b;

  if (!isGzip) {
    const chunks = head;
    let total = headBytes;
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

  let headIndex = 0;
  const combined = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (headIndex < head.length) {
        controller.enqueue(head[headIndex++] as Uint8Array<ArrayBuffer>);
        return;
      }
      try {
        const { value, done } = await reader.read();
        if (done) {
          reader.releaseLock();
          controller.close();
        } else if (value) {
          controller.enqueue(value as Uint8Array<ArrayBuffer>);
        }
      } catch (error) {
        reader.releaseLock();
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).finally(() => reader.releaseLock());
    },
  });

  const stream = combined.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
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
