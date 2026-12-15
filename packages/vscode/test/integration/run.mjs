// VS Code integration test: builds a fixture project, starts VS Code with a throwaway profile and
// the extension under development, and reports the checks from suite.cjs.
// Usage: node test/integration/run.mjs   (VS Code from PATH, or set VSCODE_EXE; STET_IT_ONLY=proofs,latex-profile
// runs only those, by fixture kind or runtime). Each run must report the steps and checks listed
// in expected.json (a check may be reported as skipped); STET_IT_RECORD=1 writes that file anew
// from a run that passed, after adding or renaming checks.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, "../..");

function vscodeExe() {
  if (process.env.VSCODE_EXE) return process.env.VSCODE_EXE;
  const which = process.platform === "win32" ? "where.exe" : "which";
  const cli = execFileSync(which, ["code"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
  if (process.platform === "win32") return resolve(dirname(cli), "..", "Code.exe");
  // …/Contents/Resources/app/bin/code, usually reached through a link such as /usr/local/bin/code.
  if (process.platform === "darwin") return resolve(dirname(realpathSync(cli)), "../../../MacOS/Electron");
  // The `code` script can hand off to a VS Code that's already open and return at once; the
  // binary next to it (…/bin/code → …/code) runs the test itself.
  const bin = resolve(dirname(realpathSync(cli)), "..", "code");
  return existsSync(bin) ? bin : cli;
}

const RUNTIMES = ["auto", "vscode"];
const KINDS = ["proofs", "latex-profile", "markdown", "typst", "two-projects"];
const TITLES = { markdown: "Markdown project", typst: "Typst project", "two-projects": "two projects in one window" };
const only = process.env.STET_IT_ONLY?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// A typo ran nothing and passed.
const unknown = (only ?? []).filter((o) => ![...RUNTIMES, ...KINDS].includes(o));
if (only && (unknown.length || !only.length)) {
  console.error(`STET_IT_ONLY: unknown ${unknown.length ? unknown.map((u) => `'${u}'`).join(", ") : "(empty)"}; use ${[...RUNTIMES, ...KINDS].join(", ")}.`);
  process.exit(2);
}
// What each run must report: its steps, and its checks by name (release readiness follow-up).
const expectedFile = join(here, "expected.json");
const record = !!process.env.STET_IT_RECORD;
const expected = existsSync(expectedFile) ? JSON.parse(readFileSync(expectedFile, "utf8")) : {};
let failedRuns = 0;
for (const runtime of RUNTIMES) {
  if (only && !only.includes(runtime)) continue;
  console.log(`\n— stet.runtime = ${runtime}`);
  failedRuns += runOnce(runtime) ? 0 : 1;
}
// Projects in the language of an imported profile, a Markdown and a Typst one (custom.cjs), and two
// projects in one window (two-projects.cjs).
for (const kind of KINDS) {
  if (only && !only.includes(kind)) continue;
  console.log(`\n— ${TITLES[kind] ?? `imported profile: ${kind}`}`);
  failedRuns += runOnce("auto", kind, kind === "two-projects" ? "two-projects.cjs" : "custom.cjs") ? 0 : 1;
}
if (record && !failedRuns) {
  writeFileSync(expectedFile, `${JSON.stringify(expected, null, 2)}\n`);
  console.log(`\nWrote ${expectedFile}.`);
}
process.exitCode = failedRuns ? 1 : 0;

function runOnce(runtime, kind = "paper", suite = "suite.cjs") {
  const label = kind === "paper" ? `runtime ${runtime}` : kind;
  const tmp = mkdtempSync(join(tmpdir(), "stet-vscode-it-"));
  try {
    // The bundled fixture (from `npm run build`) runs without node_modules.
    const fixtureScript = existsSync(join(extDir, "dist", "it-fixture.mjs")) ? join(extDir, "dist", "it-fixture.mjs") : join(here, "fixture.mjs");
    const profile = join(extDir, "dist", "it-latex-profile.mjs");
    // A profile library of the test's own, never the user's.
    const library = join(tmp, "profile-library");
    const fixture = execFileSync(process.execPath, [fixtureScript, tmp, kind, profile], {
      cwd: extDir,
      encoding: "utf8",
      env: { ...process.env, STET_PROFILE_LIBRARY: library },
    })
      .trim()
      .split("\n")
      .pop();
    // What VS Code opens: the project, or a workspace file with several.
    const { repo, open = repo } = JSON.parse(fixture);
    const out = join(tmp, "results.json");
    // When started from another Electron app, this variable would make VS Code run as plain Node.
    const env = { ...process.env, STET_IT_OUT: out, STET_IT_FIXTURE: fixture, STET_IT_RUNTIME: runtime, STET_PROFILE_LIBRARY: library };
    mkdirSync(join(tmp, "user", "User"), { recursive: true });
    writeFileSync(join(tmp, "user", "User", "settings.json"), JSON.stringify({ "stet.runtime": runtime }));
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(
      vscodeExe(),
      [
        `--user-data-dir=${join(tmp, "user")}`,
        `--extensions-dir=${join(tmp, "ext")}`,
        "--disable-workspace-trust",
        "--skip-welcome",
        "--skip-release-notes",
        "--new-window",
        `--extensionDevelopmentPath=${extDir}`,
        `--extensionTestsPath=${join(here, suite)}`,
        open,
      ],
      { env, encoding: "utf8", timeout: 180_000 },
    );
    if (!existsSync(out)) {
      console.error("VS Code produced no results.", r.error ?? "", r.stdout, r.stderr);
      return false;
    }
    const { steps = [], checks = [] } = JSON.parse(readFileSync(out, "utf8"));
    for (const c of checks)
      console.log(`${c.skipped ? "–" : c.ok ? "✓" : "✗"} ${c.name}${c.skipped ? ` (skipped: ${c.detail})` : c.ok ? "" : `\n    ${c.detail}`}`);
    const failed = checks.filter((c) => !c.ok).length;
    const skipped = checks.filter((c) => c.skipped).length;
    const passed = checks.length - failed - skipped;
    // A results file alone isn't a pass: VS Code must have finished cleanly, with the whole suite run
    // (a timeout, a crash or an empty list passed; release readiness v1).
    const problems = [
      r.error && `VS Code didn't finish: ${r.error.message}`,
      r.signal && `VS Code was stopped by ${r.signal}`,
      r.status !== 0 && r.status !== null && `VS Code exited with ${r.status}`,
      !steps.length && "the suite ran no steps",
      !passed && "no check passed",
    ].filter(Boolean);
    // A clean exit with fewer steps or checks than expected (a suite that stopped early) fails too.
    const want = expected[label];
    if (record) expected[label] = { steps, checks: checks.map((c) => c.name) };
    else if (!want) problems.push(`no expected steps and checks for '${label}' in expected.json (run with STET_IT_RECORD=1)`);
    else {
      const names = new Set(checks.map((c) => c.name));
      const lostSteps = want.steps.filter((n) => !steps.includes(n));
      const lostChecks = want.checks.filter((n) => !names.has(n));
      if (lostSteps.length) problems.push(`steps missing: ${lostSteps.join("; ")}`);
      if (lostChecks.length) problems.push(`checks not reported: ${lostChecks.join("; ")}`);
      const added = [...names].filter((n) => !want.checks.includes(n) && !/: ran to the end$/.test(n));
      if (added.length) console.log(`(not in expected.json yet: ${added.join("; ")})`);
    }
    for (const p of problems) console.error(`✗ ${p}`);
    if (problems.length && r.stderr) console.error(r.stderr.slice(-2000));
    console.log(
      `\n${passed} of ${checks.length} checks passed` +
        (skipped ? `, ${skipped} skipped` : "") +
        (failed ? `, ${failed} failed` : "") +
        ` (${steps.length} steps)`,
    );
    return failed === 0 && problems.length === 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}
