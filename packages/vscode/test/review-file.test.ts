/** Diff whole file: its title's counts, and a file with no change of its text (follow-up testing cdb7007). */
import type { Item } from "@stet/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewCommands } from "../src/commands/review.js";
import type { StetExtension } from "../src/extension.js";
import { reviewCount } from "../src/questions.js";
import { commands, fake, Uri } from "./fake-vscode.js";
import { makeItem } from "./fixtures.js";

beforeEach(() => fake.reset());
afterEach(() => vi.restoreAllMocks());

function setup(items: Item[], skipped: string[] = [], unplaced: string[] = []) {
  const opened: unknown[][] = [];
  vi.spyOn(commands, "executeCommand").mockImplementation(async (...a) => void opened.push(a));
  const diffs: unknown[] = [];
  const p = {
    mainPath: "/p",
    name: "p",
    relPath: (u: Uri) => u.fsPath.slice(3),
    fileUri: (f: string) => Uri.file(`/p/${f}`),
    snapshot: { items },
    stet: { reviewOf: async () => ({ skipped: [...skipped, ...unplaced], unplaced }) },
  };
  const ext = {
    allProjects: () => [p],
    projectFor: () => p,
    navigation: { currentText: async () => "", diffLeft: () => Uri.file("/p/left"), columnFor: () => 1, showDiff: async (r: unknown) => void diffs.push(r) },
  } as unknown as StetExtension;
  return { review: new ReviewCommands(ext), opened, diffs };
}

describe("Diff whole file", () => {
  it("counts in its title what it shows, and what it leaves out", async () => {
    const three = ["1.1", "2.1", "2.2"].map((id) => makeItem(id, { file: "main.md" }));
    const all = setup(three);
    await all.review.reviewFile(Uri.file("/p/main.md"));
    expect(all.opened[0]![3]).toMatch(/yours ↔ 3 proposed changes \(editable\)$/);
    const two = setup(three, ["2.1"]);
    await two.review.reviewFile(Uri.file("/p/main.md"));
    expect(two.opened[0]![3]).toMatch(/yours ↔ 2 of 3 proposed changes shown · 1 overlapping \(editable\)$/);
    expect(reviewCount(4, 1, 1)).toBe("2 of 4 proposed changes shown · 1 overlapping · 1 not found");
  });

  it("opens the diff of a file that is only added, not a message that it has no changes", async () => {
    const t = setup([makeItem("1.4", { file: "sections/appendix.typ", kind: "add-file" })]);
    await t.review.reviewFile(Uri.file("/p/sections/appendix.typ"));
    expect(t.diffs).toEqual([{ path: "/p", id: "1.4" }]);
    expect(fake.notifications).toEqual([]);
    // Decided already: nothing left to show.
    const done = setup([makeItem("1.4", { file: "sections/appendix.typ", kind: "add-file", status: "accepted" })]);
    await done.review.reviewFile(Uri.file("/p/sections/appendix.typ"));
    expect(done.diffs).toEqual([]);
    expect(fake.notifications[0]).toContain("has no pending changes");
  });
});
