/**
 * Projects that use Jujutsu on top of git (colocated: `.jj` next to `.git`). Git's HEAD is
 * detached there, at the parent of jj's working copy, and bookmarks don't move by themselves.
 * Skipped where `jj` isn't installed (the dev container has it).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { doctor } from "../src/doctor.js";
import { jjFile } from "../src/jj.js";
import { Stet } from "../src/service.js";
import { git, outsideDir, PAPER, read, setup, write } from "./helpers.js";

const hasJj = (() => {
  try {
    execFileSync("jj", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const jj = (cwd: string, ...args: string[]) =>
  execFileSync("jj", ["--no-pager", "--color=never", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** One line per commit of `revs`: description's first line, then bookmarks. */
const log = (cwd: string, revs = "all()") =>
  jj(cwd, "log", "--no-graph", "-r", revs, "-T", 'description.first_line() ++ " |" ++ bookmarks ++ "\\n"').trim().split("\n");

beforeAll(() => {
  process.env.JJ_USER ??= "Test User";
  process.env.JJ_EMAIL ??= "test@example.com";
});

/** Run `fn` with a jj that fails when one of its arguments contains `word`, and is jj otherwise. */
async function withJj(word: string, fn: () => Promise<void>) {
  const real = execFileSync("sh", ["-c", "command -v jj"], { encoding: "utf8" }).trim();
  const bin = mkdtempSync(join(tmpdir(), "stet-jj-"));
  writeFileSync(join(bin, "jj"), `#!/bin/sh\nfor a in "$@"; do case "$a" in *${word}*) echo "injected" >&2; exit 1;; esac; done\nexec "${real}" "$@"\n`);
  chmodSync(join(bin, "jj"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    await fn();
  } finally {
    process.env.PATH = path;
  }
}

/** A Stet project made colocated, with the reviewer's own commit on top of `master` (the bookmark left behind). */
async function project() {
  const { repo } = await setup({ "main.tex": PAPER, "notes.tex": "Notes.\n" });
  jj(repo, "git", "init", "--colocate");
  write(repo, "notes.tex", "Notes, more of them.\n");
  jj(repo, "commit", "-m", "my notes");
  return { stet: await Stet.open(repo), repo };
}

async function proposal(stet: Stet, from: string, to: string) {
  const { worktree: wt } = await stet.newAgent("a");
  write(wt, "main.tex", read(wt, "main.tex").replace(from, to));
  return (await stet.submit("a", { title: "t" })).items;
}

// CI sets STET_REQUIRE_JJ: the tests must run there, not skip.
if (process.env.STET_REQUIRE_JJ && !hasJj) throw new Error("STET_REQUIRE_JJ is set, but `jj` isn't on the PATH.");

describe.runIf(hasJj)("Jujutsu on top of git", () => {
  it("accepts with the working copy on top of the main bookmark, and the agent sees the reviewer's commits", async () => {
    const { stet, repo } = await project();
    expect(read(repo, ".git/HEAD")).toMatch(/^[0-9a-f]{40}/); // detached: git's view under jj
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    await stet.accept([item!.id], { commit: false });
    expect(read(repo, "main.tex")).toContain("effective in real use");
    // The review base is on the reviewer's commit, after the bookmark.
    const base = await stet.store.withLock(() => stet.ensureBase());
    expect(git(repo, "show", `${base}:notes.tex`)).toBe("Notes, more of them.");
  });

  it("refuses to accept when the working copy is on another line than the main bookmark", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    // Another line: the bookmark moved to a change that isn't under the working copy.
    jj(repo, "new", "master", "-m", "elsewhere");
    write(repo, "notes.tex", "Other notes.\n");
    jj(repo, "bookmark", "set", "master", "-r", "@");
    jj(repo, "new", "@--");
    await expect(stet.accept([item!.id], { commit: false })).rejects.toThrow(/isn't on top of the bookmark 'master'.*jj new master/s);
    const checks = await doctor(repo);
    expect(checks.find((c) => c.name === "main branch")).toMatchObject({ status: "warn", fix: "jj new master" });
  });

  it("commits accepted files with jj: one line of history, and the working copy keeps its description", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    write(repo, "notes.tex", "Notes, being rewritten.\n");
    jj(repo, "describe", "-m", "rewriting my notes");
    const r = await stet.accept([item!.id], { commit: true });
    expect(r.committed).toBe(git(repo, "rev-parse", "HEAD"));
    // The working copy, then Stet's commit (named after the round, "t"), then the reviewer's: no second head left behind.
    expect(log(repo, "::@ ~ root()")).toEqual(["rewriting my notes |", "t |", "my notes |", "init |master"]);
    expect(jj(repo, "log", "--no-graph", "-r", "heads(all()) ~ bookmarks()", "-T", 'description ++ "\\n"').trim()).toBe("rewriting my notes");
    // Only main.tex is in Stet's commit; the reviewer's notes stay in the working copy.
    expect(git(repo, "show", "--name-only", "--format=", "HEAD")).toBe("main.tex");
    expect(jj(repo, "diff", "--name-only", "-r", "@").trim()).toBe("notes.tex");
  });

  it("finishes a review with jj, and commits nothing when the files are as committed", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    await stet.accept([item!.id], { commit: false });
    const done = await stet.commitAcceptedItems({ subject: "Polish the introduction" });
    expect(done.commit).toBe(git(repo, "rev-parse", "HEAD"));
    expect(log(repo, "@-")[0]).toBe("Polish the introduction |");
    expect((await stet.getItem(item!.id))!.resolution?.committed).toBe(done.commit);
  });

  it("finds the main bookmark when setting up, with git's HEAD detached", async () => {
    const { repo } = await project();
    expect(read(repo, ".git/HEAD")).toMatch(/^[0-9a-f]{40}/);
    const again = await Stet.init(repo);
    expect((await again.config()).mainBranch).toBe("master");
    expect((await doctor(repo)).find((c) => c.name === "jujutsu")).toMatchObject({ status: "info" });
  });
});

