import { describe, it } from "vitest";
import { hasTypst, requireRenderers } from "./render-test-tools.js";
import { checkTypstAssetRenames, checkTypstSeed } from "./typst-fuzz.js";

requireRenderers(hasTypst ? [] : ["typst"]);

describe("generated Typst edits", () => {
  for (let seed = 1; seed <= 6; seed++) it(`seed ${seed} round-trips the files`, () => checkTypstSeed(seed));
  for (const seed of [1, 4]) it.skipIf(!hasTypst)(`seed ${seed} compiles before, after and after Undo`, () => checkTypstSeed(seed, true));
  it.skipIf(!hasTypst)("a real image rename and its chapter reference compile after accepting and undoing together", checkTypstAssetRenames);
});
