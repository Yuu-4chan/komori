import { TrashIcon } from "@phosphor-icons/react";
import type { ComponentProps } from "react";

import { Button } from "./Button";

/**
 * Remove or Delete in a Settings row: a secondary button with a bin, its label in the danger
 * ink. The confirmation it opens carries the destructive button.
 */
export function RemoveButton({
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "tone" | "icon">) {
  return (
    <Button
      {...props}
      className={["button--remove", className].filter(Boolean).join(" ")}
      icon={<TrashIcon aria-hidden="true" weight="bold" />}
      tone="secondary"
    />
  );
}
