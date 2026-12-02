/** The findings of the v0.22.1 bug hunt, reproduced (bug-hunt-v0.22.1.md). */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Stet } from "../src/service.js";
import { CLI_DIST, edit, git, PAPER, read, setup, write } from "./helpers.js";

const TYP = '= Paper\n\n#image("old.png")\n';
const PNG = "\u0089PNG\u0000\u0000image";
const exec = (p: string) => (statSync(p).mode & 0o111) !== 0;

/** One agent's change to each of main.tex and notes.tex. */
async function twoFiles() {
  const { stet, repo } = await setup({ "main.tex": PAPER, "notes.tex": "Some notes on the method.\n" });
  const { worktree: wt } = await stet.newAgent("a");
  edit(wt, "main.tex", "effective in practice", "effective in real use");
  edit(wt, "notes.tex", "Some notes", "A few notes");
  return { stet, repo, wt };
}

describe("an accept or submit interrupted between its records (P1)", () => {
  it("finishes an interrupted accept of a linked change in two files as one decision: Undo of either takes both back", async () => {
    const { stet, repo } = await setup({ "main.typ": TYP, "old.png": PNG });
    const { worktree: wt } = await stet.newAgent("a");
    renameSync(join(wt, "old.png"), join(wt, "new.png"));
    edit(wt, "main.typ", "old.png", "new.png");
    const { items } = await stet.submit("a", { title: "t" });
    expect(items).toHaveLength(2);
    const real = stet.store.putItem;
    let accepted = 0;
    const spy = vi.spyOn(stet.store, "putItem").mockImplementation(async (it) => {
      if (it.status === "accepted" && ++accepted === 2) throw new Error("interrupted");
      return real(it);
    });
    await expect(
      stet.accept(
        items.map((i) => i.id),
        { commit: false },
      ),
    ).rejects.toThrow("interrupted");
    spy.mockRestore();

    for (const undone of items) {
      const again = await Stet.open(repo);
      if (undone !== items[0]) {
        // Once more, and undone from the other change this time.
        await again.accept(
          items.map((i) => i.id),
          { commit: false },
        );
      }
      await again.undo(undone.id);
      expect(read(repo, "main.typ")).toBe(TYP);
      expect(existsSync(join(repo, "old.png"))).toBe(true);
      expect(existsSync(join(repo, "new.png"))).toBe(false);
      expect((await again.listItems()).map((i) => i.status)).toEqual(["pending", "pending"]);
    }
  });

  it("finishes an accept interrupted at its first record: both changes accepted as one decision", async () => {
    const { stet, repo } = await setup({ "main.typ": TYP, "old.png": PNG });
    const { worktree: wt } = await stet.newAgent("a");
    renameSync(join(wt, "old.png"), join(wt, "new.png"));
    edit(wt, "main.typ", "old.png", "new.png");
    const { items } = await stet.submit("a", { title: "t" });
    const real = stet.store.putItem;
    const spy = vi.spyOn(stet.store, "putItem").mockImplementation(async (it) => {
      if (it.status === "accepted") throw new Error("interrupted");
      return real(it);
    });
    await expect(
      stet.accept(
        items.map((i) => i.id),
        { commit: false },
      ),
    ).rejects.toThrow("interrupted");
    spy.mockRestore();
    const again = await Stet.open(repo);
    await again.agentStatus("a");
    const after = await again.listItems();
    expect(after.map((i) => i.status)).toEqual(["accepted", "accepted"]);
    expect(new Set(after.map((i) => i.history.at(-1)!.decision)).size).toBe(1);
    expect(after.every((i) => i.resolution!.headBlob !== undefined)).toBe(true);
    await again.undo(items[0]!.id);
    expect(read(repo, "main.typ")).toBe(TYP);
    expect(existsSync(join(repo, "new.png"))).toBe(false);
  });

  for (const where of ["putChangeset", "putAgent", "appendEvent"] as const)
    it(`finishes a submit interrupted at its ${where === "putChangeset" ? "round" : where === "putAgent" ? "agent record" : "event"}`, async () => {
      const { stet, repo } = await twoFiles();
      const spy = vi.spyOn(stet.store, where).mockRejectedValueOnce(new Error("interrupted"));
      await expect(stet.submit("a", { title: "t" })).rejects.toThrow("interrupted");
      spy.mockRestore();
      const again = await Stet.open(repo);
      await again.agentStatus("a");
      expect((await again.store.changesets()).map((c) => c.id)).toEqual(["C1"]);
      for (const it of await again.listItems()) expect(it.changeset).toBe("C1");
      expect((await again.store.events()).filter((e) => e.type === "items_submitted")).toHaveLength(1);
      expect((await again.submit("a", { title: "t" })).items).toEqual([]);
    });

  it("finishes an interrupted submit: every change has its round, made once, and a retry adds none", async () => {
    const { stet, repo } = await twoFiles();
    const real = stet.store.putItem;
    let n = 0;
    const spy = vi.spyOn(stet.store, "putItem").mockImplementation(async (it) => {
      if (++n === 2) throw new Error("interrupted");
      return real(it);
    });
    await expect(stet.submit("a", { title: "t" })).rejects.toThrow("interrupted");
    spy.mockRestore();

    const again = await Stet.open(repo);
    await again.agentStatus("a"); // the next operation finishes the records
    const items = await again.listItems();
    expect(items).toHaveLength(2);
    const rounds = await again.store.changesets();
    expect(rounds.map((c) => c.id)).toEqual(["C1"]);
    for (const it of items) expect(it.changeset).toBe("C1");
    expect((await again.store.events()).filter((e) => e.type === "items_submitted")).toHaveLength(1);
    const retry = await again.submit("a", { title: "t" });
    expect(retry.items).toEqual([]);
    expect((await again.store.changesets()).length).toBe(1);
  });
});

