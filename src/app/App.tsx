import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { pressRemote, type Environment } from './environment';
import { deterministicReview, loadEnvironment, saveEnvironment } from './environment-preferences';
import { graphicsDevice } from './graphics-device';
import { resolveStudioFormFactor, resolveStudioPlatformProfile } from './studio-platform';
import { lightForTarget, toggleHomeLight, type HomeLightId } from './home-lights';
import type { AppID, InspectionLink, Mode, StudioControls, Target } from '../scene/interaction';
import type { ComputerSession } from '../desktop/Desktop';
import Profile from '../desktop/apps/Profile';

const loadDesktop = () => import('../desktop/Desktop');
const Desktop = lazy(loadDesktop);
import { useStudioMusic } from '../desktop/apps/music/useStudioMusic';
import LoadingScreen from './ui/LoadingScreen';
import FpsMeter from './ui/FpsMeter';
import MobileProfileOverlay from './ui/MobileProfileOverlay';
import StudioHud, { type HoverCueHandle } from './ui/StudioHud';
import { Button } from '../ui';
import { useRainAudio } from './hooks/useRainAudio';
import { useWindowConditions } from './hooks/useWindowConditions';
import { cityName, local } from './locale';
import './studio.css';
import { loadParts } from '../scene/blender-library';
import '../spectral/spectral.css';

async function loadStudio() {
  // Kick off room-parts.bpk in parallel, but resolve as soon as StudioView loads so
  // the WebGL2 canvas, KTX2 transcoder, zone downloads, and shader warmup start immediately.
  void loadParts('studio').catch(() => {});
  return import('../scene/StudioView');
}
type StudioModule = Awaited<ReturnType<typeof loadStudio>>;

class RendererBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export default function App({ prepareFonts }: { prepareFonts: () => Promise<unknown> }) {
  const [{ graphics, platform }] = useState(() => {
    const formFactor = resolveStudioFormFactor({
      navigator,
      search: window.location.search,
    });
    const detected = graphicsDevice(formFactor === 'mobile');
    return {
      graphics: detected,
      platform: resolveStudioPlatformProfile({
        navigator,
        search: window.location.search,
        graphics: detected,
      }),
    };
  });
  const webGL = graphics.available;
  const isMobile = platform.formFactor === 'mobile';
  const isDesktopSurface = platform.interaction.computerSurface === 'desktop-os';
  const [ready, setReady] = useState(false);
  const [studio, setStudio] = useState<StudioModule | null>(null);
  const [studioUnavailable, setStudioUnavailable] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [mobileProfileOpen, setMobileProfileOpen] = useState(false);
  const StudioView = studio?.default;
  const [progress, setProgress] = useState(0);
  const [loadStatus, setLoadStatus] = useState('');
  const handleProgress = useCallback((ratio: number, status?: string) => {
    setProgress(ratio);
    if (status) setLoadStatus(status);
  }, []);
  const [environment, setEnvironment] = useState(() =>
    loadEnvironment(platform.rendering.defaultQuality),
  );
  const manualConditions = useWindowConditions(
    environment.city,
    !deterministicReview && webGL && !contextLost,
    setEnvironment,
  );
  const music = useStudioMusic(
    (webGL && ready && !contextLost) || (isDesktopSurface && !webGL),
    isDesktopSurface,
  );
  const t = (en: string, zh: string) => local(environment.locale, en, zh);
  const [mode, setMode] = useState<Mode>('room');
  const rainEligible =
    environment.weather === '雨' &&
    environment.rainAudio &&
    webGL &&
    ready &&
    !mobileProfileOpen &&
    !contextLost;
  const syncRainAudio = useRainAudio(
    rainEligible && (platform.interaction.showKeyboardHints || !music.muted),
    mode === 'remote' || mode === 'window',
    environment.blinds,
  );
  const [hint, setHint] = useState('');
  const [inspectionLink, setInspectionLink] = useState<InspectionLink>();
  const hoverCue = useRef<HoverCueHandle>(null);
  const inspectionAnchor = useRef<HTMLAnchorElement>(null);
  const objectCaption = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<{ id?: AppID; sequence: number }>({ sequence: 0 });
  const [computerSession, setComputerSession] = useState<ComputerSession>('unlocked');
  const screen = useRef<HTMLDivElement>(null);
  const controls = useRef<StudioControls>(null);

  useEffect(() => {
    if (computerSession !== 'unlocking') return;
    const timer = window.setTimeout(() => setComputerSession('unlocked'), 270);
    return () => window.clearTimeout(timer);
  }, [computerSession]);

