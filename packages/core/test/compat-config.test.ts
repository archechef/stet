/**
 * The keys of `.git/stet/config.json`, pinned for 1.x (README, *Compatibility*): every key and its
 * type stays, and a config written with every key at its default still loads. Additions pass
 * (see `compat.ts`).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultConfig, validateConfig } from "../src/config.js";
import { expectBaseline, shape } from "./compat.js";

const BASELINE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "config-1x.json");

describe("the config keys, pinned for 1.x", () => {
  it("keeps every key and its type", () => {
    expectBaseline(BASELINE, { keys: shape(defaultConfig("main")) });
  });

  it("loads a config that spells out every default", () => {
    const cfg = defaultConfig("main");
    expect(validateConfig(structuredClone(cfg))).toEqual(cfg);
  });
});
