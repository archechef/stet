/** Many randomised rounds (see `fuzz.ts`): `FUZZ_N` seeds from `FUZZ_START` (60 from 1), or `FUZZ_SEED` (`FUZZ_SKIP`: without some of its edits). */
import { describe, expect, it } from "vitest";
import { hasJj, JJ_SCENARIOS, SCENARIOS } from "./fuzz.js";
import { fuzzSeedRange, runFuzz } from "./fuzz-support.js";
import { checkPdfSeed, checkPdfTypesettingSeed } from "./pdf-diff-fuzz.js";
import { hasTypst } from "./render-test-tools.js";
import { checkTypstSeed } from "./typst-fuzz.js";

const { first, last } = fuzzSeedRange(process.env);
const scenarios = [
  ...SCENARIOS,
  ...JJ_SCENARIOS.map(([n, r]) => [n, r, !hasJj] as const),
  ["generated PDF word diffs", checkPdfSeed] as const,
  ["generated PDF hyphenation, ligatures, punctuation and scripts", checkPdfTypesettingSeed] as const,
  ["generated Typst edits", (seed: number) => checkTypstSeed(seed, hasTypst)] as const,
];

describe("randomised rounds", () => {
  for (const [name, run, skip] of scenarios)
    it.skipIf(skip ?? false)(name, async () => {
      const bad: string[] = [];
      for (let seed = first; seed <= last; seed++) {
        const failure = await runFuzz(name, seed, run);
        if (failure) bad.push(failure);
      }
      console.log(`${name}: ran ${last - first + 1} seeds (${first}–${last})`);
      expect(bad).toEqual([]);
    });
});
