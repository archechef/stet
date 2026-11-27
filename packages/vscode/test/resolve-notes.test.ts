/** Resolve all notes: what it asks before resolving. */
import { describe, expect, it } from "vitest";
import { resolveNotesQuestion } from "../src/questions.js";

describe("Resolve all notes", () => {
  it("says how many notes, for which agents, and that History can reopen them", () => {
    const q = resolveNotesQuestion([
      { id: "N1", agent: "claude-1" },
      { id: "N2", agent: "codex-1" },
      { id: "N3", agent: "claude-1" },
    ]);
    expect(q.message).toBe("Resolve all 3 open notes?");
    expect(q.detail).toBe("Your notes for claude-1, codex-1. Resolved notes move to History, where you can reopen them.");
  });

  it("names a single note", () => {
    const q = resolveNotesQuestion([{ id: "N4", agent: "claude-1" }]);
    expect(q.message).toBe("Resolve note N4?");
    expect(q.detail).toBe("Your note for claude-1. Resolved notes move to History, where you can reopen them.");
  });
});
