import type { ReactNode } from "react";

export interface SegmentedOption<Value extends string> {
  label: string;
  value: Value;
  /** Shown instead of the label, which then names the choice and is its tooltip. */
  icon?: ReactNode;
}

interface SegmentedControlProps<Value extends string> {
  label: string;
  onChange: (value: Value) => void;
  options: SegmentedOption<Value>[];
  value: Value;
  /** A size of the one look, such as `segmented-control--toolbar`. */
  className?: string;
}

export function SegmentedControl<Value extends string>({
  label,
  onChange,
  options,
  value,
  className,
}: SegmentedControlProps<Value>) {
  return (
    <div
      className={className ? `segmented-control ${className}` : "segmented-control"}
      role="group"
      aria-label={label}
    >
      {options.map((option) => (
        <button
          key={option.value}
          aria-label={option.icon ? option.label : undefined}
          aria-pressed={option.value === value}
          className={option.value === value ? "is-active" : undefined}
          onClick={() => onChange(option.value)}
          title={option.icon ? option.label : undefined}
          type="button"
        >
          {option.icon ?? option.label}
        </button>
      ))}
    </div>
  );
}
