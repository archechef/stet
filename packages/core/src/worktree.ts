/**
 * Integrity check for agent workspaces (spec §9). Stet runs git inside agent worktrees from
 * processes the agent's sandbox does not cover (MCP server, CLI, VS Code). An agent could point
 * its worktree at a git directory of its own (by rewriting the `.git` file or `commondir`) whose
 * config runs commands (filters, hooks). So before running git there, Stet checks that the
 * worktree still belongs to the project's repository.
 */
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { StetError } from "./errors.js";
import { foldPath } from "./paths.js";
import { readPlainFile } from "./safefs.js";

export class WorktreeIntegrityError extends StetError {}

async function real(p: string): Promise<string> {
  try {
    return foldPath(await realpath(p));
  } catch {
    return foldPath(resolve(p));
  }
}

/** The most Stet reads of a worktree's metadata: a path or a ref name; an index (about 100 bytes a file). */
const MAX_LINK = 64 * 1024;
const MAX_INDEX = 1024 * 1024 * 1024;

/**
 * The agent may write its worktree's private git dir, so what Stet reads there is opened only as a
 * plain file, without blocking, and up to a size (security audit 0d80bf7): a named pipe in place
 * of `HEAD` made Stet wait forever, and an index that couldn't be read passed for none.
 */
async function readMeta(worktree: string, dir: string, name: string, max: number): Promise<Buffer | null> {
  try {
    return await readPlainFile(dir, name, max);
  } catch (e: any) {
    throw new WorktreeIntegrityError(
      `Stet can't use the git metadata of the workspace ${worktree}: ${e?.message ?? e}. Nothing was changed. ` +
        `Remove ${join(dir, name)} if you don't know where it comes from${name === "index" ? " (git then sees nothing as staged)" : ""}, or recreate the workspace.`,
    );
  }
}

/** The worktree's `HEAD`, trimmed ("" when there is none). `gitDir`: from `verifyAgentWorktree`. */
export async function worktreeHead(worktree: string, gitDir: string): Promise<string> {
  return ((await readMeta(worktree, gitDir, "HEAD", MAX_LINK))?.toString("utf8") ?? "").trim();
}

/** The worktree's own index, or null when it has none; throws when there is one Stet can't read. */
export function worktreeIndex(worktree: string, gitDir: string): Promise<Buffer | null> {
  return readMeta(worktree, gitDir, "index", MAX_INDEX);
}

/**
 * Verify that `worktree` is a linked worktree of the repository whose shared git dir is `commonDir`.
 * Returns the worktree's private git dir (`<commonDir>/worktrees/<name>`).
 */
export async function verifyAgentWorktree(worktree: string, commonDir: string): Promise<string> {
  const fail = (why: string): never => {
    throw new WorktreeIntegrityError(
      `Stet refuses to run git in ${worktree}: ${why}. The workspace's git link was changed; ` +
        `recreate the workspace (stet agent archive <name> --remove, then stet agent new <name>).`,
    );
  };
  const plain = async (dir: string, name: string): Promise<string | null> => {
    try {
      return (await readPlainFile(dir, name, MAX_LINK))?.toString("utf8") ?? null;
    } catch (e: any) {
      return fail(e?.message ?? String(e));
    }
  };
  const dotGit = await plain(worktree, ".git");
  if (dotGit === null) fail("it has no .git file");
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(dotGit!);
  if (!m) fail(".git does not name a git directory");
  const named = resolve(worktree, m![1]!);
  const common = await real(commonDir);
  const gd = await real(named);
  if (foldPath(dirname(gd)) !== `${common}/worktrees`) fail(".git points outside the project's repository");
  // From here on by the repository's own path, not the one the agent's file gives: that one may
  // lead there through a link the agent can turn elsewhere later.
  const gitDir = join(commonDir, "worktrees", basename(await realpath(named).catch(() => named)));
  const gst = await lstat(gitDir).catch(() => null);
  if (!gst?.isDirectory()) fail("its git directory is missing");
  const cd = ((await plain(gitDir, "commondir")) ?? "").trim();
  if (!cd || (await real(resolve(gitDir, cd))) !== common) fail("its git directory points to another repository");
  // An empty regular file sets nothing: Claude Code's sandbox leaves one behind as the mount point
  // that protects it (with `.claude-sandbox-noreplace` folders), which refused every command there.
  const wc = await lstat(join(gitDir, "config.worktree")).catch(() => null);
  if (wc && !(wc.isFile() && wc.size === 0)) fail("it has its own git config (config.worktree)");
  return gitDir;
}
