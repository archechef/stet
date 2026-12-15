/**
 * The findings of the maintainer reviews of b5c54ee (two rounds): what is committed, written and
 * decided is exactly what the reviewer chose, and the command line says what happened.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { replaceFile } from "../src/safefs.js";
import { CLI_DIST, edit, git, LABELLED, outsideDir, PAPER, read, setup, write } from "./helpers.js";

const posix = process.platform !== "win32";
const mode = (path: string) => statSync(path).mode & 0o777;

/** Run `stet` in `cwd` (the built CLI, no colours). */
function stet(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("committing exactly the accepted files", () => {
  it("reads file names literally: committing draft[1].tex leaves draft1.tex alone (1)", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER, "draft[1].tex": "One draft.\n", "draft1.tex": "Another draft.\n" });
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "draft[1].tex", "One draft.", "One revised draft.");
    const [item] = (await s.submit("a", { title: "t" })).items;
    edit(repo, "draft1.tex", "Another draft.", "Another draft, mine.");
    git(repo, "add", "draft1.tex");
    const r = await s.accept([item!.id], { commit: true });
    expect(r.committed).not.toBeNull();
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").trim()).toBe("draft[1].tex");
    // draft1.tex is still staged, as it was.
    expect(git(repo, "diff", "--cached", "--name-only").trim()).toBe("draft1.tex");
  });

  it.skipIf(!posix)("says when git refuses the commit, keeps the index as it was, and can try again (6)", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER, "notes.tex": "Notes.\n", "more.tex": "More text.\n" });
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "main.tex", "the problem of reviewing", "the task of reviewing");
    const [item] = (await s.submit("a", { title: "t" })).items;
    await s.accept([item!.id], { commit: false });
    edit(repo, "notes.tex", "Notes.", "My notes.");
    git(repo, "add", "notes.tex");
    const head = git(repo, "rev-parse", "HEAD").trim();
    const hook = join(repo, ".git", "hooks", "commit-msg");
    writeFileSync(hook, "#!/bin/sh\necho 'commit-msg: no thanks' >&2\nexit 1\n");
    chmodSync(hook, 0o755);

    await expect(s.commitAcceptedItems()).rejects.toThrow(/Git refused the commit, so nothing was committed:\n.*no thanks/s);
    expect(git(repo, "rev-parse", "HEAD").trim()).toBe(head);
    expect(git(repo, "diff", "--cached", "--name-only").trim()).toBe("notes.tex"); // main.tex not left staged
    expect((await s.uncommittedAccepted()).map((i) => i.id)).toEqual([item!.id]);
    const cli = stet(repo, "commit");
    expect(cli.code).not.toBe(0);
    expect(cli.err).toMatch(/Git refused the commit/);
    expect(cli.out).not.toMatch(/Nothing to commit/);

    // An accept with --commit keeps the accept and says why it isn't committed.
    edit(wt, "more.tex", "More text.", "More words.");
    const [next] = (await s.submit("a", { title: "t2" })).items.filter((i) => i.file === "more.tex");
    const r = await s.accept([next!.id], { commit: true });
    expect(r.committed).toBeNull();
    expect(r.warnings.join(" ")).toMatch(/Git refused the commit/);

    writeFileSync(hook, "#!/bin/sh\nexit 0\n");
    expect((await s.commitAcceptedItems()).commit).not.toBeNull();
    expect(git(repo, "rev-parse", "HEAD").trim()).not.toBe(head);
  });
});

describe.skipIf(!posix)("file permissions (2)", () => {
  it("keeps an executable executable and a private file private, through accept and undo", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER, "build.sh": "#!/bin/sh\necho build\n", "secret.tex": "Private.\n" });
    chmodSync(join(repo, "build.sh"), 0o755);
    chmodSync(join(repo, "secret.tex"), 0o600);
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "build.sh", "echo build", "echo building");
    edit(wt, "secret.tex", "Private.", "Very private.");
    const { items } = await s.submit("a", { title: "t" });
    await s.accept(
      items.map((i) => i.id),
      { commit: false, confirmEffects: true },
    );
    expect(read(repo, "build.sh")).toContain("echo building");
    expect(mode(join(repo, "build.sh"))).toBe(0o755);
    expect(mode(join(repo, "secret.tex"))).toBe(0o600);
    await s.undoMany(items.map((i) => i.id));
    expect(read(repo, "secret.tex")).toBe("Private.\n");
    expect(mode(join(repo, "build.sh"))).toBe(0o755);
    expect(mode(join(repo, "secret.tex"))).toBe(0o600);
  });

  it("puts a file back with the permissions it had (journal recovery)", async () => {
    const dir = outsideDir();
    const f = join(dir, "x.tex");
    await replaceFile(f, "back\n", 0o600);
    expect(mode(f)).toBe(0o600);
    await replaceFile(f, "again\n");
    expect(mode(f)).toBe(0o600);
  });
});

