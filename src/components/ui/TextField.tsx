import { useEffect, useId, useState, type HTMLAttributes } from "react";

interface TextFieldProps {
  label: string;
  value: string;
  maxLength?: number;
  autoFocus?: boolean;
  type?: "text" | "number" | "password";
  inputMode?: HTMLAttributes<HTMLInputElement>["inputMode"];
  min?: number;
  max?: number;
  autoComplete?: string;
  disabled?: boolean;
  /** Marks a typed value that cannot be saved. */
  invalid?: boolean;
  /**
   * Whether a typed value can apply. A value that cannot is kept in the field until it
   * can, or until leaving the field returns it to the current value.
   */
  accepts?: (value: string) => boolean;
  onChange: (value: string) => void;
  /** Leaving the field, for a value that is saved once it is complete. */
  onBlur?: () => void;
  /** Enter in the field. */
  onEnter?: () => void;
}

/** A labelled one-line text field in the style of the settings fields. */
export function TextField({
  label,
  value,
  maxLength,
  autoFocus,
  type = "text",
  inputMode,
  min,
  max,
  autoComplete,
  disabled,
  invalid,
  accepts = () => true,
  onChange,
  onBlur,
  onEnter,
}: TextFieldProps) {
  const id = useId();
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);

  return (
    <div className="text-field">
      <label className="text-field__label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="text-field__input"
        type={type}
        inputMode={inputMode}
        min={min}
        max={max}
        autoComplete={autoComplete}
        aria-invalid={invalid || undefined}
        value={draft}
        maxLength={maxLength}
        autoFocus={autoFocus}
        disabled={disabled}
        spellCheck={false}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          if (accepts(next)) onChange(next);
        }}
        onBlur={() => {
          if (!accepts(draft)) setDraft(value);
          onBlur?.();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && onEnter) onEnter();
        }}
      />
    </div>
  );
}
