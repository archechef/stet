/**
 * Jujutsu (jj) on top of git, "colocated": the project folder has a `.jj` folder next to `.git`,
 * and jj keeps git's refs and HEAD up to date. Stet keeps working through git; what differs:
 * - git's HEAD is detached at the parent of jj's working copy (`@-`), and bookmarks don't move by
 *   themselves, so "on the main branch" means a HEAD at the main bookmark or after it;
 * - commits Stet makes for the reviewer go through `jj commit`: a git commit left the working
 *   copy's change behind as a second head, without its description.
 */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { StetError } from "./errors.js";

/** Whether the project folder `mainPath` is a colocated Jujutsu repository. */
export async function usesJj(mainPath: string): Promise<boolean> {
  return stat(join(mainPath, ".jj", "repo")).then(
    (s) => s.isDirectory() || s.isFile(),
    () => false,
  );
}

/** A path as a jj fileset matching exactly that file, from the repository's top (`root-file:"a b.tex"`). */
export function jjFile(path: string): string {
  return `root-file:"${path.replace(/[\\"]/g, (c) => `\\${c}`).replace(/\n/g, "\\n")}"`;
}

/** Run jj in `cwd`; the output, or a StetError with jj's message. */
export function jj(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "jj",
      ["--no-pager", "--color=never", ...args],
      { cwd, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true, env: { ...process.env, STET_INTERNAL: "1" } },
      (err, stdout, stderr) => {
        if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT")
          return reject(new StetError("This project uses Jujutsu (it has a .jj folder), but `jj` isn't on the PATH Stet sees: commit with jj yourself."));
        if (err) return reject(new StetError(`jj ${args[0]} failed: ${(stderr || stdout).trim().split("\n").slice(-5).join("\n")}`));
        resolve(stdout);
      },
    );
  });
}

/**
 * Of `paths`, those jj tracks in the working copy. A new file isn't tracked where jj's
 * `snapshot.auto-track` leaves it out: `jj commit` left it out of the commit, and Stet recorded
 * the change as committed (release readiness follow-up, P1).
 */
export async function jjTracked(cwd: string, paths: string[]): Promise<Set<string>> {
  const out = await jj(["file", "list", "-r", "@", "--", ...paths.map(jjFile)], cwd);
  return new Set(
    out
      .split("\n")
      .filter(Boolean)
      .map((p) => p.replace(/\\/g, "/")),
  );
}

/** How many parents jj's working copy has: more than one in a merge (`jj new a b`), where git's HEAD shows only the first. */
export async function jjParentCount(cwd: string): Promise<number> {
  const out = await jj(["--ignore-working-copy", "log", "--no-graph", "-r", "parents(@)", "-T", 'commit_id ++ "\\n"'], cwd);
  return out.split("\n").filter(Boolean).length;
}

/**
 * Whether `commit` is still in jj's history: not abandoned or rewritten (jj hides the old commit
 * then). One the working copy only moved away from, to another stack, is.
 */
export async function jjVisible(cwd: string, commit: string): Promise<boolean> {
  // One jj doesn't know at all is gone; any other failure is thrown, not taken for "gone": that
  // reopened committed changes (release readiness 0d3e305).
  const out = await jj(["--ignore-working-copy", "log", "--no-graph", "-r", `present(${commit}) & ::visible_heads()`, "-T", "commit_id"], cwd);
  return out.trim().length > 0;
}

/**
 * Commit `paths` as they are in the working copy, with `message`, as `jj commit` does: those
 * files become a commit on top of the working copy's parent, and the rest of the working copy
 * stays the working copy. Its description, if it had one, stays with it (`jj commit -m` would
 * have given it to Stet's commit). Putting the description back can fail after the commit is
 * made: said in `warning`, not thrown, as the commit is there (release readiness follow-up).
 */
export async function jjCommit(cwd: string, paths: string[], message: string): Promise<{ warning?: string }> {
  const description = await jj(["log", "--no-graph", "-r", "@", "-T", "description"], cwd);
  await jj(["commit", "-m", message, "--", ...paths.map(jjFile)], cwd);
  if (!description.trim()) return {};
  const text = description.replace(/\n+$/, "");
  try {
    // @ is now the new working-copy change, on top of Stet's commit.
    await jj(["describe", "-r", "@", "-m", text], cwd);
    return {};
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return {
      warning: `Committed, but your working copy's description couldn't be put back (${why.split("\n")[0]}). Set it again: jj describe -m "${text.split("\n")[0]}"`,
    };
  }
}

/**
 * What jj made of `commit`: itself while it is in jj's history; after jj rewrote it (a change
 * reworded, squashed into or rebased), the one visible commit of the same change; null when there
 * is none, or several (a divergent change). Throws when jj can't be asked.
 */
export async function jjRewritten(cwd: string, commit: string): Promise<string | null> {
  if (await jjVisible(cwd, commit)) return commit;
  const change = (await jj(["--ignore-working-copy", "log", "--no-graph", "-r", commit, "-T", "change_id"], cwd)).trim();
  if (!/^[k-z]+$/.test(change)) return null;
  const out = (await jj(["--ignore-working-copy", "log", "--no-graph", "-r", `change_id(${change})`, "-T", 'commit_id ++ "\\n"'], cwd))
    .split("\n")
    .filter(Boolean);
  return out.length === 1 ? out[0]! : null;
}

/** Whether `commit` has a conflict jj recorded in it (exported to git as `.jjconflict-*` files). */
export async function jjConflicted(cwd: string, commit: string): Promise<boolean> {
  return (await jj(["--ignore-working-copy", "log", "--no-graph", "-r", commit, "-T", 'if(conflict, "c")'], cwd)).trim() === "c";
}
