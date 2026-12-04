/** The findings of the v0.22.2 bug hunt that are fixed, reproduced (bug-hunt-v0.22.2.md). */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
