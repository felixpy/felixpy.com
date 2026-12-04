import { useCallback, useEffect, useRef } from 'react';
import Profile from '../../desktop/apps/Profile';
import { local, type Locale } from '../locale';

type Props = {
  locale: Locale;
  animate: boolean;
  onClose: () => void;
};

type SwipeGesture = {
  source: 'pointer' | 'touch';
  id: number;
  startX: number;
  startY: number;
  startTime: number;
  lastX: number;
  lastTime: number;
  velocityX: number;
  axis: 'pending' | 'horizontal' | 'vertical';
};

const SWIPE_LOCK_DX = 14;
const SWIPE_LOCK_RATIO = 1.4;
const SWIPE_DISMISS_DX = 72;
const SWIPE_DISMISS_VELOCITY = 0.45;

export default function MobileProfileOverlay({ locale, animate, onClose }: Props) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const animateRef = useRef(animate);
  animateRef.current = animate;
  const pushedHistoryRef = useRef(false);
  const closedRef = useRef(false);
  const gestureRef = useRef<SwipeGesture | null>(null);
  const suppressClickRef = useRef(false);

  const dismiss = useCallback((fromPopstate: boolean) => {
    if (closedRef.current) return;
    closedRef.current = true;
    gestureRef.current = null;
    if (fromPopstate) {
      pushedHistoryRef.current = false;
    } else if (pushedHistoryRef.current) {
      pushedHistoryRef.current = false;
      window.history.back();
    }
    onCloseRef.current();
  }, []);

  useEffect(() => {
    const node = overlayRef.current;
    node?.focus({ preventScroll: true });

    try {
      const currentState =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as Record<string, unknown>)
          : {};
      window.history.pushState(
        { ...currentState, studioOverlay: 'mobile-profile' },
        '',
        window.location.href,
      );
      pushedHistoryRef.current = true;
    } catch {
      pushedHistoryRef.current = false;
    }

    const onPopState = () => {
      if (!pushedHistoryRef.current) return;
      dismiss(true);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss(false);
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onKeyDown, true);
      if (
        pushedHistoryRef.current &&
        (window.history.state as { studioOverlay?: string } | null)?.studioOverlay ===
          'mobile-profile'
      ) {
        pushedHistoryRef.current = false;
        window.history.back();
      }
    };
  }, [dismiss]);

  useEffect(() => {
    const node = overlayRef.current;
    if (!node) return;

    const resetTransform = () => {
      delete node.dataset.swiping;
      node.style.transform = '';
    };

    const begin = (source: 'pointer' | 'touch', id: number, x: number, y: number) => {
      if (closedRef.current || gestureRef.current) return;
      const now = performance.now();
      gestureRef.current = {
        source,
        id,
        startX: x,
        startY: y,
        startTime: now,
        lastX: x,
        lastTime: now,
        velocityX: 0,
        axis: 'pending',
      };
    };

    const move = (source: 'pointer' | 'touch', id: number, x: number, y: number, event: Event) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.source !== source || gesture.id !== id) return;
      const dx = x - gesture.startX;
      const dy = y - gesture.startY;

      if (gesture.axis === 'pending') {
        if (dx > SWIPE_LOCK_DX && dx > Math.abs(dy) * SWIPE_LOCK_RATIO) {
          gesture.axis = 'horizontal';
          node.dataset.swiping = 'true';
          window.getSelection()?.removeAllRanges();
        } else if ((Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) || dx < -SWIPE_LOCK_DX) {
          gesture.axis = 'vertical';
          return;
        } else {
          return;
        }
      }

      if (gesture.axis !== 'horizontal') return;
      if (event.cancelable) event.preventDefault();
      const now = performance.now();
      const dt = now - gesture.lastTime;
      if (dt > 0) gesture.velocityX = (x - gesture.lastX) / dt;
      gesture.lastX = x;
      gesture.lastTime = now;

      if (animateRef.current) {
        node.style.transform = `translate3d(${Math.max(0, dx)}px, 0, 0)`;
      }
    };

    const finish = (source: 'pointer' | 'touch', id: number, x: number, cancelled: boolean) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.source !== source || gesture.id !== id) return;
      gestureRef.current = null;
      if (gesture.axis !== 'horizontal') return;

      const dx = Math.max(0, x - gesture.startX);
      const elapsed = Math.max(1, performance.now() - gesture.startTime);
      const velocity = Math.max(gesture.velocityX, dx / elapsed);
      if (!cancelled && (dx >= SWIPE_DISMISS_DX || velocity >= SWIPE_DISMISS_VELOCITY)) {
        dismiss(false);
        return;
      }
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
      resetTransform();
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const onDragStart = (event: DragEvent) => {
      if (gestureRef.current) event.preventDefault();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      begin('pointer', event.pointerId, event.clientX, event.clientY);
    };
    const onPointerMove = (event: PointerEvent) => {
      move('pointer', event.pointerId, event.clientX, event.clientY, event);
    };
    const onPointerUp = (event: PointerEvent) => {
      finish('pointer', event.pointerId, event.clientX, false);
    };
    const onPointerCancel = (event: PointerEvent) => {
      finish('pointer', event.pointerId, event.clientX, true);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        if (gestureRef.current?.source === 'touch') {
          gestureRef.current = null;
          resetTransform();
        }
        return;
      }
      const touch = event.touches[0];
      begin('touch', touch.identifier, touch.clientX, touch.clientY);
    };
    const onTouchMove = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.source !== 'touch') return;
      const touch = Array.from(event.touches).find((item) => item.identifier === gesture.id);
      if (!touch) return;
      move('touch', touch.identifier, touch.clientX, touch.clientY, event);
    };
    const onTouchEnd = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.source !== 'touch') return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === gesture.id);
      if (!touch) return;
      finish('touch', touch.identifier, touch.clientX, false);
    };
    const onTouchCancel = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.source !== 'touch') return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === gesture.id);
      if (!touch) return;
      finish('touch', touch.identifier, touch.clientX, true);
    };

    node.addEventListener('click', onClickCapture, true);
    node.addEventListener('dragstart', onDragStart);
    node.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    node.addEventListener('touchstart', onTouchStart, { passive: true });
    node.addEventListener('touchmove', onTouchMove, { passive: false });
    node.addEventListener('touchend', onTouchEnd);
    node.addEventListener('touchcancel', onTouchCancel);

    return () => {
      node.removeEventListener('click', onClickCapture, true);
      node.removeEventListener('dragstart', onDragStart);
      node.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('touchend', onTouchEnd);
      node.removeEventListener('touchcancel', onTouchCancel);
      resetTransform();
    };
  }, [dismiss]);

  return (
    <div
      ref={overlayRef}
      className="mobile-profile-overlay"
      data-mobile-profile-overlay=""
      role="dialog"
      aria-modal="true"
      aria-label={local(locale, 'Felix Yang profile', 'Felix Yang 个人主页')}
      tabIndex={-1}
    >
      <Profile mobile locale={locale} animate={animate} />
    </div>
  );
}