describe("a version the agent only staged (P1)", () => {
  async function staged() {
    const { stet, repo } = await setup({ "main.tex": PAPER, "README.md": "Read me.\n" });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "README.md", "Read me, staged.\n");
    git(wt, "add", "README.md");
    git(wt, "restore", "--source=HEAD", "--worktree", "--", "README.md"); // the file as committed again, the staged version kept
    return { stet, repo, wt };
  }

  it("is not lost by a submit of another file", async () => {
    const { stet, wt } = await staged();
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    await expect(stet.submit("a", { title: "t" })).rejects.toThrow(/README\.md has a staged version.*git show :README\.md/s);
    expect(git(wt, "show", ":README.md")).toBe("Read me, staged.");
  });

  it("is not lost when the file holds yet another version", async () => {
    const { stet, wt } = await staged();
    write(wt, "README.md", "Read me, edited after staging.\n");
    await expect(stet.submit("a", { title: "t" })).rejects.toThrow(/README\.md has a staged version/);
    await expect(stet.sync("a")).rejects.toThrow(/README\.md/);
    await expect(stet.archiveAgent("a", { removeWorktree: true })).rejects.toThrow(/README\.md/);
    expect(git(wt, "show", ":README.md")).toBe("Read me, staged.");
    expect(read(wt, "README.md")).toBe("Read me, edited after staging.\n");
  });

  it("counts as unsubmitted work: sync refuses, and archive keeps the folder", async () => {
    const { stet, wt } = await staged();
    await expect(stet.sync("a")).rejects.toThrow(/README\.md \(staged version\)/);
    await expect(stet.archiveAgent("a", { removeWorktree: true })).rejects.toThrow(/README\.md \(staged version\)/);
    expect(existsSync(wt)).toBe(true);
    expect(git(wt, "show", ":README.md")).toBe("Read me, staged.");
  });
});

