import { Input as UiInput } from '@ui-sdk/react/input';
import type { ComponentPropsWithoutRef, Ref } from 'react';

export type InputProps = ComponentPropsWithoutRef<typeof UiInput> & {
  ref?: Ref<HTMLInputElement>;
};

export function Input(props: InputProps) {
  return <UiInput {...props} />;
}
