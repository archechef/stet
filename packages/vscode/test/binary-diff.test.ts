/** The plain diff of a whole-file change that isn't UTF-8 text (release readiness 0d3e305, P1). */
import { describe, expect, it } from "vitest";
import { binarySide } from "../src/commands/navigation.js";

describe("a whole-file change that isn't UTF-8 text, in the diff", () => {
  it("shows text with bytes that aren't UTF-8, the bytes marked and invisible characters shown", () => {
    const item = { file: "README.md", oldBlob: "a".repeat(40), newBlob: "b".repeat(40), shownText: { old: "Caf⟨0xE9⟩\n", new: "Caf⟨0xE9⟩ au lait‮\n" } };
    expect(binarySide(item, false)).toMatch(/Not UTF-8 text.*\n\nCaf⟨0xE9⟩\n$/s);
    expect(binarySide(item, true)).toContain("Caf⟨0xE9⟩ au lait⟨U+202E⟩");
    expect(binarySide(item, true)).not.toContain("binary file");
  });

  it("says whether a binary file is added, deleted or replaced, and which version a side is", () => {
    const old = "1".repeat(40);
    const neu = "2".repeat(40);
    expect(binarySide({ file: "fig.png", oldBlob: old, newBlob: neu }, true)).toBe("(binary file fig.png, replaced: proposed version 222222222222)");
    expect(binarySide({ file: "fig.png", oldBlob: old, newBlob: neu }, false)).toBe("(binary file fig.png, replaced: current version 111111111111)");
    expect(binarySide({ file: "fig.png", oldBlob: null, newBlob: neu }, false)).toBe("(binary file fig.png: not there before)");
    expect(binarySide({ file: "fig.png", oldBlob: old, newBlob: null }, true)).toBe("(binary file fig.png: deleted)");
  });
});
