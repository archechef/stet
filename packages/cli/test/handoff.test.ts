/** What `stet agent new` says to do next, per kind of agent (usability review v0.25.0, P2). */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentHandoff, stetCommand } from "../src/handoff.js";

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

  it("names this Stet as it was started where `stet` isn't on the PATH (follow-up testing cdb7007)", () => {
    const dir = mkdtempSync(join(tmpdir(), "stet-path-"));
    try {
      const self = { command: process.execPath, args: ["/my tools/stet-1.mjs"] };
      const PATH = ["/nowhere", dir].join(delimiter);
      expect(stetCommand(self, { PATH })).toBe('node "/my tools/stet-1.mjs"');
      expect(stetCommand({ command: "/opt/node", args: ["/t/stet.mjs"] }, { PATH })).toBe("/opt/node /t/stet.mjs");
      const other = agentHandoff("other", w, stetCommand(self, { PATH }));
      expect(other).toContain('node "/my tools/stet-1.mjs" submit -t "<title>"');
      expect(other).toContain('node "/my tools/stet-1.mjs" feedback');
      const bin = join(dir, process.platform === "win32" ? "stet.cmd" : "stet");
      writeFileSync(bin, "");
      chmodSync(bin, 0o755);
      expect(stetCommand(self, { PATH })).toBe("stet");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
