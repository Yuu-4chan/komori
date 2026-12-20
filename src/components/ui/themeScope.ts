import { createContext, useContext, useEffect, type CSSProperties, type RefObject } from "react";

/**
 * The colors a part of the app wears instead of the app theme's, as custom properties: the
 * Reader's, from its theme. The dialogs, menus and toolbars that part opens are portaled out of
 * it, so each takes these from here and wears them too, marked `data-theme-scope`.
 */
export const ThemeScope = createContext<CSSProperties | undefined>(undefined);

/** The colors of the part of the app this is in, or none in the app theme's own. */
export const useThemeScope = () => useContext(ThemeScope);

/** The attributes that give an element a scope's colors, and mark it as wearing them. */
export const themeScopeProps = (scope: CSSProperties | undefined) =>
  scope ? { style: scope, "data-theme-scope": "" } : {};

/** Parts of the app whose surfaces wear a scope's colors, though they themselves do not. */
const owners = new WeakMap<Element, CSSProperties>();

/**
 * Makes the menus, lists and tooltips drawn for anything inside `root` wear `scope`, while
 * `root` keeps its own colors: the Reader's, for what its book, cards and popups open.
 */
export function useThemeScopeOwner(
  root: RefObject<Element | null>,
  scope: CSSProperties | undefined,
) {
  useEffect(() => {
    const element = root.current;
    if (!element || !scope) return;
    owners.set(element, scope);
    return () => {
      owners.delete(element);
    };
  }, [root, scope]);
}

/**
 * The colors of the scope an element sits in, read from the nearest element wearing them or
 * owning them: for the tooltips, lists and menus drawn for any element, outside every scope's
 * React tree.
 */
export function themeScopeOf(element: Element | null | undefined): CSSProperties | undefined {
  let owner: HTMLElement | null = null;
  for (let at = element ?? null; at && !owner; at = at.parentElement) {
    const owned = owners.get(at);
    if (owned) return owned;
    if (at.hasAttribute("data-theme-scope")) owner = at as HTMLElement;
  }
  if (!owner) return undefined;
  const style: Record<string, string> = {};
  for (const name of Array.from(owner.style))
    if (name.startsWith("--")) style[name] = owner.style.getPropertyValue(name);
  if (owner.style.colorScheme) style.colorScheme = owner.style.colorScheme;
  return style as CSSProperties;
}
