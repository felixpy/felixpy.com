import { expect, test } from '@playwright/test';
import * as T from 'three';
import {
  computeScreenDistance,
  frameGearWall,
  gearEye,
  MAX_PORTRAIT_FOV,
  resolveEffectiveFov,
  roomCameraBounds,
  roomFov,
  viewFov,
} from '../src/scene/camera';
import { display, roomSize } from '../src/scene/layout';
import { frameWallSurface, type WallFocus } from '../src/scene/view-framing';

test('resolveEffectiveFov preserves desktop FOV and smoothly widens portrait FOV within bounds', () => {
  // Desktop / disabled adaptive mode: exact passthrough
  expect(resolveEffectiveFov(roomFov, 16 / 9, false)).toBe(roomFov);
  expect(resolveEffectiveFov(roomFov, 390 / 844, false)).toBe(roomFov);
  expect(resolveEffectiveFov(viewFov, 390 / 844, false)).toBe(viewFov);

  // Adaptive enabled on landscape or square: exact passthrough
  expect(resolveEffectiveFov(roomFov, 16 / 9, true)).toBe(roomFov);
  expect(resolveEffectiveFov(roomFov, 844 / 390, true)).toBe(roomFov);
  expect(resolveEffectiveFov(roomFov, 1, true)).toBe(roomFov);

  // Portrait phone (390x844): widens smoothly and stays in [baseFov, 86]
  const portraitAspect = 390 / 844;
  const portraitRoom = resolveEffectiveFov(roomFov, portraitAspect, true);
  const portraitView = resolveEffectiveFov(viewFov, portraitAspect, true);
  const portraitZoomIn = resolveEffectiveFov(32, portraitAspect, true);
  const portraitZoomOut = resolveEffectiveFov(64, portraitAspect, true);
  expect(portraitRoom).toBeGreaterThan(roomFov);
  expect(portraitRoom).toBeLessThanOrEqual(MAX_PORTRAIT_FOV);
  expect(portraitView).toBeGreaterThan(viewFov);
  expect(portraitView).toBeLessThan(portraitRoom);
  expect(portraitZoomIn).toBeGreaterThan(32);
  expect(portraitZoomIn).toBeLessThan(portraitView);
  expect(portraitZoomOut).toBeGreaterThan(portraitRoom);
  expect(portraitZoomOut).toBeLessThanOrEqual(MAX_PORTRAIT_FOV);

  // Ultra-narrow viewport clamps cleanly to MAX_PORTRAIT_FOV without NaN
  const extreme = resolveEffectiveFov(roomFov, 0.2, true);
  expect(extreme).toBe(MAX_PORTRAIT_FOV);
  expect(resolveEffectiveFov(roomFov, 0, true)).toBe(roomFov);
  expect(resolveEffectiveFov(roomFov, Number.NaN, true)).toBe(roomFov);
});

test('computeScreenDistance matches desktop framing and clamps inside south wall on narrow portrait', () => {
  const desktopAspect = 16 / 9;
  const expectedDesktop =
    Math.max(display.outerHeight, display.outerWidth / desktopAspect) /
    (0.895 * 2 * Math.tan(T.MathUtils.degToRad(viewFov / 2)));
  expect(computeScreenDistance(desktopAspect, viewFov)).toBeCloseTo(expectedDesktop, 6);

  for (const aspect of [390 / 844, 0.3, 0.2]) {
    const distance = computeScreenDistance(aspect, viewFov);
    const cameraZ = display.z + distance + display.surface;
    expect(Number.isFinite(cameraZ)).toBe(true);
    expect(cameraZ).toBeLessThanOrEqual(roomCameraBounds.maxZ + 1e-6);
    expect(cameraZ).toBeLessThan(roomSize.south);
  }
});

