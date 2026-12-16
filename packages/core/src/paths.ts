/** Comparing file system paths the way the platform does (Windows: either slash, any case). */
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";

/** Whether something exists at `p` (following links). */
export const pathExists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

/** An absolute path in canonical form for comparisons: forward slashes, no trailing slash, lower case on Windows. */
export function foldPath(p: string): string {
  const s = resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? s.toLowerCase() : s;
}

export const samePath = (a: string, b: string): boolean => foldPath(a) === foldPath(b);

/** Whether `child` is `parent` or lies below it. */
export function isInside(child: string, parent: string): boolean {
  const c = foldPath(child);
  const p = foldPath(parent);
  return c === p || c.startsWith(p + "/");
}

const real = (p: string): Promise<string> => realpath(p).catch(() => resolve(p));

/**
 * `samePath` for a path the user or the system gave (a folder opened, the current directory)
 * against one from git, which names a folder by its real path: the same folder through a link
 * (macOS's `/var`), or by its short name on Windows (`RUNNER~1`), is the same place.
 */
export const samePlace = async (a: string, b: string): Promise<boolean> => samePath(a, b) || samePath(await real(a), await real(b));

/** `isInside` for such paths (see `samePlace`). */
export const isWithin = async (child: string, parent: string): Promise<boolean> => isInside(child, parent) || isInside(await real(child), await real(parent));
