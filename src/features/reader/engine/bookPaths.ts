/** Paths in a book's archive, written from its root as `/OEBPS/chapter.xhtml`. */

/** A percent-encoded path as the archive names it; one that is not valid is kept as written. */
export function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The folder a path is in, with a slash at its end. */
export function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/** A path from a folder, as one from the archive's root. A web address is kept as it is. */
export function archivePath(folder: string, path: string): string {
  if (path.includes("://")) return path;
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${folder}/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** The path that leads from a folder to a path, as the package writes its own. */
export function relativePath(folder: string, path: string): string {
  if (path.includes("://")) return path;
  const from = archivePath("/", folder).split("/").filter(Boolean);
  const to = archivePath("/", path).split("/").filter(Boolean);
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared++;
  return [...from.slice(shared).map(() => ".."), ...to.slice(shared)].join("/");
}

/** The extension of a path's file name, in lower case. */
export function extensionOf(path: string): string {
  return /\.([^./]*)$/.exec(path)?.[1].toLowerCase() ?? "";
}
