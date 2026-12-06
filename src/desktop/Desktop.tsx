import { CircleUserRound, Gamepad2, Music2, Settings2, Wifi, X } from 'lucide-react';
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import { assetUrl } from '../app/asset-url';
import { roomLooks, type Environment, type RoomLook } from '../app/environment';
import { local } from '../app/locale';
import type { AppID } from '../scene/interaction';
import { roomLookFilter } from '../scene/room-looks';
import { MusicPlayer } from './apps/music/MusicPlayer';
import type { StudioMusic } from './apps/music/useStudioMusic';
import Profile from './apps/Profile';
import LockScreen, { FlowWallpaper } from './LockScreen';
import Magnet from './react-bits/Magnet';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Select,
  Slider,
  Switch,
  Toggle,
  ToggleGroup,
  Tooltip,
} from '../ui';

const Game = lazy(() => import('./apps/arcade/Game'));
const roomLookLabels = {
  cinematic: ['Cinematic', '电影感'],
  neutral: ['Neutral', '原色'],
  'warm-film': ['Warm film', '暖调胶片'],
  'cool-night': ['Cool night', '冷调夜色'],
} satisfies Record<RoomLook, [string, string]>;
const apps = {
  about: { en: 'About', zh: '关于', icon: CircleUserRound },
  music: { en: 'Music', zh: '音乐', icon: Music2 },
  game: { en: 'Orbital Patrol', zh: '近地航线', icon: Gamepad2 },
  settings: { en: 'Settings', zh: '系统设置', icon: Settings2 },
} satisfies Record<AppID, { en: string; zh: string; icon: typeof X }>;

type WindowState = {
  id: AppID;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  maximized: boolean;
  closing?: boolean;
};
export type ComputerSession = 'locked' | 'unlocking' | 'unlocked';

type Props = {
  request: { id?: AppID; sequence: number };
  session: ComputerSession;
  setSession: (session: ComputerSession) => void;
  compact: boolean;
  visible?: boolean;
  music: StudioMusic;
  environment: Environment;
  setEnvironment: (patch: Partial<Environment>) => void;
  onExit?: () => void;
};

function Settings({
  environment: env,
  setEnvironment,
}: Pick<Props, 'environment' | 'setEnvironment'>) {
  const t = (en: string, zh: string) => local(env.locale, en, zh);
  return (
    <section className="os-content">
      <h1>{t('Studio settings', '工作室设置')}</h1>
      <div className="setting-group">
        <div className="setting-row">
          <span id="studio-language-label">{t('Language', '语言')}</span>
          <ToggleGroup<'en' | 'zh'>
            className="setting-segments"
            value={[env.locale]}
            deselectable={false}
            aria-labelledby="studio-language-label"
            onValueChange={(next) => {
              const locale = next[0];
              if (locale) setEnvironment({ locale });
            }}
          >
            <Toggle value="en" lang="en">
              English
            </Toggle>
            <Toggle value="zh" lang="zh-Hans">
              简体中文
            </Toggle>
          </ToggleGroup>
        </div>
        <div className="setting-row room-look-setting">
          <span id="studio-look-label">{t('Room color style', '房间色彩风格')}</span>
          <Select<RoomLook>
            labelId="studio-look-label"
            side="bottom"
            value={env.roomLook}
            options={roomLooks.map((value) => ({ value, label: t(...roomLookLabels[value]) }))}
            onChange={(roomLook) => setEnvironment({ roomLook })}
          />
        </div>
        <img
          className="room-look-preview"
          src={assetUrl(
            env.night
              ? '/media/graphics/room-look-night.webp'
              : '/media/graphics/room-look-day.webp',
          )}
          alt={t('Studio color preview', '工作室色彩预览')}
          style={{ filter: roomLookFilter(env.roomLook) }}
        />
        <div className="setting-row">
          <span id="studio-ceiling-label">{t('Ceiling light at night', '夜间顶灯亮度')}</span>
          <Slider
            className="os-slider"
            min={0}
            max={1}
            step={0.05}
            value={env.ceiling}
            aria-labelledby="studio-ceiling-label"
            onValueChange={(ceiling) => setEnvironment({ ceiling })}
          />
        </div>
        <div className="setting-row">
          <span id="studio-aura-label">{t('Aura lighting', 'Aura 灯效')}</span>
          <Switch
            className="os-switch"
            checked={env.aura}
            aria-labelledby="studio-aura-label"
            onCheckedChange={(aura) => setEnvironment({ aura })}
          />
        </div>
        <div className="setting-row">
          <span id="studio-rain-label">{t('Rain ambience', '环境雨声')}</span>
          <Switch
            className="os-switch"
            checked={env.rainAudio}
            aria-labelledby="studio-rain-label"
            onCheckedChange={(rainAudio) => setEnvironment({ rainAudio })}
          />
        </div>
        <div className="setting-row">
          <span id="studio-arcade-label">{t('Arcade sound', '街机音效')}</span>
          <Switch
            className="os-switch"
            checked={env.gameAudio}
            aria-labelledby="studio-arcade-label"
            onCheckedChange={(gameAudio) => setEnvironment({ gameAudio })}
          />
        </div>
      </div>
      <div className="setting-group">
        <div className="setting-row">
          <span id="studio-quality-label">{t('Render quality', '实时画质')}</span>
          <Select<Environment['quality'] | 'auto'>
            labelId="studio-quality-label"
            side="top"
            value={env.automaticQuality ? 'auto' : env.quality}
            options={[
              { value: 'auto', label: t('Automatic', '自动') },
              { value: 'high', label: t('High', '高') },
              { value: 'low', label: t('Low power', '节能') },
            ]}
            onChange={(quality) =>
              setEnvironment(
                quality === 'auto'
                  ? { automaticQuality: true }
                  : { quality, automaticQuality: false },
              )
            }
          />
        </div>
        <div className="setting-row">
          <span id="studio-motion-label">{t('Reduce motion', '减少动态效果')}</span>
          <Switch
            className="os-switch"
            checked={env.reducedMotion}
            aria-labelledby="studio-motion-label"
            onCheckedChange={(reducedMotion) => setEnvironment({ reducedMotion })}
          />
        </div>
      </div>
    </section>
  );
}

