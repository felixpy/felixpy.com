import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  BatteryFull,
  Frame,
  Lamp,
  LampCeiling,
  LampDesk,
  LampFloor,
  Lightbulb,
  Monitor,
  PanelsTopLeft,
  Signal,
  Spotlight,
  Wifi,
  X,
} from 'lucide-react';
import type { Environment } from '../environment';
import { homeLights, isHomeLightOn, type HomeLightId } from '../home-lights';
import { local } from '../locale';
import { Dialog, DialogBackdrop, DialogClose, DialogContent, Switch } from '../../ui';
import './phone-home.css';

const icons = {
  ceilingLamp: LampCeiling,
  wallLamp: Spotlight,
  floorLamp: LampFloor,
  pictureLamp: Frame,
  lamp: Lamp,
  screenBar: Monitor,
  benchLamp: LampDesk,
  toolBoardLamp: PanelsTopLeft,
};

type Props = {
  panelRef: RefObject<HTMLDivElement | null>;
  environment: Environment;
  onToggle: (id: HomeLightId) => void;
  presentation?: 'projected' | 'sheet';
  onClose?: () => void;
};

export default function PhoneHome({
  panelRef,
  environment,
  onToggle,
  presentation = 'projected',
  onClose,
}: Props) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 15000);
    return () => window.clearInterval(interval);
  }, []);

  const sheet = presentation === 'sheet';
  const outsideArmed = useRef(false);
  useEffect(() => {
    if (!sheet) return;
    outsideArmed.current = false;
    let timer = 0;
    const arm = () => {
      outsideArmed.current = true;
    };
    const onPointerDown = () => arm();
    window.addEventListener('pointerdown', onPointerDown, { capture: true, once: true });
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(arm, 0);
    });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [sheet]);

  const { locale } = environment;
  const active = homeLights.filter((light) => isHomeLightOn(environment, light.id)).length;
  const time = now.getHours() + ':' + String(now.getMinutes()).padStart(2, '0');
  const count =
    active > 0
      ? local(locale, active + ' on', active + ' 盏已开启')
      : local(locale, 'All off', '全部关闭');

  const accessories = (
    <div className="phone-home-accessories">
      {homeLights.map(({ id, en, zh }) => {
        const Icon = icons[id];
        const enabled = isHomeLightOn(environment, id);
        const label = local(locale, en, zh);
        return (
          <Switch
            key={id}
            checked={enabled}
            aria-label={label}
            data-home-light={id}
            onCheckedChange={() => onToggle(id)}
          >
            <span className="phone-home-glyph">
              <Icon aria-hidden="true" size={26} strokeWidth={1.8} />
            </span>
            <span className="phone-home-device">{label}</span>
            <span className="phone-home-state">
              {enabled ? local(locale, 'On', '已开启') : local(locale, 'Off', '已关闭')}
            </span>
          </Switch>
        );
      })}
    </div>
  );

  if (!sheet) {
    return (
      <div
        ref={panelRef}
        className="phone-home"
        data-phone-home=""
        role="region"
        aria-label={local(locale, 'Apple Home', 'Apple 家庭')}
        tabIndex={-1}
      >
        <div className="phone-home-status" aria-hidden="true">
          <time>{time}</time>
          <i className="phone-home-island" />
          <span>
            <Signal size={17} />
            <Wifi size={15} />
            <BatteryFull size={21} />
          </span>
        </div>
        <div className="phone-home-content">
          <h1>{local(locale, 'My Home', '我的家庭')}</h1>
          <div className="phone-home-summary" aria-live="polite">
            <Lightbulb aria-hidden="true" size={27} />
            <span>
              {local(locale, 'Lighting', '照明')}
              <small>{count}</small>
            </span>
          </div>
          <h2>{local(locale, 'Studio', '工作室')}</h2>
          {accessories}
        </div>
        <div className="phone-home-indicator" aria-hidden="true" />
      </div>
    );
  }

  return (
    <Dialog
      open
      modal
      presentation="dialog"
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (details?.reason === 'outside-press' && !outsideArmed.current) return;
        onClose?.();
      }}
    >
      <DialogBackdrop className="phone-home-backdrop" data-phone-home-backdrop="" />
      <DialogContent
        ref={panelRef}
        className="phone-home phone-home-sheet"
        data-phone-home=""
        data-visible="true"
        aria-label={local(locale, 'Apple Home', 'Apple 家庭')}
        initialFocus="content"
        render={(contentProps) => <div {...contentProps} data-presentation="sheet" />}
      >
        <div className="phone-home-content">
          <div className="phone-home-sheet-header">
            <h1>{local(locale, 'My Home', '我的家庭')}</h1>
            <DialogClose
              className="phone-home-close"
              aria-label={local(locale, 'Close Apple Home', '关闭家庭控制')}
            >
              <X aria-hidden="true" size={20} strokeWidth={2.2} />
            </DialogClose>
          </div>
          <div className="phone-home-summary" aria-live="polite">
            <Lightbulb aria-hidden="true" size={27} />
            <span>
              {local(locale, 'Lighting', '照明')}
              <small>{count}</small>
            </span>
          </div>
          <h2>{local(locale, 'Studio', '工作室')}</h2>
          {accessories}
        </div>
      </DialogContent>
    </Dialog>
  );
}
