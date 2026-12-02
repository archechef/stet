/** Files Stet writes into agent workspaces: instructions, MCP config, guardrails (spec §9, §10). */

import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Repo } from "./git.js";
import { agentInstructions, STET_MARKER } from "./instructions.js";
import type { LanguageProfile } from "./lang/index.js";
import type { Agent } from "./model.js";
import { appendInside, readInside, writeInside } from "./safefs.js";
import { sha256, shQuote } from "./text.js";

/** How to invoke the `stet` CLI (absolute paths, so it works without PATH setup). */
export interface CliCommand {
  command: string;
  args: string[];
  /** Extra environment, e.g. ELECTRON_RUN_AS_NODE when running on VS Code's own runtime. */
  env?: Record<string, string>;
}

/**
 * The part of a recorded command that is gone: its script, or its program where that is a path
 * (`/usr/bin/node`, not `node` from the PATH); null when both are there. An update that moved the
 * script, or removed the Node.js it ran on, left agents with a command that can't start.
 */
export async function missingCliPart(cli: CliCommand): Promise<string | null> {
  const there = (p: string) =>
    stat(p).then(
      () => true,
      () => false,
    );
  if (cli.args[0] && isAbsolute(cli.args[0]) && !(await there(cli.args[0]))) return cli.args[0];
  if ((isAbsolute(cli.command) || /[\\/]/.test(cli.command)) && !(await there(cli.command))) return cli.command;
  return null;
}

/** Untracked files Stet manages in a workspace. They are never part of proposals. */
export const WORKSPACE_FILES = [
  "CLAUDE.local.md",
  "AGENTS.override.md",
  ".mcp.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".codex/config.toml",
  ".stet/inbox",
  ".stet/inbox.read",
] as const;

export function isWorkspaceFile(path: string): boolean {
  return (WORKSPACE_FILES as readonly string[]).includes(path.replace(/\\/g, "/"));
}

/** Pathspecs that exclude the workspace files (for `git add` / `git status`). */
export const WORKSPACE_EXCLUDES = WORKSPACE_FILES.map((f) => `:(exclude)${f}`);

const fwd = (p: string) => p.replace(/\\/g, "/");

/** Claude Code absolute path rule: `//c/Users/...` on Windows, `//home/...` elsewhere. */
export function claudeAbsPath(p: string): string {
  const f = fwd(p);
  const m = /^([A-Za-z]):\/(.*)$/.exec(f);
  return m ? `//${m[1]!.toLowerCase()}/${m[2]}` : `/${f}`;
}

export interface WorkspaceResult {
  written: string[];
  skipped: { file: string; reason: string }[];
  /** The tool settings written (file → SHA-256), to tell later whether they were changed. */
  toolConfigs: Record<string, string>;
}

export interface WorkspaceContext {
  agent: Agent;
  mainPath: string;
  commonDir: string;
  /** The worktree's private git dir (`<commonDir>/worktrees/<name>`), already verified. */
  gitDir: string;
  cli: CliCommand;
  platform?: NodeJS.Platform;
  /** The project's language, for the agent's instructions. */
  profile?: LanguageProfile;
}

/**
 * A shell command running the Stet CLI with `sub` (POSIX shell: Git Bash on Windows too, so
 * `VAR=value cmd` works everywhere). Single quotes: a folder name containing `$(…)` or backticks
 * must not be run by the shell.
 */
export function cliShellCommand(cli: CliCommand, sub: string, env: Record<string, string> = {}): string {
  const all = { ...cli.env, ...env };
  const envPrefix = Object.entries(all)
    .map(([k, v]) => `${k}=${shQuote(v)} `)
    .join("");
  return envPrefix + [cli.command, ...cli.args].map((a) => shQuote(fwd(a))).join(" ") + " " + sub;
}

function claudeSettings(ctx: WorkspaceContext): object {
  const { cli, mainPath, gitDir } = ctx;
  // STET_PROJECT/STET_AGENT let the guard explain an archived workspace even after its folder is gone.
  const hookCmd = cliShellCommand(cli, "guard", { STET_PROJECT: fwd(mainPath), STET_AGENT: ctx.agent.id });
  const main = claudeAbsPath(mainPath);
  const settings: Record<string, unknown> = {
    permissions: {
      deny: [
        `Edit(${main}/**)`,
        "Edit(/.claude/**)",
        "Edit(/.mcp.json)",
        "Edit(/.codex/**)",
        "Edit(/CLAUDE.local.md)",
        "Edit(/AGENTS.override.md)",
        "Bash(git push *)",
        "Bash(git merge *)",
        "Bash(git rebase *)",
        "Bash(git switch *)",
        "Bash(git worktree *)",
        "Bash(git update-ref *)",
        "Bash(git branch -f *)",
        "Bash(git branch -D *)",
        "Bash(git branch -m *)",
        "Bash(git branch -M *)",
      ],
    },
    hooks: {
      PreToolUse: [
        {
          matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell",
          hooks: [{ type: "command", command: hookCmd }],
        },
      ],
    },
    enabledMcpjsonServers: ["stet"],
  };
  // The Bash sandbox exists on macOS, Linux and WSL2 only. By default it lets commands write
  // to this workspace. Of the shared git dir, only the worktree's private part (index, HEAD) is
  // writable: the repository config, hooks, objects, refs and Stet's store stay read-only, so
  // the agent cannot plant commands that run outside the sandbox. Stet itself commits for the
  // agent (stet_submit), from outside the sandbox.
  //
  // The tool settings below start programs outside the sandbox at the next session: commands in
  // the sandbox may not write them. Claude Code protects `.mcp.json` and its `.claude` settings
  // files this way by default and Codex its `.codex` folder; said here too, so the protection
  // doesn't rest on a default (release readiness, point 3).
  if ((ctx.platform ?? process.platform) !== "win32") {
    settings.sandbox = { enabled: true, filesystem: { allowWrite: [fwd(gitDir)], denyWrite: protectedToolPaths(ctx.agent.worktree) } };
  }
  return settings;
}

