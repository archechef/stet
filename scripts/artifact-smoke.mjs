#!/usr/bin/env node
/**
 * Test the release files themselves, not the development build (release readiness: test the
 * release artifacts). The release job runs this on the built files before anything is published.
 *
 *   node scripts/artifact-smoke.mjs --cli out/stet-X.Y.Z.mjs [--vsix out/stet-vscode-X.Y.Z.vsix --code <VS Code binary> [--typst]]
 *
 * The CLI, copied alone into an empty folder (it must run without node_modules), on a new project:
 * init → doctor → agent new → submit → accept → commit, each with its exit code and the
 * repository's state checked, and the agent's MCP server command (what an agent runs after an
 * update) refreshed and started. With --vsix: the extension installed into a throwaway profile,
 * listed with the version, activated in VS Code (under Xvfb on Linux CI), and its bundled CLI run;
 * then a small Typst project is reviewed in it: accept, undo, PDF preview (artifact-typst.cjs).
 * `--typst` compiles that preview with the Typst and Poppler installed here, and fails if it can't;
 * without it, the preview shows what the project can use here, or how to set it up.
 * `--code` is the VS Code binary of a Linux build (`VSCode-linux-x64/code`), with `bin/code` next to it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({ options: { cli: { type: "string" }, vsix: { type: "string" }, code: { type: "string" }, typst: { type: "boolean" } } });
if (!opt.cli) {
  console.error("usage: node scripts/artifact-smoke.mjs --cli <stet-X.Y.Z.mjs> [--vsix <file.vsix> --code <VS Code binary> [--typst]]");
  process.exit(2);
}
const version = JSON.parse(readFileSync(resolve(import.meta.dirname, "../packages/cli/package.json"), "utf8")).version;
const tmp = mkdtempSync(join(tmpdir(), "stet-artifact-"));
let failures = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${what}${ok || !detail ? "" : `\n    ${String(detail).trim().split("\n").slice(-12).join("\n    ")}`}`);
  if (!ok) failures++;
  return ok;
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

try {
  // The CLI alone, where no node_modules can help it.
  const cli = join(tmp, "bin", basename(opt.cli));
  mkdirSync(join(tmp, "bin"));
  copyFileSync(opt.cli, cli);
  const stet = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, json: () => JSON.parse(r.stdout) };
  };
  const ran = (what, r) => check(r.code === 0, `${what} (exit ${r.code})`, r.out);

  // The licences of what it bundles (diff's BSD-3-Clause asks for its notice in every copy).
  check(readFileSync(cli, "utf8").slice(0, 4000).includes("Third-party software bundled in this file"), "the CLI carries the notices of what it bundles");
  const v = stet(tmp, "--version");
  check(v.code === 0 && v.out.includes(version), `the CLI reports ${version}`, v.out);
  check(stet(tmp, "--help").code === 0, "the CLI prints its help");

  const repo = join(tmp, "paper");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Smoke");
  git(repo, "config", "user.email", "smoke@example.com");
  writeFileSync(join(repo, "main.tex"), "\\documentclass{article}\n\\begin{document}\nThe method is fast.\n\\end{document}\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");

  ran("stet init", stet(repo, "init"));
  check(existsSync(join(repo, ".git", "stet", "state.json")), "init made the store");
  const doc = stet(repo, "doctor");
  check(doc.code === 0 || doc.code === 1, `stet doctor ran (exit ${doc.code})`, doc.out);

  ran("stet agent new a", stet(repo, "agent", "new", "a"));
  const ws = stet(repo, "--json", "agent", "list").json();
  const wt = (Array.isArray(ws) ? ws : ws.agents).find((a) => a.id === "a")?.worktree;
  check(!!wt && existsSync(join(wt, "main.tex")), "the agent has its workspace", JSON.stringify(ws));

  // What an agent starts: the MCP server command in its settings, after a refresh.
  ran("stet agent refresh a", stet(repo, "agent", "refresh", "a"));
  const mcp = JSON.parse(readFileSync(join(wt, ".mcp.json"), "utf8")).mcpServers?.stet;
  check(!!mcp?.command, "the agent's .mcp.json names the Stet server", JSON.stringify(mcp));
  if (mcp?.command) {
    const init = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } },
    });
    const r = spawnSync(mcp.command, mcp.args ?? [], {
      cwd: wt,
      input: `${init}\n`,
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, ...(mcp.env ?? {}) },
    });
    check(
      /"serverInfo"/.test(r.stdout) && r.stdout.includes(version),
      "the agent's MCP server starts and answers with this version",
      `${r.stdout}${r.stderr}${r.error ?? ""}`,
    );
  }

  writeFileSync(join(wt, "main.tex"), readFileSync(join(wt, "main.tex"), "utf8").replace("is fast", "runs in linear time"));
  const sub = stet(wt, "--json", "submit", "-t", "Say how fast");
  if (ran("stet submit (in the agent's workspace)", sub)) {
    const ids = (sub.json().items ?? []).map((i) => i.id ?? i);
    check(ids.length === 1, `one change submitted (${ids.join(", ")})`, sub.out);
    ran(`stet accept ${ids[0]}`, stet(repo, "accept", ids[0], "--no-commit"));
    check(readFileSync(join(repo, "main.tex"), "utf8").includes("runs in linear time"), "the accepted change is in the file");
    const before = git(repo, "rev-parse", "HEAD");
    ran("stet commit", stet(repo, "commit", "-m", "Say how fast"));
    check(git(repo, "rev-parse", "HEAD") !== before && git(repo, "show", "HEAD:main.tex").includes("runs in linear time"), "the commit holds the change");
    check(git(repo, "status", "--porcelain") === "", "nothing left uncommitted", git(repo, "status", "--porcelain"));
  }
  check(stet(repo, "accept", "99.9").code !== 0, "an unknown change fails with a nonzero exit");

  if (opt.vsix) {
    if (!opt.code) throw new Error("--vsix needs --code <VS Code binary>");
    const exts = join(tmp, "vscode-ext");
    const user = join(tmp, "vscode-user");
    const run = (exe, args, env = process.env) =>
      spawnSync(exe, [`--extensions-dir=${exts}`, `--user-data-dir=${user}`, ...args], { encoding: "utf8", timeout: 180_000, env });
    // Installing and listing go through the `code` script next to the binary (the binary itself
    // starts the editor); the test runs in the binary (the script can hand off to an open VS Code).
    const script = join(dirname(opt.code), "bin", "code");
    const cli = (...args) => run(script, args);
    const inst = cli("--install-extension", resolve(opt.vsix));
    check(inst.status === 0, "the .vsix installs into a throwaway profile", `${inst.stdout}${inst.stderr}`);
    const list = cli("--list-extensions", "--show-versions");
    check(list.stdout.includes(`archechef.stet-vscode@${version}`), `VS Code lists archechef.stet-vscode@${version}`, `${list.stdout}${list.stderr}`);

    const dir = readdirSync(exts).find((d) => d.startsWith("archechef.stet-vscode-"));
    const bundled = dir && join(exts, dir, "dist", "stet.mjs");
    const ext = dir && join(exts, dir, "dist", "extension.js");
    check(
      !!ext && readFileSync(ext, "utf8").slice(0, 4000).includes("Third-party software bundled in this file"),
      "the extension carries the notices of what it bundles",
    );
    const bv = bundled ? spawnSync(process.execPath, [bundled, "--version"], { encoding: "utf8" }) : null;
    check(
      !!bv && bv.status === 0 && bv.stdout.includes(version),
      "the extension's bundled CLI runs and reports this version",
      bv ? `${bv.stdout}${bv.stderr}` : "no dist/stet.mjs",
    );

    // Activation: a throwaway test extension activates the installed one in the Stet project.
    const probe = join(tmp, "probe");
    const out = join(tmp, "activation.json");
    mkdirSync(probe);
    writeFileSync(
      join(probe, "package.json"),
      JSON.stringify({ name: "probe", publisher: "smoke", version: "0.0.0", engines: { vscode: "*" }, main: "probe.cjs" }),
    );
    writeFileSync(join(probe, "probe.cjs"), "exports.activate = () => {};\n");
    writeFileSync(
      join(probe, "run.cjs"),
      `const vscode = require("vscode"); const fs = require("fs");
exports.run = async () => {
  const ext = vscode.extensions.getExtension("archechef.stet-vscode");
  let error = null;
  try { await ext?.activate(); } catch (e) { error = String(e && e.stack || e); }
  const cmds = (await vscode.commands.getCommands(true)).filter((c) => c.startsWith("stet."));
  fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ found: !!ext, active: !!ext?.isActive, version: ext?.packageJSON.version, error, commands: cmds.length }));
};\n`,
    );
    // `suite` run in VS Code on `folder`, with the installed extension.
    const inCode = (suite, folder, vars = {}) => {
      const env = { ...process.env, ...vars };
      // When started from another Electron app, this variable would make VS Code run as plain Node.
      delete env.ELECTRON_RUN_AS_NODE;
      const flags = ["--disable-workspace-trust", "--skip-welcome", "--new-window"];
      return run(opt.code, [...flags, `--extensionDevelopmentPath=${probe}`, `--extensionTestsPath=${suite}`, folder], env);
    };
    const act = inCode(join(probe, "run.cjs"), repo);
    const res = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
    check(
      !!res && res.found && res.active && !res.error && res.version === version && res.commands > 0,
      `the installed extension activates in VS Code (${res ? `${res.commands} commands` : "no result"})`,
      res ? JSON.stringify(res) : `${act.stdout}${act.stderr}${act.error ?? ""}`,
    );

    // A small Typst project, reviewed with the installed extension (testing audit cdb7007).
    const typ = join(tmp, "typst-paper");
    mkdirSync(typ);
    git(typ, "init", "-q", "-b", "main");
    git(typ, "config", "user.name", "Smoke");
    git(typ, "config", "user.email", "smoke@example.com");
    const body =
      "#set page(width: 300pt, height: 300pt)\n= Introduction\nWe study reviewing.\n\n#pagebreak()\n= Results\nThis approach is effective in practice.\n";
    writeFileSync(join(typ, "main.typ"), body);
    git(typ, "add", "-A");
    git(typ, "commit", "-qm", "init");
    ran("stet init (Typst)", stet(typ, "init"));
    if (opt.typst) {
      // The tools installed here, on this test's own document.
      const file = join(typ, ".git", "stet", "config.json");
      const cfg = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...cfg, preview: { ...cfg.preview, isolation: "process" } }, null, 2));
    }
    const can = stet(typ, "--json", "preview", "status");
    const compiles = can.json().status === "ready";
    if (opt.typst) check(compiles, "Typst previews can compile here (--typst)", can.out);
    ran("stet agent new a (Typst)", stet(typ, "agent", "new", "a"));
    const agent = stet(typ, "--json", "agent", "list").json();
    const work = (Array.isArray(agent) ? agent : agent.agents).find((x) => x.id === "a").worktree;
    writeFileSync(join(work, "main.typ"), body.replace("in practice", "in real use"));
    const s = stet(work, "--json", "submit", "-t", "Wording");
    if (ran("stet submit (Typst)", s)) {
      const done = join(tmp, "typst.json");
      const item = s.json().items[0];
      const r = inCode(resolve(import.meta.dirname, "artifact-typst.cjs"), typ, {
        STET_SMOKE_TYPST: JSON.stringify({ repo: typ, id: item.id ?? item, file: "main.typ", out: done, compiles }),
      });
      if (check(existsSync(done), "the Typst project is reviewed in VS Code", `${r.stdout}${r.stderr}${r.error ?? ""}`))
        for (const c of JSON.parse(readFileSync(done, "utf8"))) check(c.ok, `installed extension: ${c.what}`, c.detail);
    }
  }
} catch (e) {
  check(false, "the smoke test ran to the end", e.stack ?? e);
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `\n${failures} check(s) failed.` : "\nThe release files work.");
process.exitCode = failures ? 1 : 0;
