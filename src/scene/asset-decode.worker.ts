import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { unpackParts } from './blender-parts';

export interface DecodedPmremMip {
  data: Uint16Array;
  width: number;
  height: number;
}

export interface DecodedPmremPayload {
  baseSize: number;
  mipCount: number;
  faces: DecodedPmremMip[][];
}

export type WorkerRequest =
  | { id: number; type: 'inflate'; buffer: ArrayBuffer; detectPmrem?: boolean }
  | { id: number; type: 'unpack-bpk'; buffer: ArrayBuffer }
  | { id: number; type: 'decode-pmrem'; buffer: ArrayBuffer }
  | {
      id: number;
      type: 'meshopt-decode';
      count: number;
      size: number;
      source: Uint8Array;
      mode: string;
      filter?: string;
    };

export type WorkerResponse =
  | { id: number; ok: true; type: 'inflate'; buffer: ArrayBuffer; pmrem?: DecodedPmremPayload }
  | { id: number; ok: true; type: 'unpack-bpk'; entries: Array<[string, ArrayBuffer]> }
  | { id: number; ok: true; type: 'decode-pmrem'; pmrem: DecodedPmremPayload }
  | { id: number; ok: true; type: 'meshopt-decode'; data: Uint8Array }
  | { id: number; ok: false; error: string };

interface DecodeWorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

// Bit-identical to THREE.DataUtils.toHalfFloat without pulling three.core into the worker chunk.
const halfFloatTables = (() => {
  const buffer = new ArrayBuffer(4);
  const floatView = new Float32Array(buffer);
  const uint32View = new Uint32Array(buffer);
  const baseTable = new Uint32Array(512);
  const shiftTable = new Uint32Array(512);

  for (let i = 0; i < 256; ++i) {
    const e = i - 127;
    if (e < -27) {
      baseTable[i] = 0x0000;
      baseTable[i | 0x100] = 0x8000;
      shiftTable[i] = 24;
      shiftTable[i | 0x100] = 24;
    } else if (e < -14) {
      baseTable[i] = 0x0400 >> (-e - 14);
      baseTable[i | 0x100] = (0x0400 >> (-e - 14)) | 0x8000;
      shiftTable[i] = -e - 1;
      shiftTable[i | 0x100] = -e - 1;
    } else if (e <= 15) {
      baseTable[i] = (e + 15) << 10;
      baseTable[i | 0x100] = ((e + 15) << 10) | 0x8000;
      shiftTable[i] = 13;
      shiftTable[i | 0x100] = 13;
    } else if (e < 128) {
      baseTable[i] = 0x7c00;
      baseTable[i | 0x100] = 0xfc00;
      shiftTable[i] = 24;
      shiftTable[i | 0x100] = 24;
    } else {
      baseTable[i] = 0x7c00;
      baseTable[i | 0x100] = 0xfc00;
      shiftTable[i] = 13;
      shiftTable[i | 0x100] = 13;
    }
  }

  return { floatView, uint32View, baseTable, shiftTable };
})();

function toHalfFloat(val: number): number {
  const clamped = val < -65504 ? -65504 : val > 65504 ? 65504 : val;
  halfFloatTables.floatView[0] = clamped;
  const f = halfFloatTables.uint32View[0];
  const e = (f >> 23) & 0x1ff;
  return halfFloatTables.baseTable[e] + ((f & 0x007fffff) >> halfFloatTables.shiftTable[e]);
}

const ALPHA_HALF = toHalfFloat(1);

function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function isPmremBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4d &&
    bytes[2] === 0x52 &&
    bytes[3] === 0x32
  );
}

