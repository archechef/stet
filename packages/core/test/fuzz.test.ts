/**
 * Randomised rounds (see `fuzz.ts`) in every test run: a few seeds, and those that found bugs.
 * - seed 60: two insertions at one place, the later one accepted first while a label renamed in
 *   the sentence before took the earlier one's context: it landed after the later one. And
 *   undoing both put them back in the wrong order, so the undo was refused.
 * - seed 221: an insertion and a deletion accepted at one place looked like an overlap, so the
 *   insertion after them couldn't be found.
 */
import { describe, expect, it } from "vitest";
import { acceptOneByOne, decideAndUndo, hasJj, JJ_SCENARIOS, rejectOrUndoAll, SCENARIOS } from "./fuzz.js";

describe("randomised rounds", () => {
  it("seed 60: insertions at one place keep their order, accepted in any order and undone together", async () => {
    expect(await acceptOneByOne(60)).toBeNull();
    expect(await rejectOrUndoAll(60)).toBeNull();
  });

  it("seed 221: an insertion next to an accepted insertion and deletion at one place is found", async () => {
    expect(await acceptOneByOne(221)).toBeNull();
    expect(await decideAndUndo(221)).toBeNull();
  });

  // One test per seed: six seeds under one time limit timed out on a loaded Windows runner without
  // saying which seed was running, so a slow runner and a hanging seed looked alike.
  for (const [name, run, skip] of [...SCENARIOS, ...JJ_SCENARIOS.map(([n, r]) => [n, r, !hasJj] as const)])
    describe.skipIf(skip ?? false)(name, () => {
      for (let seed = 1; seed <= 6; seed++)
        it(`seed ${seed}`, async () => {
          expect(await run(seed)).toBeNull();
        });
    });
});
