import type { MeshoptDecoder as MeshoptDecoderType } from 'three/addons/libs/meshopt_decoder.module.js';
import { resolveStudioFormFactor } from '../app/studio-platform';
import type {
  DecodedPmremMip,
  DecodedPmremPayload,
  WorkerRequest,
  WorkerResponse,
} from './asset-decode.worker';
import { unpackParts } from './blender-parts';

export type { DecodedPmremMip, DecodedPmremPayload };

export type MeshoptMode = 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
export type MeshoptFilter = 'NONE' | 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL' | 'COLOR';

export interface AssetWorkerConfig {
  maxWorkers?: number;
  disabled?: boolean;
}

export interface AssetWorkerStats {
  supported: boolean;
  activeWorkers: number;
  maxWorkers: number;
  pendingJobs: number;
  completedJobs: number;
  fallbackJobs: number;
}

export const MAX_ASSET_WORKERS = 2;

type PendingJob = {
  resolve: (response: Extract<WorkerResponse, { ok: true }>) => void;
  reject: (error: Error) => void;
};

type WorkerSlot = {
  worker: Worker;
  pending: Map<number, PendingJob>;
  retiring: boolean;
  healthy: boolean;
};

const predecodedPmremCache = new WeakMap<ArrayBuffer, DecodedPmremPayload>();

let configuredMaxWorkers: number | null = null;
let workersFailed = false;
let nextRequestId = 1;
let roundRobinCursor = 0;
let completedJobs = 0;
let fallbackJobs = 0;
const workerPool: WorkerSlot[] = [];

let mainThreadMeshoptPromise: Promise<typeof MeshoptDecoderType> | null = null;

function isDisabledByQuery(): boolean {
  if (typeof location === 'undefined') return false;
  return new URLSearchParams(location.search).get('studio-workers') === 'off';
}

export function resolveDefaultAssetWorkerLimit(options?: {
  navigator?: Navigator;
  search?: string;
}): number {
  if (typeof Worker === 'undefined' || workersFailed || isDisabledByQuery()) return 0;
  const formFactor = resolveStudioFormFactor({
    navigator: options?.navigator,
    search: options?.search,
  });
  if (formFactor === 'mobile') return 1;
  const nav = options?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  const cores = nav?.hardwareConcurrency || 2;
  return Math.min(MAX_ASSET_WORKERS, Math.max(1, Math.floor(cores / 2)));
}

function activeWorkerLimit(): number {
  if (typeof Worker === 'undefined' || workersFailed || isDisabledByQuery()) return 0;
  if (configuredMaxWorkers !== null) return configuredMaxWorkers;
  return resolveDefaultAssetWorkerLimit();
}

function clampWorkerLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(MAX_ASSET_WORKERS, Math.floor(limit));
}

function retireExcessWorkers(limit: number) {
  for (let i = workerPool.length - 1; i >= limit; i--) {
    const slot = workerPool[i];
    if (slot.pending.size === 0) {
      slot.worker.terminate();
      workerPool.splice(i, 1);
    } else {
      slot.retiring = true;
    }
  }
}

export function configureAssetWorkers(options?: AssetWorkerConfig): number {
  if (!options) return activeWorkerLimit();
  if (options.disabled) {
    configuredMaxWorkers = 0;
  } else if (options.maxWorkers !== undefined) {
    configuredMaxWorkers = clampWorkerLimit(options.maxWorkers);
  }
  const limit = activeWorkerLimit();
  retireExcessWorkers(limit);
  return limit;
}

export function resetAssetWorkerConfig(): void {
  configuredMaxWorkers = null;
  workersFailed = false;
  retireExcessWorkers(activeWorkerLimit());
}

export function terminateAssetWorkers(): void {
  const slots = workerPool.splice(0, workerPool.length);
  for (const slot of slots) {
    slot.worker.terminate();
    for (const job of slot.pending.values()) {
      job.reject(new Error('Asset worker terminated'));
    }
    slot.pending.clear();
  }
}

export function isAssetWorkerAvailable(): boolean {
  return activeWorkerLimit() > 0;
}

