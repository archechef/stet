/**
 * Git operations on an agent's files that never use the agent worktree's own git metadata.
 *
 * An agent can change its worktree's `.git` link, private git dir (`commondir`, `HEAD`, index…)
 * at any moment, including between a check and the git call that follows it. So Stet runs git
 * against the project's repository (`GIT_DIR` = the shared git dir, whose config the agent cannot
 * write), treats the agent folder only as a work tree of files, and uses an index file of its own.
 * Filters, hooks, submodules and signing are switched off, since the agent chooses the files and
 * `.gitattributes` that git reads.
 */
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StetError } from "./errors.js";
import { filterOverrides, gitRaw, Repo, STET_IDENTITY, untrustedWorktreeConfig } from "./git.js";
import { usesJj } from "./jj.js";
import type { Agent } from "./model.js";
import { pathExists } from "./paths.js";
import { inspect, readInside, replaceFile, writeInside } from "./safefs.js";
import { isBinary, isSafeRepoPath } from "./text.js";
import { isWorkspaceFile, WORKSPACE_EXCLUDES } from "./workspace.js";
import { verifyAgentWorktree, worktreeHead, worktreeIndex } from "./worktree.js";

export class AgentFiles {
  private constructor(
    private readonly main: Repo,
    private readonly commonDir: string,
    readonly agent: Agent,
    /** The worktree's private git dir (only its index is written, to keep `git status` there tidy). */
    private readonly gitDir: string,
    private readonly config: string[],
  ) {}

  static async open(main: Repo, commonDir: string, agent: Agent): Promise<AgentFiles> {
    // Still verified, so a tampered workspace is reported clearly (not for the git calls below).
    const gitDir = await verifyAgentWorktree(agent.worktree, commonDir);
    await AgentFiles.restoreBranch(main, gitDir, agent);
    const head = await worktreeHead(agent.worktree, gitDir);
    if (head !== `ref: refs/heads/${agent.branch}`) {
      if (!head.startsWith("ref:") && (await usesJj(main.cwd)))
        throw new StetError(
          `The agent workspace is detached from its branch '${agent.branch}': Jujutsu rewrote its commits, and Stet couldn't move ` +
            `the workspace onto the rewritten ones without losing work (an edit or a staged version in a file they change, an untracked file ` +
            `in their way, or a jj conflict in them). Keep a copy of that work outside the workspace, put the files back as they are ` +
            `committed (git -C "${agent.worktree}" restore --staged --worktree .), and try again: Stet then moves the workspace, ` +
            `and the agent makes its edit again from the copy. Or resolve the jj conflict first.`,
        );
      throw new StetError(
        `The agent workspace is not on its branch '${agent.branch}' (${head.replace(/^ref: refs\/heads\//, "") || "detached"}). Switch it back first.`,
      );
    }
    const config = [...untrustedWorktreeConfig(join(commonDir, "stet", "config.json")), ...(await filterOverrides(main))];
    const files = new AgentFiles(main, commonDir, agent, gitDir, config);
    // A submit stopped between moving the branch and giving the workspace its index: what it had
    // submitted read as staged versions of the agent's, and every submit and sync was refused
    // (testing audit cdb7007).
    const tip = await main.revParse(files.branchRef);
    if (tip && agent.lastTip && tip !== agent.lastTip) await files.republishStaleIndex(agent.lastTip, tip);
    return files;
  }

  /**
   * The agent's branch, put back where Stet last left it when something else deleted it: Jujutsu
   * deletes the bookmarks of a change the reviewer abandons, the agent's among them when it was
   * created from that change, and leaves its workspace detached there (release readiness 0d3e305).
   * Only to the commit Stet recorded, and only while the workspace is on it: nothing of the
   * agent's is moved or lost.
   */
  private static async restoreBranch(main: Repo, gitDir: string, agent: Agent): Promise<void> {
    const ref = `refs/heads/${agent.branch}`;
    if (await main.revParse(ref)) return;
    const recorded = [agent.syncing?.tip, agent.lastTip].filter((t): t is string => !!t);
    const head = await worktreeHead(agent.worktree, gitDir);
    const at = head === `ref: ${ref}` ? recorded.find(Boolean) : recorded.find((t) => t === head);
    if (!at || !(await main.revParse(`${at}^{commit}`))) return;
    await main.run(["update-ref", "-m", "stet: restore the agent branch", ref, at, ""]);
    if (head !== `ref: ${ref}`) await replaceFile(join(gitDir, "HEAD"), `ref: ${ref}\n`);
  }

