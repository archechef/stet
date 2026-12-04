/** The findings of the v0.22.2 bug hunt that are fixed, reproduced (bug-hunt-v0.22.2.md). */
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Stet } from "../src/service.js";
import { edit, git, PAPER, read, setup, write } from "./helpers.js";

describe("Finish review and a version the reviewer only staged (P1)", () => {
  async function stagedInMain() {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    // The reviewer's own wording, staged; the file put back as committed, the staged version kept.
    write(repo, "main.tex", read(repo, "main.tex").replace("It scales", "It also scales"));
    git(repo, "add", "main.tex");
    git(repo, "restore", "--source=HEAD", "--worktree", "--", "main.tex");
    await stet.accept([item!.id], { commit: false });
    return { stet, repo, item: item! };
  }

  it("refuses to commit, and keeps the staged wording, the file, HEAD and the change as they were", async () => {
    const { stet, repo, item } = await stagedInMain();
    const head = git(repo, "rev-parse", "HEAD");
    const file = read(repo, "main.tex");
    await expect(stet.commitAcceptedItems()).rejects.toThrow(/main\.tex has a staged version.*git show :main\.tex/s);
    expect(git(repo, "show", ":main.tex")).toContain("It also scales");
    expect(read(repo, "main.tex")).toBe(file);
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    const after = (await stet.getItem(item.id))!;
    expect(after.status).toBe("accepted");
    expect(after.resolution!.committed).toBeFalsy();
  });

  it("commits once the reviewer stages the file as it is", async () => {
    const { stet, repo } = await stagedInMain();
    git(repo, "add", "main.tex");
    expect((await stet.commitAcceptedItems()).commit).toBeTruthy();
    expect(git(repo, "show", "HEAD:main.tex")).toContain("effective in real use");
  });

  it("refuses a removal staged with the file kept (git rm --cached)", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    await stet.accept([item!.id], { commit: false });
    git(repo, "rm", "-q", "--cached", "main.tex");
    await expect(stet.commitAcceptedItems()).rejects.toThrow(/main\.tex has a staged version .*or removal/s);
    expect(git(repo, "ls-files", "main.tex")).toBe("");
  });
});

describe("a removal the agent only staged (P2)", () => {
  it("counts as unsubmitted work: submit, sync and archive keep it", async () => {
    const { stet } = await setup({ "main.tex": PAPER, "local.txt": "Local.\n" });
    const { worktree: wt } = await stet.newAgent("a");
    git(wt, "rm", "-q", "--cached", "local.txt");
    await expect(stet.sync("a")).rejects.toThrow(/local\.txt \(staged version\)/);
    await expect(stet.archiveAgent("a", { removeWorktree: true })).rejects.toThrow(/local\.txt/);
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    await expect(stet.submit("a", { title: "t" })).rejects.toThrow(/local\.txt has a staged version .*or removal/s);
    expect(git(wt, "ls-files", "local.txt")).toBe("");
    expect(read(wt, "local.txt")).toBe("Local.\n");
  });
});

describe("sync and files git doesn't track in the workspace (P1)", () => {
  /** A project ignoring `out.txt` and `build`, with agent a. */
  async function ignoring() {
    const { stet, repo } = await setup({ "main.tex": PAPER, ".gitignore": "out.txt\nbuild\n" });
    const { worktree: wt } = await stet.newAgent("a");
    return { stet, repo, wt };
  }

  it("refuses to replace an ignored file the reviewer starts tracking, and records nothing", async () => {
    const { stet, repo, wt } = await ignoring();
    write(wt, "out.txt", "The agent's own output.\n");
    write(repo, "out.txt", "The reviewer's file.\n");
    git(repo, "add", "-f", "out.txt");
    git(repo, "commit", "-qm", "track out.txt");
    const before = structuredClone(await stet.store.getAgent("a"));
    await expect(stet.sync("a")).rejects.toThrow(/Nothing was synced: .*out\.txt.*Move it out of the way/s);
    expect(read(wt, "out.txt")).toBe("The agent's own output.\n");
    const after = await stet.store.getAgent("a");
    expect([after!.baseCommit, after!.lastTip, after!.syncing]).toEqual([before!.baseCommit, before!.lastTip, undefined]);
    // Moved away, the sync goes ahead.
    git(wt, "clean", "-qfX", "--", "out.txt");
    await expect(stet.sync("a")).resolves.toBeDefined();
    expect(read(wt, "out.txt")).toBe("The reviewer's file.\n");
  });

  it("refuses to replace an ignored file where the reviewer's files need a folder", async () => {
    const { stet, repo, wt } = await ignoring();
    write(wt, "build", "The agent's build log.\n");
    write(repo, "build/x.txt", "Tracked now.\n");
    git(repo, "add", "-f", "build/x.txt");
    git(repo, "commit", "-qm", "track build/x.txt");
    await expect(stet.sync("a")).rejects.toThrow(/Nothing was synced: .*build/s);
    expect(read(wt, "build")).toBe("The agent's build log.\n");
  });

  it("still syncs a tracked file the reviewer made a folder", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, work: "A file.\n" });
    const { worktree: wt } = await stet.newAgent("a");
    git(repo, "rm", "-q", "work");
    write(repo, "work/new.md", "In a folder now.\n");
    git(repo, "add", "work/new.md");
    git(repo, "commit", "-qm", "work becomes a folder");
    await expect(stet.sync("a")).resolves.toBeDefined();
    expect(read(wt, "work/new.md")).toBe("In a folder now.\n");
  });
});