describe.runIf(hasJj)("Jujutsu: release readiness follow-up", () => {
  it("leaves a new file jj doesn't track accepted, not committed, and says how to track it", async () => {
    const { stet, repo } = await project();
    jj(repo, "config", "set", "--repo", "snapshot.auto-track", "none()");
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "extra.md", "More.\n");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    const r = await stet.accept([item!.id], { commit: true });
    expect(r.committed).toBeNull();
    expect(r.warnings.join("\n")).toMatch(/jj doesn't track extra\.md.*jj file track extra\.md/s);
    await expect(stet.commitAcceptedItems()).rejects.toThrow(/jj doesn't track extra\.md/);
    expect((await stet.getItem(item!.id))!.resolution!.committed).toBeNull();
    expect(git(repo, "status", "--porcelain", "--", "extra.md")).toBe("?? extra.md");
    // Tracked, it is committed.
    jj(repo, "file", "track", "extra.md");
    const done = await stet.commitAcceptedItems();
    expect(done.commit).toBe(git(repo, "rev-parse", "HEAD"));
    expect(git(repo, "show", "HEAD:extra.md")).toBe("More.");
  });

  it("refuses to accept on a merge working copy, whichever parent is first", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    jj(repo, "new", "master", "-m", "side");
    write(repo, "side.md", "Side.\n");
    jj(repo, "commit", "-m", "side");
    const side = jj(repo, "log", "--no-graph", "-r", "@-", "-T", "commit_id").trim();
    for (const parents of [
      ["master", side],
      [side, "master"],
    ]) {
      jj(repo, "new", ...parents);
      await expect(stet.accept([item!.id], { commit: false })).rejects.toThrow(/jj merge/);
      expect((await doctor(repo)).find((c) => c.name === "main branch")).toMatchObject({ status: "warn" });
    }
  });

  it("keeps a committed change committed while the working copy is on another stack, and after it comes back", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    const r = await stet.accept([item!.id], { commit: true });
    jj(repo, "new", "master");
    await stet.store.withLock(() => stet.ensureBase());
    expect((await stet.getItem(item!.id))!.status).toBe("accepted");
    expect((await stet.getItem(item!.id))!.resolution!.committed).toBe(r.committed);
    jj(repo, "new", r.committed!);
    await stet.store.withLock(() => stet.ensureBase());
    expect((await stet.getItem(item!.id))!.resolution!.committed).toBe(r.committed);
    expect(read(repo, "main.tex")).toContain("effective in real use");
  });

  it("notices Stet's commit abandoned right after the accept (release readiness 0d3e305, P1)", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    expect((await stet.accept([item!.id], { commit: true })).committed).toBeTruthy();
    jj(repo, "abandon", "@-");
    expect(read(repo, "main.tex")).not.toContain("effective in real use");
    await stet.store.withLock(() => stet.ensureBase());
    expect((await stet.getItem(item!.id))!.status).toBe("pending");
  });

  it("records a commit of a file with CRLF line ends that git converts (text eol=lf)", async () => {
    const { repo } = await setup({ ".gitattributes": "*.md text eol=lf\n", "notes.md": "Notes.\n" });
    jj(repo, "git", "init", "--colocate");
    write(repo, "paper.md", "# Paper\r\n\r\nThe method is effective in practice.\r\n");
    jj(repo, "commit", "-m", "paper");
    const stet = await Stet.open(repo);
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "paper.md", read(wt, "paper.md").replace("effective in practice", "effective in real use"));
    const [item] = (await stet.submit("a", { title: "t" })).items;
    await stet.accept([item!.id], { commit: false });
    const r = await stet.commitAcceptedItems();
    expect(r.commit).toBe(git(repo, "rev-parse", "HEAD"));
    expect((await stet.getItem(item!.id))!.resolution!.committed).toBe(r.commit);
    expect(execFileSync("git", ["cat-file", "blob", "HEAD:paper.md"], { cwd: repo, encoding: "utf8" })).toContain("in real use.\r\n");
  });

  it("keeps a committed change committed when jj can't say whether its commit is still there", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    const r = await stet.accept([item!.id], { commit: true });
    jj(repo, "new", "master");
    await withJj("visible_heads", async () => {
      await stet.store.withLock(() => stet.ensureBase());
    });
    expect((await stet.getItem(item!.id))!.resolution!.committed).toBe(r.committed);
    // Answered again, it is still there.
    await stet.store.withLock(() => stet.ensureBase());
    expect((await stet.getItem(item!.id))!.status).toBe("accepted");
  });

  it("puts back an agent's branch that jj deleted with the reviewer's abandoned change", async () => {
    const { stet, repo } = await project();
    const { worktree: wt } = await stet.newAgent("a");
    jj(repo, "abandon", "@-"); // "my notes", which the agent's workspace was made from
    write(wt, "main.tex", read(wt, "main.tex").replace("effective in practice", "effective in real use"));
    const [item] = (await stet.submit("a", { title: "t" })).items;
    expect(item!.newText).toContain("real use");
    expect(git(repo, "rev-parse", "--abbrev-ref", "refs/heads/stet/a")).toBe("stet/a");
    await expect(stet.sync("a")).resolves.toBeDefined();
  });

  it("records the commit when the working copy's description can't be put back", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    jj(repo, "describe", "-m", "my work");
    await withJj("describe", async () => {
      const r = await stet.accept([item!.id], { commit: true });
      expect(r.committed).toBe(git(repo, "rev-parse", "HEAD"));
      expect(r.warnings.join("\n")).toMatch(/description couldn't be put back.*jj describe -m "my work"/s);
      expect((await stet.getItem(item!.id))!.resolution!.committed).toBe(r.committed);
    });
  });

  it("says how to make a bookmark in a new colocated project", async () => {
    const dir = outsideDir();
    jj(dir, "git", "init", "--colocate");
    write(dir, "main.md", "# Paper\n");
    jj(dir, "commit", "-m", "first");
    await expect(Stet.init(dir)).rejects.toThrow(/jj bookmark create main -r @-/);
    jj(dir, "bookmark", "create", "paper", "-r", "@-");
    await expect(Stet.init(dir, { mainBranch: "paper" })).resolves.toBeDefined();
  });
});

