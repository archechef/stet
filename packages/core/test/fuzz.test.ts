/**
 * Randomised rounds (see `fuzz.ts`) in every test run: a few seeds, and those that found bugs.
 * - seed 60: two insertions at one place, the later one accepted first while a label renamed in
 *   the sentence before took the earlier one's context: it landed after the later one. And
 *   undoing both put them back in the wrong order, so the undo was refused.
 * - seed 221: an insertion and a deletion accepted at one place looked like an overlap, so the
 *   insertion after them couldn't be found.
 * - seed 279 (a moving review base): the agent's second round swapped two paragraphs back where
 *   one had been proposed moved; the new item merged an insertion and a deletion at one place in
 *   the wrong order and carried a second \end{document}.
 * - seed 218 (a moving review base): an insertion where a paragraph moved away from, accepted
 *   after the move, went where the paragraph went.
 * - seed 252 (two agents): the same with undo: a change next to an accepted one couldn't be found
 *   as accepted, so undoing it was refused.
 * - seed 381 (a moving review base): a check too strict, not a bug: the reviewer edited a
 *   paragraph the agent moved, and the move's other half, linked with it, is refused.
 * - seeds 5100037 and 9200544 (two agents): a word accepted next to an accepted change, in the paragraph after
 *   which another had moved, was changed in the moved paragraph, in another sentence.
 * - seeds 40 and 41 (a word's place): its sentence deleted by the reviewer, the word was found in
 *   another sentence, and accepting would have changed it there.
 * - seed 5200112 (two agents): paragraphs of two agents at one spot, a line break apart, went in
 *   the wrong way round, and undoing one was refused.
 * - seeds 29, 58, 88 and 93 (mixed decisions): linked changes rejected one after the other were undone together.
 * - seeds 8020285 and 8010577 (mixed decisions): undoing a rejection that asked for a revision of
 *   the rest also took back the reviewer's own, earlier request.
 */
import { describe, expect, it } from "vitest";
import { acceptOneByOne, decideAndUndo, hasJj, JJ_SCENARIOS, mixedDecisions, movingBase, rejectOrUndoAll, SCENARIOS, twoAgents, wordPlaces } from "./fuzz.js";

describe("randomised rounds", () => {
  it("seed 60: insertions at one place keep their order, accepted in any order and undone together", async () => {
    expect(await acceptOneByOne(60)).toBeNull();
    expect(await rejectOrUndoAll(60)).toBeNull();
  });

  it("seed 221: an insertion next to an accepted insertion and deletion at one place is found", async () => {
    expect(await acceptOneByOne(221)).toBeNull();
    expect(await decideAndUndo(221)).toBeNull();
  });

  for (const seed of [279, 218, 381])
    it(`seed ${seed}: a review base that moves between rounds`, async () => {
      expect(await movingBase(seed)).toBeNull();
    });

  for (const seed of [252, 5100037, 5200112, 9200544])
    it(`seed ${seed}: two agents, decisions undone next to accepted changes`, async () => {
      expect(await twoAgents(seed)).toBeNull();
    });

  for (const seed of [40, 41])
    it(`seed ${seed}: a word's change after its sentence was deleted`, async () => {
      expect(await wordPlaces(seed)).toBeNull();
    });

  for (const seed of [29, 58, 88, 93, 8020285, 8010577])
    it(`seed ${seed}: every kind of decision and undo mixed`, async () => {
      expect(await mixedDecisions(seed)).toBeNull();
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
