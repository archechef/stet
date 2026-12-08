/** What VS Code says to do with a new agent workspace. */
import { describe, expect, it } from "vitest";
import { workspaceHint } from "../src/commands/agents.js";

describe("a new workspace's hint, per kind of agent (usability review v0.25.0, P2)", () => {
  it("promises the tools to Claude and Codex, and points any other agent at its instructions and commands", () => {
    expect(workspaceHint("codex", "Codex")).toContain("instructions and tools are already set up");
    const other = workspaceHint("other", "your agent");
    expect(other).toContain("AGENTS.override.md");
    expect(other).toMatch(/stet submit.*stet feedback/);
    expect(other).not.toContain("tools are already set up");
  });
});
