/**
 * File writes below a root folder that never follow links (symlinks, Windows junctions).
 * Lexical path checks are not enough: `alias/new.tex` is harmless as text but may lead
 * elsewhere if `alias` is a link. Like git, Stet does not write beyond a link.
 */
import { constants, type Stats } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { isInside, samePath } from "./paths.js";

export class UnsafePathError extends Error {}

const lstatOrNull = (p: string) => lstat(p).catch((e) => (e.code === "ENOENT" || e.code === "ENOTDIR" ? null : Promise.reject(e)));

/** Remove a link itself (never its target). Directory links on Windows need rmdir. */
async function removeLink(p: string): Promise<void> {
  try {
    await unlink(p);
  } catch {
    await rmdir(p);
  }
}

export interface Target {
  /** Absolute path of the file. */
  path: string;
  /** Ancestor folders (below the root) that do not exist yet, outermost first. */
  missingDirs: string[];
  /** Whether the file exists (as a regular file). */
  exists: boolean;
}

/**
 * Check where `rel` lands below `root` without creating anything. Throws UnsafePathError if an
 * existing ancestor is a link or not a folder, if the file itself is a link or folder, or if the
 * real location is outside `root` or inside one of `forbidden`.
 * With `replaceLinks`, links on the way are allowed (the caller replaces them, see `prepare`).
 */
export async function inspect(root: string, rel: string, opts: { forbidden?: string[]; replaceLinks?: boolean } = {}): Promise<Target> {
  const parts = rel.split(/[\\/]/);
  const path = join(root, ...parts);
  if (!isInside(path, root) || samePath(path, root)) throw new UnsafePathError(`${rel} is not inside ${root}`);
  const missingDirs: string[] = [];
  let cur = root;
  for (const part of parts.slice(0, -1)) {
    cur = join(cur, part);
    if (missingDirs.length) {
      missingDirs.push(cur);
      continue;
    }
    const st = await lstatOrNull(cur);
    if (!st) missingDirs.push(cur);
    else if (st.isSymbolicLink()) {
      if (!opts.replaceLinks) throw new UnsafePathError(`${relative(root, cur)} is a link; Stet does not write through links`);
      missingDirs.push(cur);
    } else if (!st.isDirectory()) throw new UnsafePathError(`${relative(root, cur)} is a file, so ${rel} cannot be created`);
  }
  let exists = false;
  if (!missingDirs.length) {
    const st = await lstatOrNull(path);
    if (st?.isSymbolicLink()) {
      if (!opts.replaceLinks) throw new UnsafePathError(`${rel} is a link; Stet does not write through links`);
    } else if (st?.isDirectory()) throw new UnsafePathError(`${rel} is a folder`);
    else exists = !!st;
    // Existing ancestors are real folders; make sure their real location is where we think.
    const realParent = await realpath(dirname(path));
    const realRoot = await realpath(root);
    if (!isInside(realParent, realRoot)) throw new UnsafePathError(`${rel} resolves outside ${root}`);
    for (const f of opts.forbidden ?? [])
      if (isInside(join(realParent, "x"), await realpath(f).catch(() => f))) throw new UnsafePathError(`${rel} resolves into ${f}`);
  }
  return { path, missingDirs, exists };
}

/** Create the missing folders of a target (replacing links on the way if allowed). Returns the folders created. */
export async function prepare(root: string, t: Target): Promise<string[]> {
  const created: string[] = [];
  for (const d of t.missingDirs) {
    const st = await lstatOrNull(d);
    if (st?.isSymbolicLink()) await removeLink(d);
    else if (st?.isDirectory()) continue;
    await mkdir(d);
    created.push(d);
  }
  const realParent = await realpath(dirname(t.path));
  if (!isInside(realParent, await realpath(root))) throw new UnsafePathError(`${relative(root, t.path)} resolves outside ${root}`);
  return created;
}

/**
 * Create `tmp` with `data`, with the permissions of the file it replaces (`like`, a regular file)
 * or `mode`: created private, then given them, so a private file's content is never readable by
 * others on the way, and an executable stays executable (maintainer review b5c54ee, 2). Without
 * either, a new file gets the usual permissions (umask).
 */