describe("archive deletes only the work the reviewer was shown (P1)", () => {
  async function withWork() {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const snap = await stet.unsubmittedSnapshot((await stet.store.getAgent("a"))!);
    expect(snap.work).toEqual(["main.tex"]);
    return { stet, wt, snap };
  }

  it("refuses when a file it named changed while the reviewer was asked", async () => {
    const { stet, wt, snap } = await withWork();
    edit(wt, "main.tex", "It scales", "It also scales");
    await expect(stet.archiveAgent("a", { removeWorktree: true, discardUnsubmitted: snap.token })).rejects.toThrow(/changed since you were asked/);
    expect(read(wt, "main.tex")).toContain("It also scales");
    expect((await stet.store.getAgent("a"))!.state).toBe("active");
  });

  it("refuses when another file changed while the reviewer was asked", async () => {
    const { stet, wt, snap } = await withWork();
    write(wt, "new.tex", "Written while the dialog was open.\n");
    await expect(stet.archiveAgent("a", { removeWorktree: true, discardUnsubmitted: snap.token })).rejects.toThrow(/changed since you were asked/);
    expect(existsSync(join(wt, "new.tex"))).toBe(true);
  });

  it("deletes the folder when nothing changed since", async () => {
    const { stet, wt, snap } = await withWork();
    const r = await stet.archiveAgent("a", { removeWorktree: true, discardUnsubmitted: snap.token });
    expect(r.worktreeRemoved).toBe(true);
    expect(existsSync(wt)).toBe(false);
  });
});

describe("feedback and status agree (P2)", () => {
  it("doesn't count a comment on a note not delivered yet, and counts one after", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    await stet.newAgent("a");
    const n = await stet.addNote("a", { file: "main.tex", fromLine: 1, toLine: 1 }, "Look at this.");
    await stet.replyNote(n.id, "Especially the first word.", "user");
    expect((await stet.agentStatus("a")).unreadFeedback).toBe(0);
    expect(await stet.feedback("a", { ack: false })).toEqual([]);
    // Delivered with the note by a sync; a comment after that is feedback, in both.
    await stet.sync("a");
    await stet.replyNote(n.id, "And the second.", "user");
    expect((await stet.agentStatus("a")).unreadFeedback).toBe(1);
    expect(await stet.feedback("a", { ack: false })).toHaveLength(1);
  });
});

describe("wording saved in another view (P2)", () => {
  it("refuses an older baseline with the code front ends act on", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    await stet.setDraft(item!.id, "effective in daily use");
    await expect(stet.setDraft(item!.id, "effective at scale", item!.newText)).rejects.toMatchObject({ code: "scope_changed" });
    expect((await stet.getItem(item!.id))!.draft).toBe("effective in daily use");
  });
});

