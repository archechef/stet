/** The short Edit & accept box saves wording against what it opened with (bug hunt v0.22.2, P2). */
import { StetError } from "@stet/core";
import { describe, expect, it } from "vitest";
import { saveBoxWording } from "../src/wording.js";

/** A change's stored wording, with `setDraft`'s refusal of an older baseline. */
function store(draft: string) {
  const calls: (string | undefined)[] = [];
  return {
    calls,
    get draft() {
      return draft;
    },
    async setDraft(_id: string, text: string, expected?: string) {
      calls.push(expected);
      if (expected !== undefined && expected !== draft) throw new StetError("changed in another view", { code: "scope_changed" });
      draft = text;
      return true;
    },
  };
}

describe("the short Edit & accept box", () => {
  it("passes the wording it opened with, and saves when nothing changed since", async () => {
    const s = store("effective in real use");
    const kept: string[] = [];
    await expect(saveBoxWording(s, "1.1", "effective in daily use", "effective in real use", async (t) => void kept.push(t))).resolves.toBe(true);
    expect(s.calls).toEqual(["effective in real use"]);
    expect(s.draft).toBe("effective in daily use");
    expect(kept).toEqual([]);
  });

  it("doesn't overwrite wording saved in another view meanwhile, and keeps what was typed", async () => {
    const s = store("effective in real use");
    const opened = s.draft;
    await s.setDraft("1.1", "newer wording from the Review file"); // saved in another view while the box is open
    const kept: string[] = [];
    await expect(saveBoxWording(s, "1.1", "the box's wording", opened, async (t) => void kept.push(t))).rejects.toThrow(/on the clipboard/);
    expect(s.draft).toBe("newer wording from the Review file");
    expect(kept).toEqual(["the box's wording"]);
  });

  it("passes other errors on, keeping nothing", async () => {
    const kept: string[] = [];
    const failing = { setDraft: async () => Promise.reject(new Error("disk full")) };
    await expect(saveBoxWording(failing, "1.1", "x", "y", async (t) => void kept.push(t))).rejects.toThrow("disk full");
    expect(kept).toEqual([]);
  });
});