describe("commits made outside Stet (P1)", () => {
  it("keeps a rename with only its new name committed to commit, and Finish review commits the rest", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, "chapter.tex": "A chapter.\n" });
    const { worktree: wt } = await stet.newAgent("a");
    renameSync(join(wt, "chapter.tex"), join(wt, "revised.tex"));
    const [item] = (await stet.submit("a", { title: "rename" })).items;
    expect(item!.kind).toBe("rename-file");
    await stet.accept([item!.id], { commit: false });
    git(repo, "add", "revised.tex");
    git(repo, "commit", "-qm", "only the new name", "--", "revised.tex");
    expect(git(repo, "ls-tree", "--name-only", "HEAD")).toContain("chapter.tex");

    const r = await stet.commitAcceptedItems();
    expect(r.commit).toBeTruthy();
    expect(git(repo, "ls-tree", "--name-only", "HEAD")).not.toContain("chapter.tex");
    const after = (await stet.getItem(item!.id))!;
    expect(after.resolution!.committed).toBe(r.commit);
    expect(after.resolution!.committedWithEdits).toBeUndefined();
  });

  it("keeps a rename with only its old name's removal committed to commit, and Finish review commits the new name", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, "chapter.tex": "A chapter.\n" });
    const { worktree: wt } = await stet.newAgent("a");
    renameSync(join(wt, "chapter.tex"), join(wt, "revised.tex"));
    const [item] = (await stet.submit("a", { title: "rename" })).items;
    await stet.accept([item!.id], { commit: false });
    git(repo, "rm", "-q", "--cached", "chapter.tex");
    git(repo, "commit", "-qm", "only the removal");
    const r = await stet.commitAcceptedItems();
    expect(r.commit).toBeTruthy();
    const tree = git(repo, "ls-tree", "--name-only", "HEAD");
    expect(tree).toContain("revised.tex");
    expect(tree).not.toContain("chapter.tex");
    expect((await stet.getItem(item!.id))!.resolution!.committedWithEdits).toBeUndefined();
  });

  for (const order of ["new name", "old name's removal"] as const)
    it(`keeps a binary rename with only its ${order} committed to commit, and Undo still works before that`, async () => {
      const { stet, repo } = await setup({ "main.tex": PAPER, "old.png": PNG });
      const { worktree: wt } = await stet.newAgent("a");
      renameSync(join(wt, "old.png"), join(wt, "new.png"));
      const [item] = (await stet.submit("a", { title: "rename" })).items;
      expect(item!.kind).toBe("binary");
      await stet.accept([item!.id], { commit: false });
      if (order === "new name") git(repo, "add", "new.png");
      else git(repo, "rm", "-q", "--cached", "old.png");
      git(repo, "commit", "-qm", "half");
      await stet.store.withLock(() => stet.ensureBase());
      const half = (await stet.getItem(item!.id))!;
      expect(half.resolution!.committed).toBeNull();
      const r = await stet.commitAcceptedItems();
      const tree = git(repo, "ls-tree", "--name-only", "HEAD");
      expect(tree).toContain("new.png");
      expect(tree).not.toContain("old.png");
      expect((await stet.getItem(item!.id))!.resolution!.committed).toBe(r.commit);
    });

  it("refuses to undo an accept committed with git, and leaves the file as committed", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    await stet.accept([item!.id], { commit: false });
    git(repo, "commit", "-qam", "mine");
    await expect(stet.undo(item!.id)).rejects.toThrow(/committed already/);
    expect(read(repo, "main.tex")).toContain("effective in real use");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect((await stet.getItem(item!.id))!.status).toBe("accepted");
  });
});

