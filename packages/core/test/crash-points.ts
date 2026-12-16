/**
 * Exact crash tests (testing audit cdb7007): the built CLI is killed right before each of its
 * writes in turn (`crash-preload.cjs`), the operation is run again, and the project must then be
 * what one complete run makes it: the same files, commits, refs, decisions, groups and notes, every
 * event once, no journal left. `crash.perf.ts` kills at points in time instead, which may miss a write.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Stet } from "../src/service.js";
import { CLI_DIST, git, outsideDir, PAPER, read, setup, write } from "./helpers.js";

const PRELOAD = fileURLToPath(new URL("./crash-preload.cjs", import.meta.url));
const NOTE = "Please check the constant here.";

interface Prepared {
  repo: string;
  wt: string;
  /** Where to run the command, and which. */
  cwd: string;
  args: string[];
  /** Text the agent must be given, in the killed run or the next. */
  told?: string;
  /** What finishes the operation where the killed run had done its first half (accepted, not committed). */
  finish?: string[];
}

/** A label renamed in two files: two changes that are accepted together, and one on its own. */
async function proposal(opts: { submit: boolean }) {
  const { stet, repo } = await setup({ "main.tex": PAPER, "appendix.tex": "As Section~\\ref{sec:intro} says, the bound holds.\n" });
  const { worktree: wt } = await stet.newAgent("a");
  write(wt, "main.tex", read(wt, "main.tex").replaceAll("sec:intro", "sec:start").replace("effective in practice", "effective in real use"));
  write(wt, "appendix.tex", read(wt, "appendix.tex").replace("sec:intro", "sec:start"));
  const items = opts.submit ? (await stet.submit("a", { title: "Rename the label" })).items.map((i) => i.id) : [];
  return { stet, repo, wt, items };
}

export const OPERATIONS: Record<string, () => Promise<Prepared>> = {
  submit: async () => {
    const { repo, wt } = await proposal({ submit: false });
    return { repo, wt, cwd: wt, args: ["submit", "-t", "Rename the label"] };
  },
  accept: async () => {
    const { repo, wt } = await proposal({ submit: true });
    return { repo, wt, cwd: repo, args: ["accept", "C1", "--no-commit"] };
  },
  "accept --commit": async () => {
    const { repo, wt } = await proposal({ submit: true });
    return { repo, wt, cwd: repo, args: ["accept", "C1", "--commit"], finish: ["commit"] };
  },
  reject: async () => {
    const { repo, wt } = await proposal({ submit: true });
    return { repo, wt, cwd: repo, args: ["reject", "C1", "--all", "-m", "Keep the label."] };
  },
  undo: async () => {
    const { stet, repo, wt, items } = await proposal({ submit: true });
    await stet.accept(items, { commit: false });
    const linked = (await stet.listGroups()).find((g) => g.kind === "linked")!;
    return { repo, wt, cwd: repo, args: ["undo", linked.items[0]!] };
  },
  commit: async () => {
    const { stet, repo, wt, items } = await proposal({ submit: true });
    await stet.accept(items, { commit: false });
    return { repo, wt, cwd: repo, args: ["commit", "-m", "Rename the label"] };
  },
  sync: async () => {
    const { stet, repo, wt, items } = await proposal({ submit: true });
    await stet.accept(items, { commit: true });
    write(repo, "main.tex", read(repo, "main.tex").replace("\\end{document}", "The reviewer's line.\n\\end{document}"));
    git(repo, "commit", "-qam", "reviewer");
    const text = read(repo, "main.tex");
    const start = text.indexOf("It scales");
    await stet.addNote("a", { file: "main.tex", text, start, end: start + 9 }, NOTE);
    return { repo, wt, cwd: wt, args: ["sync"], told: NOTE };
  },
};

/** What an operation leaves: all that must not depend on where it was interrupted. */
async function state({ repo, wt }: Prepared) {
  const stet = await Stet.open(repo);
  // As any command after it, or the Review view, does first.
  await stet.store.withLock(() => stet.ensureBase());
  const root = stet.store.root;
  const agents = await stet.store.agents();
  const trees = (cwd: string) => ({
    files: Object.fromEntries(["main.tex", "appendix.tex"].map((f) => [f, read(cwd, f)])),
    tree: git(cwd, "rev-parse", "HEAD^{tree}"),
    commits: git(cwd, "rev-list", "--count", "HEAD"),
    status: git(cwd, "status", "--porcelain"),
  });
  // A submit that was cut off uses up its round's number: the next one is C2. Told apart by order.
  const rounds = (await stet.store.changesets()).map((c) => c.id);
  const all = {
    reviewer: trees(repo),
    agent: trees(wt),
    refs: git(repo, "for-each-ref", "--format=%(refname) %(tree)"),
    items: (await stet.store.items()).map((i) => ({
      id: i.id,
      status: i.status,
      new: i.newText,
      groups: i.groups,
      committed: !!i.resolution?.committed,
      history: i.history.map((h) => h.status),
    })),
    rounds: (await stet.store.changesets()).map((c) => ({ id: c.id, items: c.items })),
    groups: (await stet.store.groups()).map((g) => ({ id: g.id, kind: g.kind, state: g.state, items: g.items })),
    notes: (await stet.store.notes()).map((n) => ({ id: n.id, delivered: !!n.deliveredAt })),
    // A sync run again after it was recorded is a second sync: those count as one.
    events: (await stet.store.events())
      .map((e) => ({ type: e.type, items: e.items }))
      .filter((e, k, all) => e.type !== "synced" || all[k - 1]?.type !== "synced"),
    agents: agents.map((a) => ({ id: a.id, syncing: !!a.syncing, tip: a.lastTip === git(wt, "rev-parse", "HEAD") })),
    journals: ["txn.json", "batch.json", "delivering.json"].filter((f) => existsSync(join(root, f))),
  };
  let out = JSON.stringify(all, null, 1);
  for (const [k, c] of rounds.entries()) out = out.replaceAll(`"${c}"`, `"C#${k}"`).replaceAll(new RegExp(`"${c.slice(1)}\\.(\\d+)"`, "g"), `"#${k}.$1"`);
  for (const [k, g] of (await stet.store.groups()).entries()) out = out.replaceAll(`"${g.id}"`, `"G#${k}"`);
  return out;
}

