/** Setting up a folder that is part of a larger repository (release readiness 0d3e305). */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { StetExtension } from "../src/extension.js";
import { SetupWizard } from "../src/setup.js";
import { fake, Uri, workspace } from "./fake-vscode.js";

const dirs: string[] = [];
afterEach(() => {
  fake.reset();
  workspace.workspaceFolders = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("setting up a folder of a larger repository", () => {
  it("names the repository it would set up, and changes nothing when cancelled", async () => {
    const repo = mkdtempSync(join(tmpdir(), "stet-parent-"));
    dirs.push(repo);
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e.x", ...a], { cwd: repo });
    git("init", "-q");
    mkdirSync(join(repo, "manuscript"));
    writeFileSync(join(repo, "manuscript", "main.tex"), "\\documentclass{article}\n");
    writeFileSync(join(repo, "notes.txt"), "Mine.\n");
    git("add", "-A");
    git("commit", "-qm", "init");
    workspace.workspaceFolders = [{ name: "manuscript", uri: Uri.file(join(repo, "manuscript")) }];
    await new SetupWizard({} as StetExtension).setup();
    expect(fake.warnings.join("\n")).toMatch(/manuscript is a folder of the git repository stet-parent-/);
    expect(existsSync(join(repo, ".git", "stet"))).toBe(false);
  });
});
