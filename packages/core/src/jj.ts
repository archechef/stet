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
 * Commit `paths` as they are in the working copy, with `message`, as `jj commit` does: those
 * files become a commit on top of the working copy's parent, and the rest of the working copy
 * stays the working copy. Its description, if it had one, stays with it (`jj commit -m` would
 * have given it to Stet's commit).
 */
export async function jjCommit(cwd: string, paths: string[], message: string): Promise<void> {
  const description = await jj(["log", "--no-graph", "-r", "@", "-T", "description"], cwd);
  await jj(["commit", "-m", message, "--", ...paths.map(jjFile)], cwd);
  if (description.trim()) await jj(["describe", "-m", description.replace(/\n+$/, "")], cwd);
}
