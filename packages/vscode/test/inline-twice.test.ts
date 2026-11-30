/** Two agents proposing the same fix at one place: its new text is shown once ("laidlaid"). */
import { describe, expect, it } from "vitest";
import type * as vscode from "vscode";
import { once } from "../src/editor.js";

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
