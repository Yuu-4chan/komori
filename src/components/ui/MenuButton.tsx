import { CaretDownIcon } from "@phosphor-icons/react";
import { ChoiceCheck } from "./SelectionBox";
import { useRef, type ReactNode } from "react";

import { useMenu } from "./useMenu";

interface MenuOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

interface MenuButtonProps<T extends string> {
  /** The menu's accessible name. */
  label: string;
  icon?: ReactNode;
  value: T;
  options: readonly MenuOption<T>[];
  onChange: (value: T) => void;
  /**
   * Makes it an action menu: a button with this class showing `label`, whose options are actions
   * rather than a choice, so none is checked and `value` is unused.
   */
  actionClassName?: string;
  disabled?: boolean;
}

/**
 * A toolbar pill showing the chosen option that opens a radio menu, as the Library's menus do:
 * focus moves into the menu, arrows/Home/End move between options, Escape closes it and returns
 * focus, and Tab or a press outside closes it.
 */
export function MenuButton<T extends string>({
  label,
  icon,
  value,
  options,
  onChange,
  actionClassName,
  disabled,
}: MenuButtonProps<T>) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const menu = useMenu<"menu">(wrapRef);
  const open = menu.open !== null;

  const chosen = actionClassName ? undefined : options.find((option) => option.value === value);
  return (
    <div className="menu-button" ref={wrapRef}>
      {actionClassName ? (
        <button
          aria-expanded={open}
          aria-haspopup="menu"
          className={actionClassName}
          disabled={disabled}
          onClick={() => menu.toggle("menu")}
          type="button"
        >
          {icon}
          {label}
          <CaretDownIcon aria-hidden="true" size={12} weight="bold" />
        </button>
      ) : (
        <button
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`${label}: ${chosen?.label ?? value}`}
          className={open ? "toolbar-pill toolbar-pill--active" : "toolbar-pill"}
          disabled={disabled}
          onClick={() => menu.toggle("menu")}
          type="button"
        >
          {icon ? <span className="toolbar-pill__icon">{icon}</span> : null}
          <span className="toolbar-pill__label">{chosen?.label ?? value}</span>
          <CaretDownIcon
            aria-hidden="true"
            className="toolbar-pill__caret"
            size={12}
            weight="bold"
          />
        </button>
      )}
      {open ? (
        <div className="floating-menu" role="menu" aria-label={label}>
          {options.map((option) => {
            const checked = option.value === chosen?.value;
            return (
              <button
                aria-checked={actionClassName ? undefined : checked}
                className={
                  checked
                    ? "floating-menu__option floating-menu__option--active"
                    : "floating-menu__option"
                }
                key={option.value}
                onClick={() => {
                  onChange(option.value);
                  menu.choose();
                }}
                role={actionClassName ? "menuitem" : "menuitemradio"}
                type="button"
              >
                {actionClassName ? null : <ChoiceCheck checked={checked} />}
                <span className="floating-menu__text">
                  <strong>{option.label}</strong>
                  {option.description ? <small>{option.description}</small> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