describe("the reviewer's selection, applied once and as a whole", () => {
  it("applies an insertion once when its id is given twice (3)", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "main.tex", "It scales to large documents.\n", "It scales to large documents.\n\nA new paragraph.\n");
    const [item] = (await s.submit("a", { title: "t" })).items;
    const r = await s.accept([item!.id, item!.id, item!.id.toLowerCase()], { commit: false });
    expect(r.accepted.map((i) => i.id)).toEqual([item!.id]);
    expect(read(repo, "main.tex").split("A new paragraph.").length).toBe(2);
    const cli = await setup({ "main.tex": PAPER });
    const { worktree: wt2 } = await cli.stet.newAgent("a");
    edit(wt2, "main.tex", "It scales to large documents.\n", "It scales to large documents.\n\nA new paragraph.\n");
    const [it2] = (await cli.stet.submit("a", { title: "t" })).items;
    expect(stet(cli.repo, "accept", it2!.id, "C1", it2!.id, "--no-commit").code).toBe(0);
    expect(read(cli.repo, "main.tex").split("A new paragraph.").length).toBe(2);
  });

  it("checks every id before applying anything: a bad one after a group leaves the group pending (4)", async () => {
    const { stet: s, repo } = await setup({ "main.tex": LABELLED });
    const { worktree: wt } = await s.newAgent("a");
    write(wt, "main.tex", read(wt, "main.tex").replaceAll("sec:intro", "sec:introduction"));
    const { groups } = await s.submit("a", { title: "rename" });
    const g = groups.find((x) => x.kind === "linked")!;
    const before = read(repo, "main.tex");
    const head = git(repo, "rev-parse", "HEAD").trim();
    const r = stet(repo, "accept", g.id, "99.99", "--commit");
    expect(r.code).toBe(3);
    expect(read(repo, "main.tex")).toBe(before);
    expect(git(repo, "rev-parse", "HEAD").trim()).toBe(head);
    for (const id of g.items) expect((await s.getItem(id))!.status).toBe("pending");
    // Valid, the group and the ids around it are one accept.
    expect(stet(repo, "accept", g.id, "--no-commit").code).toBe(0);
    for (const id of g.items) expect((await s.getItem(id))!.status).toBe("accepted");
  });

  it("refuses your own wording for a round, and leaves its change pending (5)", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "main.tex", "the problem of reviewing", "the task of reviewing");
    const [item] = (await s.submit("a", { title: "t" })).items;
    const file = join(outsideDir(), "text.txt");
    writeFileSync(file, "the job of reviewing");
    for (const args of [
      ["--text", "the job of reviewing"],
      ["--text-file", file],
    ]) {
      const r = stet(repo, "accept", "C1", ...args, "--no-commit");
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/exactly one change id/);
    }
    await expect(s.accept([item!.id], { edited: { C1: "x" } })).rejects.toThrow(/'C1' is not one of the changes accepted/);
    expect((await s.getItem(item!.id))!.status).toBe("pending");
    expect(read(repo, "main.tex")).toBe(PAPER);
  });
});

