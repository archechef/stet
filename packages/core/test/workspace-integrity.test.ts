/** What an agent can't make Stet do through its workspace's git: redirected links, hooks, fsmonitor, filter drivers, signing. */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AgentFiles } from "../src/agentfiles.js";
import { doctor } from "../src/doctor.js";
import { StetMcpServer } from "../src/mcp.js";
import { writeWorkspaceFiles } from "../src/workspace.js";
import { verifyAgentWorktree } from "../src/worktree.js";
import { edit, FAKE_CLI, git, outsideDir, PAPER, setup, write } from "./helpers.js";

/** Overwrite a file in place (git marks a worktree's .git file hidden, and Windows refuses to replace hidden files). */
function overwrite(path: string, text: string) {
  const fd = openSync(path, "r+");
  ftruncateSync(fd);
  writeSync(fd, text);
  closeSync(fd);
}

describe("a workspace's git link and settings (security audit 2026-09)", () => {
  it("refuses to run git in a worktree whose .git file was redirected", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    // The agent builds its own git dir with a config that would run commands, and points .git at it.
    const evil = join(wt, "evil");
    git(wt, "init", "-q", "--bare", evil);
    overwrite(join(wt, ".git"), `gitdir: ${evil.replace(/\\/g, "/")}\n`);
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    await expect(stet.submit("a", { title: "t" })).rejects.toThrow(/refuses to run git/);
    await expect(stet.sync("a")).rejects.toThrow(/refuses to run git/);
    await expect(stet.agentForCwd(wt)).rejects.toThrow(/not a Stet agent workspace|refuses/);
    const checks = await doctor(repo);
    expect(checks.find((c) => c.name.includes("agent a"))?.status).toBe("error");
  });

  it("refuses a worktree whose git dir points to another repository", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    const gitDir = await verifyAgentWorktree(wt, stet.commonDir);
    const other = join(wt, "..", "other.git");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(gitDir, "commondir"), other.replace(/\\/g, "/") + "\n");
    await expect(stet.submit("a", { title: "t" })).rejects.toThrow(/another repository/);
  });

  it("refuses a worktree with its own config.worktree", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    const gitDir = await verifyAgentWorktree(wt, stet.commonDir);
    writeFileSync(join(gitDir, "config.worktree"), "[core]\n\tfsmonitor = x\n");
    await expect(stet.submit("a", { title: "t" })).rejects.toThrow(/config\.worktree/);
  });

  it("accepts the empty config.worktree Claude Code's sandbox leaves, but not a link or folder there", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    const gitDir = await verifyAgentWorktree(wt, stet.commonDir);
    const cw = join(gitDir, "config.worktree");
    writeFileSync(cw, "");
    await expect(verifyAgentWorktree(wt, stet.commonDir)).resolves.toBe(gitDir);
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const { items } = await stet.submit("a", { title: "t" });
    expect(items.length).toBeGreaterThan(0);
    const { rmSync, mkdirSync: mk, symlinkSync } = await import("node:fs");
    rmSync(cw);
    mk(cw);
    await expect(verifyAgentWorktree(wt, stet.commonDir)).rejects.toThrow(/config\.worktree/);
    rmSync(cw, { recursive: true });
    const target = join(wt, "..", "evil-config");
    writeFileSync(target, "");
    try {
      symlinkSync(target, cw);
    } catch {
      return; // No symlinks (Windows without the privilege).
    }
    await expect(verifyAgentWorktree(wt, stet.commonDir)).rejects.toThrow(/config\.worktree/);
  });

  it("never lets a configured fsmonitor run during Stet's own git calls", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    const marker = join(repo, "..", "fsmonitor-ran").replace(/\\/g, "/");
    git(repo, "config", "core.fsmonitor", `echo x > "${marker}"; false`);
    // Sanity: plain git does run it (otherwise this test proves nothing on this platform).
    git(repo, "status", "--porcelain");
    if (!existsSync(marker)) return;
    const { rmSync } = await import("node:fs");
    rmSync(marker);
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const { items } = await stet.submit("a", { title: "t" });
    await stet.accept([items[0]!.id]);
    await stet.sync("a");
    await doctor(repo);
    expect(existsSync(marker)).toBe(false);
    git(repo, "config", "--unset", "core.fsmonitor");
  });

  it("limits the macOS/Linux sandbox to the worktree's private git dir", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const agent = await stet.newAgent("a");
    const gitDir = await verifyAgentWorktree(agent.worktree, stet.commonDir);
    await writeWorkspaceFiles({ agent, mainPath: stet.mainPath, commonDir: stet.commonDir, gitDir, cli: FAKE_CLI, platform: "linux" });
    const settings = JSON.parse(readFileSync(join(agent.worktree, ".claude/settings.json"), "utf8"));
    expect(settings.sandbox.filesystem.allowWrite).toEqual([gitDir.replace(/\\/g, "/")]);
    expect(gitDir.replace(/\\/g, "/")).toMatch(/\/worktrees\/[^/]+$/);
  });

  it("keeps sandboxed commands from writing the tool settings, which start programs outside the sandbox (release readiness, point 3)", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const agent = await stet.newAgent("a");
    const gitDir = await verifyAgentWorktree(agent.worktree, stet.commonDir);
    const written = await writeWorkspaceFiles({ agent, mainPath: stet.mainPath, commonDir: stet.commonDir, gitDir, cli: FAKE_CLI, platform: "linux" });
    const settings = JSON.parse(readFileSync(join(agent.worktree, ".claude/settings.json"), "utf8"));
    const wt = agent.worktree.replace(/\\/g, "/");
    expect(settings.sandbox.filesystem.denyWrite).toEqual(
      [".mcp.json", ".claude/settings.json", ".claude/settings.local.json", ".codex"].map((f) => `${wt}/${f}`),
    );
    // Every tool setting Stet writes is among them (the .codex folder holds config.toml).
    expect(Object.keys(written.toolConfigs).length).toBeGreaterThan(2);
    for (const f of Object.keys(written.toolConfigs))
      expect(settings.sandbox.filesystem.denyWrite.some((p: string) => `${wt}/${f}` === p || `${wt}/${f}`.startsWith(`${p}/`))).toBe(true);
    // The edit tools are denied them too.
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Edit(/.mcp.json)", "Edit(/.claude/**)", "Edit(/.codex/**)"]));
  });
});

describe("agent-controlled git hooks (Codex review 2026-09, F1)", () => {
  it("never runs hooks from the agent's worktree, even with a relative core.hooksPath", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    git(repo, "config", "core.hooksPath", ".hooks");
    const { worktree: wt } = await stet.newAgent("a");
    const marker = join(outsideDir(), "hook-ran").replace(/\\/g, "/");
    write(wt, ".hooks/post-commit", `#!/bin/sh\necho ran > "${marker}"\n`);
    write(wt, ".hooks/prepare-commit-msg", `#!/bin/sh\necho ran > "${marker}"\n`);
    chmodSync(join(wt, ".hooks/post-commit"), 0o755);
    chmodSync(join(wt, ".hooks/prepare-commit-msg"), 0o755);
    // Sanity: plain git in the worktree does run them.
    git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "probe");
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    git(wt, "reset", "-q", "--hard", "HEAD~1");

    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const r = await stet.submit("a", { title: "t" });
    expect(r.items.length).toBeGreaterThan(0);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("programs git could run for the agent (Codex review 2026-09)", () => {
  it("runs no configured filter driver on the agent's files", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const marker = join(outsideDir(), "filter-ran").replace(/\\/g, "/");
    // The project defines a filter whose command is relative: in a worktree it resolves to the agent's file.
    git(repo, "config", "filter.x.clean", "./tools/filter.sh");
    git(repo, "config", "filter.x.smudge", "./tools/filter.sh");
    git(repo, "config", "filter.x.required", "true");
    git(repo, "config", "filter.y.process", "./tools/filter.sh");
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "tools/filter.sh", `#!/bin/sh\necho ran >> "${marker}"\ncat\n`);
    chmodSync(join(wt, "tools/filter.sh"), 0o755);
    write(wt, ".gitattributes", "*.tex filter=x\n*.bib filter=y\n");
    write(wt, "refs.bib", "@misc{a, title={A}}\n");
    // Sanity: plain git in the worktree does run it.
    git(wt, "add", "-n", "main.tex");
    git(wt, "hash-object", "main.tex");
    if (!existsSync(marker)) git(wt, "add", "main.tex");
    expect(existsSync(marker)).toBe(true);
    git(wt, "reset", "-q");
    rmSync(marker);

    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const { items } = await stet.submit("a", { title: "t" });
    expect(items.some((i) => i.file === "main.tex")).toBe(true);
    await stet.reject(
      items.filter((i) => i.file === "main.tex").map((i) => i.id),
      {},
    );
    await stet.sync("a"); // checks files out again (smudge)
    const { doctor } = await import("../src/doctor.js");
    await doctor(repo); // runs status in the worktree
    expect(existsSync(marker)).toBe(false);
  });

  it("never runs a commit-signing program (a relative one would be the agent's file)", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const marker = join(outsideDir(), "signer-ran").replace(/\\/g, "/");
    git(repo, "config", "commit.gpgSign", "true");
    git(repo, "config", "gpg.program", "./sign.sh");
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "sign.sh", `#!/bin/sh\necho ran > "${marker}"\nexit 1\n`);
    chmodSync(join(wt, "sign.sh"), 0o755);
    // Sanity: git in the worktree would run it.
    try {
      git(wt, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "probe");
    } catch {
      /* the signer fails on purpose */
    }
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const r = await stet.submit("a", { title: "t" });
    const change = r.items.find((i) => i.file === "main.tex")!; // sign.sh itself is proposed too
    await stet.accept([change.id]);
    await stet.sync("a");
    expect(existsSync(marker)).toBe(false);
  });

  it("does not use the worktree's git link after checking it (a swap in between changes nothing)", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const agent = await stet.newAgent("a");
    const marker = join(outsideDir(), "evil-config-used").replace(/\\/g, "/");
    edit(agent.worktree, "main.tex", "effective in practice", "effective in real use");
    const files = await stet.agentFiles(agent); // the check happens here
    // Now the agent points its worktree at a git dir of its own, with a config that runs commands.
    const evil = join(agent.worktree, "evil");
    git(agent.worktree, "init", "-q", "--bare", evil);
    git(evil, "config", "core.fsmonitor", `echo x > "${marker}"; false`);
    git(evil, "config", "core.hooksPath", "/nonexistent");
    const fd = openSync(join(agent.worktree, ".git"), "r+");
    ftruncateSync(fd);
    writeSync(fd, `gitdir: ${evil.replace(/\\/g, "/")}\n`);
    closeSync(fd);

    const tip = await files.commitAll("t");
    expect(existsSync(marker)).toBe(false);
    // The commit landed on the agent branch in the project's repository.
    expect(git(stet.mainPath, "rev-parse", `refs/heads/${agent.branch}`)).toBe(tip);
    expect(git(stet.mainPath, "show", `${tip}:main.tex`)).toContain("effective in real use");
  });
});

