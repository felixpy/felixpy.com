import * as T from 'three';
import { display, roomSize, workshopLayout } from './layout';

const roomStation = { y: 1.36, z: 1.49 };
export const eye = {
  x: display.x,
  y: roomStation.y,
  defaultZ: roomStation.z,
  yaw: 0,
  pitch: Math.atan2(display.y - roomStation.y, roomStation.z - display.z),
};
export const roomFov = 63;
export const windowEye = { x: 0.06, y: 1.5, z: 0.585, yaw: Math.PI / 2, pitch: 0.075 };
export const benchEye = { x: 1.02, y: 1.25, z: workshopLayout.z, yaw: -Math.PI / 2, pitch: -0.15 };
export const viewFov = 50;
export const gearEye = { yaw: Math.PI, pitch: -0.028, fov: 50 };

const ROOM_CAMERA_MARGIN = 0.25;
export const MAX_PORTRAIT_FOV = 86;

export const roomCameraBounds = {
  minX: roomSize.west + ROOM_CAMERA_MARGIN,
  maxX: roomSize.east - ROOM_CAMERA_MARGIN,
  minY: 0.35,
  maxY: roomSize.ceiling - ROOM_CAMERA_MARGIN,
  minZ: roomSize.north + ROOM_CAMERA_MARGIN,
  maxZ: roomSize.south - ROOM_CAMERA_MARGIN,
} as const;

export function resolveEffectiveFov(
  baseFov: number,
  aspect: number,
  adaptivePortrait: boolean,
): number {
  if (!adaptivePortrait || !Number.isFinite(aspect) || aspect <= 0 || aspect >= 1) {
    return baseFov;
  }
  if (baseFov >= MAX_PORTRAIT_FOV) return baseFov;
  const safeAspect = Math.max(aspect, 0.25);
  const halfTan = Math.tan(T.MathUtils.degToRad(baseFov / 2)) / Math.sqrt(safeAspect);
  const widened = T.MathUtils.radToDeg(2 * Math.atan(halfTan));
  return T.MathUtils.clamp(widened, baseFov, MAX_PORTRAIT_FOV);
}

export function computeScreenDistance(aspect: number, fov = viewFov): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const screenScale = 0.895;
  const raw =
    Math.max(display.outerHeight, display.outerWidth / safeAspect) /
    (screenScale * 2 * Math.tan(T.MathUtils.degToRad(fov / 2)));
  const maxDistance = Math.max(0.35, roomCameraBounds.maxZ - display.z - display.surface);
  return Math.min(raw, maxDistance);
}

const gearAnchor = new T.Vector3();
const gearTarget = new T.Vector3();

function clampSegmentToRoom(start: T.Vector3, end: T.Vector3, out: T.Vector3): T.Vector3 {
  let t = 1;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  if (dx < -1e-6 && end.x < roomCameraBounds.minX) {
    t = Math.min(t, (roomCameraBounds.minX - start.x) / dx);
  } else if (dx > 1e-6 && end.x > roomCameraBounds.maxX) {
    t = Math.min(t, (roomCameraBounds.maxX - start.x) / dx);
  }
  if (dy < -1e-6 && end.y < roomCameraBounds.minY) {
    t = Math.min(t, (roomCameraBounds.minY - start.y) / dy);
  } else if (dy > 1e-6 && end.y > roomCameraBounds.maxY) {
    t = Math.min(t, (roomCameraBounds.maxY - start.y) / dy);
  }
  if (dz < -1e-6 && end.z < roomCameraBounds.minZ) {
    t = Math.min(t, (roomCameraBounds.minZ - start.z) / dz);
  } else if (dz > 1e-6 && end.z > roomCameraBounds.maxZ) {
    t = Math.min(t, (roomCameraBounds.maxZ - start.z) / dz);
  }
  t = T.MathUtils.clamp(t, 0, 1);
  return out.set(
    T.MathUtils.clamp(start.x + dx * t, roomCameraBounds.minX, roomCameraBounds.maxX),
    T.MathUtils.clamp(start.y + dy * t, roomCameraBounds.minY, roomCameraBounds.maxY),
    T.MathUtils.clamp(start.z + dz * t, roomCameraBounds.minZ, roomCameraBounds.maxZ),
  );
}

export function frameGearWall(
  rack: T.Object3D,
  aspect: number,
  position: T.Vector3,
  fov = gearEye.fov,
) {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const halfAngle = T.MathUtils.degToRad(fov / 2);
  const distance = Math.max(1.83, 1.5 / safeAspect) / (2 * Math.tan(halfAngle));
  rack.localToWorld(gearAnchor.set(0.16, 1.29, 0.12));
  rack.localToWorld(
    gearTarget.set(0.16, 1.29 - distance * Math.tan(gearEye.pitch), 0.12 + distance),
  );
  return clampSegmentToRoom(gearAnchor, gearTarget, position);
}

export function arcball(x: number, y: number, rect: DOMRect, radius: number) {
  const px = (x - rect.left - rect.width / 2) / radius;
  const py = (rect.top + rect.height / 2 - y) / radius;
  const squared = px * px + py * py;
  return new T.Vector3(
    px,
    py,
    squared <= 0.5 ? Math.sqrt(1 - squared) : 0.5 / Math.sqrt(squared),
  ).normalize();
}