function run(p: Prepared, crash?: { at: number; log: string }) {
  // As git names it: the CLI's paths are real ones, and macOS's temp folder is behind a link.
  const root = realpathSync(dirname(p.repo));
  const env = { ...process.env, NO_COLOR: "1", ...(crash ? { STET_CRASH_AT: `${crash.at}`, STET_CRASH_ROOT: root, STET_CRASH_LOG: crash.log } : {}) };
  const r = spawnSync(process.execPath, [...(crash ? ["--require", PRELOAD] : []), CLI_DIST, ...p.args], { cwd: p.cwd, encoding: "utf8", env });
  return { code: r.status, killed: r.signal === "SIGKILL", out: `${r.stdout}${r.stderr}` };
}

/** What the operation says when the interrupted run had done it. */
const DONE = /already|is (accepted|rejected), not pending|is pending: only|nothing to commit|no pending changes|no accepted|up to date|no changes/i;

/**
 * Kill `operation` before each of its writes (`pick`: before those it picks only), and say where the project
 * wasn't right afterwards. `writes`: every write of one complete run, in order.
 */
export async function crashEverywhere(
  operation: string,
  pick: (writes: string[]) => (write: string, k: number) => boolean = () => () => true,
): Promise<{ writes: string[]; tried: number; bad: string[] }> {
  const p = await OPERATIONS[operation]!();
  // The project as it is before the operation, put back at the same place for every run.
  const root = dirname(p.repo);
  const kept = join(outsideDir(), "before");
  cpSync(root, kept, { recursive: true, preserveTimestamps: true });
  const restore = () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    cpSync(kept, root, { recursive: true, preserveTimestamps: true });
  };
  const log = join(outsideDir(), "writes");
  const full = run(p, { at: 0, log });
  if (full.code !== 0) throw new Error(`${operation} failed without a crash: ${full.out}`);
  const writes = readFileSync(log, "utf8").trim().split("\n");
  const want = await state(p);
  const picked = pick(writes);
  const bad: string[] = [];
  let tried = 0;
  for (const [k, what] of writes.entries()) {
    if (!picked(what, k)) continue;
    const at = `killed before write ${k + 1} of ${writes.length} (${what})`;
    restore();
    const first = run(p, { at: k + 1, log });
    // Names in the store and timings vary a little: a run with fewer writes finishes.
    if (!first.killed && first.code !== 0) bad.push(`${at}: ${first.out.slice(0, 300)}`);
    if (first.killed) tried++;
    let again = run(p);
    if (first.killed && again.code !== 0 && p.finish && DONE.test(again.out)) again = run({ ...p, args: p.finish });
    if (again.code !== 0 && !DONE.test(again.out)) bad.push(`${at}: running it again failed: ${again.out.slice(0, 300)}`);
    // Killed between recording the note as given and printing it, `stet notes` has it (`stet status` names it).
    const told = () => `${first.out}${again.out}${run({ ...p, args: ["notes"] }).out}`;
    if (p.told && !told().includes(p.told)) bad.push(`${at}: never told “${p.told}”`);
    const got = await state(p);
    if (got !== want) {
      const [g, w] = [got.split("\n"), want.split("\n")];
      const i = g.findIndex((l, n) => l !== w[n]);
      bad.push(`${at}: ends differently: ${g.slice(Math.max(0, i - 3), i + 3).join(" ")}, want ${w.slice(Math.max(0, i - 3), i + 3).join(" ")}`);
    }
  }
  return { writes, tried, bad };
}

/**
 * For `npm test`: of writes that differ only in which record or file they are for, the last, and
 * not the temporary files before a rename (the same to what comes after).
 */
export function representative(writes: string[]): (write: string, k: number) => boolean {
  const kind = (w: string) => w.replace(/[\w.-]+\.(json|tex)$/, "*.$1");
  const last = new Map(writes.map((w, k) => [kind(w), k]));
  return (w, k) => !/\.(tmp|new)$/.test(w) && last.get(kind(w)) === k;
}
