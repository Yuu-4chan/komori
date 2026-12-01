import type { AnchorHTMLAttributes } from "react";

import { openExternalLink } from "./dictionaryApi";

/** An outside link: a click opens it in the system browser, never in Komori's window. */
export function ExternalLink({
  href,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "onClick" | "rel" | "target"> & {
  href: string;
}) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        void openExternalLink(href).catch(() => {});
      }}
      rel="noreferrer"
      target="_blank"
    />
  );
}