test('frameGearWall preserves desktop position and keeps portrait cameras inside room bounds', () => {
  const rearWall = new T.Group();
  rearWall.position.set(0, 0, roomSize.south - 0.018);
  rearWall.rotation.y = Math.PI;
  const rack = new T.Group();
  rack.position.set(-0.71, 0, 0);
  rearWall.add(rack);
  rearWall.updateMatrixWorld(true);

  const desktopPos = new T.Vector3();
  frameGearWall(rack, 16 / 9, desktopPos);
  const expectedDist = 1.83 / (2 * Math.tan(T.MathUtils.degToRad(gearEye.fov / 2)));
  const expectedDesktop = rack.localToWorld(
    new T.Vector3(0.16, 1.29 - expectedDist * Math.tan(gearEye.pitch), 0.12 + expectedDist),
  );
  expect(desktopPos.distanceTo(expectedDesktop)).toBeLessThan(1e-6);

  for (const aspect of [390 / 844, 0.3, 0.2]) {
    const pos = new T.Vector3();
    frameGearWall(rack, aspect, pos);
    expect(pos.x).toBeGreaterThanOrEqual(roomCameraBounds.minX - 1e-6);
    expect(pos.x).toBeLessThanOrEqual(roomCameraBounds.maxX + 1e-6);
    expect(pos.y).toBeGreaterThanOrEqual(roomCameraBounds.minY - 1e-6);
    expect(pos.y).toBeLessThanOrEqual(roomCameraBounds.maxY + 1e-6);
    expect(pos.z).toBeGreaterThanOrEqual(roomCameraBounds.minZ - 1e-6);
    expect(pos.z).toBeLessThanOrEqual(roomCameraBounds.maxZ + 1e-6);
    expect(pos.z).toBeGreaterThan(roomSize.north);
  }
});

test('frameWallSurface clamps narrow portrait camera retreat inside room bounds while keeping desktop unchanged', () => {
  const boardObj = new T.Group();
  const makeWall = (type: WallFocus['type'], width: number, height: number): WallFocus => ({
    type,
    object: boardObj,
    bounds: new T.Box3(
      new T.Vector3(-width / 2, -height / 2, -0.1),
      new T.Vector3(width / 2, height / 2, 0.1),
    ),
    center: new T.Vector3(0.4, 1.35, roomSize.north + 0.08),
    fov: viewFov,
    panY: 0,
  });

  // Desktop bookshelf framing unchanged
  const desktopShelf = makeWall('bookshelf', 1.3, 2.1);
  const desktopPos = new T.Vector3();
  const desktopPitch = frameWallSurface(desktopShelf, 1280 / 800, desktopPos);
  const expectedHalf = 2.1 / 1.79;
  const expectedDist = expectedHalf / Math.tan(T.MathUtils.degToRad(viewFov / 2));
  expect(desktopPitch).toBeCloseTo(0, 6);
  expect(desktopPos.z).toBeCloseTo(desktopShelf.center.z + expectedDist, 6);

  // Portrait wide wall board & map never retreat behind roomSize.south
  for (const type of ['board', 'map', 'bookshelf'] as const) {
    const wall = makeWall(type, 1.9, 1.4);
    for (const aspect of [390 / 844, 0.3, 0.2]) {
      const pos = new T.Vector3();
      const baseFov = resolveEffectiveFov(viewFov, aspect, true);
      const pitch = frameWallSurface(wall, aspect, pos, baseFov, baseFov);
      expect(Number.isFinite(pitch)).toBe(true);
      expect(pos.z).toBeLessThanOrEqual(roomCameraBounds.maxZ + 1e-6);
      expect(pos.z).toBeLessThan(roomSize.south);
      expect(pos.x).toBeGreaterThanOrEqual(roomCameraBounds.minX - 1e-6);
      expect(pos.x).toBeLessThanOrEqual(roomCameraBounds.maxX + 1e-6);
    }
  }

  // Bookshelf panY stays bounded when unzoomed and expands when zoomed in
  const shelf = makeWall('bookshelf', 1.3, 2.1);
  shelf.panY = 0.5;
  const baseFov = resolveEffectiveFov(viewFov, 390 / 844, true);
  frameWallSurface(shelf, 390 / 844, new T.Vector3(), baseFov, baseFov);
  expect(shelf.panY).toBe(0);

  shelf.fov = 22;
  shelf.panY = 0.5;
  const zoomedFov = resolveEffectiveFov(shelf.fov, 390 / 844, true);
  frameWallSurface(shelf, 390 / 844, new T.Vector3(), baseFov, zoomedFov);
  expect(shelf.panY).toBeGreaterThan(0);
  expect(shelf.panY).toBeLessThanOrEqual(0.5);
});