/** Whether git's HEAD in `wt` is on a branch (jj detaches an agent workspace when it moves its branch). */
const onBranch = (wt: string) => {
  try {
    return git(wt, "symbolic-ref", "--short", "HEAD");
  } catch {
    return null;
  }
};

describe.runIf(hasJj)("Jujutsu: agent workspaces when jj rewrites their commits", () => {
  it("follows a change below the agent's work that the reviewer rewords: submit, sync and archive work", async () => {
    const { stet, repo } = await project();
    const [first] = await proposal(stet, "effective in practice", "effective in real use");
    const wt = (await stet.store.getAgent("a"))!.worktree;
    jj(repo, "describe", "-r", "@-", "-m", "my notes, reworded");
    // The agent goes on working in its workspace, as jj left it.
    write(wt, "main.tex", read(wt, "main.tex").replace("It scales", "It also scales"));
    expect((await stet.agentForCwd(wt)).id).toBe("a");
    const items = (await stet.submit("a", { title: "two" })).items;
    expect(items.map((i) => i.newText)).toEqual(["also "]);
    expect(onBranch(wt)).toBe("stet/a");
    expect(read(wt, "main.tex")).toContain("It also scales");
    expect(git(wt, "status", "--porcelain", "--untracked-files=no")).toBe("");
    await stet.accept([first!.id], { commit: false });
    await expect(stet.sync("a")).resolves.toBeDefined();
    await expect(stet.unsubmittedWork((await stet.store.getAgent("a"))!)).resolves.toEqual([]);
  });

  it("brings the reviewer's edits squashed below the agent's work into its workspace, not into its proposals", async () => {
    const { stet, repo } = await project();
    await proposal(stet, "effective in practice", "effective in real use");
    const wt = (await stet.store.getAgent("a"))!.worktree;
    write(repo, "notes.tex", "Notes, rewritten by me.\n");
    jj(repo, "squash", "--into", "@-");
    write(wt, "main.tex", read(wt, "main.tex").replace("It scales", "It also scales"));
    const items = (await stet.submit("a", { title: "two" })).items;
    expect(items.map((i) => i.file)).toEqual(["main.tex"]);
    expect(read(wt, "notes.tex")).toBe("Notes, rewritten by me.\n");
    expect(read(wt, "main.tex")).toContain("It also scales");
  });

  it("follows Stet's commit that jj rewrote with a new description: still committed, so Undo refuses (bug hunt v0.22.1)", async () => {
    const { stet, repo } = await project();
    const [item] = await proposal(stet, "effective in practice", "effective in real use");
    expect((await stet.accept([item!.id], { commit: true })).committed).toBeTruthy();
    jj(repo, "describe", "-r", "@-", "-m", "my wording of Stet's commit");
    await stet.store.withLock(() => stet.ensureBase());
    expect((await stet.getItem(item!.id))!.resolution!.committed).toBe(git(repo, "rev-parse", "HEAD"));
    await expect(stet.undo(item!.id)).rejects.toThrow(/committed already/);
    expect(read(repo, "main.tex")).toContain("effective in real use");
  });

  it("keeps an existing proposal, not proposed again, after the reviewer squashes an edit of the same file below it", async () => {
    const { stet, repo } = await project();
    const [first] = await proposal(stet, "effective in practice", "effective in real use");
    const wt = (await stet.store.getAgent("a"))!.worktree;
    write(repo, "main.tex", read(repo, "main.tex").replace("The formula", "The equation"));
    jj(repo, "squash", "--into", "@-");
    write(wt, "main.tex", read(wt, "main.tex").replace("It scales", "It also scales"));
    const items = (await stet.submit("a", { title: "two" })).items;
    expect(items.map((i) => i.newText)).toEqual(["also "]);
    const kept = (await stet.getItem(first!.id))!;
    expect(kept.status).toBe("pending");
    expect(read(wt, "main.tex")).toContain("The equation");
  });

  it("leaves the workspace detached, the agent's edit kept, when the rewrite changes a file the agent edited", async () => {
    const { stet, repo } = await project();
    await proposal(stet, "effective in practice", "effective in real use");
    const before = structuredClone(await stet.store.getAgent("a"));
    const wt = (await stet.store.getAgent("a"))!.worktree;
    write(wt, "notes.tex", "The agent's notes.\n");
    write(repo, "notes.tex", "Notes, rewritten by me.\n");
    jj(repo, "squash", "--into", "@-");
    if (onBranch(wt)) return; // a jj that leaves the workspace on its branch: nothing for Stet to follow
    await expect(stet.submit("a", { title: "two" })).rejects.toThrow(/Jujutsu rewrote its commits.*couldn't move/s);
    expect(read(wt, "notes.tex")).toBe("The agent's notes.\n");
    expect(onBranch(wt)).toBeNull();
    // Nothing recorded for a move that didn't happen (bug hunt v0.22.1).
    const after = await stet.store.getAgent("a");
    expect([after!.baseCommit, after!.lastTip]).toEqual([before!.baseCommit, before!.lastTip]);
    // Following the advice: the files put back as committed, then the move is made.
    git(wt, "restore", "--staged", "--worktree", ".");
    await expect(stet.submit("a", { title: "again" })).resolves.toBeDefined();
    expect(onBranch(wt)).toBe("stet/a");
  });
});

describe.runIf(hasJj)("Jujutsu: a rewrite where the agent has an untracked file or folder (bug hunt v0.22.2, P1)", () => {
  it("leaves the agent's untracked file where the rewrite adds a folder", async () => {
    const { stet, repo } = await project();
    await proposal(stet, "effective in practice", "effective in real use");
    const wt = (await stet.store.getAgent("a"))!.worktree;
    write(wt, "work", "The agent's file.\n");
    write(repo, "work/new.md", "The reviewer's new file.\n");
    jj(repo, "squash", "--into", "@-");
    if (onBranch(wt)) return; // a jj that leaves the workspace on its branch: nothing for Stet to follow
    await expect(stet.submit("a", { title: "two" })).rejects.toThrow(/Jujutsu rewrote its commits.*couldn't move/s);
    expect(read(wt, "work")).toBe("The agent's file.\n");
    expect(onBranch(wt)).toBeNull();
  });

  it("leaves the agent's untracked folder where the rewrite adds a file", async () => {
    const { stet, repo } = await project();
    await proposal(stet, "effective in practice", "effective in real use");
    const wt = (await stet.store.getAgent("a"))!.worktree;
    write(wt, "work/mine.md", "The agent's file.\n");
    write(repo, "work", "The reviewer's new file.\n");
    jj(repo, "squash", "--into", "@-");
    if (onBranch(wt)) return;
    await expect(stet.submit("a", { title: "two" })).rejects.toThrow(/Jujutsu rewrote its commits.*couldn't move/s);
    expect(read(wt, "work/mine.md")).toBe("The agent's file.\n");
  });
});

describe("setting up with git's HEAD detached", () => {
  it("says a commit is checked out, and how to go on", async () => {
    const dir = outsideDir();
    git(dir, "init", "-q", "-b", "main");
    write(dir, "main.md", "# Paper\n");
    git(dir, "add", ".");
    git(dir, "-c", "user.name=T", "-c", "user.email=t@e.x", "commit", "-qm", "first");
    git(dir, "checkout", "-q", "--detach");
    await expect(Stet.init(dir)).rejects.toThrow(/HEAD is detached \(at [0-9a-f]+\).*git switch main.*--main/s);
  });
});

describe("jj filesets", () => {
  it("name exactly one file, whatever its characters", () => {
    expect(jjFile("draft[1].tex")).toBe('root-file:"draft[1].tex"');
    expect(jjFile('a "b"\\c.tex')).toBe('root-file:"a \\"b\\"\\\\c.tex"');
  });
});