  useEffect(() => {
    if (!webGL) return;
    let active = true;
    void prepareFonts();
    void loadStudio().then(
      (module) => {
        if (active) setStudio(module);
      },
      () => {
        if (active) setStudioUnavailable(true);
      },
    );
    return () => {
      active = false;
    };
  }, [webGL, prepareFonts]);

  useEffect(() => {
    if (ready && isDesktopSurface) void loadDesktop();
  }, [ready, isDesktopSurface]);

  useEffect(() => {
    const keepPageFocus = (event: KeyboardEvent) => {
      if (
        event.key === 'Tab' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !(
          event.target instanceof Element &&
          event.target.closest(
            '[data-phone-home], [data-mobile-profile-overlay], [data-studio-portal]',
          )
        )
      )
        event.preventDefault();
    };
    window.addEventListener('keydown', keepPageFocus, true);
    return () => window.removeEventListener('keydown', keepPageFocus, true);
  }, []);

  useEffect(() => {
    saveEnvironment(environment);
  }, [environment]);

  useEffect(() => {
    document.documentElement.lang = environment.locale === 'zh' ? 'zh-Hans' : 'en';
    document.title = environment.locale === 'zh' ? 'Felix Yang · 工作室' : 'Felix Yang — Studio';
    setHint('');
    hoverCue.current?.update('');
  }, [environment.locale]);

  const updateEnvironment = (patch: Partial<Environment>) =>
    setEnvironment((current) => ({
      ...current,
      ...patch,
      ...(patch.automaticQuality ? { quality: platform.rendering.defaultQuality } : {}),
    }));
  function handleMode(next: Mode, app?: AppID, link?: InspectionLink) {
    setMode(next);
    hoverCue.current?.update('');
    setInspectionLink(link);
    if (next !== 'computer') setMobileProfileOpen(false);
    else if (!isDesktopSurface && environment.reducedMotion) setMobileProfileOpen(true);
    if (next === 'computer' && isDesktopSurface && app)
      setRequest((prev) => ({ id: app, sequence: prev.sequence + 1 }));
  }
  const handleHover = useCallback((text: string, point?: { x: number; y: number }) => {
    hoverCue.current?.update(text, point);
  }, []);
  const handleComputerReady = useCallback(() => {
    if (!isDesktopSurface) setMobileProfileOpen(true);
  }, [isDesktopSurface]);
  const handleContextLost = useCallback(() => {
    setContextLost(true);
  }, []);
  const handleCloseMobileProfile = useCallback(() => {
    setMobileProfileOpen(false);
    controls.current?.exit();
  }, []);
  const handleExit = useCallback(() => {
    controls.current?.exit();
  }, []);
  const handleToggleMobileAudio = () => {
    const nextMuted = !music.muted;
    music.toggleMute();
    if (nextMuted) {
      syncRainAudio(false);
    } else {
      music.resume();
      if (rainEligible) syncRainAudio(true);
    }
  };
  function toggleLight(id: HomeLightId) {
    setEnvironment((current) => toggleHomeLight(current, id));
  }
  function handlePress(target: Target) {
    const light = lightForTarget(target.type);
    if (light) return toggleLight(light);
    if (target.type === 'key') {
      if (target.index === 1 && !environment.blinds)
        return t('Lower the blinds before tilting them', '先放下百叶再调节叶片');
      const next = pressRemote(environment, target.index);
      if (target.index === 2)
        manualConditions.current = { city: next.city, weather: false, night: false };
      if (target.index === 3) manualConditions.current.weather = true;
      if (target.index === 4)
        manualConditions.current = { city: next.city, weather: true, night: true };
      if (target.index === 5) manualConditions.current.night = true;
      setEnvironment(next);
      const city = cityName(environment.locale, next.city);
      const weather = t(
        { 晴: 'Clear', 阴: 'Overcast', 雨: 'Rain', 雪: 'Snow' }[next.weather],
        next.weather,
      );
      const phase = next.timeOfDay ?? (next.night ? 'night' : 'day');
      const daylight = {
        dawn: t('Dawn', '清晨'),
        day: t('Day', '白天'),
        dusk: t('Dusk', '黄昏'),
        night: t('Night', '夜晚'),
      }[phase];
      return [
        next.blinds ? t('Blinds lowered', '百叶已放下') : t('Blinds raised', '百叶已收起'),
        (environment.locale === 'en'
          ? ['Slats open', 'Slats angled', 'Slats closed']
          : ['叶片全开', '叶片半开', '叶片闭合']
        )[next.angle],
        city,
        weather,
        [city, weather, daylight].join(' · '),
        daylight,
      ][target.index];
    }
  }

