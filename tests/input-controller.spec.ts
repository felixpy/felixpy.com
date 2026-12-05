import { expect, test } from '@playwright/test';
import * as T from 'three';
import {
  createStudioInputController,
  isGrabCursorMode,
  PINCH_ZOOM_SCALE,
  type InputElementTarget,
  type InputWindowTarget,
  type StudioInputCallbacks,
} from '../src/scene/input-controller';
import type { Mode, Target } from '../src/scene/interaction';

class FakeEventTarget implements InputWindowTarget {
  private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Record<string, unknown> = {}) {
    const payload = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...event,
    };
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === 'function') listener(payload as unknown as Event);
      else listener.handleEvent(payload as unknown as Event);
    }
    return payload;
  }

  listenerCount(type?: string) {
    if (type) return this.listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }
}

class FakeElement extends FakeEventTarget implements InputElementTarget {
  clientHeight = 800;
  style = { cursor: '' };
  captured = new Set<number>();

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 400,
      bottom: 800,
      width: 400,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  }

  setPointerCapture(pointerId: number) {
    this.captured.add(pointerId);
  }

  releasePointerCapture(pointerId: number) {
    this.captured.delete(pointerId);
  }

  hasPointerCapture(pointerId: number) {
    return this.captured.has(pointerId);
  }
}

function makeHarness(opts: {
  enableHoverPick: boolean;
  enablePinchZoom: boolean;
  mode?: Mode;
  pickedTarget?: Target;
}) {
  const element = new FakeElement();
  const win = new FakeEventTarget();
  let mode: Mode = opts.mode ?? 'room';
  let pickedTarget = opts.pickedTarget;
  const calls = {
    hoverScheduled: [] as Array<{ x: number; y: number }>,
    hoverCancelled: 0,
    hoverCleared: 0,
    looked: [] as Array<{ area: string; dx: number; dy: number }>,
    zooms: [] as number[],
    opened: [] as Target[],
    exited: 0,
    reset: 0,
    rearPrepared: 0,
    inspectStarts: [] as Array<{ x: number; y: number }>,
    inspectDrags: [] as Array<{ x: number; y: number }>,
  };

  const callbacks: StudioInputCallbacks = {
    getMode: () => mode,
    isRoomVisible: () => true,
    pick: () => pickedTarget,
    scheduleHover: (x, y) => calls.hoverScheduled.push({ x, y }),
    cancelHover: () => {
      calls.hoverCancelled++;
    },
    clearHover: () => {
      calls.hoverCleared++;
    },
    onEngaged: () => {},
    onPrioritizeInput: () => {},
    onCancelInputPriority: () => {},
    onOpenSequenceBump: () => {},
    onPreloadTarget: () => {},
    onPrepareRear: () => {
      calls.rearPrepared++;
    },
    onOpen: (target) => calls.opened.push(target),
    onExit: () => {
      calls.exited++;
      return mode !== 'room';
    },
    onResetView: () => {
      calls.reset++;
    },
    onFirstTurn: () => {},
    onLookAround: (area, dx, dy) => calls.looked.push({ area, dx, dy }),
    onBookshelfPan: () => {},
    onInspectStart: (x, y) => calls.inspectStarts.push({ x, y }),
    onInspectDrag: (x, y) => calls.inspectDrags.push({ x, y }),
    onCaseOrbit: () => {},
    onWindowPan: () => {},
    onZoom: (delta) => calls.zooms.push(delta),
  };

  const controller = createStudioInputController({
    element,
    windowTarget: win,
    enableHoverPick: opts.enableHoverPick,
    enablePinchZoom: opts.enablePinchZoom,
    callbacks,
  });

  return {
    element,
    win,
    calls,
    controller,
    setMode(next: Mode) {
      mode = next;
    },
    setPicked(target: Target | undefined) {
      pickedTarget = target;
    },
  };
}

const sampleTarget: Target = {
  id: 'computer',
  type: 'computer',
  label: '电脑',
  english: 'Computer',
  object: new T.Group(),
};

test('desktop input preserves hover picking, drag look-around, click open, wheel zoom and keyboard', () => {
  const { element, win, calls, controller, setMode } = makeHarness({
    enableHoverPick: true,
    enablePinchZoom: false,
    pickedTarget: sampleTarget,
  });

  // Hover schedules raycast when desktop hover picking is enabled
  element.dispatch('pointermove', { pointerId: 1, clientX: 120, clientY: 200 });
  expect(calls.hoverScheduled).toEqual([{ x: 120, y: 200 }]);

  // Click (< 5px movement) opens target and releases capture
  element.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 120, clientY: 200 });
  expect(element.captured.has(1)).toBe(true);
  element.dispatch('pointerup', { pointerId: 1, clientX: 122, clientY: 201 });
  expect(element.captured.has(1)).toBe(false);
  expect(calls.opened).toEqual([sampleTarget]);

  // Drag (>= 5px movement) rotates camera and suppresses open
  calls.opened.length = 0;
  element.dispatch('pointerdown', { pointerId: 2, button: 0, clientX: 100, clientY: 100 });
  element.dispatch('pointermove', { pointerId: 2, clientX: 125, clientY: 112, timeStamp: 10 });
  expect(calls.looked).toEqual([{ area: 'room', dx: 25, dy: 12 }]);
  expect(element.style.cursor).toBe('grabbing');
  expect(controller.isDragging()).toBe(true);
  element.dispatch('pointerup', { pointerId: 2, clientX: 125, clientY: 112 });
  expect(calls.opened).toEqual([]);
  expect(element.style.cursor).toBe('grab');

  // Wheel emits scaled zoom delta
  const wheelEvent = element.dispatch('wheel', { deltaY: -10, deltaMode: 1 });
  expect(wheelEvent.defaultPrevented).toBe(true);
  expect(calls.zooms).toEqual([-180]);

  // Keyboard arrows, KeyE, Escape, dblclick
  const arrowDown = win.dispatch('keydown', { code: 'ArrowLeft', key: 'ArrowLeft', repeat: false });
  expect(arrowDown.defaultPrevented).toBe(true);
  expect(controller.turning.has('ArrowLeft')).toBe(true);
  win.dispatch('keyup', { code: 'ArrowLeft' });
  expect(controller.turning.has('ArrowLeft')).toBe(false);

  const keyE = win.dispatch('keydown', { code: 'KeyE', key: 'e', repeat: false });
  expect(keyE.defaultPrevented).toBe(true);
  expect(calls.opened).toEqual([sampleTarget]);

  setMode('bench');
  const esc = win.dispatch('keydown', { code: 'Escape', key: 'Escape', repeat: false });
  expect(esc.defaultPrevented).toBe(true);
  expect(calls.exited).toBe(1);

  element.dispatch('dblclick');
  expect(calls.reset).toBe(1);

  controller.dispose();
  expect(element.listenerCount()).toBe(0);
  expect(win.listenerCount()).toBe(0);
});

