/** Many randomised rounds (see `fuzz.ts`): `FUZZ_N` seeds from `FUZZ_START` (60 from 1), or `FUZZ_SEED`. */
import { describe, expect, it } from "vitest";
import { hasJj, JJ_SCENARIOS, SCENARIOS } from "./fuzz.js";

const SEEDS = process.env.FUZZ_SEED
  ? [Number(process.env.FUZZ_SEED)]
  : Array.from({ length: Number(process.env.FUZZ_N ?? 60) }, (_, i) => i + Number(process.env.FUZZ_START ?? 1));

describe("randomised rounds", () => {
  for (const [name, run, skip] of [...SCENARIOS, ...JJ_SCENARIOS.map(([n, r]) => [n, r, !hasJj] as const)])
    it.skipIf(skip ?? false)(name, async () => {
      const bad: string[] = [];
      for (const seed of SEEDS) {
        const err = await run(seed);
        if (err) bad.push(err);
      }
      expect(bad).toEqual([]);
    });
});