  const fallback = isMobile ? (
    <main className="mobile-home">
      <Profile mobile locale={environment.locale} animate={!environment.reducedMotion} />
    </main>
  ) : (
    <main className="compact-studio">
      <Suspense fallback={null}>
        <Desktop
          compact
          request={request}
          session={computerSession}
          setSession={setComputerSession}
          environment={environment}
          setEnvironment={updateEnvironment}
          music={music}
        />
      </Suspense>
      <FpsMeter />
    </main>
  );
  if (!webGL || studioUnavailable || contextLost) return fallback;

  return (
    <RendererBoundary fallback={fallback}>
      <main
        className="studio"
        aria-label={t('Felix Yang’s studio', 'Felix Yang 的工作室')}
        aria-describedby="studio-room-help"
        data-mode={mode}
        data-platform={platform.formFactor}
      >
        <p id="studio-room-help" className="sr-only">
          {platform.interaction.showKeyboardHints
            ? t(
                'Drag or use the arrow keys to look around. Scroll to zoom. Click an object to examine it, or click the workbench or gear rack to move closer. Press Escape to put an object back or leave the current view.',
                '拖动或按方向键环顾，滚动鼠标滚轮缩放。点击物件检视，点击工作台或装备架走近查看。按 Esc 放回物件或离开当前视角。',
              )
            : t(
                'Drag to look around. Pinch to zoom. Tap an object to examine it, or tap the workbench or gear rack to move closer. Tap the back button to put an object back or leave the current view.',
                '拖动环顾四周，双指捏合缩放。轻点物件检视，轻点工作台或装备架走近查看。轻点返回按钮放回物件或离开当前视角。',
              )}
        </p>
        {!ready && (
          <LoadingScreen
            progress={progress}
            status={loadStatus}
            reducedMotion={environment.reducedMotion}
          />
        )}
        {ready && !mobileProfileOpen && <FpsMeter />}
        {StudioView && (
          <StudioView
            platform={platform}
            paused={mobileProfileOpen}
            initialLowScale={graphics.initialLowScale}
            computerLocked={computerSession === 'locked'}
            mode={mode}
            environment={environment}
            onMode={handleMode}
            onPress={handlePress}
            onToggleHomeLight={toggleLight}
            onHint={setHint}
            onHover={handleHover}
            onReady={() => setReady(true)}
            onProgress={handleProgress}
            onContextLost={handleContextLost}
            onComputerReady={handleComputerReady}
            musicLevels={music.levels}
            musicPlaying={music.playing}
            screen={screen}
            inspectionAnchor={inspectionAnchor}
            objectCaption={objectCaption}
            controls={controls}
            roomVisible={ready}
          />
        )}
        <Button
          className="keyboard-entry"
          onClick={() => controls.current?.open()}
          disabled={!ready || mode !== 'room'}
        >
          {t('Open computer', '打开电脑')}
        </Button>
        <nav className="sr-only" aria-label={t('Site links', '站点链接')}>
          <a href="/about">{t('About Felix Yang', '关于 Felix Yang')}</a>
        </nav>
        <StudioHud
          ready={ready}
          mode={mode}
          locale={environment.locale}
          hint={hint}
          showKeyboardHints={platform.interaction.showKeyboardHints}
          audioMuted={music.muted}
          hoverCueRef={hoverCue}
          objectCaptionRef={objectCaption}
          onToggleAudio={handleToggleMobileAudio}
          onExit={handleExit}
        />
        {mode === 'inspect' && inspectionLink?.region && (
          <a
            ref={inspectionAnchor}
            className="inspection-link"
            href={inspectionLink.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('Felix on X', 'Felix 的 X 主页')}
          />
        )}
        {isDesktopSurface && (
          <div ref={screen} className="screen-anchor" data-visible="false" data-interactive="false">
            {(ready || mode === 'computer' || request.sequence > 0) && (
              <Suspense fallback={null}>
                <Desktop
                  request={request}
                  session={computerSession}
                  setSession={setComputerSession}
                  compact={false}
                  visible={mode === 'computer'}
                  environment={environment}
                  setEnvironment={updateEnvironment}
                  music={music}
                  onExit={handleExit}
                />
              </Suspense>
            )}
          </div>
        )}
        {!isDesktopSurface && mobileProfileOpen && (
          <MobileProfileOverlay
            locale={environment.locale}
            animate={!environment.reducedMotion}
            onClose={handleCloseMobileProfile}
          />
        )}
      </main>
    </RendererBoundary>
  );
}