describe("an accept you committed only part of (round 2, 1)", () => {
  it("stays not committed while HEAD lacks the passage, and counts once it is in", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "main.tex", "\\section{Introduction}", "\\section{Overview}");
    const [item] = (await s.submit("a", { title: "t" })).items;
    // A hunk of yours staged before the accept, committed by hand after it.
    edit(repo, "main.tex", "The formula $a+b=c$ holds.", "The formula $a+b=c$ always holds.");
    git(repo, "add", "main.tex");
    await s.accept([item!.id], { commit: false });
    git(repo, "commit", "-qm", "my formula");
    expect(git(repo, "diff", "--name-only").trim()).toBe("main.tex");
    expect((await s.commitPreview()).items.map((i) => i.id)).toEqual([item!.id]);
    expect((await s.uncommittedAccepted()).map((i) => i.id)).toEqual([item!.id]);
    // Still yours to undo, and agents still see the change (in the review base).
    expect(read(repo, "main.tex")).toContain("\\section{Overview}");
    git(repo, "commit", "-qam", "the heading");
    await s.commitPreview(); // records the commit
    const done = (await s.getItem(item!.id))!;
    expect(done.resolution?.committed).toBeTruthy();
    expect(done.resolution?.committedWithEdits).toBeUndefined();
  });

  it("counts a commit of your own wording of the change", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "main.tex", "\\section{Introduction}", "\\section{Overview}");
    const [item] = (await s.submit("a", { title: "t" })).items;
    await s.accept([item!.id], { commit: false });
    edit(repo, "main.tex", "\\section{Overview}", "\\section{An overview}");
    git(repo, "commit", "-qam", "mine");
    await s.commitPreview();
    const done = (await s.getItem(item!.id))!;
    expect(done.resolution?.committed).toBeTruthy();
    expect(done.resolution?.committedWithEdits).toBe(true);
  });
});

describe("stale changes come back only when nothing they overlap is accepted (round 2, 3 and 4)", () => {
  it("records the accepted change a stale one overlaps, not the first in its file", async () => {
    const { stet: s } = await setup({ "main.tex": PAPER });
    const { worktree: a } = await s.newAgent("a");
    edit(a, "main.tex", "the approach works", "the method works");
    edit(a, "main.tex", "\\section{Introduction}", "\\section{Overview}");
    const ra = await s.submit("a", { title: "a" });
    const { worktree: b } = await s.newAgent("b");
    edit(b, "main.tex", "\\section{Introduction}", "\\section{Background}");
    const [bItem] = (await s.submit("b", { title: "b" })).items;
    const heading = ra.items.find((i) => i.newText.includes("Overview"))!;
    const conclusion = ra.items.find((i) => i.newText.includes("method"))!;
    const r = await s.accept([conclusion.id, heading.id], { commit: false });
    expect(r.stale.map((i) => i.id)).toEqual([bItem!.id]);
    expect((await s.getItem(bItem!.id))!.history.at(-1)!.staleBy).toBe(heading.id);
    await s.undo(conclusion.id);
    expect((await s.getItem(bItem!.id))!.status).toBe("stale");
    await s.undo(heading.id);
    expect((await s.getItem(bItem!.id))!.status).toBe("pending");
  });

  it("makes a change in a renamed file stale, and pending again when the rename is undone", async () => {
    const { stet: s, repo } = await setup({ "main.tex": "\\input{paper}\n", "paper.tex": PAPER });
    const { worktree: a } = await s.newAgent("a");
    git(a, "mv", "paper.tex", "chapter.tex");
    const [rename] = (await s.submit("a", { title: "rename" })).items;
    expect(rename).toMatchObject({ file: "chapter.tex", oldFile: "paper.tex" });
    const { worktree: b } = await s.newAgent("b");
    edit(b, "paper.tex", "\\section{Introduction}", "\\section{Background}");
    const [heading] = (await s.submit("b", { title: "b" })).items;
    const r = await s.accept([rename!.id], { commit: false });
    expect(existsSync(join(repo, "paper.tex"))).toBe(false);
    expect(r.stale.map((i) => i.id)).toEqual([heading!.id]);
    await s.undo(rename!.id);
    expect((await s.getItem(heading!.id))!.status).toBe("pending");
  });
});

describe("undo takes in the whole unit (round 2, 5)", () => {
  it("names every file a linked change's undo writes", async () => {
    const { stet: s } = await setup({ "main.tex": LABELLED, "more.tex": "See Section~\\ref{sec:intro}.\n" });
    const { worktree: wt } = await s.newAgent("a");
    for (const f of ["main.tex", "more.tex"]) write(wt, f, read(wt, f).replaceAll("sec:intro", "sec:introduction"));
    const { groups } = await s.submit("a", { title: "rename" });
    const g = groups.find((x) => x.kind === "linked")!;
    await s.acceptGroup(g.id, { commit: false });
    const one = (await s.getItem(g.items[0]!))!;
    expect((await s.undoFiles([one.id])).sort()).toEqual(["main.tex", "more.tex"]);
  });
});

