#!/usr/bin/env node
/**
 * Make the compatibility fixture: a project reviewed with an old Stet release, packed with its
 * store and agent workspace, for `packages/core/test/compat-store.test.ts` to reopen with the
 * current build (release readiness: compatibility baselines for 1.x).
 *
 *   node scripts/make-store-fixture.mjs [tag]       (default v0.17.0, the first release that
 *                                                    marks its store format)
 *
 * Builds the tag's core from `git archive` with this checkout's TypeScript and `node_modules`
 * (no install), runs a review session with it in a temporary folder and writes
 * `packages/core/test/fixtures/store-<tag>.tar.gz` with a `manifest.json` naming each item's role.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const tag = process.argv[2] ?? "v0.17.0";
const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(here, "packages/core/test/fixtures", `store-${tag}.tar.gz`);
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();

// The old core, built. (A release's own `tsconfig.base.json`, so its code builds as it did.)
const old = mkdtempSync(join(tmpdir(), "stet-old-"));
execFileSync("sh", ["-c", `git archive ${tag} packages/core tsconfig.base.json | tar -x -C "${old}"`], { cwd: here, stdio: "inherit" });
symlinkSync(join(here, "node_modules"), join(old, "node_modules"), "dir");
run(join(here, "node_modules/.bin/tsc"), ["-p", join(old, "packages/core")], here);
const { Stet } = await import(pathToFileURL(join(old, "packages/core/dist/service.js")).href);

// The project.
const root = mkdtempSync(join(tmpdir(), "stet-fixture-"));
const repo = join(root, "paper");
mkdirSync(repo);
const git = (...args) => run("git", args, repo);
const write = (dir, path, text) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const edit = (dir, path, from, to) => {
  const s = read(dir, path);
  if (!s.includes(from)) throw new Error(`'${from}' not in ${path}`);
  write(dir, path, s.replace(from, to));
};

const PAPER = `\\documentclass{article}
\\begin{document}
\\section{Introduction}\\label{sec:intro}
We study the problem of reviewing changes.

Our method is simple and works well in practice.

\\section{Method}\\label{sec:method}
As shown in Section~\\ref{sec:intro}, the problem matters.

The algorithm runs in linear time.

It uses a single pass over the input.

\\section{Results}
The results are good.

They hold for every input we tried.

The method of Section~\\ref{sec:method} needs no tuning.
\\end{document}
`;
git("init", "-q", "-b", "master");
appendFileSync(join(repo, ".git/config"), "[user]\n\tname = Fixture\n\temail = fixture@example.com\n[core]\n\tautocrlf = false\n");
write(repo, "main.tex", PAPER);
git("add", "-A");
git("commit", "-qm", "init");
const stet = await Stet.init(repo, { cli: { command: "stet", args: [] } });

// Agent a: five changes and a label renamed with its reference (linked) in one round.
const a = await stet.newAgent("a");
edit(a.worktree, "main.tex", "We study the problem of reviewing changes.", "We study how to review proposed changes.");
edit(a.worktree, "main.tex", "Our method is simple and works well in practice.", "Our method is simple and effective.");
edit(a.worktree, "main.tex", "The algorithm runs in linear time.", "The algorithm runs in time linear in the input.");
edit(a.worktree, "main.tex", "The results are good.", "The results are strong.");
edit(a.worktree, "main.tex", "They hold for every input we tried.", "They hold for all inputs we tried.");
for (const [from, to] of [
  ["\\label{sec:method}", "\\label{sec:approach}"],
  ["Section~\\ref{sec:method} needs", "Section~\\ref{sec:approach} needs"],
])
  edit(a.worktree, "main.tex", from, to);
const r1 = await stet.submit("a", { title: "Tighten the wording", rationale: "shorter sentences" });
const byText = (items, s) => {
  const it = items.find((i) => i.newText.includes(s));
  if (!it) throw new Error(`no item with '${s}'`);
  return it.id;
};
const ids = {
  committed: byText(r1.items, "how to review proposed"),
  uncommitted: byText(r1.items, "effective"),
  rejected: byText(r1.items, "time linear in the input"),
  stale: byText(r1.items, "strong"),
  pending: byText(r1.items, "all inputs"),
};
const linked = r1.groups.find((g) => g.kind === "linked");
if (!linked) throw new Error("no linked group");
ids.linkedGroup = linked.id;
ids.linked = linked.items;

await stet.accept([ids.committed], { commit: true });
await stet.accept([ids.uncommitted], { commit: false });
await stet.reject([ids.rejected], { reason: "keep the plain wording", mode: "all" });
await stet.comment(ids.pending, "Is 'all' right here?");

// Agent b changes the sentence of a's pending change; accepting it makes a's change stale.
const b = await stet.newAgent("b", { kind: "claude-code" });
edit(b.worktree, "main.tex", "The results are good.", "The results are convincing.");
const rb = await stet.submit("b", { title: "Results", rationale: "more precise" });
ids.otherAgent = byText(rb.items, "convincing");
const acc = await stet.accept([ids.otherAgent], { commit: false });
if (!acc.stale.some((i) => i.id === ids.stale)) throw new Error(`${ids.stale} did not become stale`);

// A reviewer note on a passage, not yet delivered to the agent.
ids.note = (await stet.addNote("a", { file: "main.tex", fromLine: 11 }, "Say which input size.")).id;

// What newer releases have (v0.20 on): the reviewer's own wording for a pending change, a note
// delivered and answered, an archived agent, and an accept interrupted before its records were
// written (the next operation of the current build must finish it).
const extras = {};
if (typeof stet.replyNote === "function" && typeof stet.setDraft === "function" && typeof stet.archiveAgent === "function") {
  await stet.setDraft(ids.pending, "all the inputs");
  extras.draft = { id: ids.pending, text: "all the inputs" };

  const delivered = await stet.addNote("b", { file: "main.tex", fromLine: 3 }, "Is this the main claim?");
  await stet.sync("b");
  await stet.replyNote(delivered.id, "Yes, it is.", "agent");
  extras.answeredNote = delivered.id;

  const c = await stet.newAgent("c", { kind: "codex" });
  edit(c.worktree, "main.tex", "As shown in Section", "As we saw in Section");
  const rc = await stet.submit("c", { title: "Wording" });
  await stet.archiveAgent("c");
  extras.archived = { agent: "c", withdrawn: rc.items.map((i) => i.id) };

  // The records' write fails once: the accept's journal and working copy stay, its records don't.
  const real = stet.store.writeBatch;
  stet.store.writeBatch = async () => {
    throw new Error("interrupted (fixture)");
  };
  try {
    await stet.accept(ids.linked, { commit: false });
    throw new Error("the interrupted accept went through");
  } catch (e) {
    if (!/interrupted \(fixture\)/.test(e.message)) throw e;
  } finally {
    stet.store.writeBatch = real;
  }
  extras.interrupted = ids.linked;
}

const statuses = Object.fromEntries((await stet.store.items()).map((i) => [i.id, i.status]));
writeFileSync(join(root, "manifest.json"), `${JSON.stringify({ tag, root, ids, extras, statuses, working: read(repo, "main.tex") }, null, 2)}\n`);

// Packed without git's sample hooks (they are only noise).
for (const d of [join(repo, ".git/hooks")]) if (existsSync(d)) for (const f of run("ls", [d]).split("\n")) if (f.endsWith(".sample")) rmSync(join(d, f));
mkdirSync(dirname(out), { recursive: true });
run("tar", ["-czf", out, "-C", root, "."], here);
console.log(`${out}\n${JSON.stringify({ ids, extras, statuses }, null, 2)}`);
rmSync(old, { recursive: true, force: true });
rmSync(root, { recursive: true, force: true });
