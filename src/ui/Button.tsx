import { Button as UiButton } from '@ui-sdk/react/button';
import type { ComponentPropsWithoutRef, ReactNode, Ref } from 'react';

export type ButtonProps = Omit<ComponentPropsWithoutRef<typeof UiButton>, 'onClick'> & {
  ref?: Ref<HTMLButtonElement>;
  children?: ReactNode;
  onClick?: ComponentPropsWithoutRef<typeof UiButton>['onClick'];
};

export function Button({ type = 'button', ...props }: ButtonProps) {
  return <UiButton type={type} {...props} />;
}
