/** Two agents proposing the same fix at one place: its new text is shown once ("laidlaid"). */
import { describe, expect, it } from "vitest";
import type * as vscode from "vscode";
import { alternatives, once } from "../src/editor.js";

// The fake vscode module has no Position: `once` reads only the line and character.
const pos = (line: number, character: number) => ({ line, character }) as vscode.Position;

describe("new text shown inline", () => {
  it("is shown once for the same text at the same place", () => {
    const at = pos(4081, 2);
    const shown = once([
      { at, text: "laid", id: "159.7" },
      { at: pos(4081, 2), text: "laid", id: "160.3" },
      { at, text: "lain", id: "161.1" },
      { at: pos(4081, 9), text: "laid", id: "161.2" },
    ]);
    expect(shown.map((s) => s.id)).toEqual(["159.7", "161.1", "161.2"]);
  });
});

describe("competing proposals shown inline (follow-up testing cdb7007)", () => {
  const ins = (id: string, text: string, a: number, b: number, at = b) => ({
    id,
    text,
    at: pos(3, at),
    span: { start: pos(3, a), end: pos(3, b) },
  });
  const texts = (...l: ReturnType<typeof ins>[]) => alternatives(l, 80).map((x) => x.text);

  it("say whose each is, kept apart", () => {
    expect(texts(ins("1.1", "efficient", 4, 9), ins("2.1", "reliable", 4, 9))).toEqual(["1.1: efficient", " · 2.1: reliable"]);
    expect(texts(ins("1.1", "efficient", 4, 9), ins("2.1", "reliable", 4, 9), ins("3.1", "quick", 4, 9))).toEqual([
      "1.1: efficient",
      " · 2.1: reliable",
      " · 3.1: quick",
    ]);
    // Overlapping, each shown after its own words.
    expect(texts(ins("1.1", "efficient", 4, 9), ins("2.1", "a reliable tool", 4, 14))).toEqual(["1.1: efficient", "2.1: a reliable tool"]);
  });

  it("aren't labelled where nothing competes: one change, changes side by side, the same text twice", () => {
    expect(texts(ins("1.1", "efficient", 4, 9), ins("2.2", "tools", 10, 14))).toEqual(["efficient", "tools"]);
    expect(texts(ins("1.1", "efficient", 4, 9), ins("1.1", "and quick", 4, 9, 6))).toEqual(["efficient", "and quick"]);
    expect(texts(ins("1.1", "laid", 4, 9), ins("2.1", "laid", 4, 9))).toEqual(["laid"]);
  });

  it("stay within the length there is for inline text", () => {
    const long = alternatives([ins("1.1", "x".repeat(60), 4, 9), ins("2.1", "y".repeat(60), 4, 9)], 43);
    for (const l of long) expect(l.text.length).toBeLessThanOrEqual(43);
  });
});
