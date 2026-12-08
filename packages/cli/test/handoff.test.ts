/** What `stet agent new` says to do next, per kind of agent (usability review v0.25.0, P2). */
import { describe, expect, it } from "vitest";
import { agentHandoff } from "../src/handoff.js";

describe("the handoff after creating an agent workspace", () => {
  const w = "/p/.stet-agents/a";
  it("tells Claude and Codex users how to start their tool there, with its tools set up", () => {
    expect(agentHandoff("claude-code", w)).toMatch(/Claude desktop app.*\n.*cd "\/p\/.stet-agents\/a" && claude/);
    expect(agentHandoff("claude-code", w)).toContain("Stet tools automatically");
    const codex = agentHandoff("codex", w);
    expect(codex).toContain(`cd "${w}" && codex`);
    expect(codex).toContain("Stet tools automatically");
    expect(codex).not.toMatch(/Claude/);
  });

  it("tells any other agent where its instructions are and how to submit, promising no tools", () => {
    // `other` is also the default kind, as in the README's quick-start.
    const other = agentHandoff("other", w);
    expect(other).toContain("AGENTS.override.md");
    expect(other).toContain('stet submit -t "<title>" -m "<rationale>"');
    expect(other).toContain("stet feedback");
    expect(other).not.toMatch(/claude"|Claude desktop|Stet tools automatically/);
  });
});