export function getAssetWorkerStats(): AssetWorkerStats {
  let pendingJobs = 0;
  for (const slot of workerPool) pendingJobs += slot.pending.size;
  return {
    supported: typeof Worker !== 'undefined' && !workersFailed,
    activeWorkers: workerPool.length,
    maxWorkers: activeWorkerLimit(),
    pendingJobs,
    completedJobs,
    fallbackJobs,
  };
}

export function registerPredecodedPmrem(buffer: ArrayBuffer, payload: DecodedPmremPayload): void {
  predecodedPmremCache.set(buffer, payload);
}

export function consumePredecodedPmrem(buffer: ArrayBuffer): DecodedPmremPayload | undefined {
  const cached = predecodedPmremCache.get(buffer);
  if (cached) predecodedPmremCache.delete(buffer);
  return cached;
}

function spawnWorkerSlot(): WorkerSlot | null {
  try {
    const worker = new Worker(new URL('./asset-decode.worker.ts', import.meta.url), {
      type: 'module',
    });
    const slot: WorkerSlot = {
      worker,
      pending: new Map(),
      retiring: false,
      healthy: false,
    };

    const failSlot = (reason: string) => {
      if (!slot.healthy) workersFailed = true;
      const index = workerPool.indexOf(slot);
      if (index !== -1) workerPool.splice(index, 1);
      worker.terminate();
      for (const job of slot.pending.values()) {
        job.reject(new Error(reason));
      }
      slot.pending.clear();
    };

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      slot.healthy = true;
      const response = event.data;
      const job = slot.pending.get(response.id);
      if (!job) return;
      slot.pending.delete(response.id);
      if (response.ok) {
        completedJobs++;
        job.resolve(response);
      } else {
        job.reject(new Error(response.error));
      }
      if (slot.retiring && slot.pending.size === 0) {
        const index = workerPool.indexOf(slot);
        if (index !== -1) workerPool.splice(index, 1);
        worker.terminate();
      }
    };

    worker.onerror = (event) => {
      const message = event.message || 'Asset decode worker error';
      failSlot(message);
    };

    worker.onmessageerror = () => {
      failSlot('Asset decode worker message deserialization error');
    };

    workerPool.push(slot);
    return slot;
  } catch {
    workersFailed = true;
    return null;
  }
}

export function warmAssetWorkers(): void {
  const limit = activeWorkerLimit();
  if (limit > 0 && workerPool.length === 0) {
    spawnWorkerSlot();
  }
}

function selectWorkerSlot(): WorkerSlot | null {
  const limit = activeWorkerLimit();
  if (limit <= 0) return null;

  const eligible = workerPool.filter((slot) => !slot.retiring);
  if (eligible.length === 0) {
    return spawnWorkerSlot();
  }

  let best = eligible[0];
  for (let i = 1; i < eligible.length; i++) {
    const candidate = eligible[(roundRobinCursor + i) % eligible.length];
    if (candidate.pending.size < best.pending.size) {
      best = candidate;
    }
  }
  roundRobinCursor = (roundRobinCursor + 1) % eligible.length;

  if (best.pending.size > 0 && eligible.length < limit) {
    const fresh = spawnWorkerSlot();
    if (fresh) return fresh;
  }

  return best;
}

type WorkerRequestWithoutId =
  | { type: 'inflate'; buffer: ArrayBuffer; detectPmrem?: boolean }
  | { type: 'unpack-bpk'; buffer: ArrayBuffer }
  | { type: 'decode-pmrem'; buffer: ArrayBuffer }
  | {
      type: 'meshopt-decode';
      count: number;
      size: number;
      source: Uint8Array;
      mode: string;
      filter?: string;
    };