describe("the command line says what happened (round 2, 7, 8, 11 and 12)", () => {
  it("shows the notes a submit's sync delivered", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER, "notes.tex": "Notes.\n" });
    const { worktree: wt } = await s.newAgent("a");
    await s.addNote("a", { file: "main.tex", fromLine: 4, toLine: 4 }, "Please shorten the introduction.");
    edit(repo, "notes.tex", "Notes.", "My notes.");
    await s.shareEdits();
    edit(wt, "main.tex", "the problem of reviewing", "the task of reviewing");
    const r = stet(wt, "submit", "-t", "t");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Please shorten the introduction.");
  });

  it("changes no notification setting when one of them is wrong", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    await s.newAgent("writer");
    expect(stet(repo, "agent", "notify", "writer", "now").code).toBe(0);
    const r = stet(repo, "agent", "notify", "writer", "off", "--on", "typo");
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/Unknown kind of news: typo/);
    const a = (await s.listAgents()).find((x) => x.id === "writer")!;
    expect(a.notify).toBe("now");
    expect(a.notifyOn).toBeUndefined();
  });

  it("points an agent to the grouping it can do itself", async () => {
    const { stet: s } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await s.newAgent("a", { kind: "codex" });
    write(wt, "one.tex", "One.\n");
    write(wt, "two.tex", "Two.\n");
    const r = stet(wt, "submit", "-t", "two files");
    expect(r.out).toMatch(/ungrouped: .*stet_group tool.*submit --groups/);
    expect(r.out).not.toContain("`stet group`");
  });

  it("refuses an agent name that doesn't exist, and lists none for one with nothing", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    await s.newAgent("writer");
    const bad = stet(repo, "list", "--agent", "writre");
    expect(bad.code).toBe(3);
    expect(bad.err).toMatch(/Unknown agent 'writre'/);
    const ok = stet(repo, "list", "--agent", "writer");
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("No items.");
  });
});

describe("the release script (8)", () => {
  /** A copy of the files the script reads and writes, with an npm that fails or does nothing. */
  function copy(npm: "fails" | "works") {
    const dir = outsideDir();
    const root = join(__dirname, "..", "..", "..");
    for (const f of [
      "scripts/release.mjs",
      "package-lock.json",
      "README.md",
      "packages/core/package.json",
      "packages/cli/package.json",
      "packages/vscode/package.json",
      "packages/cli/src/version.ts",
    ])
      write(dir, f, readFileSync(join(root, f), "utf8"));
    const version = JSON.parse(read(dir, "packages/core/package.json")).version as string;
    write(dir, "CHANGELOG.md", `# Changelog\n\n## Unreleased\n\n- A fix.\n\n## ${version} — 2026-01-01\n\n- Older.\n`);
    write(dir, "bin/npm", npm === "fails" ? "#!/bin/sh\necho 'npm: no network' >&2\nexit 1\n" : "#!/bin/sh\nexit 0\n");
    chmodSync(join(dir, "bin/npm"), 0o755);
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [join(dir, "scripts/release.mjs"), ...args], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
      });
    return { dir, version, run };
  }

  it.skipIf(!posix)("puts every file back when npm fails, so it can be run again", () => {
    const { dir, version, run } = copy("fails");
    const before = ["CHANGELOG.md", "packages/core/package.json", "packages/cli/src/version.ts", "README.md"].map((f) => read(dir, f));
    const r = run("set", "9.9.9");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/every file is as it was/);
    expect(["CHANGELOG.md", "packages/core/package.json", "packages/cli/src/version.ts", "README.md"].map((f) => read(dir, f))).toEqual(before);
    expect(run("check", version).status).toBe(0);
    // The npm that doesn't update the lock file: still refused, as the check now reads it.
    write(dir, "bin/npm", "#!/bin/sh\nexit 0\n");
    const again = run("set", "9.9.9");
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/package-lock\.json packages\/core version/);
    expect(read(dir, "CHANGELOG.md")).toBe(before[0]);
  });

  it("check fails while the lock file names another version", () => {
    const { dir, version, run } = copy("works");
    expect(run("check", version).status).toBe(0);
    const lock = JSON.parse(read(dir, "package-lock.json"));
    lock.packages["packages/cli"].dependencies["@stet/core"] = "0.0.1";
    write(dir, "package-lock.json", JSON.stringify(lock, null, 2));
    const r = run("check", version);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/package-lock\.json packages\/cli → @stet\/core: 0\.0\.1/);
  });
});
