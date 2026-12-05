import { useCallback, useEffect, useRef } from 'react';
import { assetUrl } from '../asset-url';

export function useRainAudio(raining: boolean, closeToWindow: boolean, blinds: boolean) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const settings = useRef({ raining, closeToWindow, blinds });
  settings.current = { raining, closeToWindow, blinds };
  const sync = useRef<((overrideRaining?: boolean) => void) | null>(null);
  useEffect(() => {
    const player = new Audio(assetUrl('/media/audio/ambience/rain-window.m4a'));
    player.preload = 'none';
    player.loop = true;
    audio.current = player;
    sync.current = (overrideRaining?: boolean) => {
      if (overrideRaining !== undefined) settings.current.raining = overrideRaining;
      const { raining, closeToWindow, blinds } = settings.current;
      player.volume = (closeToWindow ? 0.24 : 0.11) * (blinds ? 0.55 : 1);
      if (raining && !document.hidden && player.paused) void player.play().catch(() => {});
      if ((!raining || document.hidden) && !player.paused) player.pause();
    };
    const update = (event?: Event) => {
      if (event?.target instanceof Element && event.target.closest('[data-audio-toggle]')) return;
      sync.current?.();
    };
    const check = () => {
      if (!settings.current.raining || document.hidden) player.pause();
    };
    const activationEvents = ['pointerdown', 'pointerup', 'click', 'keydown'] as const;
    for (const event of activationEvents) window.addEventListener(event, update);
    document.addEventListener('visibilitychange', update);
    player.addEventListener('playing', check);
    update();
    return () => {
      for (const event of activationEvents) window.removeEventListener(event, update);
      document.removeEventListener('visibilitychange', update);
      player.removeEventListener('playing', check);
      player.pause();
      player.removeAttribute('src');
      player.load();
      audio.current = sync.current = null;
    };
  }, []);
  useEffect(() => {
    sync.current?.();
  }, [raining, closeToWindow, blinds]);

  return useCallback((overrideRaining?: boolean) => {
    sync.current?.(overrideRaining);
  }, []);
}
