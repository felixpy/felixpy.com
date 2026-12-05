import {
  atWindow,
  canLookAround,
  canPick,
  isStation,
  type Mode,
  type Station,
  type Target,
} from './interaction';

export type PointerPoint = { x: number; y: number };

export const PINCH_ZOOM_SCALE = 3.5;

const lookKeys = new Set(['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight']);
const grabCursorModes = new Set<Mode>(['room', 'bench', 'gear', 'bookshelf', 'inspect', 'case']);

export function isGrabCursorMode(mode: Mode): boolean {
  return grabCursorModes.has(mode);
}

export interface InputElementTarget {
  readonly clientHeight: number;
  readonly style: { cursor: string };
  getBoundingClientRect(): DOMRect;
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  hasPointerCapture(pointerId: number): boolean;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: EventListenerOptions | boolean,
  ): void;
}

export interface InputWindowTarget {
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: EventListenerOptions | boolean,
  ): void;
}

export interface StudioInputCallbacks {
  getMode: () => Mode;
  isRoomVisible: () => boolean;
  pick: (clientX: number, clientY: number) => Target | undefined;
  scheduleHover: (clientX: number, clientY: number) => void;
  cancelHover: () => void;
  clearHover: (modeAware?: boolean) => void;
  onEngaged: () => void;
  onPrioritizeInput: () => void;
  onCancelInputPriority: () => void;
  onOpenSequenceBump: () => void;
  onPreloadTarget: (target: Target) => void;
  onPrepareRear: () => void;
  onOpen: (target: Target) => void;
  onExit: () => boolean;
  onResetView: () => void;
  onFirstTurn: (eventTime: number) => void;
  onLookAround: (area: Station | 'gear', dx: number, dy: number) => void;
  onBookshelfPan: (dy: number, clientHeight: number) => void;
  onInspectStart: (x: number, y: number, rect: DOMRect) => void;
  onInspectDrag: (x: number, y: number, rect: DOMRect) => void;
  onCaseOrbit: (dx: number, dy: number) => void;
  onWindowPan: (dx: number, dy: number, clientHeight: number) => void;
  onZoom: (delta: number) => void;
}

export interface StudioInputControllerOptions {
  element: InputElementTarget;
  windowTarget?: InputWindowTarget;
  enableHoverPick: boolean;
  enablePinchZoom: boolean;
  callbacks: StudioInputCallbacks;
}

type DragState = {
  pointerId: number;
  target: Target | undefined;
  x: number;
  y: number;
  moved: boolean;
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable=true]'));
}

function twoPointerDistance(pointers: Map<number, PointerPoint>): number | null {
  const iter = pointers.values();
  const first = iter.next().value;
  const second = iter.next().value;
  if (!first || !second) return null;
  return Math.hypot(second.x - first.x, second.y - first.y);
}

