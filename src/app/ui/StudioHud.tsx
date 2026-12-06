import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { ArrowLeft, Volume2, VolumeX } from 'lucide-react';
import type { Mode } from '../../scene/interaction';
import { local, type Locale } from '../locale';
import { Button, Toggle } from '../../ui';
import StudioPortal from './StudioPortal';

export type HoverCueHandle = {
  update: (text: string, point?: { x: number; y: number }) => void;
};

const captionModes: Mode[] = [
  'inspect',
  'case',
  'remote',
  'map',
  'board',
  'gear',
  'bookshelf',
  'drawer',
  'window',
];
const quietHintModes: Mode[] = ['board', 'gear', 'drawer', 'window'];
const backLabelModes: Mode[] = ['case', 'map', 'board', 'gear', 'bookshelf', 'window'];

function HoverCue({
  ready,
  handleRef,
}: {
  ready: boolean;
  handleRef: RefObject<HoverCueHandle | null>;
}) {
  const [text, setText] = useState('');
  const cue = useRef<HTMLDivElement>(null);

  useEffect(() => {
    handleRef.current = {
      update(nextText, point) {
        if (point && cue.current) {
          cue.current.style.setProperty(
            '--cue-x',
            Math.max(16, Math.min(window.innerWidth - 240, point.x + 17)) + 'px',
          );
          cue.current.style.setProperty(
            '--cue-y',
            Math.max(16, Math.min(window.innerHeight - 58, point.y + 18)) + 'px',
          );
        }
        setText((current) => (current === nextText ? current : nextText));
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);

  return (
    <div
      className="world-cue"
      ref={cue}
      aria-live="polite"
      style={{ '--cue-x': '50%', '--cue-y': '54%' } as CSSProperties}
    >
      {ready && text && (
        <>
          <kbd>E</kbd>
          <span>{text}</span>
        </>
      )}
    </div>
  );
}

type Props = {
  ready: boolean;
  mode: Mode;
  locale: Locale;
  hint: string;
  showKeyboardHints: boolean;
  audioMuted: boolean;
  hoverCueRef: RefObject<HoverCueHandle | null>;
  objectCaptionRef: RefObject<HTMLDivElement | null>;
  onToggleAudio: () => void;
  onExit: () => void;
};

export default function StudioHud({
  ready,
  mode,
  locale,
  hint,
  showKeyboardHints,
  audioMuted,
  hoverCueRef,
  objectCaptionRef,
  onToggleAudio,
  onExit,
}: Props) {
  const t = (en: string, zh: string) => local(locale, en, zh);
  const exitLabel =
    mode === 'drawer'
      ? t('Close drawer', '关闭抽屉')
      : backLabelModes.includes(mode)
        ? t('Back', '返回')
        : t('Put back', '放回');

  return (
    <>
      {ready && mode === 'room' && <StudioPortal locale={locale} mobile={!showKeyboardHints} />}
      {!showKeyboardHints && ready && mode !== 'computer' && (
        <Toggle
          className="mobile-audio-toggle"
          data-audio-toggle=""
          pressed={audioMuted}
          aria-label={
            audioMuted ? t('Unmute studio audio', '开启声音') : t('Mute studio audio', '静音')
          }
          onPressedChange={() => onToggleAudio()}
        >
          {audioMuted ? (
            <VolumeX aria-hidden="true" size={18} strokeWidth={2.1} />
          ) : (
            <Volume2 aria-hidden="true" size={18} strokeWidth={2.1} />
          )}
        </Toggle>
      )}
      {ready &&
        mode === 'bench' &&
        (showKeyboardHints ? (
          <div className="workbench-exit-hint">
            <kbd>Esc</kbd> {t('Return to the computer desk', '回到电脑桌')}
          </div>
        ) : (
          <Button className="workbench-exit-hint workbench-exit-button" onClick={onExit}>
            <ArrowLeft aria-hidden="true" size={16} strokeWidth={2.2} />
            <span>{t('Return to desk', '回到电脑桌')}</span>
          </Button>
        ))}
      {showKeyboardHints && <HoverCue ready={ready} handleRef={hoverCueRef} />}
      <div
        className="object-caption"
        ref={objectCaptionRef}
        hidden={!ready || !captionModes.includes(mode)}
      >
        {hint && !quietHintModes.includes(mode) && (
          <div className="interaction-caption" aria-live="polite">
            {hint}
          </div>
        )}
        <Button
          className={
            showKeyboardHints ? 'inspection-exit' : 'inspection-exit inspection-exit-touch'
          }
          onClick={onExit}
        >
          {showKeyboardHints ? (
            <kbd>Esc</kbd>
          ) : (
            <ArrowLeft aria-hidden="true" size={16} strokeWidth={2.2} />
          )}
          <span>{exitLabel}</span>
        </Button>
      </div>
    </>
  );
}