/** The workspace's tool settings (absolute paths), which sandboxed commands may not write. */
export function protectedToolPaths(worktree: string): string[] {
  const root = fwd(worktree).replace(/\/+$/, "");
  return [".mcp.json", ".claude/settings.json", ".claude/settings.local.json", ".codex"].map((f) => `${root}/${f}`);
}

function mcpServer(ctx: WorkspaceContext) {
  return {
    command: fwd(ctx.cli.command),
    args: [...ctx.cli.args.map(fwd), "mcp"],
    env: { ...ctx.cli.env, STET_WORKSPACE: fwd(ctx.agent.worktree), STET_PROJECT: fwd(ctx.mainPath), STET_AGENT: ctx.agent.id } as Record<string, string>,
  };
}

function codexConfig(ctx: WorkspaceContext): string {
  const s = mcpServer(ctx);
  const str = (v: string) => JSON.stringify(v);
  return [
    `# Written by Stet for agent ${ctx.agent.id}. Regenerate with: stet agent refresh ${ctx.agent.id}`,
    `sandbox_mode = "workspace-write"`,
    ``,
    `[mcp_servers.stet]`,
    `command = ${str(s.command)}`,
    `args = [${s.args.map(str).join(", ")}]`,
    `env = { ${Object.entries(s.env)
      .map(([k, v]) => `${k} = ${str(v)}`)
      .join(", ")} }`,
    ``,
  ].join("\n");
}

/** Workspace files tracked by the project (in the agent branch, read from the project's repository, not the worktree's own index). */
async function trackedFiles(ctx: WorkspaceContext): Promise<Set<string>> {
  const listed = await new Repo(ctx.mainPath).tryRun(["ls-tree", "-r", "-z", "--name-only", `refs/heads/${ctx.agent.branch}`, "--", ...WORKSPACE_FILES]);
  return new Set((listed ?? "").split("\0").filter(Boolean));
}

/**
 * The workspace files that configure programs started outside the agent's sandbox (the MCP
 * server, Claude's hooks and sandbox, Codex's sandbox mode), with the content Stet writes.
 */
function toolConfigs(ctx: WorkspaceContext, tracked: Set<string>): [string, string][] {
  const settings = JSON.stringify(claudeSettings(ctx), null, 2) + "\n";
  return [
    [".mcp.json", JSON.stringify({ mcpServers: { stet: mcpServer(ctx) } }, null, 2) + "\n"],
    [tracked.has(".claude/settings.json") ? ".claude/settings.local.json" : ".claude/settings.json", settings],
    [".codex/config.toml", codexConfig(ctx)],
  ];
}

/**
 * Tool settings in the workspace that differ from what Stet last wrote there (`written`: file →
 * SHA-256, from `writeWorkspaceFiles`). An agent can edit them, and the programs they configure
 * run outside its sandbox at its next session.
 */
export async function changedToolConfigs(worktree: string, written: Record<string, string>): Promise<string[]> {
  const out: string[] = [];
  for (const [file, hash] of Object.entries(written)) {
    const now = await readInside(worktree, file).catch(() => null);
    if (now === null || sha256(now.toString("utf8")) !== hash) out.push(file);
  }
  return out;
}

/** Write (or refresh) the workspace files. Files tracked by the project are never touched. */
export async function writeWorkspaceFiles(ctx: WorkspaceContext): Promise<WorkspaceResult> {
  const tracked = await trackedFiles(ctx);
  const result: WorkspaceResult = { written: [], skipped: [], toolConfigs: {} };
  const put = async (file: string, content: string) => {
    if (tracked.has(file)) {
      result.skipped.push({ file, reason: "tracked by the project" });
      return false;
    }
    // The agent controls this folder: never follow links it may have planted.
    await writeInside(ctx.agent.worktree, file, content);
    result.written.push(file);
    return true;
  };

  const instructions = agentInstructions(ctx.agent.id, cliShellCommand(ctx.cli, "watch"), ctx.profile);
  await put("CLAUDE.local.md", instructions);

  // Codex reads AGENTS.override.md *instead of* AGENTS.md: carry the project's own instructions over.
  const projectAgents = (await readInside(ctx.agent.worktree, "AGENTS.md"))?.toString("utf8") ?? "";
  await put("AGENTS.override.md", (projectAgents && !projectAgents.includes(STET_MARKER) ? projectAgents.trimEnd() + "\n\n" : "") + instructions);

  if (tracked.has(".claude/settings.json")) result.skipped.push({ file: ".claude/settings.json", reason: "tracked by the project" });
  for (const [file, content] of toolConfigs(ctx, tracked)) if (await put(file, content)) result.toolConfigs[file] = sha256(content);

  // The inbox is appended to, never replaced: a running `stet watch` or `tail -f` keeps following it.
  if (!tracked.has(".stet/inbox")) await appendInside(ctx.agent.worktree, ".stet/inbox", "");
  return result;
}