function Application({
  id,
  active,
  environment,
  setEnvironment,
  music,
}: Pick<Props, 'environment' | 'setEnvironment' | 'music'> & { id: AppID; active: boolean }) {
  const locale = environment.locale;
  const t = (en: string, zh: string) => local(locale, en, zh);
  switch (id) {
    case 'about':
      return (
        <Profile
          locale={locale}
          animate={active && !environment.reducedMotion && environment.quality !== 'low'}
        />
      );
    case 'music':
      return (
        <MusicPlayer
          locale={locale}
          music={music}
          active={active}
          reducedMotion={environment.reducedMotion}
        />
      );
    case 'game':
      return (
        <Suspense
          fallback={
            <p className="os-content">{t('Launching the flight program…', '正在启动飞行程序…')}</p>
          }
        >
          <Game locale={locale} active={active} sound={environment.gameAudio} />
        </Suspense>
      );
    case 'settings':
      return <Settings environment={environment} setEnvironment={setEnvironment} />;
  }
}

function newWindow(id: AppID): WindowState {
  const layout =
    id === 'about'
      ? { x: 4, y: 2, width: 91, height: 80.5 }
      : id === 'game'
        ? { x: 35, y: 0.6, width: 30, height: 81 }
        : id === 'music'
          ? { x: 9, y: 3, width: 82, height: 78 }
          : { x: 13, y: 6, width: 72, height: 68 };
  return { id, ...layout, minimized: false, maximized: false };
}

const PREWARM_ABOUT_WINDOW = newWindow('about');

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function FelixMark() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M2 2h12v2H4v3h7v2H4v5H2z M12 11h2v3h-2z" />
    </svg>
  );
}

