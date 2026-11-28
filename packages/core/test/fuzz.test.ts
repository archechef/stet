/**
 * Randomised rounds (see `fuzz.ts`) in every test run: a few seeds, and those that found bugs.
 * - seed 60: two insertions at one place, the later one accepted first while a label renamed in
 *   the sentence before took the earlier one's context: it landed after the later one. And
 *   undoing both put them back in the wrong order, so the undo was refused.
 * - seed 221: an insertion and a deletion accepted at one place looked like an overlap, so the
 *   insertion after them couldn't be found.
 */
import { describe, expect, it } from "vitest";
import { acceptOneByOne, decideAndUndo, rejectOrUndoAll, SCENARIOS } from "./fuzz.js";

describe("randomised rounds", () => {
  it("seed 60: insertions at one place keep their order, accepted in any order and undone together", async () => {
    expect(await acceptOneByOne(60)).toBeNull();
    expect(await rejectOrUndoAll(60)).toBeNull();
  });

  it("seed 221: an insertion next to an accepted insertion and deletion at one place is found", async () => {
    expect(await acceptOneByOne(221)).toBeNull();
    expect(await decideAndUndo(221)).toBeNull();
  });

  for (const [name, run] of SCENARIOS)
    it(`${name} (seeds 1–6)`, async () => {
      const bad: string[] = [];
      for (let seed = 1; seed <= 6; seed++) {
        const err = await run(seed);
        if (err) bad.push(err);
      }
      expect(bad).toEqual([]);
    });
});
