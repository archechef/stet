/**
 * Projects that use Jujutsu on top of git (colocated: `.jj` next to `.git`). Git's HEAD is
 * detached there, at the parent of jj's working copy, and bookmarks don't move by themselves.
 * Skipped where `jj` isn't installed (the dev container has it).
 */
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { doctor } from "../src/doctor.js";
import { jjFile } from "../src/jj.js";
import { Stet } from "../src/service.js";
import { git, PAPER, read, setup, write } from "./helpers.js";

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

describe("jj filesets", () => {
  it("name exactly one file, whatever its characters", () => {
    expect(jjFile("draft[1].tex")).toBe('root-file:"draft[1].tex"');
    expect(jjFile('a "b"\\c.tex')).toBe('root-file:"a \\"b\\"\\\\c.tex"');
  });
});
