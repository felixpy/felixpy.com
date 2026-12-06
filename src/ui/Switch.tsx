import { Switch as UiSwitch, SwitchThumb as UiSwitchThumb } from '@ui-sdk/react/switch';
import type { ComponentPropsWithoutRef, ReactNode, Ref } from 'react';

export type SwitchProps = ComponentPropsWithoutRef<typeof UiSwitch> & {
  ref?: Ref<HTMLButtonElement>;
  children?: ReactNode;
};

export function Switch({ children, ...props }: SwitchProps) {
  return (
    <UiSwitch {...props}>
      {children ?? <UiSwitchThumb className="ui-switch-thumb" aria-hidden="true" />}
    </UiSwitch>
  );
}

export { UiSwitchThumb as SwitchThumb };
