import {
  Select as UiSelect,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';

export type SelectOption<Value extends string> = {
  value: Value;
  label: string;
};

export type SelectProps<Value extends string> = {
  labelId: string;
  value: Value;
  options: readonly SelectOption<Value>[];
  onChange: (value: Value) => void;
  side?: 'top' | 'bottom';
};

export function Select<Value extends string>({
  labelId,
  value,
  options,
  onChange,
  side = 'top',
}: SelectProps<Value>) {
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const valueId = useId();
  const selected = options.find((option) => option.value === value);

  return (
    <div className="os-select" ref={setRootEl}>
      <UiSelect<Value>
        value={value}
        modal={false}
        container={rootEl ?? undefined}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger className="os-select-trigger" aria-labelledby={`${labelId} ${valueId}`}>
          <SelectValue id={valueId}>{selected?.label}</SelectValue>
          <ChevronDown aria-hidden="true" />
        </SelectTrigger>
        <SelectContent
          className="os-select-options"
          side={side}
          align="end"
          sideOffset={4}
          aria-labelledby={labelId}
        >
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} label={option.label}>
              <SelectItemText>{option.label}</SelectItemText>
              <SelectItemIndicator>
                <Check aria-hidden="true" />
              </SelectItemIndicator>
            </SelectItem>
          ))}
        </SelectContent>
      </UiSelect>
    </div>
  );
}