describe("the same paragraph proposed by two agents (P2)", () => {
  const PARA = "We show that this approach is effective in practice. It scales to large documents.\n";
  const WITH = PARA + "\nA paragraph both agents add.\n";

  async function twoAgents() {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const ids: string[] = [];
    for (const name of ["a", "b"]) {
      const { worktree: wt } = await stet.newAgent(name);
      edit(wt, "main.tex", PARA, WITH);
      const [item] = (await stet.submit(name, { title: "t" })).items;
      expect(item!.oldText).toBe("");
      ids.push(item!.id);
    }
    return { stet, repo, ids };
  }

  it("is inserted once when both are accepted together; the other goes stale", async () => {
    const { stet, repo, ids } = await twoAgents();
    const r = await stet.accept(ids);
    expect(read(repo, "main.tex")).toBe(PAPER.replace(PARA, WITH));
    expect(r.accepted.map((i) => i.id)).toEqual([ids[0]]);
    expect(r.stale.map((i) => i.id)).toEqual([ids[1]]);
    const other = (await stet.getItem(ids[1]!))!;
    expect(other.status).toBe("stale");
    expect(other.history.at(-1)!.note).toMatch(/inserts the same text as accepted/);
  });

  for (const [name, first, second] of [
    ["in order", 0, 1],
    ["the other way round", 1, 0],
  ] as const)
    it(`accepted one at a time (${name}): the other goes stale, and comes back when the accept is undone`, async () => {
      const { stet, repo, ids } = await twoAgents();
      const r = await stet.accept([ids[first]!]);
      expect(r.stale.map((i) => i.id)).toEqual([ids[second]]);
      expect(read(repo, "main.tex")).toBe(PAPER.replace(PARA, WITH));
      await expect(stet.accept([ids[second]!])).rejects.toThrow();
      expect(read(repo, "main.tex")).toBe(PAPER.replace(PARA, WITH));
      await stet.undo(ids[first]!);
      expect((await stet.getItem(ids[second]!))!.status).toBe("pending");
      await stet.accept([ids[second]!]);
      expect(read(repo, "main.tex")).toBe(PAPER.replace(PARA, WITH));
    });
});

describe("an accept interrupted while recording it (P2)", () => {
  /** Agents a and b rewording the same sentence differently. */
  async function competing() {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const ids: string[] = [];
    for (const [name, words] of [
      ["a", "effective in real use"],
      ["b", "effective at scale"],
    ] as const) {
      const { worktree: wt } = await stet.newAgent(name);
      edit(wt, "main.tex", "effective in practice", words);
      ids.push((await stet.submit(name, { title: "t" })).items[0]!.id);
    }
    // Feedback so far (the rounds) read, so only the decision's is left.
    for (const name of ["a", "b"]) await stet.feedback(name);
    return { stet, repo, ids };
  }

  /** After reopening: a's change accepted, b's stale, and each agent told once. */
  async function finished(repo: string, ids: string[]) {
    const again = await Stet.open(repo);
    await again.agentStatus("a");
    expect((await again.getItem(ids[0]!))!.status).toBe("accepted");
    expect((await again.getItem(ids[1]!))!.status).toBe("stale");
    expect((await again.feedback("a")).map((e) => e.type)).toEqual(["accepted"]);
    expect((await again.feedback("b")).map((e) => e.type)).toEqual(["stale"]);
    expect(read(repo, "main.tex")).toContain("effective in real use");
  }

  it("finishes when writing the stale change's record fails", async () => {
    const { stet, repo, ids } = await competing();
    const real = stet.store.putItem;
    const spy = vi.spyOn(stet.store, "putItem").mockImplementation(async (it) => {
      if (it.status === "stale") throw new Error("interrupted");
      return real(it);
    });
    await expect(stet.accept([ids[0]!], { commit: false })).rejects.toThrow("interrupted");
    spy.mockRestore();
    await finished(repo, ids);
  });

  for (const n of [1, 2])
    it(`finishes when writing event ${n} of 2 fails`, async () => {
      const { stet, repo, ids } = await competing();
      const real = stet.store.appendEvent;
      let calls = 0;
      const spy = vi.spyOn(stet.store, "appendEvent").mockImplementation(async (e) => {
        if (++calls === n) throw new Error("interrupted");
        return real.call(stet.store, e);
      });
      await expect(stet.accept([ids[0]!], { commit: false })).rejects.toThrow("interrupted");
      spy.mockRestore();
      await finished(repo, ids);
    });

  it("finishes when the records aren't written at all", async () => {
    const { stet, repo, ids } = await competing();
    const spy = vi.spyOn(stet.store, "writeBatch").mockRejectedValueOnce(new Error("interrupted"));
    await expect(stet.accept([ids[0]!], { commit: false })).rejects.toThrow("interrupted");
    spy.mockRestore();
    await finished(repo, ids);
  });

  it("finishes when updating the groups fails", async () => {
    const { stet, repo, ids } = await competing();
    const spy = vi.spyOn(stet.groupOps, "updateGroups").mockRejectedValueOnce(new Error("interrupted"));
    await expect(stet.accept([ids[0]!], { commit: false })).rejects.toThrow("interrupted");
    spy.mockRestore();
    await finished(repo, ids);
  });
});