describe("linked changes (P1)", () => {
  it("links a renamed image with the reference to its new name", async () => {
    const { stet } = await setup({ "main.typ": TYP, "old.png": PNG });
    const { worktree: wt } = await stet.newAgent("a");
    renameSync(join(wt, "old.png"), join(wt, "new.png"));
    edit(wt, "main.typ", "old.png", "new.png");
    const r = await stet.submit("a", { title: "rename the image" });
    const linked = r.groups.filter((g) => g.kind === "linked");
    expect(linked).toHaveLength(1);
    expect(linked[0]!.items.sort()).toEqual(r.items.map((i) => i.id).sort());
    const rename = r.items.find((i) => i.kind === "binary")!;
    await expect(stet.accept([rename.id], { commit: false })).rejects.toThrow(/linked with/);
  });

  it("refuses to accept a linked group as a whole with a part gone stale; its other parts stay acceptable", async () => {
    const doc = "\\section{Intro}\\label{sec:a}\nText.\n\nSee Section~\\ref{sec:a}.\n";
    const { stet } = await setup({ "main.tex": doc });
    const { worktree: wa } = await stet.newAgent("a");
    write(wa, "main.tex", doc.replaceAll("sec:a", "sec:b"));
    const g = (await stet.submit("a", { title: "rename" })).groups.find((x) => x.kind === "linked")!;
    const { worktree: wb } = await stet.newAgent("b");
    edit(wb, "main.tex", "\\label{sec:a}", "\\label{sec:intro}");
    const [other] = (await stet.submit("b", { title: "label" })).items;
    await stet.accept([other!.id], { commit: false });
    await expect(stet.acceptGroup(g.id, { commit: false })).rejects.toThrow(/gone stale.*parts that stand on their own/s);
    expect(g.parts?.length).toBe(2); // LaTeX compiles with a reference to a missing label: parts
    await expect(stet.acceptGroup(`${g.id}.2`, { commit: false })).resolves.toBeDefined();
  });

  it("refuses to accept the rest of a Typst label rename whose definition went stale", async () => {
    const doc = "= Intro <intro>\nText.\n\nSee @intro for more.\n";
    const { stet, repo } = await setup({ "main.typ": doc });
    const { worktree: wa } = await stet.newAgent("a");
    write(wa, "main.typ", doc.replace("<intro>", "<introduction>").replace("@intro ", "@introduction "));
    const r = await stet.submit("a", { title: "rename" });
    expect(r.groups.some((x) => x.kind === "linked")).toBe(true);
    const { worktree: wb } = await stet.newAgent("b");
    edit(wb, "main.typ", "<intro>", "<start>");
    const [other] = (await stet.submit("b", { title: "label" })).items;
    await stet.accept([other!.id], { commit: false });
    const live = (await stet.listItems()).filter((i) => i.agent === "a" && i.status === "pending");
    expect(live.length).toBeGreaterThan(0);
    await expect(
      stet.accept(
        live.map((i) => i.id),
        { commit: false },
      ),
    ).rejects.toThrow(/went stale/);
    expect(read(repo, "main.typ")).toContain("See @intro for more.");
  });
});

