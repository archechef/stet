/** Escape in the setup wizard and the project picker (usability review v0.25.0). */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Stet } from "@stet/core";
import { afterEach, describe, expect, it } from "vitest";
import { AgentCommands } from "../src/commands/agents.js";
import type { StetExtension } from "../src/extension.js";
import type { Project } from "../src/project.js";
import { SetupWizard } from "../src/setup.js";
import { fake, Uri, workspace } from "./fake-vscode.js";

const dirs: string[] = [];
afterEach(() => {
  fake.reset();
  workspace.workspaceFolders = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ext = () =>
  ({
    bundledCli: async () => null,
    discover: async () => undefined,
    allProjects: () => [],
    agents: { newAgent: async () => undefined },
  }) as unknown as StetExtension;

describe("Escape at setup's language question", () => {
  // Through a link too: git names the folder by its real path, and setup took it for a folder of a
  // larger repository (CI on macOS and Windows, v0.26.0).
  it.each(["its own path", "a link"])("comes before the first commit, so it leaves nothing done; setup again then finishes (opened by %s)", async (by) => {
    const top = mkdtempSync(join(tmpdir(), "stet-setup-"));
    dirs.push(top);
    const folder = join(top, "thesis");
    mkdirSync(folder);
    const dir = by === "a link" ? join(top, "link") : folder;
    if (dir !== folder) symlinkSync(folder, dir, process.platform === "win32" ? "junction" : "dir");
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.name", "T");
    git("config", "user.email", "t@e.x");
    writeFileSync(join(dir, "main.typ"), "= Thesis\n");
    writeFileSync(join(dir, "chapter.typ"), "= One\n");
    writeFileSync(join(dir, "old.tex"), "\\documentclass{article}\n");
    workspace.workspaceFolders = [{ name: "thesis", uri: Uri.file(dir) }];

    // Escape at "which language?": no commit, and no question about one.
    fake.quickPicks.push(undefined);
    fake.warningAnswers.push("Commit files");
    await new SetupWizard(ext()).setup();
    expect(fake.quickPickTitles[0]).toMatch(/which language is the project written in/);
    expect(() => git("rev-parse", "-q", "--verify", "HEAD")).toThrow();
    expect(fake.warnings.join("\n")).not.toContain("no commits yet");
    expect(fake.warnings.join("\n")).not.toContain("is a folder of the git repository");
    expect(fake.errors).toEqual([]);

    // Again, answered: the commit, and Stet set up in the language picked.
    fake.reset();
    fake.quickPicks.push({ id: "typst" });
    fake.warningAnswers.push("Commit files");
    await new SetupWizard(ext()).setup();
    expect(fake.errors).toEqual([]);
    expect(git("log", "--format=%s").trim()).toBe("Initial commit");
    expect((await (await Stet.open(dir)).config()).language).toBe("typst");
  });
});

describe('Escape at "Which project?"', () => {
  it("ends New agent workspace quietly, without telling the user to set up Stet", async () => {
    const two = [
      { name: "a", mainPath: "/a" },
      { name: "b", mainPath: "/b" },
    ] as unknown as Project[];
    const e = { allProjects: () => two, agentOf: null } as unknown as StetExtension & { setupWizard: SetupWizard };
    e.setupWizard = new SetupWizard(e);
    fake.quickPicks.push(undefined);
    await new AgentCommands(e).newAgent();
    expect(fake.quickPickTitles).toEqual(["Which project?"]);
    expect(fake.notifications).toEqual([]);
    // No project at all: that is when to say so.
    const none = { allProjects: () => [], agentOf: null } as unknown as StetExtension & { setupWizard: SetupWizard };
    none.setupWizard = new SetupWizard(none);
    await new AgentCommands(none).newAgent();
    expect(fake.notifications).toEqual(["Set up Stet for this project first."]);
  });
});
