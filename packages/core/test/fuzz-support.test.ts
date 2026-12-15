import { describe, expect, it } from "vitest";
import { fuzzRun, fuzzSeedRange, fuzzSkip, runFuzz } from "./fuzz-support.js";

describe("extended fuzz seed selection", () => {
  it("runs a nonempty default range and can replay seed zero", () => {
    expect(fuzzSeedRange({})).toEqual({ first: 1, last: 60 });
    expect(fuzzSeedRange({ FUZZ_N: "4", FUZZ_START: "0" })).toEqual({ first: 0, last: 3 });
    expect(fuzzSeedRange({ FUZZ_SEED: "0" })).toEqual({ first: 0, last: 0 });
  });

  it.each(["0", "-1", "1.5", "NaN", ""])("rejects FUZZ_N=%j", (FUZZ_N) => {
    expect(() => fuzzSeedRange({ FUZZ_N })).toThrow(/FUZZ_N must be an integer/);
  });

  it("rejects invalid replay seeds and overflow at the end of a range", () => {
    expect(() => fuzzSeedRange({ FUZZ_SEED: "banana" })).toThrow(/FUZZ_SEED must be an integer/);
    expect(() => fuzzSeedRange({ FUZZ_START: "-2" })).toThrow(/FUZZ_START must be an integer/);
    expect(() => fuzzSeedRange({ FUZZ_START: "4294967295", FUZZ_N: "2" })).toThrow(/above 4294967295/);
  });
});

describe("a failing seed", () => {
  // Five edits, of which the second and the fourth together fail.
  const scenario = () => {
    const run = fuzzRun()!;
    const made = [1, 2, 3, 4, 5].filter((n) => !run.skip.has(n));
    run.edits = 5;
    return made.includes(2) && made.includes(4) ? `failed with ${made.join(" ")}` : null;
  };

  it("is cut down to the edits it takes, and says how to replay it", async () => {
    const failure = await runFuzz("a name", 7, scenario, {});
    expect(failure).toContain("seed 7: failed with 1 2 3 4 5");
    expect(failure).toContain("without edits 1,3,5: failed with 2 4");
    expect(failure).toContain("FUZZ_SKIP=1,3,5 FUZZ_SEED=7 ");
  });

  it("replays without the edits named, and refuses anything else there", async () => {
    expect(await runFuzz("a name", 7, scenario, { FUZZ_SKIP: "2" })).toBeNull();
    expect([...fuzzSkip({ FUZZ_SKIP: "1,3" })]).toEqual([1, 3]);
    expect(() => fuzzSkip({ FUZZ_SKIP: "x" })).toThrow(/FUZZ_SKIP must be edit numbers/);
  });
});
