import { describe, expect, it } from "vitest";
import { fuzzSeedRange } from "./fuzz-support.js";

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