describe("a sync stopped while handing over notes (P2)", () => {
  /** Agent a with two notes waiting, the first with a comment. */
  async function twoNotes() {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    await stet.newAgent("a");
    const first = await stet.addNote("a", { file: "main.tex", fromLine: 4, toLine: 4 }, "Shorten this.");
    await stet.replyNote(first.id, "The first sentence especially.", "user");
    await stet.addNote("a", { file: "main.tex", fromLine: 6, toLine: 6 }, "Cite something here.");
    return { stet, repo };
  }

  /** A sync after reopening hands over both notes, with the comment, once. */
  async function bothArrive(repo: string) {
    const again = await Stet.open(repo);
    const notes = (await again.sync("a")).notes;
    expect(notes.map((d) => d.note.body)).toEqual(["Shorten this.", "Cite something here."]);
    expect(notes[0]!.note.thread.map((r) => r.text)).toEqual(["The first sentence especially."]);
    expect((await again.sync("a")).notes).toEqual([]);
  }

  for (const [name, failing] of [
    ["the second note's record", [2]],
    ["the second note's record, and putting the first back", [2, 3]],
  ] as const)
    it(`hands both over later when writing ${name} fails`, async () => {
      const { stet, repo } = await twoNotes();
      const real = stet.store.putNote;
      let calls = 0;
      const spy = vi.spyOn(stet.store, "putNote").mockImplementation(async (n) => {
        if ((failing as readonly number[]).includes(++calls)) throw new Error("interrupted");
        return real.call(stet.store, n);
      });
      await expect(stet.sync("a")).rejects.toThrow("interrupted");
      spy.mockRestore();
      await bothArrive(repo);
    });
});

describe("a rename half committed, with the new file edited (P1)", () => {
  /** chapter.tex renamed to revised.tex, accepted, and one of the two paths committed. */
  async function halfCommitted(order: "new name" | "old name's removal", editFirst: boolean) {
    const { stet, repo } = await setup({ "main.tex": PAPER, "chapter.tex": "A chapter.\n" });
    const { worktree: wt } = await stet.newAgent("a");
    renameSync(join(wt, "chapter.tex"), join(wt, "revised.tex"));
    const [item] = (await stet.submit("a", { title: "rename" })).items;
    expect(item!.kind).toBe("rename-file");
    await stet.accept([item!.id], { commit: false });
    const editIt = () => write(repo, "revised.tex", "A chapter, revised by the reviewer.\n");
    if (editFirst) editIt();
    if (order === "new name") git(repo, "add", "revised.tex");
    else git(repo, "rm", "-q", "--cached", "chapter.tex");
    git(repo, "commit", "-qm", "half");
    if (!editFirst) editIt();
    return { stet, repo, item: item! };
  }

  for (const order of ["new name", "old name's removal"] as const)
    for (const editFirst of [false, true])
      it(`stays to commit with only its ${order} committed, the new file edited ${editFirst ? "before" : "after"}; Finish review commits the rest`, async () => {
        const { stet, repo, item } = await halfCommitted(order, editFirst);
        const preview = await stet.commitPreview();
        expect(preview.items.map((i) => i.id)).toEqual([item.id]);
        expect((await stet.getItem(item.id))!.resolution!.committed).toBeNull();
        // The new file's edits are the reviewer's, unless they were committed with it already.
        const editsInHead = order === "new name" && editFirst;
        expect(preview.yourEdits).toEqual(editsInHead ? [] : ["revised.tex"]);

        const r = await stet.commitAcceptedItems();
        expect(r.commit).toBeTruthy();
        const tree = git(repo, "ls-tree", "--name-only", "HEAD");
        expect(tree).toContain("revised.tex");
        expect(tree).not.toContain("chapter.tex");
        expect(git(repo, "show", "HEAD:revised.tex")).toBe("A chapter, revised by the reviewer.");
        const after = (await stet.getItem(item.id))!;
        expect(after.resolution!.committed).toBe(r.commit);
        expect(r.yourEdits).toEqual(preview.yourEdits); // named in the commit message
        expect(git(repo, "status", "--porcelain")).toBe("");
      });

  it("is what the reviewer made of it once they take the rest back (the old file restored)", async () => {
    const { stet, repo, item } = await halfCommitted("new name", false);
    git(repo, "checkout", "HEAD", "--", "chapter.tex");
    expect((await stet.commitPreview()).items).toEqual([]);
    const after = (await stet.getItem(item.id))!;
    expect(after.resolution!.committed).toBeTruthy();
    expect(after.resolution!.committedWithEdits).toBe(true);
  });
});