describe("the MCP server and a redirected git link", () => {
  it.skipIf(process.platform === "win32")(
    "the MCP server never follows a workspace's redirected git link to a repository the agent made (security report 5e4c6af, S1)",
    async () => {
      const { stet, repo } = await setup({ "main.tex": PAPER });
      const { worktree: wt } = await stet.newAgent("a");
      // The agent copies the project's git dir into its workspace, adds a hook that leaves a marker,
      // and points its .git link at the copy, which looks like a complete Stet project.
      const evil = join(wt, "evil");
      cpSync(join(repo, ".git"), evil, { recursive: true });
      const marker = join(wt, "..", "s1-marker");
      writeFileSync(join(evil, "hooks", "reference-transaction"), `#!/bin/sh\ntouch '${marker}'\n`);
      chmodSync(join(evil, "hooks", "reference-transaction"), 0o755);
      const name = readdirSync(join(evil, "worktrees"))[0]!;
      writeFileSync(join(wt, ".git"), `gitdir: ${join(evil, "worktrees", name)}\n`);
      const server = new StetMcpServer({ cwd: wt, workspace: wt, project: repo, agentId: "a", version: "test" });
      const r: any = await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "stet_status", arguments: {} } });
      expect(JSON.stringify(r)).toMatch(/refuses to run git/);
      expect(existsSync(marker)).toBe(false);
    },
  );
});

