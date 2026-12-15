import { describe, it } from "vitest";
import { checkPdfSeed, checkPdfTypesettingSeed } from "./pdf-diff-fuzz.js";

describe("generated PDF word diffs", () => {
  for (let seed = 1; seed <= 24; seed++) it(`seed ${seed}`, () => checkPdfSeed(seed));
});

describe("generated PDF hyphenation, ligatures, punctuation and scripts", () => {
  for (let seed = 1; seed <= 24; seed++) it(`seed ${seed}`, () => checkPdfTypesettingSeed(seed));
});
