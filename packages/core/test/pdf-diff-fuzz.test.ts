import { describe, it } from "vitest";
import { checkPdfSeed } from "./pdf-diff-fuzz.js";

describe("generated PDF word diffs", () => {
  for (let seed = 1; seed <= 24; seed++) it(`seed ${seed}`, () => checkPdfSeed(seed));
});