  /**
   * A workspace left detached at `from` moved to its branch at `to` and put back on it, its
   * uncommitted edits kept: after Jujutsu rewrote the agent's commits (see
   * `Agents.followJjRewrite`). A file both the agent and the rewrite changed is merged, as
   * `git merge-file` does. Refused, with nothing changed, where that merge conflicts, a file the
   * agent edited is added or deleted by the rewrite, an untracked file is in the way, or a
   * version is only staged (see `movePlan`).
   */
  static async moveDetached(main: Repo, commonDir: string, agent: Agent, from: string, to: string): Promise<boolean> {
    const files = await AgentFiles.detachedAt(main, commonDir, agent, from, to);
    const plan = files && (await files.movePlan(from, to));
    if (!files || !plan) return false;
    await files.withIndex(async (git, env, index) => {
      await git.run(["read-tree", to], { env });
      if (plan.write.length) await git.run(["checkout-index", "-f", "--", ...plan.write], { env });
      for (const f of plan.remove) {
        const t = await inspect(agent.worktree, f);
        if (t.exists) await rm(t.path, { force: true });
      }
      for (const [f, text] of plan.merged) await writeInside(agent.worktree, f, text);
      await git.tryRun(["update-index", "-q", "--refresh"], { env });
      await files.publishIndex(index);
    });
    await replaceFile(join(files.gitDir, "HEAD"), `ref: refs/heads/${agent.branch}\n`);
    return true;
  }

  /** Whether `moveDetached` would move the workspace (without moving it). For a migration to check before it records anything. */
  static async canMoveDetached(main: Repo, commonDir: string, agent: Agent, from: string, to: string): Promise<boolean> {
    const files = await AgentFiles.detachedAt(main, commonDir, agent, from, to);
    return !!files && !!(await files.movePlan(from, to));
  }