export function createStudioInputController(options: StudioInputControllerOptions) {
  const { element, enableHoverPick, enablePinchZoom, callbacks } = options;
  const windowTarget = options.windowTarget ?? window;
  const activePointers = new Map<number, PointerPoint>();
  const turning = new Set<string>();
  let drag: DragState | null = null;
  let pointerAim: PointerPoint | undefined;
  let pinchDistance: number | null = null;
  let pinchSuppressedClick = false;
  let measuredFirstTurn = false;

  function idleCursor(): string {
    return isGrabCursorMode(callbacks.getMode()) ? 'grab' : '';
  }

  function releaseCaptureSafe(pointerId: number) {
    if (element.hasPointerCapture(pointerId)) {
      element.releasePointerCapture(pointerId);
    }
  }

  function onPointerMove(rawEvent: Event) {
    const event = rawEvent as PointerEvent;
    callbacks.onEngaged();
    pointerAim = { x: event.clientX, y: event.clientY };
    if (activePointers.has(event.pointerId)) {
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (enablePinchZoom && activePointers.size >= 2) {
      callbacks.cancelHover();
      drag = null;
      const nextDistance = twoPointerDistance(activePointers);
      if (nextDistance !== null) {
        if (pinchDistance !== null) {
          const deltaDistance = nextDistance - pinchDistance;
          if (deltaDistance !== 0) {
            callbacks.onZoom(-deltaDistance * PINCH_ZOOM_SCALE);
          }
        }
        pinchDistance = nextDistance;
      }
      return;
    }

    const mode = callbacks.getMode();
    if (mode === 'map') {
      if (enableHoverPick) callbacks.scheduleHover(event.clientX, event.clientY);
      if (
        drag &&
        drag.pointerId === event.pointerId &&
        Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 5
      ) {
        drag.moved = true;
      }
      return;
    }
    if (!canPick(mode)) return;
    if (!drag) {
      if (enableHoverPick) callbacks.scheduleHover(event.clientX, event.clientY);
      return;
    }
    if (drag.pointerId !== event.pointerId) return;
    callbacks.cancelHover();
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved && isStation(mode)) callbacks.onPrepareRear();
    drag.moved = true;

    if (canLookAround(mode)) {
      if (callbacks.isRoomVisible()) callbacks.onPrioritizeInput();
      callbacks.onLookAround(mode, dx, dy);
      if (!measuredFirstTurn && callbacks.isRoomVisible()) {
        measuredFirstTurn = true;
        callbacks.onFirstTurn(event.timeStamp);
      }
      drag.x = event.clientX;
      drag.y = event.clientY;
      element.style.cursor = 'grabbing';
      callbacks.clearHover(false);
    } else if (mode === 'bookshelf') {
      callbacks.onBookshelfPan(dy, element.clientHeight);
      drag.y = event.clientY;
      drag.x = event.clientX;
      element.style.cursor = 'grabbing';
    } else if (mode === 'inspect') {
      callbacks.onInspectDrag(event.clientX, event.clientY, element.getBoundingClientRect());
      element.style.cursor = 'grabbing';
    } else if (mode === 'case') {
      callbacks.onCaseOrbit(dx, dy);
      drag.x = event.clientX;
      drag.y = event.clientY;
      element.style.cursor = 'grabbing';
    } else if (atWindow(mode) && drag.target?.type !== 'key') {
      callbacks.onWindowPan(dx, dy, element.clientHeight);
      drag.x = event.clientX;
      drag.y = event.clientY;
      element.style.cursor = 'grabbing';
    }
  }

  function onPointerDown(rawEvent: Event) {
    const event = rawEvent as PointerEvent;
    const mode = callbacks.getMode();
    if (event.button !== 0 || !canPick(mode)) return;
    callbacks.onEngaged();
    if (callbacks.isRoomVisible()) callbacks.onPrioritizeInput();
    callbacks.cancelHover();
    callbacks.onOpenSequenceBump();
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    element.setPointerCapture(event.pointerId);

    if (activePointers.size >= 2) {
      if (enablePinchZoom) {
        drag = null;
        pinchSuppressedClick = true;
        pinchDistance = twoPointerDistance(activePointers);
        element.style.cursor = idleCursor();
      }
      return;
    }

    pinchDistance = null;
    pinchSuppressedClick = false;
    const rect = element.getBoundingClientRect();
    const picked = canPick(mode) ? callbacks.pick(event.clientX, event.clientY) : undefined;
    if (picked) callbacks.onPreloadTarget(picked);
    callbacks.onInspectStart(event.clientX, event.clientY, rect);
    drag = {
      pointerId: event.pointerId,
      target: picked,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
  }

  function onPointerUp(rawEvent: Event) {
    const event = rawEvent as PointerEvent;
    activePointers.delete(event.pointerId);
    releaseCaptureSafe(event.pointerId);
    if (activePointers.size < 2) {
      pinchDistance = null;
    }
    const finished = drag && drag.pointerId === event.pointerId ? drag : null;
    if (finished) {
      drag = null;
      if (
        !finished.moved &&
        !pinchSuppressedClick &&
        finished.target &&
        finished.target === callbacks.pick(event.clientX, event.clientY)
      ) {
        callbacks.onOpen(finished.target);
      }
    }
    if (activePointers.size === 0) {
      pinchSuppressedClick = false;
    }
    element.style.cursor = idleCursor();
  }

  function onPointerCancel(rawEvent: Event) {
    const event = rawEvent as PointerEvent;
    activePointers.delete(event.pointerId);
    releaseCaptureSafe(event.pointerId);
    callbacks.cancelHover();
    if (activePointers.size < 2) {
      pinchDistance = null;
    }
    if (drag?.pointerId === event.pointerId || activePointers.size === 0) {
      drag = null;
    }
    if (activePointers.size === 0) {
      pinchSuppressedClick = false;
    }
    callbacks.onCancelInputPriority();
    element.style.cursor = '';
  }

  function onPointerLeave() {
    callbacks.cancelHover();
    pointerAim = undefined;
    if (!drag && activePointers.size === 0) {
      callbacks.clearHover(true);
    }
  }

  function onDoubleClick() {
    callbacks.onResetView();
  }

  function onWheel(rawEvent: Event) {
    const event = rawEvent as WheelEvent;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 300 : 1);
    callbacks.onZoom(delta);
  }

  function onKeyDown(rawEvent: Event) {
    const event = rawEvent as KeyboardEvent;
    if (
      lookKeys.has(event.code) ||
      (event.key === 'Escape' && (event.defaultPrevented || event.repeat))
    ) {
      callbacks.onOpenSequenceBump();
    }
    const mode = callbacks.getMode();
    if (
      !event.defaultPrevented &&
      canLookAround(mode) &&
      lookKeys.has(event.code) &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !isEditableTarget(event.target)
    ) {
      event.preventDefault();
      if (!event.repeat && (event.code === 'ArrowLeft' || event.code === 'ArrowRight')) {
        callbacks.onPrepareRear();
      }
      turning.add(event.code);
      callbacks.cancelHover();
      callbacks.clearHover(false);
      return;
    }
    if (event.defaultPrevented || event.repeat) return;
    if (event.key === 'Escape' && callbacks.onExit()) {
      event.preventDefault();
      return;
    }
    if (event.code === 'KeyE' && mode !== 'computer' && canPick(mode)) {
      const rect = element.getBoundingClientRect();
      const target = callbacks.pick(
        pointerAim?.x ?? rect.x + rect.width / 2,
        pointerAim?.y ?? rect.y + rect.height / 2,
      );
      if (target) {
        event.preventDefault();
        callbacks.onOpen(target);
      }
    }
  }

  function onKeyUp(rawEvent: Event) {
    const event = rawEvent as KeyboardEvent;
    turning.delete(event.code);
  }

  function onBlur() {
    turning.clear();
  }

  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointerup', onPointerUp);
  element.addEventListener('pointercancel', onPointerCancel);
  element.addEventListener('pointerleave', onPointerLeave);
  element.addEventListener('dblclick', onDoubleClick);
  element.addEventListener('wheel', onWheel, { passive: false });
  windowTarget.addEventListener('keydown', onKeyDown);
  windowTarget.addEventListener('keyup', onKeyUp);
  windowTarget.addEventListener('blur', onBlur);

  return {
    turning,
    isPointerActive: () => drag !== null || activePointers.size > 0,
    isDragging: () => Boolean(drag?.moved) || (enablePinchZoom && activePointers.size >= 2),
    getActivePointerCount: () => activePointers.size,
    clearPointer: () => {
      drag = null;
      activePointers.clear();
      pinchDistance = null;
      pinchSuppressedClick = false;
    },
    clearTurning: () => {
      turning.clear();
    },
    dispose: () => {
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerCancel);
      element.removeEventListener('pointerleave', onPointerLeave);
      element.removeEventListener('dblclick', onDoubleClick);
      element.removeEventListener('wheel', onWheel);
      windowTarget.removeEventListener('keydown', onKeyDown);
      windowTarget.removeEventListener('keyup', onKeyUp);
      windowTarget.removeEventListener('blur', onBlur);
      drag = null;
      activePointers.clear();
      turning.clear();
      pinchDistance = null;
      pinchSuppressedClick = false;
    },
  };
}

export type StudioInputController = ReturnType<typeof createStudioInputController>;
