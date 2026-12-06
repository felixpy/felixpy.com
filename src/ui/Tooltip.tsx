import { Tooltip as UiTooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import { useState, type ReactElement } from 'react';

export type TooltipPlacement = 'top' | 'bottom-start' | 'bottom-end';

const placementMap: Record<
  TooltipPlacement,
  { side: 'top' | 'bottom'; align: 'start' | 'center' | 'end'; sideOffset: number }
> = {
  top: { side: 'top', align: 'center', sideOffset: 12 },
  'bottom-start': { side: 'bottom', align: 'start', sideOffset: 6 },
  'bottom-end': { side: 'bottom', align: 'end', sideOffset: 6 },
};

export function Tooltip({
  children,
  text,
  placement = 'top',
  disabled = false,
}: {
  children: ReactElement;
  text: string;
  placement?: TooltipPlacement;
  disabled?: boolean;
}) {
  const [anchorEl, setAnchorEl] = useState<HTMLSpanElement | null>(null);
  const { side, align, sideOffset } = placementMap[placement];

  return (
    <span className="tooltip-anchor" data-placement={placement} ref={setAnchorEl}>
      <UiTooltip delay={0} closeDelay={0} disabled={disabled} container={anchorEl ?? undefined}>
        <TooltipTrigger render={children} />
        <TooltipContent className="tooltip-label" side={side} align={align} sideOffset={sideOffset}>
          {text}
        </TooltipContent>
      </UiTooltip>
    </span>
  );
}
