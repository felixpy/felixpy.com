import { assetUrl } from '../app/asset-url';
import { unpackBpkBuffer } from './asset-worker-client';
import { partLibraryPath, type PartLibrary } from './blender-parts';
import { readResponseBuffer } from './packed-buffer';

const loaded = new Map<string, Promise<void>>();
const readyCollections = new Set<PartLibrary>();
const parts = new Map<string, ArrayBuffer>();

async function readParts(collection: PartLibrary) {
  const prefix = 'studio-parts-' + collection + '-';
  const mark = (phase: string) => performance.mark(prefix + phase);
  mark('fetch-start');
  const response = await fetch(assetUrl(partLibraryPath(collection)));
  mark('fetch-headers');
  const raw = await readResponseBuffer(response);
  mark('unpack-start');
  const restored = await unpackBpkBuffer(raw);
  mark('inflate-end');
  mark('unpack-end');
  for (const [name, bytes] of restored) parts.set(name, bytes);
  readyCollections.add(collection);
  mark('installed');
}

export function hasParts(collection: PartLibrary) {
  return readyCollections.has(collection);
}

export function loadParts(collection: PartLibrary) {
  const cached = loaded.get(collection);
  if (cached) return cached;
  const pending = readParts(collection).catch((error) => {
    loaded.delete(collection);
    throw error;
  });
  loaded.set(collection, pending);
  return pending;
}

export function meshBytes(name: string) {
  const data = parts.get(name);
  if (!data) throw new Error('Missing Blender part ' + name);
  return data;
}