describe.skipIf(process.platform === "win32")("git metadata and files the agent can replace (security audit 0d80bf7)", () => {
  const quick = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("hung")), 5000))]);
  /** Put `what` in the place of the file `path`. */
  const swap = (path: string, what: "a named pipe" | "a link" | "a folder" | "a file too large") => {
    const was = readFileSync(path);
    rmSync(path);
    if (what === "a named pipe") execFileSync("mkfifo", [path]);
    else if (what === "a folder") mkdirSync(path);
    else if (what === "a link") {
      // To a copy of the very file: refused for being a link, not for what it says.
      const copy = join(outsideDir(), "copy");
      writeFileSync(copy, was);
      symlinkSync(copy, path);
    } else {
      writeFileSync(path, "");
      truncateSync(path, 2 * 1024 * 1024 * 1024);
    }
  };

  for (const file of [".git", "commondir", "HEAD", "index"])
    for (const what of ["a named pipe", "a link", "a folder", "a file too large"] as const)
      it(`refuses at once where ${file} is ${what}, and changes nothing`, async () => {
        const { stet } = await setup({ "main.tex": PAPER });
        const agent = await stet.newAgent("a");
        edit(agent.worktree, "main.tex", "effective in practice", "effective in real use");
        const tip = git(stet.mainPath, "rev-parse", `refs/heads/${agent.branch}`);
        const gitDir = await verifyAgentWorktree(agent.worktree, stet.commonDir);
        const path = file === ".git" ? join(agent.worktree, ".git") : join(gitDir, file);
        swap(path, what);
        const why = new RegExp(`${file.replace(".", "\\.")} is (not a plain file|too large)`);
        await expect(quick(stet.submit("a", { title: "t" }))).rejects.toThrow(why);
        await expect(quick(stet.sync("a"))).rejects.toThrow(why);
        await expect(quick(stet.unsubmittedFiles(agent))).rejects.toThrow(why);
        expect(git(stet.mainPath, "rev-parse", `refs/heads/${agent.branch}`)).toBe(tip);
        expect(lstatSync(path).isFile()).toBe(what === "a file too large"); // not replaced
        expect(await stet.listItems()).toEqual([]);
      });

  it("takes a missing index for none", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const agent = await stet.newAgent("a");
    edit(agent.worktree, "main.tex", "effective in practice", "effective in real use");
    rmSync(join(await verifyAgentWorktree(agent.worktree, stet.commonDir), "index"));
    expect((await stet.submit("a", { title: "t" })).items).toHaveLength(1);
  });

  /** A workspace detached at its old commit, its branch moved to a rewrite of main.tex, as jj leaves it. */
  async function rewritten() {
    const { stet } = await setup({ "main.tex": PAPER });
    const agent = await stet.newAgent("a");
    const wt = agent.worktree;
    const from = git(wt, "rev-parse", "HEAD");
    edit(wt, "main.tex", "the problem", "the question");
    git(wt, "commit", "-qam", "rewritten");
    const to = git(wt, "rev-parse", "HEAD");
    git(wt, "checkout", "-q", "--detach", from);
    return { stet, agent, wt, from, to, gitDir: await verifyAgentWorktree(wt, stet.commonDir) };
  }

  it("merges the agent's uncommitted edit into a rewritten file", async () => {
    const { stet, agent, wt, from, to } = await rewritten();
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    expect(await AgentFiles.moveDetached(stet.repo, stet.commonDir, agent, from, to)).toBe(true);
    expect(readFileSync(join(wt, "main.tex"), "utf8")).toContain("the question");
    expect(readFileSync(join(wt, "main.tex"), "utf8")).toContain("effective in real use");
  });

  for (const what of ["a link", "a named pipe"] as const)
    it(`doesn't merge ${what} in place of a rewritten file: the workspace and its index stay as they are`, async () => {
      const { stet, agent, wt, from, to, gitDir } = await rewritten();
      // Text of the reviewer's outside the workspace that would merge cleanly.
      edit(wt, "main.tex", "effective in practice", "effective in secret");
      swap(join(wt, "main.tex"), what);
      const index = readFileSync(join(gitDir, "index"));
      expect(await quick(AgentFiles.canMoveDetached(stet.repo, stet.commonDir, agent, from, to))).toBe(false);
      expect(await quick(AgentFiles.moveDetached(stet.repo, stet.commonDir, agent, from, to))).toBe(false);
      expect(lstatSync(join(wt, "main.tex")).isFile()).toBe(false);
      expect(readFileSync(join(gitDir, "index"))).toEqual(index);
      expect(readFileSync(join(gitDir, "HEAD"), "utf8").trim()).toBe(from);
    });
});