async function writeTemp(tmp: string, data: string | Buffer, like: Stats | null, mode?: number): Promise<void> {
  const want = like?.isFile() ? like.mode & 0o777 : mode;
  if (want === undefined) return writeFile(tmp, data, { flag: "wx" });
  await writeFile(tmp, data, { flag: "wx", mode: 0o600 });
  try {
    await chmod(tmp, want);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** The permission bits of the regular file at `path`, or undefined. */
export async function fileMode(path: string): Promise<number | undefined> {
  const st = await lstatOrNull(path);
  return st?.isFile() ? st.mode & 0o777 : undefined;
}

/**
 * Write a file by creating a new file next to it and renaming it over the destination (never
 * writes through a link). Keeps the permissions of the file it replaces; `mode`: those of a file
 * that doesn't exist (any more), such as one put back.
 */
export async function replaceFile(path: string, data: string | Buffer, mode?: number): Promise<void> {
  const st = await lstatOrNull(path);
  if (st?.isSymbolicLink()) await removeLink(path);
  const tmp = `${path}.stet-${process.pid}-${Math.random().toString(36).slice(2)}.tmp`;
  await writeTemp(tmp, data, st, mode);
  try {
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Remove what a `replaceFile` of `rel` that was killed left next to it. */
export async function removeTemps(root: string, rel: string): Promise<void> {
  const path = (await inspect(root, rel)).path;
  for (const name of await readdir(dirname(path))) {
    if (name.startsWith(`${basename(path)}.stet-`) && /^\.stet-\d+-[a-z0-9]+\.tmp$/.test(name.slice(basename(path).length)))
      await rm(join(dirname(path), name), { force: true });
  }
}

/** `writeFile` below `root` that repairs links on the way instead of following them. */
export async function writeInside(root: string, rel: string, data: string | Buffer): Promise<void> {
  const t = await inspect(root, rel, { replaceLinks: true });
  await prepare(root, t);
  // The folder is checked again after the file is created and after it is moved into place: a
  // folder swapped for a link between the check and the write would have taken it elsewhere. A file that landed elsewhere is removed.
  const dir = dirname(t.path);
  const want = join(await realpath(root), relative(root, dir));
  const where = async () => samePath(await realpath(dir).catch(() => ""), want);
  const st = await lstatOrNull(t.path);
  if (st?.isSymbolicLink()) await removeLink(t.path);
  const tmp = `${t.path}.stet-${process.pid}-${Math.random().toString(36).slice(2)}.tmp`;
  await writeTemp(tmp, data, st);
  if (!(await where())) {
    await rm(tmp, { force: true });
    throw new UnsafePathError(`${rel}: its folder was replaced by a link while Stet wrote it`);
  }
  try {
    await rename(tmp, t.path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  if (!(await where())) {
    await rm(t.path, { force: true }).catch(() => undefined);
    throw new UnsafePathError(`${rel}: its folder was replaced by a link while Stet wrote it`);
  }
}

/**
 * Append to a file below `root` (created if missing), never through a link: a link on the way or
 * in the file's place is replaced. Appending keeps the file's identity, so a reader following it
 * (`tail -f`) sees the new lines.
 */
export async function appendInside(root: string, rel: string, data: string): Promise<void> {
  const t = await inspect(root, rel, { replaceLinks: true });
  await prepare(root, t);
  const st = await lstatOrNull(t.path);
  if (st?.isSymbolicLink()) await removeLink(t.path);
  // O_NOFOLLOW closes the gap between the check and the open where the platform has it.
  // O_NONBLOCK: opening a named pipe the agent put here fails at once instead of waiting forever.
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fh = await open(t.path, flags, 0o644);
  try {
    if (!(await fh.stat()).isFile()) throw new UnsafePathError(`${rel} is not a regular file`);
    if (data) await fh.appendFile(data, "utf8");
  } finally {
    await fh.close();
  }
}

/** Read a file below `root`, or null if it is missing or reached through a link. */
export async function readInside(root: string, rel: string): Promise<Buffer | null> {
  try {
    const t = await inspect(root, rel);
    if (!t.exists) return null;
    // Regular files only, opened without blocking: an agent can put a named pipe where a file
    // was, and reading one would wait forever (in the reviewer's VS Code, too).
    const fh = await open(t.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!(await fh.stat()).isFile()) return null;
      return await fh.readFile();
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

/**
 * Read `name` in `dir`, at most `max` bytes: null when it is missing. Unlike `readInside`, anything
 * else (a link, a folder, a named pipe, a file that is too large or can't be opened) throws, for
 * callers that must not take an unreadable file for a missing one. `dir` itself is the caller's to check.
 */
export async function readPlainFile(dir: string, name: string, max: number): Promise<Buffer | null> {
  const path = join(dir, name);
  const st = await lstatOrNull(path);
  if (!st) return null;
  if (!st.isFile()) throw new UnsafePathError(`${name} is not a plain file`);
  let fh: Awaited<ReturnType<typeof open>>;
  try {
    fh = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (e: any) {
    if (e.code === "ENOENT") return null; // removed since the check
    throw new UnsafePathError(`${name} can't be read (${e.code ?? e.message})`);
  }
  try {
    // Checked again on what was opened: it may have been swapped since.
    const now = await fh.stat();
    if (!now.isFile()) throw new UnsafePathError(`${name} is not a plain file`);
    if (now.size > max) throw new UnsafePathError(`${name} is too large (${now.size} bytes)`);
    // Up to the size it had: a file that grows meanwhile can't make the read go on.
    const buf = Buffer.alloc(now.size);
    let at = 0;
    while (at < buf.length) {
      const { bytesRead } = await fh.read(buf, at, buf.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    return buf.subarray(0, at);
  } finally {
    await fh.close();
  }
}
