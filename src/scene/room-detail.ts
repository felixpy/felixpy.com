import * as T from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { assetUrl } from '../app/asset-url';
import { packedBuffer } from './packed-buffer';
import { surfaceKey } from './surface-finish';

export { surfaceKey } from './surface-finish';

export function hasRoomLodKey(
  geometry: T.BufferGeometry,
  lodKeys: ReadonlySet<string>,
  lodCounts?: ReadonlySet<number>,
): boolean {
  if (!lodKeys.size || geometry.drawRange.count !== Infinity) return false;
  const count = geometry.attributes.position?.count;
  if (!count || (lodCounts && !lodCounts.has(count))) return false;
  const key = surfaceKey(geometry);
  return key !== '' && lodKeys.has(key);
}

export function roomDetail(interior: T.Object3D, signal: AbortSignal) {
  const indices = new Map<string, T.BufferAttribute>();
  const counts = new Set<number>();
  const changed = new Map<
    T.BufferGeometry,
    { full: T.BufferAttribute | null; room: T.BufferAttribute }
  >();
  const checked = new WeakSet<T.BufferGeometry>();
  const fullDetail = new Set<T.BufferGeometry>();
  let focused: T.Object3D | undefined;
  let reduced = false;
  let loading: Promise<void> | undefined;

  function apply() {
    if (!reduced || !indices.size || signal.aborted) return;
    fullDetail.clear();
    focused?.traverse((object) => {
      if (object instanceof T.Mesh) fullDetail.add(object.geometry);
    });
    for (const [geometry, pair] of changed) {
      const index = fullDetail.has(geometry) ? pair.full : pair.room;
      if (geometry.index !== index) geometry.setIndex(index);
    }
    interior.traverse((object) => {
      if (!(object instanceof T.Mesh) || Array.isArray(object.material)) return;
      const geometry = object.geometry as T.BufferGeometry;
      if (checked.has(geometry)) return;
      checked.add(geometry);
      if (geometry.drawRange.count !== Infinity || !counts.has(geometry.attributes.position?.count))
        return;
      const matching = indices.get(surfaceKey(geometry));
      if (!matching) return;
      changed.set(geometry, { full: geometry.index, room: matching });
      if (!fullDetail.has(geometry)) geometry.setIndex(matching);
    });
  }

  async function load() {
    const [buffer] = await Promise.all([
      fetch(assetUrl('/media/models/room-lod.gz'), { signal }).then(packedBuffer),
      MeshoptDecoder.ready,
    ]);
    if (signal.aborted) return;
    const view = new DataView(buffer),
      decoder = new TextDecoder();
    if (view.getUint32(0) !== 0x4c4f4431) throw new Error('Invalid room detail mesh');
    for (let pos = 4; pos < buffer.byteLength;) {
      const keyLength = view.getUint8(pos),
        count = view.getUint32(pos + 1, true),
        bytes = view.getUint32(pos + 5, true);
      const key = decoder.decode(new Uint8Array(buffer, pos + 9, keyLength));
      const start = pos + 9 + keyLength;
      const vertexCount = Number(key.split('-', 1)[0]);
      const output = vertexCount > 65535 ? new Uint32Array(count) : new Uint16Array(count);
      MeshoptDecoder.decodeIndexBuffer(
        new Uint8Array(output.buffer),
        count,
        output.BYTES_PER_ELEMENT,
        new Uint8Array(buffer, start, bytes),
      );
      indices.set(key, new T.BufferAttribute(output, 1));
      counts.add(vertexCount);
      pos = start + bytes;
    }
    apply();
  }
  function preload() {
    if (!loading)
      loading = load().catch(() => {
        loading = undefined;
      });
    return loading;
  }

  return {
    refresh: apply,
    preload,
    isLoaded() {
      return indices.size > 0;
    },
    hasLodGeometry(geometry: T.BufferGeometry) {
      if (changed.has(geometry)) return true;
      if (!indices.size || geometry.drawRange.count !== Infinity) return false;
      const count = geometry.attributes.position?.count;
      if (!count || !counts.has(count)) return false;
      return indices.has(surfaceKey(geometry));
    },
    getLodPair(geometry: T.BufferGeometry) {
      const existing = changed.get(geometry);
      if (existing) return existing;
      if (!indices.size || geometry.drawRange.count !== Infinity) return undefined;
      const count = geometry.attributes.position?.count;
      if (!count || !counts.has(count)) return undefined;
      const matching = indices.get(surfaceKey(geometry));
      if (!matching) return undefined;
      return { full: geometry.index, room: matching };
    },
    registerLodPair(
      geometry: T.BufferGeometry,
      full: T.BufferAttribute | null,
      room: T.BufferAttribute,
    ) {
      checked.add(geometry);
      changed.set(geometry, { full, room });
      const target = reduced && !fullDetail.has(geometry) ? room : full;
      if (geometry.index !== target) geometry.setIndex(target);
    },
    unregisterLod(geometry: T.BufferGeometry) {
      changed.delete(geometry);
    },
    select(low: boolean, focus?: T.Object3D) {
      if (low === reduced && focus === focused) return;
      reduced = low;
      focused = focus;
      if (!low) {
        for (const [geometry, { full }] of changed) {
          geometry.setIndex(full);
          checked.delete(geometry);
        }
        changed.clear();
        fullDetail.clear();
      } else {
        void preload();
        apply();
      }
    },
  };
}

export type RoomDetail = ReturnType<typeof roomDetail>;