function dispatchToWorker<R extends WorkerRequestWithoutId>(
  slot: WorkerSlot,
  payload: R,
  transfers: Transferable[],
): Promise<Extract<WorkerResponse, { ok: true; type: R['type'] }>> {
  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    slot.pending.set(id, {
      resolve: (response) =>
        resolve(response as Extract<WorkerResponse, { ok: true; type: R['type'] }>),
      reject,
    });
    try {
      slot.worker.postMessage({ ...payload, id } as WorkerRequest, transfers);
    } catch (error) {
      slot.pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function isGzipArrayBuffer(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 2) return false;
  const header = new Uint8Array(buffer, 0, 2);
  return header[0] === 0x1f && header[1] === 0x8b;
}

export async function inflateGzipFallback(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  if (!isGzipArrayBuffer(buffer)) return buffer;
  const bytes = new Uint8Array(buffer);
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

export async function inflateBuffer(
  buffer: ArrayBuffer,
  options?: { detectPmrem?: boolean },
): Promise<ArrayBuffer> {
  if (!isGzipArrayBuffer(buffer)) return buffer;
  const slot = selectWorkerSlot();
  if (!slot) {
    fallbackJobs++;
    return inflateGzipFallback(buffer);
  }
  const response = await dispatchToWorker(
    slot,
    { type: 'inflate', buffer, detectPmrem: options?.detectPmrem },
    [buffer],
  );
  if (response.pmrem) {
    registerPredecodedPmrem(response.buffer, response.pmrem);
  }
  return response.buffer;
}

export async function unpackBpkBuffer(buffer: ArrayBuffer): Promise<Map<string, ArrayBuffer>> {
  const slot = selectWorkerSlot();
  if (!slot) {
    fallbackJobs++;
    const inflated = await inflateGzipFallback(buffer);
    return unpackParts(inflated);
  }
  const response = await dispatchToWorker(slot, { type: 'unpack-bpk', buffer }, [buffer]);
  return new Map(response.entries);
}

export async function decodePmremInWorker(
  buffer: ArrayBuffer,
  options?: { transfer?: boolean },
): Promise<DecodedPmremPayload | null> {
  const slot = selectWorkerSlot();
  if (!slot) return null;
  const payloadBuffer = options?.transfer ? buffer : buffer.slice(0);
  const response = await dispatchToWorker(slot, { type: 'decode-pmrem', buffer: payloadBuffer }, [
    payloadBuffer,
  ]);
  return response.pmrem;
}

async function loadMainThreadMeshopt(): Promise<typeof MeshoptDecoderType> {
  if (!mainThreadMeshoptPromise) {
    mainThreadMeshoptPromise = import('three/addons/libs/meshopt_decoder.module.js').then(
      async ({ MeshoptDecoder }) => {
        await MeshoptDecoder.ready;
        return MeshoptDecoder;
      },
    );
  }
  return mainThreadMeshoptPromise;
}

export async function decodeMeshoptBufferAsync(
  count: number,
  size: number,
  source: Uint8Array,
  mode: string,
  filter?: string,
): Promise<Uint8Array> {
  const slot = selectWorkerSlot();
  if (!slot) {
    fallbackJobs++;
    const decoder = await loadMainThreadMeshopt();
    return decoder.decodeGltfBufferAsync(count, size, source, mode, filter);
  }
  // Copy only the compressed sub-range so we never detach GLTFLoader's shared GLB binary buffer.
  const copy = source.slice();
  const response = await dispatchToWorker(
    slot,
    { type: 'meshopt-decode', count, size, source: copy, mode, filter },
    [copy.buffer],
  );
  return response.data;
}

export function createWorkerMeshoptDecoder(): typeof MeshoptDecoderType {
  const supported = typeof WebAssembly === 'object';
  return {
    supported,
    get ready(): Promise<void> {
      if (!supported) return Promise.resolve();
      if (isAssetWorkerAvailable()) {
        warmAssetWorkers();
        return Promise.resolve();
      }
      return loadMainThreadMeshopt().then(() => {});
    },
    useWorkers(count: number) {
      configureAssetWorkers({ maxWorkers: count });
    },
    decodeGltfBufferAsync(
      count: number,
      size: number,
      source: Uint8Array,
      mode: string,
      filter?: string,
    ) {
      return decodeMeshoptBufferAsync(count, size, source, mode, filter);
    },
    decodeGltfBuffer() {
      throw new Error('Use decodeGltfBufferAsync with worker Meshopt decoder');
    },
    decodeVertexBuffer() {
      throw new Error('Use decodeGltfBufferAsync with worker Meshopt decoder');
    },
    decodeIndexBuffer() {
      throw new Error('Use decodeGltfBufferAsync with worker Meshopt decoder');
    },
    decodeIndexSequence() {
      throw new Error('Use decodeGltfBufferAsync with worker Meshopt decoder');
    },
  };
}