async function inflateIfGzip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buffer);
  if (!isGzipBytes(bytes)) return buffer;
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function decodePmremPayload(buffer: ArrayBuffer): {
  payload: DecodedPmremPayload;
  transfers: Transferable[];
} {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (!isPmremBytes(bytes)) {
    throw new Error('Invalid PMR2 offline PMREM header');
  }
  const baseSize = view.getUint16(4, true);
  const mipCount = view.getUint16(6, true);
  let required = 12;
  for (let m = 0; m < mipCount; m++) {
    const dim = Math.max(1, baseSize >> m);
    required += 6 * 4 * dim * dim;
  }
  if (bytes.length < required) {
    throw new Error('Incomplete PMR2 offline PMREM payload');
  }

  const faces: DecodedPmremMip[][] = Array.from({ length: 6 }, () => []);
  const transfers: Transferable[] = [];
  let offset = 12;

  for (let m = 0; m < mipCount; m++) {
    const dim = Math.max(1, baseSize >> m);
    const n = dim * dim;
    const rPlane = new Uint8Array(n);
    const gPlane = new Uint8Array(n);
    const bPlane = new Uint8Array(n);
    const ePlane = new Uint8Array(n);

    for (let face = 0; face < 6; face++) {
      for (const plane of [rPlane, gPlane, bPlane, ePlane]) {
        let prev = 0;
        for (let i = 0; i < n; i++) {
          prev = (prev + bytes[offset++]) & 0xff;
          plane[i] = prev;
        }
      }
      const half = new Uint16Array(n * 4);
      for (let i = 0; i < n; i++) {
        const e = ePlane[i];
        const j = i * 4;
        if (e > 0) {
          const scale = 2 ** (e - 136);
          half[j] = toHalfFloat(rPlane[i] * scale);
          half[j + 1] = toHalfFloat(gPlane[i] * scale);
          half[j + 2] = toHalfFloat(bPlane[i] * scale);
        }
        half[j + 3] = ALPHA_HALF;
      }
      faces[face].push({ data: half, width: dim, height: dim });
      transfers.push(half.buffer);
    }
  }

  return { payload: { baseSize, mipCount, faces }, transfers };
}

const workerSelf = globalThis as unknown as DecodeWorkerScope;

workerSelf.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  try {
    switch (message.type) {
      case 'inflate': {
        const buffer = await inflateIfGzip(message.buffer);
        const transfers: Transferable[] = [buffer];
        let pmrem: DecodedPmremPayload | undefined;
        if (message.detectPmrem && isPmremBytes(new Uint8Array(buffer))) {
          try {
            const decoded = decodePmremPayload(buffer);
            pmrem = decoded.payload;
            transfers.push(...decoded.transfers);
          } catch {
            // Keep raw inflated buffer; synchronous decodePmrem will report the error if invoked.
          }
        }
        workerSelf.postMessage({ id: message.id, ok: true, type: 'inflate', buffer, pmrem }, [
          ...new Set(transfers),
        ]);
        return;
      }

      case 'unpack-bpk': {
        const inflated = await inflateIfGzip(message.buffer);
        const parts = unpackParts(inflated);
        const entries: Array<[string, ArrayBuffer]> = [];
        const transfers: Transferable[] = [];
        for (const [name, bytes] of parts) {
          entries.push([name, bytes]);
          transfers.push(bytes);
        }
        workerSelf.postMessage({ id: message.id, ok: true, type: 'unpack-bpk', entries }, [
          ...new Set(transfers),
        ]);
        return;
      }

      case 'decode-pmrem': {
        const inflated = await inflateIfGzip(message.buffer);
        const { payload, transfers } = decodePmremPayload(inflated);
        workerSelf.postMessage(
          { id: message.id, ok: true, type: 'decode-pmrem', pmrem: payload },
          transfers,
        );
        return;
      }

      case 'meshopt-decode': {
        await MeshoptDecoder.ready;
        const target = new Uint8Array(message.count * message.size);
        MeshoptDecoder.decodeGltfBuffer(
          target,
          message.count,
          message.size,
          message.source,
          message.mode,
          message.filter,
        );
        workerSelf.postMessage({ id: message.id, ok: true, type: 'meshopt-decode', data: target }, [
          target.buffer,
        ]);
        return;
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    workerSelf.postMessage({ id: message.id, ok: false, error: reason });
  }
};
