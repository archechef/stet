/**
 * A sync that stopped after checking out the agent's workspace, before its record was written
 * (release readiness v1 and follow-up): the retry took Stet's own replay commit for an
 * unsubmitted commit of the agent's, and refused.
 */
import { describe, expect, it, vi } from "vitest";
import { Stet } from "../src/service.js";
import { edit, git, PAPER, read, setup } from "./helpers.js";

async function interrupted() {
  const { stet, repo } = await setup({ "main.tex": PAPER });
  const { worktree: wt } = await stet.newAgent("a");
  edit(wt, "main.tex", "effective in practice", "effective in real use");
  const [item] = (await stet.submit("a", { title: "t" })).items;
  // The reviewer's own commit: the agent's next sync replays its change onto it.
  edit(repo, "main.tex", "the problem", "the question");
  git(repo, "commit", "-qam", "mine");
  // The agent's record fails to save after the checkout (the second write of the sync).
  const put = stet.store.putAgent.bind(stet.store);
  let n = 0;
  const spy = vi.spyOn(stet.store, "putAgent").mockImplementation(async (a) => {
    if (++n === 2) throw new Error("disk full");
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
