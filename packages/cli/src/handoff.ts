/** What `stet agent new` tells the user to do next, for the kind of agent the workspace is for. */
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import type { AgentKind, CliCommand } from "@stet/core";

/** Whether `stet` runs as such: a program of that name in a folder of PATH. */
function onPath(env: NodeJS.ProcessEnv): boolean {
  const names = process.platform === "win32" ? ["stet.cmd", "stet.exe", "stet.bat"] : ["stet"];
  return (env.PATH ?? env.Path ?? "").split(delimiter).some(
    (dir) =>
      dir &&
      names.some((n) => {
        try {
          accessSync(join(dir, n), constants.X_OK);
          return true;
        } catch {
          return false;
        }
      }),
  );
}

/**
 * How to run this Stet from any folder: `stet` where it is on the PATH, else as it was started
 * (`node "/…/stet-x.mjs"`), which the steps printed for an agent left to work out (follow-up
 * testing cdb7007).
 */
export function stetCommand(self: CliCommand, env: NodeJS.ProcessEnv = process.env): string {
  if (onPath(env)) return "stet";
  const quoted = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `"${s}"`);
  const node = self.command === process.execPath ? "node" : quoted(self.command);
  return [node, ...self.args.map(quoted)].join(" ");
}

/**
 * How to start the agent in its workspace, and what it finds there. Claude and Codex read their
 * instructions and the Stet tools from files in the folder; any other agent is pointed at the
 * instructions and works with `stet submit` and `stet feedback` (usability review v0.25.0: an
 * "other" workspace was handed off with Claude's steps and a promise of tools it doesn't get).
 */
export function agentHandoff(kind: AgentKind, worktree: string, stet = "stet"): string {
  if (kind === "codex")
    return (
      `Start the agent in that folder:\n  cd "${worktree}" && codex\n` +
      `  (or open the folder in the Codex app/IDE; its .codex/config.toml needs the folder to be trusted)\n\n` +
      `It gets its instructions and the Stet tools automatically, from files in that folder.`
    );
  if (kind === "claude-code")
    return (
      `Start the agent in that folder:\n  Claude desktop app: open the folder "${worktree}" in the Code tab\n  Claude Code CLI:    cd "${worktree}" && claude\n\n` +
      `It gets its instructions and the Stet tools automatically, from files in that folder.`
    );
  return (
    `Start your agent in that folder, and have it read AGENTS.override.md there: Stet's instructions for it.\n` +
    `It edits the files in the folder, then proposes its changes with\n` +
    `  ${stet} submit -t "<title>" -m "<rationale>"\n` +
    `and reads your decisions and comments with\n` +
    `  ${stet} feedback\n` +
    `(both run in that folder). For Claude or Codex, create the workspace with --kind claude-code or --kind codex instead: they get the Stet tools too.`
  );
}