describe("review and workspace state (P2)", () => {
  it("makes the second of two renames of one file stale when the first is accepted", async () => {
    const { stet } = await setup({ "main.tex": PAPER, "chapter.tex": "A chapter.\n" });
    const { worktree: wa } = await stet.newAgent("a");
    renameSync(join(wa, "chapter.tex"), join(wa, "one.tex"));
    const [ra] = (await stet.submit("a", { title: "one" })).items;
    const { worktree: wb } = await stet.newAgent("b");
    renameSync(join(wb, "chapter.tex"), join(wb, "two.tex"));
    const [rb] = (await stet.submit("b", { title: "two" })).items;
    await stet.accept([ra!.id], { commit: false });
    expect((await stet.getItem(rb!.id))!.status).toBe("stale");
    await stet.undo(ra!.id);
    expect((await stet.getItem(rb!.id))!.status).toBe("pending");
  });

  it("makes a rename stale when another agent's deletion of its file is accepted, and pending again after Undo", async () => {
    const { stet } = await setup({ "main.tex": PAPER, "chapter.tex": "A chapter.\n" });
    const { worktree: wa } = await stet.newAgent("a");
    renameSync(join(wa, "chapter.tex"), join(wa, "one.tex"));
    const [ra] = (await stet.submit("a", { title: "rename" })).items;
    const { worktree: wb } = await stet.newAgent("b");
    rmSync(join(wb, "chapter.tex"));
    const [db] = (await stet.submit("b", { title: "delete" })).items;
    expect(db!.kind).toBe("delete-file");
    await stet.accept([db!.id], { commit: false });
    expect((await stet.getItem(ra!.id))!.status).toBe("stale");
    await stet.undo(db!.id);
    expect((await stet.getItem(ra!.id))!.status).toBe("pending");
  });

  it.skipIf(process.platform === "win32")("says that a file added as executable isn't proposed executable", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "run.sh", "#!/bin/sh\n");
    chmodSync(join(wt, "run.sh"), 0o755);
    const r = await stet.submit("a", { title: "script" });
    expect(r.items.map((i) => i.kind)).toEqual(["add-file"]);
    expect(r.warnings.join("\n")).toMatch(/run\.sh added as executable/);
    expect(r.changeset!.stetNote).toMatch(/permissions aren't proposed/);
  });

  it.skipIf(process.platform === "win32")("keeps a renamed file executable, through accept and undo, and says that permissions aren't proposed", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    write(repo, "build.sh", "#!/bin/sh\necho build\n");
    chmodSync(join(repo, "build.sh"), 0o755);
    git(repo, "add", "build.sh");
    git(repo, "commit", "-qm", "script");
    const { worktree: wt } = await stet.newAgent("a");
    renameSync(join(wt, "build.sh"), join(wt, "make.sh"));
    const [item] = (await stet.submit("a", { title: "rename" })).items;
    await stet.accept([item!.id], { commit: false });
    expect(exec(join(repo, "make.sh"))).toBe(true);
    await stet.undo(item!.id);
    expect(exec(join(repo, "build.sh"))).toBe(true);

    const { worktree: wb } = await stet.newAgent("b");
    chmodSync(join(wb, "main.tex"), 0o755);
    const r = await stet.submit("b", { title: "mode" });
    expect(r.items).toEqual([]);
    expect(r.warnings.join("\n")).toMatch(/permissions aren't proposed.*main\.tex made executable/);
  });

  it("refuses an editor's save of wording that changed since it was opened", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    const opened = item!.newText;
    await stet.setDraft(item!.id, "newer wording", opened); // another view
    await expect(stet.setDraft(item!.id, "older editor", opened)).rejects.toThrow(/changed in another view/);
    expect((await stet.getItem(item!.id))!.draft).toBe("newer wording");
  });

  it("refuses note lines that aren't in the file, or the wrong way round", async () => {
    const { stet, repo } = await setup({ "notes.md": "One.\nTwo.\nThree.\n" });
    await stet.newAgent("a");
    await expect(stet.addNote("a", { file: "notes.md", fromLine: 990, toLine: 991 }, "x")).rejects.toThrow(/has 3 lines/);
    await expect(stet.addNote("a", { file: "notes.md", fromLine: 3, toLine: 1 }, "x")).rejects.toThrow(/aren't a passage/);
    expect((await stet.addNote("a", { file: "notes.md", fromLine: 2, toLine: 3 }, "x")).text).toBe("Two.\nThree.");
    expect((await stet.addNote("a", { file: "notes.md", fromLine: 1, toLine: Number.MAX_SAFE_INTEGER }, "x")).text).toBe("One.\nTwo.\nThree.");
    // The same through the command line.
    const cli = spawnSync(process.execPath, [CLI_DIST, "note", "a", "notes.md:990-991", "-m", "x"], { cwd: repo, encoding: "utf8" });
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toMatch(/has 3 lines/);
  });
});
