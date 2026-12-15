/**
 * Operations that only write records write them in one step (`Store.together`; testing audit
 * cdb7007): stopped between a change and its event, the agent was never told of a decision.
 */
import { describe, expect, it, vi } from "vitest";
import type { Stet } from "../src/service.js";
import { PAPER, read, setup, write } from "./helpers.js";

async function project() {
  const { stet, repo } = await setup({ "main.tex": PAPER });
  const { worktree: wt } = await stet.newAgent("a");
  write(wt, "main.tex", read(wt, "main.tex").replaceAll("sec:intro", "sec:start").replace("effective in practice", "effective in real use"));
  const { items } = await stet.submit("a", { title: "Rename the label" });
  const linked = (await stet.listGroups()).find((g) => g.kind === "linked")!;
  const alone = items.find((i) => !linked.items.includes(i.id))!;
  const note = await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "Is this so?");
  return { stet, repo, alone: alone.id, linked, note: note.id, items: items.map((i) => i.id) };
}
type Project = Awaited<ReturnType<typeof project>>;

const records = async (stet: Stet) => ({
  items: await stet.store.items(),
  groups: await stet.store.groups(),
  notes: await stet.store.notes(),
  changesets: await stet.store.changesets(),
  agents: await stet.store.agents(),
  events: await stet.store.events(),
});

const OPERATIONS: Record<string, { before?: (p: Project) => Promise<unknown>; run: (p: Project) => Promise<unknown> }> = {
  reject: { run: (p) => p.stet.reject(p.linked.items, { mode: "all", reason: "No." }) },
  "reject, asking for the rest to be revised": { run: (p) => p.stet.reject([p.linked.items[0]!], { mode: "revise-rest" }) },
  "undo a rejection": { before: (p) => p.stet.reject(p.items, { mode: "all" }), run: (p) => p.stet.undoMany(p.items) },
  "request a revision": { run: (p) => p.stet.requestRevision(p.alone, "Shorter, please.") },
  comment: { run: (p) => p.stet.comment(p.alone, "Why?") },
  withdraw: { run: (p) => p.stet.withdraw("a", [p.alone], "Not needed.") },
  group: { run: (p) => p.stet.group("a", p.items, "linked", "All of it", { reason: "They belong together." }) },
  ungroup: { run: (p) => p.stet.ungroup(p.linked.id) },
  "add a note": { run: (p) => p.stet.addNote("a", { file: "main.tex", fromLine: 6 }, "And this?") },
  "reply to a note": { run: (p) => p.stet.replyNote(p.note, "Yes.", "user") },
  "resolve a note": { run: (p) => p.stet.resolveNote(p.note) },
  "open a note again": { before: (p) => p.stet.resolveNote(p.note), run: (p) => p.stet.reopenNote(p.note) },
  "archive an agent": { run: (p) => p.stet.archiveAgent("a") },
};

describe("one step per operation", () => {
  for (const [name, op] of Object.entries(OPERATIONS))
    it(`${name}: all of its records, or none`, async () => {
      const p = await project();
      await op.before?.(p);
      const before = await records(p.stet);
      const batch = vi.spyOn(p.stet.store, "writeBatch").mockRejectedValueOnce(new Error("stopped"));
      await expect(op.run(p)).rejects.toThrow("stopped");
      // As this process sees them, and as another reads them.
      expect(await records(p.stet)).toEqual(before);
      expect(await records(await (p.stet.constructor as typeof Stet).open(p.repo))).toEqual(before);
      await op.run(p);
      expect(batch).toHaveBeenCalledTimes(2);
      expect((await records(p.stet)).events.length).toBeGreaterThanOrEqual(before.events.length);
      expect(await records(p.stet)).not.toEqual(before);
    });

  it("an operation sees what it has written, and a failure in it leaves nothing", async () => {
    const { stet, alone, linked } = await project();
    const before = await records(stet);
    const failing = stet.store.withLock(() =>
      stet.store.together(async () => {
        const it = (await stet.store.getItem(alone))!;
        it.note = "changed";
        await stet.store.putItem(it);
        await stet.store.deleteGroup(linked.id);
        expect((await stet.store.getItem(alone))!.note).toBe("changed");
        expect((await stet.store.items()).find((i) => i.id === alone)!.note).toBe("changed");
        expect((await stet.store.itemsReadOnly()).find((i) => i.id === alone)!.note).toBe("changed");
        expect(await stet.store.getGroup(linked.id)).toBeNull();
        await stet.store.putGroup(linked);
        expect(await stet.store.getGroup(linked.id)).not.toBeNull();
        throw new Error("stopped");
      }),
    );
    await expect(failing).rejects.toThrow("stopped");
    expect(await records(stet)).toEqual(before);
  });

  it("refuses what needs its records on disk first", async () => {
    const { stet } = await project();
    const inside = (fn: () => Promise<unknown>) => stet.store.withLock(() => stet.store.together(fn));
    await expect(inside(() => stet.store.writeBatch({}))).rejects.toThrow(/inside/);
    await expect(inside(() => stet.recoverInterrupted())).rejects.toThrow(/inside/);
  });
});
