/** Many randomised rounds (see `fuzz.ts`): `FUZZ_N` seeds from `FUZZ_START` (60 from 1), or `FUZZ_SEED`. */
import { describe, expect, it } from "vitest";
import { hasJj, JJ_SCENARIOS, SCENARIOS } from "./fuzz.js";
import { fuzzSeedRange } from "./fuzz-support.js";
import { checkPdfSeed } from "./pdf-diff-fuzz.js";
import { checkTypstSeed } from "./typst-fuzz.js";

const { first, last } = fuzzSeedRange(process.env);
const scenarios = [
  ...SCENARIOS,
  ...JJ_SCENARIOS.map(([n, r]) => [n, r, !hasJj] as const),
  ["generated PDF word diffs", checkPdfSeed] as const,
  ["generated Typst edits", checkTypstSeed] as const,
];

describe("randomised rounds", () => {
  for (const [name, run, skip] of scenarios)
    it.skipIf(skip ?? false)(name, async () => {
      const bad: string[] = [];
      for (let seed = first; seed <= last; seed++) {
        try {
          const err = await run(seed);
          if (err) throw new Error(err);
        } catch (e) {
          bad.push(`${name}, seed ${seed}: ${String(e)}\nReplay: FUZZ_SEED=${seed} npm run test:perf -- packages/core/test/fuzz.perf.ts -t '${name}'`);
        }
      }
      console.log(`${name}: ran ${last - first + 1} seeds (${first}–${last})`);
      expect(bad).toEqual([]);
    });
});
