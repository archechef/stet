/** The plain diff of a whole-file change that isn't UTF-8 text (release readiness 0d3e305, P1). */
import { describe, expect, it } from "vitest";
import { binarySide } from "../src/commands/navigation.js";
import { itemLabel, itemSpoken } from "../src/rows.js";
import { makeItem } from "./fixtures.js";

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

  it("says a rename is one, with both names, and whether the bytes changed too (follow-up testing cdb7007)", () => {
    const old = "1".repeat(40);
    const neu = "2".repeat(40);
    const same = { file: "figs/new.png", oldFile: "figs/old.png", oldBlob: old, newBlob: old };
    expect(binarySide(same, false)).toBe(
      "(binary file figs/old.png → figs/new.png, renamed, its contents unchanged: current name figs/old.png, version 111111111111)",
    );
    expect(binarySide(same, true)).toBe(
      "(binary file figs/old.png → figs/new.png, renamed, its contents unchanged: proposed name figs/new.png, version 111111111111)",
    );
    const replaced = { ...same, newBlob: neu };
    expect(binarySide(replaced, true)).toMatch(/renamed and replaced: .*version 222222222222/);
    expect(binarySide(replaced, false)).toMatch(/renamed and replaced: .*version 111111111111/);
    const row = (x: typeof same) => makeItem("1.2", { ...x, kind: "binary" });
    expect(itemLabel(row(same))).toBe("2  rename figs/old.png → figs/new.png (binary)");
    expect(itemLabel(row(replaced))).toBe("2  rename figs/old.png → figs/new.png and replace it (binary)");
    expect(itemSpoken(row(same))).toContain("rename figs/old.png to figs/new.png, binary file");
    expect(itemLabel(makeItem("1.2", { file: "a.png", kind: "binary", oldBlob: old, newBlob: neu }))).toBe("2  binary a.png");
  });
});
