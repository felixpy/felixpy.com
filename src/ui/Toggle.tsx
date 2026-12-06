import { Toggle as UiToggle, ToggleGroup as UiToggleGroup } from '@ui-sdk/react/toggle';
import type { ComponentPropsWithoutRef, Ref } from 'react';

export type ToggleProps = ComponentPropsWithoutRef<typeof UiToggle> & {
  ref?: Ref<HTMLButtonElement>;
};

export function Toggle(props: ToggleProps) {
  return <UiToggle {...props} />;
}

export type ToggleGroupProps<T extends string = string> = ComponentPropsWithoutRef<
  typeof UiToggleGroup<T>
>;

export function ToggleGroup<T extends string = string>(props: ToggleGroupProps<T>) {
  return <UiToggleGroup<T> {...props} />;
}