test('mobile input disables hover raycasts and maps two-finger pinch cleanly without drag or tap misfire', () => {
  const { element, calls, controller, setMode } = makeHarness({
    enableHoverPick: false,
    enablePinchZoom: true,
    pickedTarget: sampleTarget,
  });

  // Hover raycasts are never scheduled on mobile in room or map mode
  element.dispatch('pointermove', { pointerId: 1, clientX: 50, clientY: 80 });
  setMode('map');
  element.dispatch('pointermove', { pointerId: 1, clientX: 60, clientY: 90 });
  expect(calls.hoverScheduled).toEqual([]);

  // Back to room: start single-finger drag, then add second finger for pinch
  setMode('room');
  element.dispatch('pointerdown', { pointerId: 10, button: 0, clientX: 100, clientY: 200 });
  element.dispatch('pointermove', { pointerId: 10, clientX: 120, clientY: 200, timeStamp: 1 });
  expect(calls.looked).toHaveLength(1);

  // Second finger touches down: cancels single-finger drag
  element.dispatch('pointerdown', { pointerId: 11, button: 0, clientX: 220, clientY: 200 });
  expect(controller.getActivePointerCount()).toBe(2);
  expect(controller.isDragging()).toBe(true);

  // Spread fingers apart by +50px -> negative zoom delta (zoom in), no camera look delta
  element.dispatch('pointermove', { pointerId: 11, clientX: 270, clientY: 200 });
  expect(calls.looked).toHaveLength(1);
  expect(calls.zooms).toEqual([-50 * PINCH_ZOOM_SCALE]);

  // Pinch fingers together by -30px -> positive zoom delta (zoom out)
  element.dispatch('pointermove', { pointerId: 10, clientX: 150, clientY: 200 });
  expect(calls.zooms).toEqual([-50 * PINCH_ZOOM_SCALE, 30 * PINCH_ZOOM_SCALE]);

  // Lift fingers one by one: no accidental tap/open and no sudden drag jump
  element.dispatch('pointerup', { pointerId: 11, clientX: 270, clientY: 200 });
  element.dispatch('pointermove', { pointerId: 10, clientX: 170, clientY: 200 });
  expect(calls.looked).toHaveLength(1);
  element.dispatch('pointerup', { pointerId: 10, clientX: 170, clientY: 200 });
  expect(calls.opened).toEqual([]);
  expect(controller.getActivePointerCount()).toBe(0);

  // Subsequent clean single-finger tap opens target normally
  element.dispatch('pointerdown', { pointerId: 12, button: 0, clientX: 100, clientY: 200 });
  element.dispatch('pointerup', { pointerId: 12, clientX: 101, clientY: 201 });
  expect(calls.opened).toEqual([sampleTarget]);

  controller.dispose();
});

test('inspect mode exposes grab cursor helper and toggles grabbing cursor during model drag', () => {
  for (const mode of ['room', 'bench', 'gear', 'bookshelf', 'inspect', 'case'] as const) {
    expect(isGrabCursorMode(mode)).toBe(true);
  }
  for (const mode of [
    'board',
    'map',
    'window',
    'remote',
    'computer',
    'drawer',
    'returning',
  ] as const) {
    expect(isGrabCursorMode(mode)).toBe(false);
  }

  const { element, calls, controller } = makeHarness({
    enableHoverPick: true,
    enablePinchZoom: false,
    mode: 'inspect',
  });

  element.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 200, clientY: 300 });
  expect(calls.inspectStarts).toEqual([{ x: 200, y: 300 }]);

  element.dispatch('pointermove', { pointerId: 1, clientX: 240, clientY: 320 });
  expect(calls.inspectDrags).toEqual([{ x: 240, y: 320 }]);
  expect(element.style.cursor).toBe('grabbing');
  expect(controller.isDragging()).toBe(true);

  element.dispatch('pointerup', { pointerId: 1, clientX: 240, clientY: 320 });
  expect(element.style.cursor).toBe('grab');
  expect(controller.isDragging()).toBe(false);

  controller.dispose();
});