  /**
   * How the workspace's files go from `from` to `to`: the files to write as `to` has them, to
   * remove, and the merged text of those the agent edited too; null when that can't be done
   * without losing something.
   */
  private async movePlan(from: string, to: string): Promise<{ write: string[]; remove: string[]; merged: Map<string, Buffer> } | null> {
    return this.withIndex(async (git, env) => {
      await git.run(["read-tree", from], { env });
      await git.tryRun(["update-index", "-q", "--refresh"], { env });
      const edited = new Set((await git.run(["diff-files", "--name-only", "-z"], { env })).split("\0").filter(Boolean));
      const raw = (await git.run(["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to], { env })).split("\0");
      const plan = { write: [] as string[], remove: [] as string[], merged: new Map<string, Buffer>() };
      for (let k = 0; k + 1 < raw.length; k += 2) {
        const [status, f] = [raw[k]!, raw[k + 1]!];
        if (!isSafeRepoPath(f)) return null;
        if (edited.has(f)) {
          if (status !== "M") return null;
          const merged = await this.mergeFile(f, from, to);
          if (merged === null) return null;
          plan.merged.set(f, merged);
        } else if (status === "D") plan.remove.push(f);
        else {
          // An untracked file where `to` adds one: git would overwrite it.
          if (status === "A" && (await pathExists(join(this.agent.worktree, f)))) return null;
          // A file (or link) where `to` needs a folder: git would replace it, an untracked file of
          // the agent's with it (bug hunt v0.22.2, P1).
          if ((await this.fileOnTheWay(f)) !== null) return null;
          plan.write.push(f);
        }
      }
      return plan;
    });
  }

  /** A folder on the way to `f` that is something else in the workspace (a file, a link), if any. */
  private async fileOnTheWay(f: string): Promise<string | null> {
    const parts = f.split("/");
    for (let k = 1; k < parts.length; k++) {
      const q = parts.slice(0, k).join("/");
      const st = await lstat(join(this.agent.worktree, q)).catch(() => null);
      if (!st) return null;
      if (!st.isDirectory()) return q;
    }
    return null;
  }

  /** The agent's version of `f` with the change from `from` to `to` merged in; null on a conflict or a file that isn't text. */
  private async mergeFile(f: string, from: string, to: string): Promise<Buffer | null> {
    const [base, theirs] = [await this.main.readBlob(from, f), await this.main.readBlob(to, f)];
    // Never through a link, nor from a named pipe: the merge would have put what it leads to in the
    // workspace (security audit 0d80bf7). Null: the move is declined.
    const ours = await readInside(this.agent.worktree, f);
    if (!base || !theirs || !ours || [base, theirs, ours].some((b) => isBinary(b))) return null;
    const dir = await mkdtemp(join(tmpdir(), "stet-merge-"));
    try {
      const [o, b, t] = [join(dir, "ours"), join(dir, "base"), join(dir, "theirs")];
      await Promise.all([writeFile(o, ours), writeFile(b, base), writeFile(t, theirs)]);
      const r = await gitRaw(["merge-file", "-p", "-q", o, b, t], { cwd: dir, allowFail: true });
      return r.code === 0 ? r.stdout : null;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** The workspace's files, when it is detached at `from` with its branch at `to` and nothing only staged there; else null. */
  private static async detachedAt(main: Repo, commonDir: string, agent: Agent, from: string, to: string): Promise<AgentFiles | null> {
    const gitDir = await verifyAgentWorktree(agent.worktree, commonDir);
    const head = await worktreeHead(agent.worktree, gitDir);
    if (head !== from || (await main.revParse(`refs/heads/${agent.branch}`)) !== to) return null;
    const config = [...untrustedWorktreeConfig(join(commonDir, "stet", "config.json")), ...(await filterOverrides(main))];
    const files = new AgentFiles(main, commonDir, agent, gitDir, config);
    return (await files.stagedOnly(from)).length ? null : files;
  }

  get branchRef(): string {
    return `refs/heads/${this.agent.branch}`;
  }

  /** The agent branch's tip, read from the project's repository. */
  async tip(): Promise<string> {
    const t = await this.main.revParse(this.branchRef);
    if (!t) throw new StetError(`The agent branch '${this.agent.branch}' is missing.`);
    return t;
  }

  /** Run `fn` with git bound to the agent's files and a fresh index of Stet's own. */
  private async withIndex<T>(fn: (git: Repo, env: Record<string, string>, index: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "stet-agent-"));
    const index = join(dir, "index");
    const env = { GIT_DIR: this.commonDir, GIT_WORK_TREE: this.agent.worktree, GIT_INDEX_FILE: index };
    try {
      return await fn(new Repo(this.agent.worktree, this.config), env, index);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Stage the whole workspace (Stet's own files excluded) on top of `tip`; returns the tree and changed paths. */
  private async stage(git: Repo, env: Record<string, string>, tip: string): Promise<{ tree: string; changed: string[] }> {
    await git.run(["read-tree", tip], { env });
    // git refuses some paths outright (a folder named .GIT, say): say which, not git's error.
    const added = await gitRaw(["add", "-A", "--", ".", ...WORKSPACE_EXCLUDES], { cwd: git.cwd, config: git.config, env, allowFail: true });
    if (added.code !== 0) {
      const bad = [...added.stderr.matchAll(/invalid path '([^']+)'/g)].map((m) => m[1]!);
      if (bad.length)
        throw new StetError(
          `The path${bad.length > 1 ? "s" : ""} ${bad.map((b) => `'${b}'`).join(", ")} ${bad.length > 1 ? "are" : "is"} not allowed in a workspace (git refuses ${bad.length > 1 ? "them" : "it"}; a folder named .git in any spelling). Remove or rename ${bad.length > 1 ? "them" : "it"}, then try again.`,
        );
      throw new StetError(`Stet could not read the workspace's files: ${added.stderr.trim().split("\n").pop()}`);
    }
    const tree = await git.run(["write-tree"], { env });
    const changed = (await git.run(["diff-index", "--cached", "--name-only", "-z", tip], { env })).split("\0").filter(Boolean);
    return { tree, changed };
  }

  /** Paths the agent changed but did not submit yet. */
  async uncommitted(): Promise<string[]> {
    const tip = await this.tip();
    const changed = await this.withIndex(async (git, env) => (await this.stage(git, env, tip)).changed);
    const staged = (await this.stagedOnly(tip)).filter((f) => !changed.includes(f));
    return [...changed, ...staged.map((f) => `${f} (staged version)`)];
  }

  /**
   * Files the agent staged (`git add`) in a version that is neither its branch's nor the file's:
   * Stet works from the files and gives the workspace a new index, which lost that version, and
   * archiving deleted it (bug hunt v0.22.1, P1). Read from a copy of the workspace's own index.
   */
  async stagedOnly(rev?: string): Promise<string[]> {
    const own = await worktreeIndex(this.agent.worktree, this.gitDir);
    if (!own) return [];
    const base = rev ?? (await this.tip());
    return this.withIndex(async (git, env, index) => {
      await writeFile(index, own);
      const cached = await git.tryRun(["diff-index", "--cached", "--no-renames", "--name-status", "-z", base], { env });
      if (cached === null)
        throw new StetError(`Stet can't read the git index of the agent workspace ${this.agent.worktree}, so it can't tell what is staged there.`);
      const raw = cached.split("\0");
      const staged = new Map<string, string>();
      for (let k = 0; k + 1 < raw.length; k += 2) staged.set(raw[k + 1]!, raw[k]!);
      if (!staged.size) return [];
      await git.tryRun(["update-index", "-q", "--refresh"], { env });
      const differ = new Set((await git.run(["diff-files", "--name-only", "-z"], { env })).split("\0").filter(Boolean));
      const out: string[] = [];
      // A removal staged with the file kept (git rm --cached): diff-files can't see a path the
      // index no longer has, and a new index put the file back (bug hunt v0.22.2).
      for (const [f, status] of staged) if (status === "D" ? await pathExists(join(this.agent.worktree, f)) : differ.has(f)) out.push(f);
      return out;
    });
  }

  /**
   * A token of everything `uncommitted` reports: the branch's tip, the workspace's files and their
   * staged versions. It changes when any of them does, an edit to a file already reported
   * included, so a confirmation can tell it was given for what is there now (bug hunt v0.22.2).
   */
  async fingerprint(): Promise<string> {
    const tip = await this.tip();
    const tree = await this.withIndex(async (git, env) => (await this.stage(git, env, tip)).tree);
    const staged = await this.stagedOnly(tip);
    const own = await worktreeIndex(this.agent.worktree, this.gitDir);
    const entries =
      staged.length && own
        ? await this.withIndex(async (git, env, index) => {
            await writeFile(index, own);
            return git.run(["ls-files", "-s", "-z", "--", ...staged], { env });
          })
        : "";
    return createHash("sha256")
      .update(`${tip}\n${tree}\n${staged.join("\0")}\n${entries}`)
      .digest("hex");
  }

  /** Commit everything the agent changed onto its branch; returns the new tip (or the old one if nothing changed). */
  async commitAll(message: string): Promise<string> {
    const tip = await this.tip();
    const staged = await this.stagedOnly(tip);
    if (staged.length)
      throw new StetError(
        `${staged.join(", ")} ${staged.length > 1 ? "have" : "has"} a staged version (git add) or removal (git rm --cached) that differs from the file, and Stet submits files as they are: ` +
          `submitting would lose that version. Keep the one you want: stage the file as it is (git add), or unstage it (git restore --staged); ` +
          `to keep both versions, save the staged one first (git show :${staged[0]} > ${staged[0]}.staged).`,
      );
    return this.withIndex(async (git, env, index) => {
      const { tree, changed } = await this.stage(git, env, tip);
      if (!changed.length) return tip;
      const commit = await git.run([...STET_IDENTITY, "commit-tree", tree, "-p", tip, "-m", message], { env });
      await git.run(["update-ref", this.branchRef, commit, tip], { env });
      await this.publishIndex(index);
      return commit;
    });
  }

  /**
   * Files of the workspace that `checkout(to)` would replace though git doesn't track them (ignored
   * ones: `uncommitted` counts the others): where `to` adds a file, or needs a folder (bug hunt v0.22.2).
   */
  async checkoutBlockers(to: string): Promise<string[]> {
    const from = await this.tip();
    const raw = (await this.main.run(["diff-tree", "-r", "-z", "--no-renames", "--name-status", "--diff-filter=A", from, to])).split("\0");
    const out: string[] = [];
    for (let k = 0; k + 1 < raw.length; k += 2) {
      const f = raw[k + 1]!;
      // Stet's own files there (its settings, the inbox) are written again after a sync.
      if (isWorkspaceFile(f)) continue;
      if (await lstat(join(this.agent.worktree, f)).catch(() => null)) {
        out.push(f);
        continue;
      }
      // A tracked file that `to` makes a folder is git's to replace.
      const q = await this.fileOnTheWay(f);
      if (q && !(await this.main.blobId(from, q))) out.push(q);
    }
    return out;
  }

  /** Replace the workspace's files with `to` (the agent branch moves there). Local changes must be committed first. */
  async checkout(to: string): Promise<void> {
    const from = await this.tip();
    await this.withIndex(async (git, env, index) => {
      await git.run(["read-tree", from], { env });
      // Record which files still match `from`, so only files that differ are rewritten.
      await git.tryRun(["update-index", "-q", "--refresh"], { env });
      await git.run(["read-tree", "-u", "--reset", to], { env });
      await git.run(["update-ref", this.branchRef, to, from], { env });
      await this.publishIndex(index);
    });
  }

  /**
   * Finish a checkout to `to` that stopped after writing some or all of the files and before
   * moving the branch (a sync killed there; 1.0 crash drills). Where every file that differs from
   * the branch's tip is as `to` has it, or untouched by the checkout, the rest is done and the
   * branch moved: "done". Nothing written: "untouched". A file the checkout changes that is as
   * neither commit has it (the agent edited it since), or a staged version of the agent's:
   * "mixed", with those files, and nothing is done.
   */
  async finishCheckout(to: string, before?: string): Promise<{ state: "done" | "untouched" } | { state: "mixed"; files: string[] }> {
    const from = await this.tip();
    if (from === to) {
      if (before && before !== to) await this.republishStaleIndex(before, to);
      return { state: "done" };
    }
    const staged = await this.stagedOnly(from);
    if (staged.length) return { state: "mixed", files: staged };
    const { sinceFrom, sinceTo, between } = await this.withIndex(async (git, env) => ({
      sinceFrom: (await this.stage(git, env, from)).changed,
      sinceTo: (await this.stage(git, env, to)).changed,
      between: (await git.run(["diff-tree", "-r", "-z", "--name-only", "--no-renames", from, to], { env })).split("\0").filter(Boolean),
    }));
    const written = sinceFrom.filter((f) => between.includes(f) && !sinceTo.includes(f));
    if (!written.length) return { state: "untouched" };
    const mixed = sinceFrom.filter((f) => sinceTo.includes(f) && between.includes(f));
    if (mixed.length) return { state: "mixed", files: mixed };
    await this.checkout(to);
    return { state: "done" };
  }

  /** Give the worktree an index matching its branch, so `git status` there shows no false changes. */
  /**
   * The branch moved to `to` but the workspace's index wasn't replaced yet (a checkout killed between
   * the two): where the index still holds exactly `before`'s tree, it is that stale index, not
   * anything the agent staged, and becomes `to`'s.
   */
  private async republishStaleIndex(before: string, to: string): Promise<void> {
    const own = await worktreeIndex(this.agent.worktree, this.gitDir);
    if (!own) return;
    await this.withIndex(async (git, env, index) => {
      await writeFile(index, own);
      const tree = await git.tryRun(["write-tree"], { env });
      const was = await git.tryRun(["rev-parse", `${before}^{tree}`], { env });
      if (!tree || tree.trim() !== was?.trim()) return;
      await git.run(["read-tree", to], { env });
      await git.tryRun(["update-index", "-q", "--refresh"], { env });
      await this.publishIndex(index);
    });
  }

  private async publishIndex(index: string): Promise<void> {
    await replaceFile(join(this.gitDir, "index"), await readFile(index)).catch(() => undefined);
  }
}