export default function Desktop({
  request,
  session,
  setSession,
  compact,
  visible = true,
  environment,
  setEnvironment,
  music,
  onExit,
}: Props) {
  const locale = environment.locale;
  const t = (en: string, zh: string) => local(locale, en, zh);
  const [appWindow, setAppWindow] = useState<WindowState | null>(null);
  const [warm, setWarm] = useState(false);
  const [systemMenuOpen, setSystemMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  const surface = useRef<HTMLDivElement>(null);
  const [surfaceEl, setSurfaceEl] = useState<HTMLDivElement | null>(null);
  const systemButton = useRef<HTMLButtonElement>(null);
  const aboutClose = useRef<HTMLButtonElement>(null);
  const restoreKeyboardFocus = useRef(false);
  const hasBeenVisible = useRef(visible);
  const sequence = useRef(-1);
  const pendingApp = useRef<AppID | undefined>(undefined);
  const drag = useRef<{
    origin: WindowState;
    x: number;
    y: number;
    action: 'move' | 'resize';
  } | null>(null);
  const reducedMotion =
    environment.reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lowPower = environment.quality === 'low';
  const clockText = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(clock);
  const desktopVisible = session !== 'locked';

  function open(id: AppID) {
    if (id === 'music') music.startAnalysis();
    drag.current = null;
    setAppWindow((current) =>
      current?.id === id ? { ...current, minimized: false, closing: false } : newWindow(id),
    );
    setSystemMenuOpen(false);
    setAboutOpen(false);
  }

  useEffect(() => {
    if (compact || visible || warm || hasBeenVisible.current || session !== 'unlocked') return;
    let idleId: number | undefined;
    const trigger = () => setWarm(true);
    const timer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(trigger, { timeout: 1500 });
      } else {
        trigger();
      }
    }, 500);
    return () => {
      window.clearTimeout(timer);
      if (idleId !== undefined && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [compact, visible, warm, session]);

  useEffect(() => {
    if (sequence.current !== request.sequence) {
      sequence.current = request.sequence;
      pendingApp.current = request.id;
    }
    if (!visible || session !== 'unlocked') return;
    hasBeenVisible.current = true;
    const requested = pendingApp.current;
    pendingApp.current = undefined;
    if (requested) open(requested);
    else setAppWindow((current) => (current && !current.closing ? current : newWindow('about')));
  }, [request, session, visible]);

  useEffect(() => {
    if (!visible) return;
    setClock(new Date());
    const timer = window.setInterval(() => setClock(new Date()), 1000 * 10);
    return () => window.clearInterval(timer);
  }, [visible]);

  useEffect(() => {
    if (session === 'unlocked' && restoreKeyboardFocus.current)
      systemButton.current?.focus({ preventScroll: true });
  }, [session]);

  function unlock(keyboard: boolean) {
    restoreKeyboardFocus.current = keyboard;
    setSession(reducedMotion ? 'unlocked' : 'unlocking');
  }

  function lock() {
    setSystemMenuOpen(false);
    setAboutOpen(false);
    setAppWindow((current) => (current?.closing ? null : current));
    setSession('locked');
  }

  function switchLanguage() {
    setEnvironment({ locale: locale === 'en' ? 'zh' : 'en' });
  }

  function closeAbout() {
    setAboutOpen(false);
    requestAnimationFrame(() => systemButton.current?.focus({ preventScroll: true }));
  }

  function close(item: WindowState) {
    if (reducedMotion) setAppWindow((current) => (current?.id === item.id ? null : current));
    else patch(item.id, { closing: true });
  }

  function patch(id: AppID, change: Partial<WindowState>) {
    setAppWindow((current) => (current?.id === id ? { ...current, ...change } : current));
  }

  function dragStart(
    event: PointerEvent<HTMLElement>,
    item: WindowState,
    action: 'move' | 'resize',
  ) {
    if (
      compact ||
      item.maximized ||
      event.button !== 0 ||
      (action === 'move' && (event.target as HTMLElement).closest('button'))
    )
      return;
    drag.current = { origin: item, x: event.clientX, y: event.clientY, action };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function dragMove(event: PointerEvent<HTMLElement>) {
    const active = drag.current,
      rect = surface.current?.getBoundingClientRect();
    if (!active || !rect) return;
    const x = ((event.clientX - active.x) / rect.width) * 100;
    const y = ((event.clientY - active.y) / rect.height) * 100;
    const w = active.origin;
    patch(
      w.id,
      active.action === 'move'
        ? {
            x: clamp(w.x + x, 1, 99 - w.width),
            y: clamp(w.y + y, 1, 84 - w.height),
          }
        : {
            width: clamp(w.width + x, w.id === 'game' ? 24 : 46, 99 - w.x),
            height: clamp(w.height + y, 38, 84 - w.y),
          },
    );
  }
  const stopDrag = () => {
    drag.current = null;
  };

  const ids = Object.keys(apps) as AppID[];
  const requestedApp = sequence.current !== request.sequence ? request.id : pendingApp.current;
  const prewarmWindow =
    warm &&
    appWindow === null &&
    session === 'unlocked' &&
    !hasBeenVisible.current &&
    (!visible || !requestedApp)
      ? PREWARM_ABOUT_WINDOW
      : null;
  const displayedWindow = appWindow ?? prewarmWindow;
  const isPrewarming = appWindow === null && prewarmWindow !== null;
  const openWindow = appWindow && !appWindow.closing ? appWindow : null;
  const active = openWindow && !openWindow.minimized ? openWindow : null;
  const title = displayedWindow ? apps[displayedWindow.id][locale] : '';
  const systemMenuLabel = t('System menu', '系统菜单');
  const switchLanguageLabel = t('Switch to Chinese', '切换到英文');
  return (
    <div
      className="desktop"
      ref={(node) => {
        surface.current = node;
        setSurfaceEl(node);
      }}
      data-reduced-motion={reducedMotion}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (aboutOpen || systemMenuOpen)) {
          event.preventDefault();
          event.stopPropagation();
          if (systemMenuOpen) setSystemMenuOpen(false);
          else closeAbout();
        }
      }}
    >
      <FlowWallpaper
        active={visible}
        warm={warm && !compact}
        reducedMotion={reducedMotion}
        lowPower={lowPower}
      />
      {(visible || displayedWindow !== null) && (
        <div
          className="desktop-session"
          hidden={!desktopVisible}
          inert={!visible || session !== 'unlocked'}
        >
          <div className="menu-bar">
            <Menu
              open={systemMenuOpen}
              modal={false}
              container={surfaceEl ?? undefined}
              onOpenChange={(nextOpen) => setSystemMenuOpen(nextOpen)}
            >
              <Tooltip text={systemMenuLabel} placement="bottom-start" disabled={systemMenuOpen}>
                <MenuTrigger
                  ref={systemButton}
                  className="system-menu-button"
                  aria-label={systemMenuLabel}
                >
                  <FelixMark />
                </MenuTrigger>
              </Tooltip>
              <MenuContent className="menu-dropdown" side="bottom" align="start" sideOffset={3}>
                <MenuItem
                  value="about-felix-os"
                  aria-haspopup="dialog"
                  onSelect={() => {
                    setSystemMenuOpen(false);
                    setAboutOpen(true);
                  }}
                >
                  {t('About Felix OS', '关于 Felix OS')}
                </MenuItem>
                <MenuItem value="settings" onSelect={() => open('settings')}>
                  {t('System Settings…', '系统设置…')}
                </MenuItem>
                <MenuItem value="lock" onSelect={lock}>
                  {t('Lock screen', '锁定屏幕')}
                </MenuItem>
                {onExit && (
                  <MenuItem value="exit" onSelect={onExit}>
                    {t('Return to studio', '返回工作室')}
                  </MenuItem>
                )}
              </MenuContent>
            </Menu>
            <strong>{active ? apps[active.id][locale] : 'Felix Studio'}</strong>
            <span className="menu-clock">
              <Wifi aria-hidden="true" />
              <span>{clockText}</span>
            </span>
            <Tooltip text={switchLanguageLabel} placement="bottom-end">
              <Button
                className="menu-language"
                aria-label={switchLanguageLabel}
                onClick={switchLanguage}
              >
                <span>{locale === 'en' ? '中文' : 'EN'}</span>
              </Button>
            </Tooltip>
            {onExit && (
              <Tooltip text={t('Return to studio (Esc)', '离开电脑（Esc）')} placement="bottom-end">
                <Button aria-label={t('Return to studio', '离开电脑')} onClick={onExit}>
                  <X />
                </Button>
              </Tooltip>
            )}
          </div>
          {displayedWindow && (
            <section
              key={displayedWindow.id}
              className={
                isPrewarming
                  ? 'os-window-prewarm'
                  : 'os-window os-window-' +
                    displayedWindow.id +
                    (displayedWindow.maximized ? ' is-maximized' : '') +
                    (active ? ' is-active' : '') +
                    (displayedWindow.closing ? ' is-closing' : '')
              }
              aria-label={
                isPrewarming ? undefined : locale === 'en' ? title + ' window' : title + '窗口'
              }
              aria-hidden={
                isPrewarming || displayedWindow.minimized || displayedWindow.closing || undefined
              }
              hidden={displayedWindow.minimized}
              inert={isPrewarming || displayedWindow.minimized || displayedWindow.closing}
              style={
                {
                  '--window-x': displayedWindow.x + '%',
                  '--window-y': displayedWindow.y + '%',
                  '--window-w': displayedWindow.width + 'cqw',
                  '--window-h': displayedWindow.height + '%',
                  '--game-height': displayedWindow.height + 'cqh',
                } as CSSProperties
              }
              onAnimationEnd={(event) => {
                if (
                  event.target === event.currentTarget &&
                  event.animationName === 'window-dismiss'
                ) {
                  setAppWindow((current) =>
                    current?.id === displayedWindow.id && current.closing ? null : current,
                  );
                }
              }}
            >
              <div
                className="title-bar"
                onPointerDown={(event) => dragStart(event, displayedWindow, 'move')}
                onPointerMove={dragMove}
                onPointerUp={stopDrag}
                onPointerCancel={stopDrag}
                onDoubleClick={(event) => {
                  if (!(event.target as HTMLElement).closest('button'))
                    patch(displayedWindow.id, { maximized: !displayedWindow.maximized });
                }}
              >
                <div className="traffic">
                  <Button
                    className="close"
                    aria-label={t('Close ' + title, '关闭' + title)}
                    onClick={() => close(displayedWindow)}
                  />
                  <Button
                    className="minimize"
                    aria-label={t('Minimize ' + title, '最小化' + title)}
                    onClick={() => patch(displayedWindow.id, { minimized: true })}
                  />
                  <Button
                    className="zoom"
                    aria-label={
                      displayedWindow.maximized
                        ? t('Restore ' + title, '还原' + title)
                        : t('Maximize ' + title, '放大' + title)
                    }
                    onClick={() =>
                      patch(displayedWindow.id, { maximized: !displayedWindow.maximized })
                    }
                  />
                </div>
                <span>{title}</span>
              </div>
              <div className="window-body">
                <Application
                  id={displayedWindow.id}
                  active={Boolean(active && visible && session === 'unlocked')}
                  environment={environment}
                  setEnvironment={setEnvironment}
                  music={music}
                />
              </div>
              {!compact && !displayedWindow.maximized && (
                <div
                  className="window-resize"
                  aria-hidden="true"
                  onPointerDown={(event) => dragStart(event, displayedWindow, 'resize')}
                  onPointerMove={dragMove}
                  onPointerUp={stopDrag}
                  onPointerCancel={stopDrag}
                />
              )}
            </section>
          )}
          <nav className="dock" aria-label={t('Applications', '应用程序')}>
            {ids.map((id) => {
              const { icon: Icon } = apps[id];
              const title = apps[id][locale];
              return (
                <Magnet
                  key={id}
                  padding={10}
                  magnetStrength={7}
                  maxOffset={4}
                  scale={1.025}
                  disabled={reducedMotion || lowPower || !visible}
                >
                  <Tooltip text={title}>
                    <Button className="dock-button" aria-label={title} onClick={() => open(id)}>
                      <span className="dock-label" aria-hidden="true">
                        {title}
                      </span>
                      <span className={'app-icon app-' + id}>
                        <Icon aria-hidden="true" />
                      </span>
                      <i className={openWindow?.id === id ? 'running' : ''} />
                    </Button>
                  </Tooltip>
                </Magnet>
              );
            })}
          </nav>
          <Dialog
            open={aboutOpen}
            modal={false}
            container={surfaceEl ?? undefined}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) closeAbout();
            }}
          >
            <DialogContent
              className="os-about-dialog"
              inline
              initialFocus={() => aboutClose.current}
              finalFocus={() => systemButton.current}
            >
              <DialogClose
                ref={aboutClose}
                className="os-about-close"
                aria-label={t('Close', '关闭')}
              >
                <X aria-hidden="true" />
              </DialogClose>
              <div className="os-about-mark" aria-hidden="true">
                <FelixMark />
              </div>
              <DialogTitle id="os-about-name">Felix OS</DialogTitle>
              <DialogDescription id="os-about-version">26.11</DialogDescription>
            </DialogContent>
          </Dialog>
        </div>
      )}
      {session !== 'unlocked' && (
        <LockScreen
          locale={locale}
          clock={clock}
          reducedMotion={reducedMotion}
          lowPower={lowPower}
          visible={visible}
          leaving={session === 'unlocking'}
          onUnlock={unlock}
          onLanguage={switchLanguage}
          onExit={onExit}
        />
      )}
    </div>
  );
}
