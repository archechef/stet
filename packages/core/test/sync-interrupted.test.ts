/**
 * A sync that stopped after checking out the agent's workspace, before its record was written
 * (release readiness v1 and follow-up): the retry took Stet's own replay commit for an
 * unsubmitted commit of the agent's, and refused.
 */
import { describe, expect, it, vi } from "vitest";
import { AgentFiles } from "../src/agentfiles.js";
import { Stet } from "../src/service.js";
import { edit, git, PAPER, read, setup, write } from "./helpers.js";

async function interrupted() {
  const { stet, repo } = await setup({ "main.tex": PAPER });
  const { worktree: wt } = await stet.newAgent("a");
  edit(wt, "main.tex", "effective in practice", "effective in real use");
  const [item] = (await stet.submit("a", { title: "t" })).items;
  // The reviewer's own commit: the agent's next sync replays its change onto it.
  edit(repo, "main.tex", "the problem", "the question");
  git(repo, "commit", "-qam", "mine");
  // The agent's record fails to save after the checkout (written first with what it is syncing to, then without).
  const put = stet.store.putAgent.bind(stet.store);
  const spy = vi.spyOn(stet.store, "putAgent").mockImplementation(async (a) => {
    if (!a.syncing) throw new Error("disk full");
    return put(a);
  });
  await expect(stet.sync("a")).rejects.toThrow(/disk full/);
  spy.mockRestore();
  expect(read(wt, "main.tex")).toContain("the question"); // checked out
  return { repo, wt, item: item! };
}

describe("a sync stopped after the checkout", () => {
  it("is finished by the next sync, in a new process", async () => {
    const { repo, wt, item } = await interrupted();
    const again = await Stet.open(repo);
    const s = await again.sync("a");
    expect(s.stale).toEqual([]);
    expect((await again.getItem(item.id))!.status).toBe("pending");
    expect(read(wt, "main.tex")).toContain("effective in real use");
    expect((await again.store.getAgent("a"))!.syncing).toBeUndefined();
  });

  it("is finished by the next submit, which proposes only the agent's new edits", async () => {
    const { repo, wt, item } = await interrupted();
    const again = await Stet.open(repo);
    edit(wt, "main.tex", "We show that", "We prove that");
    const r = await again.submit("a", { title: "u" });
    expect(r.items.map((i) => i.newText.trim())).toEqual(["prove"]);
    expect((await again.getItem(item.id))!.status).toBe("pending");
  });
});

/**
 * Killed inside the checkout: the workspace's files written, the agent's branch not moved yet
 * (1.0 crash drills). The retry took those files for the agent's unsubmitted edits: sync refused
 * and told the agent to submit them, and a submit proposed the reviewer's text as the agent's.
 */
async function killedInCheckout(opts: { partly?: boolean } = {}) {
  const { stet, repo } = await setup({ "main.tex": PAPER, "notes.tex": "Notes.\n" });
  const { worktree: wt } = await stet.newAgent("a");
  edit(wt, "main.tex", "effective in practice", "effective in real use");
  const [item] = (await stet.submit("a", { title: "t" })).items;
  edit(repo, "main.tex", "the problem", "the question");
  write(repo, "notes.tex", "Notes, more of them.\n");
  git(repo, "commit", "-qam", "mine");
  // The checkout writes the new files (or only the first) and dies before moving the branch.
  const spy = vi.spyOn(AgentFiles.prototype, "checkout").mockImplementation(async function (this: AgentFiles, to: string) {
    for (const f of opts.partly ? ["main.tex"] : ["main.tex", "notes.tex"]) write(wt, f, git(repo, "show", `${to}:${f}`) + "\n");
    throw new Error("killed");
  });
  await expect(stet.sync("a")).rejects.toThrow(/killed/);
  spy.mockRestore();
  expect(read(wt, "main.tex")).toContain("the question");
  return { repo, wt, item: item! };
}

