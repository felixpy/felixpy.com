import {
  Slider as UiSlider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from '@ui-sdk/react/slider';
import type { CSSProperties } from 'react';

export type SliderProps = {
  className?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  style?: CSSProperties;
  onValueChange: (value: number) => void;
};

export function Slider({
  className,
  value,
  min,
  max,
  step = 1,
  disabled,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  style,
  onValueChange,
}: SliderProps) {
  const span = max - min;
  const pct = span > 0 ? Math.max(0, Math.min(100, ((value - min) / span) * 100)) : 0;

  return (
    <UiSlider<number>
      className={className ? `ui-slider ${className}` : 'ui-slider'}
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === 'number' && Number.isFinite(next)) onValueChange(next);
      }}
      style={{ '--progress': `${pct}%`, ...style } as CSSProperties}
    >
      <SliderControl className="ui-slider-control">
        <SliderTrack className="ui-slider-track">
          <SliderIndicator className="ui-slider-indicator" />
          <SliderThumb
            className="ui-slider-thumb"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
          />
        </SliderTrack>
      </SliderControl>
    </UiSlider>
  );
}