describe("a sync killed inside the checkout, before the branch moved", () => {
  for (const partly of [false, true])
    it(`is finished by the next sync${partly ? " (only some files written)" : ""}`, async () => {
      const { repo, wt, item } = await killedInCheckout({ partly });
      const again = await Stet.open(repo);
      const s = await again.sync("a");
      expect(s.stale).toEqual([]);
      expect(read(wt, "main.tex")).toContain("the question");
      expect(read(wt, "main.tex")).toContain("effective in real use");
      expect(read(wt, "notes.tex")).toBe("Notes, more of them.\n");
      expect((await again.getItem(item.id))!.status).toBe("pending");
      expect((await again.store.getAgent("a"))!.syncing).toBeUndefined();
    });

  it("is finished by the next submit, which proposes only the agent's new edits in other files", async () => {
    const { repo, wt, item } = await killedInCheckout({ partly: true });
    write(wt, "extra.tex", "An appendix.\n");
    const again = await Stet.open(repo);
    const r = await again.submit("a", { title: "u" });
    expect(r.items.map((i) => i.file)).toEqual(["extra.tex"]);
    expect(read(wt, "extra.tex")).toBe("An appendix.\n");
    expect(read(wt, "notes.tex")).toBe("Notes, more of them.\n");
    expect((await again.getItem(item.id))!.status).toBe("pending");
  });

  // Where the checkout wrote other files too, which tell it started. (A file written and then
  // edited, with nothing else written, can't be told from an edit made before any checkout: then
  // the sync says to submit the edits, as without an interrupted sync.)
  for (const via of ["sync", "submit"] as const)
    it(`refuses at the next ${via} where the agent edited a file the checkout changes, and keeps it`, async () => {
      const { repo, wt } = await killedInCheckout();
      edit(wt, "main.tex", "We show that", "We prove that");
      const before = read(wt, "main.tex");
      const again = await Stet.open(repo);
      const go = via === "sync" ? again.sync("a") : again.submit("a", { title: "u" });
      await expect(go).rejects.toThrow(/stopped while it updated the files, and main\.tex changed since.*git restore --staged --worktree main\.tex/);
      expect(read(wt, "main.tex")).toBe(before);
      expect((await again.listItems()).filter((i) => i.status === "pending").length).toBe(1);
      // Put back, the sync is finished.
      git(wt, "restore", "--staged", "--worktree", "main.tex");
      await again.sync("a");
      expect(read(wt, "main.tex")).toContain("the question");
      expect(read(wt, "main.tex")).toContain("effective in real use");
    });
});

/**
 * Killed after the branch moved and before the workspace's index was replaced (1.0 crash drills):
 * files and branch at the new commit, the index still the old one. The retry took the index for
 * staged edits and refused the sync ("uncommitted changes (main.tex (staged version))").
 */
describe("a sync killed after the branch moved, before the index was replaced", () => {
  for (const via of ["sync", "submit"] as const)
    it(`is finished by the next ${via}`, async () => {
      const { stet, repo } = await setup({ "main.tex": PAPER });
      const { worktree: wt } = await stet.newAgent("a");
      edit(wt, "main.tex", "effective in practice", "effective in real use");
      const [item] = (await stet.submit("a", { title: "t" })).items;
      edit(repo, "main.tex", "the problem", "the question");
      git(repo, "commit", "-qam", "mine");
      const spy = vi.spyOn(AgentFiles.prototype as any, "publishIndex").mockRejectedValue(new Error("killed"));
      await expect(stet.sync("a")).rejects.toThrow(/killed/);
      spy.mockRestore();
      expect(read(wt, "main.tex")).toContain("the question");
      const again = await Stet.open(repo);
      if (via === "sync") await again.sync("a");
      else {
        write(wt, "extra.tex", "An appendix.\n");
        expect((await again.submit("a", { title: "u" })).items.map((i) => i.file)).toEqual(["extra.tex"]);
      }
      expect(git(wt, "status", "--porcelain", "--", "main.tex")).toBe("");
      expect(read(wt, "main.tex")).toContain("effective in real use");
      expect((await again.getItem(item!.id))!.status).toBe("pending");
      expect((await again.store.getAgent("a"))!.syncing).toBeUndefined();
    });
});
