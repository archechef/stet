/**
 * Randomised rounds: a generated LaTeX paper, random agent edits, and what the reviewer's
 * decisions must give. Accepting everything gives the agent's text, in any order; rejecting
 * everything leaves the paper as it was; undoing decisions takes it back exactly. Also two agents
 * on one paper, a review base that moves between rounds, Review and Diff snapshots outdated by
 * later decisions, every kind of decision mixed with undoing some, and Jujutsu projects. Seeded: a failure names its seed. `fuzz.perf.ts` runs many seeds (`npm run test:perf`, `FUZZ_SEED=<n>`,
 * `FUZZ_N`, `FUZZ_START`); `fuzz.test.ts` a few, and the seeds that found bugs.
 */
import { execFileSync } from "node:child_process";
import { anchor, captureContext } from "../src/anchor.js";
import { type Item, isLive, linkedRest, linkedUnit, moveOthers, undoneWith } from "../src/model.js";
import { Stet } from "../src/service.js";
import { fuzzRun, fuzzRng as rng } from "./fuzz-support.js";
import { git, read, setup, write } from "./helpers.js";

const WORDS =
  "the method model result proof data change review paper section figure value bound case reader argument small large simple clear first second".split(" ");

function sentence(r: ReturnType<typeof rng>, k: number): string {
  const n = 5 + r.int(8);
  const w = Array.from({ length: n }, () => r.pick(WORDS));
  if (r.next() < 0.2) w.splice(r.int(n), 0, `$x_${k}+y$`);
  if (r.next() < 0.15) w.push(`(see Section~\\ref{sec:s${1 + r.int(3)}})`);
  const s = w.join(" ");
  return `${s[0]!.toUpperCase()}${s.slice(1)} ${k}.`;
}

/** A paper: three sections of paragraphs (one source line each, sentences on it). */
function paper(r: ReturnType<typeof rng>): string[][] {
  let k = 0;
  const secs: string[][] = [];
  for (let s = 1; s <= 3; s++) {
    const paras: string[] = [];
    for (let p = 0; p < 2 + r.int(3); p++) paras.push(Array.from({ length: 1 + r.int(4) }, () => sentence(r, ++k)).join(" "));
    secs.push(paras);
  }
  return secs;
}

const render = (secs: string[][]) =>
  `\\documentclass{article}\n\\begin{document}\n${secs.map((ps, i) => `\\section{Part ${i + 1}}\\label{sec:s${i + 1}}\n${ps.join("\n\n")}\n`).join("\n")}\\end{document}\n`;

/** One random edit of the agent, in place. */
function mutate(r: ReturnType<typeof rng>, secs: string[][], k: { n: number }): string {
  const s = r.int(secs.length);
  const ps = secs[s]!;
  const kind = r.int(8);
  if (!ps.length) return "none";
  const p = r.int(ps.length);
  const sents = ps[p]!.split(/(?<=\.) /);
  switch (kind) {
    case 0: {
      // a word replaced
      const i = r.int(sents.length);
      const w = sents[i]!.split(" ");
      const j = r.int(Math.max(1, w.length - 1));
      if (!/^[a-z]+$/.test(w[j]!)) return "none";
      w[j] = r.pick(WORDS.filter((x) => x !== w[j]));
      sents[i] = w.join(" ");
      ps[p] = sents.join(" ");
      return "word";
    }
    case 1:
      // a sentence deleted
      if (sents.length < 2) return "none";
      sents.splice(r.int(sents.length), 1);
      ps[p] = sents.join(" ");
      return "delete sentence";
    case 2:
      sents.splice(r.int(sents.length + 1), 0, sentence(r, 1000 + ++k.n));
      ps[p] = sents.join(" ");
      return "insert sentence";
    case 3:
      if (ps.length < 2) return "none";
      ps.splice(p, 1);
      return "delete paragraph";
    case 4:
      ps.splice(r.int(ps.length + 1), 0, sentence(r, 1000 + ++k.n));
      return "insert paragraph";
    case 5: {
      // a paragraph moved to another place
      const [para] = ps.splice(p, 1);
      const t = secs[r.int(secs.length)]!;
      t.splice(r.int(t.length + 1), 0, para!);
      return "move paragraph";
    }
    case 6: {
      // maths changed
      const i = sents.findIndex((x) => /\$x_\d+\+y\$/.test(x));
      if (i < 0) return "none";
      sents[i] = sents[i]!.replace(/\$x_(\d+)\+y\$/, "$x_{$1}^2-y$");
      ps[p] = sents.join(" ");
      return "maths";
    }
    default:
      return "none";
  }
}

/** Label renames are done on the whole text: `sec:sN` → `sec:partN`, label and references alike. */
const renameLabel = (text: string, n: number) => text.replaceAll(`sec:s${n}}`, `sec:part${n}}`);

/** An agent's version of the paper: 1–6 random edits, sometimes a label renamed. */
function agentVersion(r: ReturnType<typeof rng>, secs: string[][], k: { n: number }, done: string[]): string {
  const edited = secs.map((ps) => [...ps]);
  const run = fuzzRun();
  // Whether this edit is left out, to find the ones a failure needs (`runFuzz`): drawn all the same.
  const skipped = () => !!run && run.skip.has(++run.edits);
  for (let e = 0; e < 1 + r.int(6); e++) {
    const before = edited.map((ps) => [...ps]);
    const what = mutate(r, edited, k);
    if (skipped()) edited.splice(0, edited.length, ...before);
    else done.push(what);
  }
  let text = render(edited);
  if (r.next() < 0.3) {
    const renamed = renameLabel(text, 1 + r.int(3));
    if (!skipped()) {
      text = renamed;
      done.push("rename label");
    }
  }
  return text;
}

/** Whether `jj` is installed: the Jujutsu scenarios are skipped without it. */
export const hasJj = (() => {
  try {
    execFileSync("jj", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
if (process.env.STET_REQUIRE_JJ === "1" && !hasJj) throw new Error("STET_REQUIRE_JJ is set, but the fuzz suite cannot run jj.");

const jj = (cwd: string, ...args: string[]) =>
  execFileSync("jj", ["--no-pager", "--color=never", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, JJ_USER: "Test User", JJ_EMAIL: "test@example.com" },
  });

/** `stet`, noting each operation for the dump of a failure: what was asked, and the text, statuses and refusal it gave. */
function recorded(stet: Stet, repo: string): Stet {
  const run = fuzzRun();
  if (!run || !process.env.FUZZ_DUMP) return stet;
  const noted = new Set(["submit", "sync", "accept", "reject", "undo", "undoMany", "setDraft", "saveReview", "requestRevision"]);
  return new Proxy(stet, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!noted.has(String(key))) return value.bind(target);
      return async (...args: unknown[]) => {
        let refused: string | undefined;
        try {
          return await value.apply(target, args);
        } catch (e: any) {
          refused = e.message;
          throw e;
        } finally {
          const items = (await target.store.items()).map((i) => `${i.id} ${i.status}`);
          run.steps.push({ what: `${String(key)} ${JSON.stringify(args)}`, result: { ...(refused ? { refused } : {}), items, text: read(repo, "main.tex") } });
        }
      };
    },
  });
}

export async function round(seed: number, opts: { jj?: boolean } = {}) {
  const r = rng(seed);
  const secs = paper(r);
  const original = render(secs);
  const done: string[] = [];
  const agentText = agentVersion(r, secs, { n: 0 }, done);
  let { stet, repo } = await setup({ "main.tex": original });
  if (opts.jj) {
    jj(repo, "git", "init", "--colocate");
    stet = await Stet.open(repo);
  }
  const { worktree: wt } = await stet.newAgent("a");
  write(wt, "main.tex", agentText);
  Object.assign(fuzzRun()?.inputs ?? {}, { original, agentText, edits: done });
  stet = recorded(stet, repo);
  const sub = await stet.submit("a", { title: "fuzz" });
  return { stet, repo, wt, original, agentText, items: sub.items, done, r, secs };
}

/** Where two texts first differ, with a little of each. */
export const firstDiff = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `at ${i}: got ${JSON.stringify(a.slice(Math.max(0, i - 20), i + 40))}, want ${JSON.stringify(b.slice(Math.max(0, i - 20), i + 40))}`;
};

/** A scenario: null if the invariant holds for `seed`, else what went wrong. */
export type Scenario = (seed: number) => Promise<string | null>;

const fail = (seed: number, done: string[], what: string, order: string[] = []) =>
  `seed ${seed} (${done.join(", ")}${order.length ? `; ${order.join(" ")}` : ""}): ${what}`;

/**
 * A round with no proposal passes only when the agent changed nothing that matters (whitespace at
 * most): an empty list was taken as success before any check ran (release readiness v1).
 */
const noProposals = (seed: number, done: string[], original: string, agentText: string) => {
  const words = (t: string) => t.replace(/\s+/g, " ").trim();
  return words(original) === words(agentText) ? null : fail(seed, done, "the agent's edits gave no proposal");
};

/** Accepting everything at once gives the agent's text. */
export const acceptAll: Scenario = async (seed) => {
  const { stet, repo, original, agentText, items, done } = await round(seed);
  if (!items.length) return noProposals(seed, done, original, agentText);
  try {
    await stet.accept(items.map((i) => i.id));
    const open = (await stet.store.items()).filter((i) => i.status !== "accepted");
    if (open.length) return fail(seed, done, `not accepted: ${open.map((i) => `${i.id} ${i.status}`).join(", ")}`);
    return read(repo, "main.tex") === agentText ? null : fail(seed, done, `text differs ${firstDiff(read(repo, "main.tex"), agentText)}`);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0]);
  }
};

/** Accepting change by change (each with what it is linked with), in random order, gives the agent's text, and makes nothing stale. */
export const acceptOneByOne: Scenario = async (seed) => {
  const { stet, repo, original, agentText, items, done, r } = await round(seed);
  if (!items.length) return noProposals(seed, done, original, agentText);
  const order: string[] = [];
  try {
    for (let guard = 0; guard < 500; guard++) {
      const live = (await stet.store.items()).filter((i) => i.status === "pending");
      if (!live.length) break;
      const it = r.pick(live);
      const ids = [it.id, ...linkedRest([it.id], await stet.lookup()).map((x: Item) => x.id)];
      order.push(ids.join("+"));
      const res = await stet.accept(ids);
      if (res.stale.length) return fail(seed, done, `accepting ${it.id} made ${res.stale.map((x) => x.id).join(", ")} stale`, order);
    }
    const left = (await stet.store.items()).filter((i) => isLive(i.status));
    if (left.length) return fail(seed, done, `left ${left.map((i) => `${i.id} ${i.status}`).join(", ")}`, order);
    return read(repo, "main.tex") === agentText ? null : fail(seed, done, `text differs ${firstDiff(read(repo, "main.tex"), agentText)}`, order);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0], order);
  }
};

/** Rejecting everything (odd seeds), or accepting everything and undoing it (even seeds), leaves the paper as it was. */
export const rejectOrUndoAll: Scenario = async (seed) => {
  const { stet, repo, original, agentText, items, done } = await round(seed);
  if (!items.length) return noProposals(seed, done, original, agentText);
  try {
    if (seed % 2)
      await stet.reject(
        items.map((i) => i.id),
        { mode: "all" },
      );
    else {
      await stet.accept(items.map((i) => i.id));
      await stet.undoMany(items.map((i) => i.id));
    }
    const want = seed % 2 ? "rejected" : "pending";
    const off = (await stet.store.items()).filter((i) => i.status !== want);
    if (off.length) return fail(seed, done, `not ${want}: ${off.map((i) => `${i.id} ${i.status}`).join(", ")}`);
    return read(repo, "main.tex") === original
      ? null
      : fail(seed, done, `${seed % 2 ? "reject" : "undo"}: text differs ${firstDiff(read(repo, "main.tex"), original)}`);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0]);
  }
};

/** Accepting and rejecting at random, then undoing every decision in random order, gives the paper back. */
export const decideAndUndo: Scenario = async (seed) => {
  const { stet, repo, original, agentText, items, done, r } = await round(seed);
  if (!items.length) return noProposals(seed, done, original, agentText);
  const order: string[] = [];
  try {
    for (let guard = 0; guard < 500; guard++) {
      const live = (await stet.store.items()).filter((i) => i.status === "pending");
      if (!live.length) break;
      const it = r.pick(live);
      const ids = [it.id, ...linkedRest([it.id], await stet.lookup()).map((x: Item) => x.id)];
      if (r.next() < 0.5) {
        order.push(`a${ids.join("+")}`);
        await stet.accept(ids);
      } else {
        order.push(`r${ids.join("+")}`);
        await stet.reject(ids, { mode: "all" });
      }
    }
    // Undoing one change undoes the rest decided with it.
    for (let guard = 0; guard < 500; guard++) {
      const back = (await stet.store.items()).filter((i) => i.status === "accepted" || i.status === "rejected");
      if (!back.length) break;
      const it = r.pick(back);
      order.push(`u${it.id}`);
      await stet.undo(it.id);
    }
    return read(repo, "main.tex") === original ? null : fail(seed, done, `text differs ${firstDiff(read(repo, "main.tex"), original)}`, order);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0], order);
  }
};

type Round = Awaited<ReturnType<typeof round>>;

/** The ids decided together with `id`: it and what it is linked with. */
const withLinked = async (stet: Round["stet"], id: string) => [id, ...linkedRest([id], await stet.lookup()).map((x: Item) => x.id)];

const state = async ({ stet, repo }: Pick<Round, "stet" | "repo">) => ({ text: read(repo, "main.tex"), items: await stet.store.items() });

/** A refused accept changes nothing: what it did change, or null. */
function refusedCleanly(before: Awaited<ReturnType<typeof state>>, after: Awaited<ReturnType<typeof state>>): string | null {
  if (before.text !== after.text) return `the paper changed ${firstDiff(after.text, before.text)}`;
  const moved = after.items.filter((i, k) => i.status !== before.items[k]?.status);
  return moved.length ? `${moved.map((i) => `${i.id} is ${i.status}`).join(", ")}` : null;
}

/**
 * A paragraph none of `taken` is in or next to whose text isn't in the paper any more, or null.
 * (One begun by a sentence accepted where `taken` inserts a paragraph is split there.)
 */
function untouchedLost(before: Awaited<ReturnType<typeof state>>, after: string, taken: Item[]): string | null {
  const old = before.text.split("\n");
  const paragraphs = paragraphLines(old).map((i) => old[i]!);
  const atOneSpot = (p: string) =>
    before.items.some(
      (o) => o.status === "accepted" && !o.oldText && p.includes(o.newText.trim()) && taken.some((it) => !it.oldText && it.range.start === o.range.start),
    );
  return paragraphs.find((p) => !after.includes(p) && !taken.some((it) => touches(it, [p])) && !atOneSpot(p)) ?? null;
}

/**
 * Accept `agent`'s pending changes one by one (each with what it is linked with), in random order;
 * `commit` decides each accept's commit. An error, or null.
 */
async function acceptPending(
  { stet, repo, r }: Pick<Round, "stet" | "repo" | "r">,
  order: string[],
  opts: { agent?: string; commit?: () => boolean; staleOk?: boolean } = {},
): Promise<string | null> {
  for (let guard = 0; guard < 500; guard++) {
    const live = (await stet.store.items()).filter((i) => i.status === "pending" && (!opts.agent || i.agent === opts.agent));
    if (!live.length) return null;
    const ids = await withLinked(stet, r.pick(live).id);
    const commit = opts.commit?.() ?? false;
    order.push(`${commit ? "c" : "a"}${ids.join("+")}`);
    const before = await state({ stet, repo });
    const taken = before.items.filter((i) => ids.includes(i.id));
    let res: Awaited<ReturnType<typeof stet.accept>>;
    try {
      res = await stet.accept(ids, { commit });
    } catch (e: any) {
      // Linked with a change that went stale: refused by design (reject, or override).
      if (!opts.staleOk || !/is linked with .*which went stale|are linked with .*which went stale/.test(e.message)) throw e;
      const changed = refusedCleanly(before, await state({ stet, repo }));
      if (changed) return `refusing ${ids[0]}: ${changed}`;
      order.push(`r${ids.join("+")}`);
      await stet.reject(ids, { mode: "all" });
      continue;
    }
    const after = await state({ stet, repo });
    const lost = untouchedLost(before, after.text, taken);
    if (lost) return `accepting ${ids.join("+")} changed a paragraph it has nothing to do with: ${JSON.stringify(lost)}`;
    if (after.items.some((i) => !ids.includes(i.id) && i.status === "accepted" && before.items.find((b) => b.id === i.id)!.status !== "accepted"))
      return `accepting ${ids.join("+")} accepted other changes too`;
    if (res.stale.length && !opts.staleOk) return `accepting ${ids[0]} made ${res.stale.map((x) => x.id).join(", ")} stale`;
  }
  return "more than 500 accepts";
}

/** Undo every accepted and rejected change, picked at random (undoing one undoes those decided with it). */
async function undoAll({ stet, r }: Pick<Round, "stet" | "r">, order: string[]) {
  for (let guard = 0; guard < 500; guard++) {
    const back = (await stet.store.items()).filter((i) => i.status === "accepted" || i.status === "rejected");
    if (!back.length) return;
    const it = r.pick(back);
    order.push(`u${it.id}`);
    await stet.undo(it.id);
  }
}

/**
 * Two agents edit the same paper. Accepting everything of the first gives its text; then each
 * change of the second is stale, can be accepted, or is linked with a stale one (rejected then);
 * undoing every decision gives the paper back.
 */
export const twoAgents: Scenario = async (seed) => {
  const r = rng(seed);
  const secs = paper(r);
  const original = render(secs);
  const done: string[] = [];
  const texts = [agentVersion(r, secs, { n: 0 }, done), agentVersion(r, secs, { n: 500 }, done)];
  Object.assign(fuzzRun()?.inputs ?? {}, { original, agentTexts: texts, edits: done });
  const made = await setup({ "main.tex": original });
  const repo = made.repo;
  const stet = recorded(made.stet, repo);
  const subs = [];
  for (const [n, id] of ["a", "b"].entries()) {
    const { worktree } = await stet.newAgent(id);
    write(worktree, "main.tex", texts[n]!);
    subs.push(await stet.submit(id, { title: "fuzz" }));
  }
  const order: string[] = [];
  try {
    for (const [n, sub] of subs.entries()) {
      const empty = !sub.items.length && noProposals(seed, done, original, texts[n]!);
      if (empty) return `${n === 0 ? "first" : "second"} agent: ${empty}`;
    }
    if (subs[0]!.items.length) {
      order.push("a*");
      await stet.accept(subs[0]!.items.map((i) => i.id));
      if (read(repo, "main.tex") !== texts[0]) return fail(seed, done, `first agent: text differs ${firstDiff(read(repo, "main.tex"), texts[0]!)}`, order);
    }
    const err = await acceptPending({ stet, repo, r }, order, { agent: "b", staleOk: true });
    if (err) return fail(seed, done, err, order);
    const left = (await stet.store.items()).filter((i) => i.status !== "accepted" && i.status !== "stale" && i.status !== "rejected");
    if (left.length) return fail(seed, done, `left ${left.map((i) => `${i.id} ${i.status}`).join(", ")}`, order);
    await undoAll({ stet, r }, order);
    return read(repo, "main.tex") === original ? null : fail(seed, done, `undo: text differs ${firstDiff(read(repo, "main.tex"), original)}`, order);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0], order);
  }
};

/** Paragraph lines of a LaTeX text (not commands, not blank). */
const paragraphLines = (lines: string[]) => lines.flatMap((l, i) => (/^[A-Z].*\.$/.test(l) ? [i] : []));

/** The reviewer's own edit between rounds: a sentence added to a paragraph. The text, and the paragraph as it was. */
function reviewerEdit(r: ReturnType<typeof rng>, text: string, n: number): { text: string; paragraph: string | null } {
  const lines = text.split("\n");
  const at = paragraphLines(lines);
  if (!at.length) return { text, paragraph: null };
  const i = r.pick(at);
  const paragraph = lines[i]!;
  lines[i] = `${paragraph} The reviewer adds sentence ${n}.`;
  return { text: lines.join("\n"), paragraph };
}

/** Whether a change is in or next to one of these paragraphs (by its old text or its context). */
const touches = (it: Item, paragraphs: string[]) => {
  const { before, after } = it.context;
  const old = it.oldText.trim();
  // A word says nothing by itself (accepting one in the wrong paragraph passed, which had it too):
  // with what is next to it on its line.
  const own =
    old.length >= 15 || !old
      ? [old]
      : [`${before.split("\n").at(-1)!.slice(-8)}${it.oldText}`, `${it.oldText}${after.split("\n")[0]!.slice(0, 8)}`].filter((s) => s !== it.oldText);
  // A paragraph another accepted change had added a sentence to, replaced but for that.
  const mostly = (p: string) => p.length > 40 && (it.oldText.includes(p.slice(0, 40)) || it.oldText.includes(p.slice(-40)));
  return paragraphs.some(
    (p) =>
      it.oldText.includes(p) || mostly(p) || [...own, before.trimEnd().slice(-15), after.trimStart().slice(0, 15)].some((s) => s.length > 0 && p.includes(s)),
  );
};

const REFUSED = /^\s+(\d+\.\d+): /gm;

/** The agent's second-round edit: a word of a paragraph replaced. */
function wordEdit(r: ReturnType<typeof rng>, text: string): string {
  const lines = text.split("\n");
  const at = paragraphLines(lines);
  if (!at.length) return text;
  const i = r.pick(at);
  const w = lines[i]!.split(" ");
  const j = 1 + r.int(Math.max(1, w.length - 2));
  if (!WORDS.includes(w[j]!)) return text;
  w[j] = r.pick(WORDS.filter((x) => x !== w[j]));
  lines[i] = w.join(" ");
  return lines.join("\n");
}

/**
 * The review base moves between rounds: some changes accepted (sometimes committed), the reviewer
 * edits (sometimes commits), the agent syncs and edits again. Accepting everything pending then
 * gives the agent's workspace text, when nothing became stale.
 */
export const movingBase: Scenario = async (seed) => {
  const rd = await round(seed);
  const { stet, repo, wt, original, agentText, items, done, r } = rd;
  if (!items.length) return noProposals(seed, done, original, agentText);
  const order: string[] = [];
  try {
    for (let n = 0; n < 1 + r.int(3); n++) {
      const live = (await stet.store.items()).filter((i) => i.status === "pending");
      if (!live.length) break;
      const ids = await withLinked(stet, r.pick(live).id);
      const commit = r.next() < 0.5;
      order.push(`${commit ? "c" : "a"}${ids.join("+")}`);
      await stet.accept(ids, { commit });
    }
    const edited: string[] = [];
    for (let n = 0; n < 1 + r.int(2); n++) {
      const e = reviewerEdit(r, read(repo, "main.tex"), 2000 + n);
      write(repo, "main.tex", e.text);
      if (e.paragraph) edited.push(e.paragraph);
      order.push("edit");
    }
    const committed = r.next() < 0.5;
    if (committed) {
      git(repo, "commit", "-qam", "reviewer");
      order.push("commit");
    }
    order.push("sync");
    await stet.sync("a");
    for (let n = 0; n < 1 + r.int(3); n++) write(wt, "main.tex", wordEdit(r, read(wt, "main.tex")));
    order.push("submit");
    await stet.submit("a", { title: "fuzz 2" });
    // Accept everything pending. A change in or next to a paragraph the reviewer edited and didn't
    // commit may be refused ("you edited the text around it"), and one linked with a change that
    // went stale: it is rejected then. Any other refusal fails.
    let refused = false;
    for (let guard = 0; guard < 500; guard++) {
      const live = (await stet.store.items()).filter((i) => i.status === "pending");
      if (!live.length) break;
      const ids = await withLinked(stet, r.pick(live).id);
      order.push(`a${ids.join("+")}`);
      const before = await state(rd);
      try {
        await stet.accept(ids);
      } catch (e: any) {
        const changed = refusedCleanly(before, await state(rd));
        if (changed) return fail(seed, done, `refusing ${ids[0]}: ${changed}`, order);
        // Linked with a change that went stale (the reviewer edited a paragraph the agent moved,
        // say: the move's deletion can't be located): refused by design, rejected then.
        if (/(is|are) linked with .*which went stale/.test(e.message)) {
          order.push(`r${ids.join("+")}`);
          await stet.reject(ids, { mode: "all" });
          refused = true;
          continue;
        }
        const failed = [...String(e.message).matchAll(REFUSED)].map((m) => m[1]!);
        const items = await Promise.all(failed.map((id) => stet.store.getItem(id)));
        if (committed || !failed.length || !items.every((it) => it && touches(it, edited))) throw e;
        order.push(`refused, r${ids.join("+")}`);
        await stet.reject(ids, { mode: "all" });
        refused = true;
      }
    }
    const reviewerSentences = (text: string) => [...text.matchAll(/The reviewer adds sentence \d+\./g)].map((hit) => hit[0]).sort();
    const actual = reviewerSentences(read(repo, "main.tex"));
    const expected = edited.map((_, n) => `The reviewer adds sentence ${2000 + n}.`);
    if (actual.join("\n") !== expected.join("\n"))
      return fail(seed, done, `reviewer sentences: ${actual.join(" ") || "none"}, expected ${expected.join(" ")}`, order);
    if (!committed && reviewerSentences(read(wt, "main.tex")).length) return fail(seed, done, "agent got the reviewer's private edits", order);
    if (refused || (await stet.store.items()).some((i) => i.status === "stale")) return null;
    // Uncommitted edits of the reviewer stay theirs: the agent doesn't get them.
    const mine = (t: string) => (committed ? t : t.replace(/ The reviewer adds sentence \d+\./g, ""));
    return mine(read(repo, "main.tex")) === read(wt, "main.tex")
      ? null
      : fail(seed, done, `text differs from the workspace ${firstDiff(mine(read(repo, "main.tex")), read(wt, "main.tex"))}`, order);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0], order);
  }
};

/**
 * Review and Diff snapshots outdated by what happened since they were opened: a save from a
 * Review document opened before a wording saved in a Diff, an accept or a reject, is refused for
 * the change that moved, and stored wording is never overwritten; an outdated Diff save too.
 */
export const staleSnapshots: Scenario = async (seed) => {
  const { stet, repo, original, agentText, items, done, r } = await round(seed);
  if (!items.length) return noProposals(seed, done, original, agentText);
  const order: string[] = [];
  try {
    const doc = await stet.reviewOf("main.tex", read(repo, "main.tex"));
    const editable = doc.regions.filter((g) => g.end - g.start >= 2);
    if (!editable.length) return null;
    const target = r.pick(editable);
    const shown = doc.content.slice(target.start, target.end);
    const what = r.int(4);
    if (what === 0) {
      order.push(`diff ${target.id}`);
      await stet.setDraft(target.id, `${shown} (reworded)`, shown);
    } else if (what === 1) {
      order.push(`accept ${target.id}`);
      await stet.accept(await withLinked(stet, target.id));
    } else if (what === 2) {
      order.push(`reject ${target.id}`);
      await stet.reject([target.id], { mode: "all" });
    } else order.push("nothing");
    const before = await stet.store.getItem(target.id);
    // The old document, with a letter typed inside the target's text.
    const edited = `${doc.content.slice(0, target.start + 1)}Q${doc.content.slice(target.start + 1)}`;
    const saved = await stet.saveReview(doc, edited);
    const after = await stet.store.getItem(target.id);
    if (what === 3) {
      if ("error" in saved) return fail(seed, done, `a current review was refused: ${saved.error}`, order);
      if (!saved.changed.includes(target.id) || after?.draft === undefined) return fail(seed, done, "a current review saved nothing", order);
      // The Diff editor opened before that save is now outdated.
      try {
        await stet.setDraft(target.id, `${shown} (from the Diff)`, shown);
        return fail(seed, done, "an outdated Diff save was taken", order);
      } catch (e: any) {
        if (e.code !== "scope_changed") throw e;
      }
      return (await stet.store.getItem(target.id))?.draft === after.draft ? null : fail(seed, done, "an outdated Diff save changed the wording", order);
    }
    if (!("error" in saved)) return fail(seed, done, `an outdated review was saved (${saved.changed.join(", ")})`, order);
    if (JSON.stringify(before) !== JSON.stringify(after)) return fail(seed, done, `an outdated review changed ${target.id}`, order);
    return null;
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0], order);
  }
};

/**
 * A Jujutsu project. Even seeds: changes accepted one by one, some committed (`jj commit`), give
 * the agent's text and leave jj without conflicts. Odd seeds: accepted and rejected at random,
 * then every decision undone in random order, give the paper back.
 */
export const jujutsuRounds: Scenario = async (seed) => {
  const rd = await round(seed, { jj: true });
  const { stet, repo, original, agentText, items, done, r } = rd;
  if (!items.length) return noProposals(seed, done, original, agentText);
  const order: string[] = [];
  try {
    if (seed % 2 === 0) {
      const err = await acceptPending(rd, order, { commit: () => r.next() < 0.4 });
      if (err) return fail(seed, done, err, order);
      if (read(repo, "main.tex") !== agentText) return fail(seed, done, `text differs ${firstDiff(read(repo, "main.tex"), agentText)}`, order);
      const conflicts = jj(repo, "log", "--no-graph", "-r", "conflicts()", "-T", "change_id.short()").trim();
      return conflicts ? fail(seed, done, `jj has conflicts: ${conflicts}`, order) : null;
    }
    for (let guard = 0; guard < 500; guard++) {
      const live = (await stet.store.items()).filter((i) => i.status === "pending");
      if (!live.length) break;
      const ids = await withLinked(stet, r.pick(live).id);
      if (r.next() < 0.5) {
        order.push(`a${ids.join("+")}`);
        await stet.accept(ids, { commit: false });
      } else {
        order.push(`r${ids.join("+")}`);
        await stet.reject(ids, { mode: "all" });
      }
    }
    await undoAll(rd, order);
    return read(repo, "main.tex") === original ? null : fail(seed, done, `undo: text differs ${firstDiff(read(repo, "main.tex"), original)}`, order);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0], order);
  }
};

/**
 * Every kind of decision (accept, revision request, and the three ways to reject part of a linked
 * group) mixed with undoing one or a few of them. An undo takes back exactly what `undoneWith` says
 * (the panel announces it from that), and nothing else changes state. At the end every decision is
 * undone, which gives the paper back, and accepting everything then gives the agent's text.
 */
export const mixedDecisions: Scenario = async (seed) => {
  const rd = await round(seed);
  const { stet, repo, original, agentText, items, done, r } = rd;
  if (!items.length) return noProposals(seed, done, original, agentText);
  const order: string[] = [];
  // Which decision each decided change is of, kept here: what an undo must take back, whatever the rule says.
  const of = new Map<string, number>();
  let decisions = 0;
  const decide = async (what: string, act: () => Promise<unknown>) => {
    order.push(what);
    const before = await stet.store.items();
    await act();
    decisions++;
    for (const i of await stet.store.items()) {
      const was = before.find((b) => b.id === i.id)!;
      if (i.status !== was.status) of.set(i.id, decisions);
      // Asked for a revision twice: it stays asked for until that is taken back itself.
      else if (i.history.length !== was.history.length) of.delete(i.id);
    }
  };
  const undo = async (picked: Item[]): Promise<string | null> => {
    const ids = picked.map((i) => i.id);
    const look = await stet.lookup();
    const told = [...new Set(picked.flatMap((i) => undoneWith(i, look).map((u) => u.id)))].sort().join(", ");
    // A revision request is taken back alone, a rejection with all it decided, and an accept also
    // with the changes that can't be accepted without it, if they were accepted later.
    const all = await stet.store.items();
    const together = (i: Item) => {
      if (i.status === "needs_revision") return [i.id];
      const mates = [...of.keys()].filter((id) => of.get(id) === of.get(i.id));
      if (i.status === "rejected") return mates;
      const units = i.groups.map((g) => look.group(g)!).filter((g) => g.kind === "linked");
      const unit = [...moveOthers(i), ...units.flatMap((g) => linkedUnit(g, i.id))];
      return [...mates, ...all.filter((o) => unit.includes(o.id) && o.status === "accepted").map((o) => o.id)];
    };
    const want = [...new Set(picked.flatMap(together))].sort().join(", ");
    const before = await state(rd);
    order.push(`u${ids.join("+")}`);
    const res = await stet.undoMany(ids);
    const after = await state(rd);
    const back = after.items.filter((i) => i.status !== before.items.find((b) => b.id === i.id)!.status).map((i) => i.id);
    for (const id of back) of.delete(id);
    const open = new Set(after.items.filter((i) => i.status === "pending").map((i) => i.id));
    const left = back.filter((id) => !open.has(id));
    if (left.length) return `undoing ${ids.join(", ")} left ${left.join(", ")} not pending`;
    const reported = res.reopened.map((i) => i.id).sort();
    for (const [who, got] of [
      ["took back", back.sort().join(", ")],
      ["announced", told],
      ["reported", reported.join(", ")],
    ])
      if (got !== want) return `undoing ${ids.join(", ")} ${who} ${got}, not ${want}`;
    return null;
  };
  const decided = async () => (await stet.store.items()).filter((i) => ["accepted", "rejected", "needs_revision"].includes(i.status));
  try {
    for (let n = 0; n < 4 + r.int(12); n++) {
      const back = await decided();
      const live = (await stet.store.items()).filter((i) => i.status === "pending");
      if (back.length && (!live.length || r.chance(0.35))) {
        const err = await undo([...new Set(Array.from({ length: 1 + r.int(3) }, () => r.pick(back)))]);
        if (err) return fail(seed, done, err, order);
        continue;
      }
      // Half the time one that is linked: most changes aren't, and the rules are about those.
      const look = await stet.lookup();
      const linked = live.filter((i) => linkedRest([i.id], look).length);
      const it = r.pick(linked.length && r.chance(0.5) ? linked : live);
      const kind = r.int(5);
      if (kind <= 1) {
        const ids = await withLinked(stet, it.id);
        await decide(`a${ids.join("+")}`, () => stet.accept(ids, { commit: false }));
      } else if (kind === 2) await decide(`v${it.id}`, () => stet.requestRevision(it.id, "please"));
      else {
        const mode = r.pick(["all", "revise-rest", "only"] as const);
        await decide(`r(${mode})${it.id}`, () => stet.reject([it.id], { mode }));
      }
    }
    for (let guard = 0; guard < 500; guard++) {
      const back = await decided();
      if (!back.length) break;
      const err = await undo([r.pick(back)]);
      if (err) return fail(seed, done, err, order);
    }
    if (read(repo, "main.tex") !== original) return fail(seed, done, `undo: text differs ${firstDiff(read(repo, "main.tex"), original)}`, order);
    order.push("a*");
    await stet.accept(
      items.map((i) => i.id),
      { commit: false },
    );
    return read(repo, "main.tex") === agentText
      ? null
      : fail(seed, done, `accepted again: text differs ${firstDiff(read(repo, "main.tex"), agentText)}`, order);
  } catch (e: any) {
    return fail(seed, done, e.message.split("\n")[0], order);
  }
};

/**
 * Where a word's change is found after the reviewer moved, added, deleted and reworded text
 * (`anchor`, no project needed): in its own sentence, known by its number, or nowhere (also when
 * that was deleted).
 */
export const wordPlaces: Scenario = async (seed) => {
  const r = rng(seed);
  const secs = paper(r);
  const ref = render(secs);
  const done: string[] = [];
  const target = agentVersion(r, secs, { n: 0 }, done);
  /** The number of the sentence holding `at`. */
  const sentenceAt = (text: string, at: number) => /^[^\n]*?(?<= )(\d+)\. ?/.exec(text.slice(at).replace(/\$[^$\n]*\$/g, (m) => "x".repeat(m.length)))?.[1];
  for (const m of ref.matchAll(/(?<= )[a-z]+(?= )/g)) {
    const [start, end] = [m.index, m.index + m[0].length];
    const own = sentenceAt(ref, start);
    if (!own || !WORDS.includes(m[0])) continue;
    const span = anchor({ oldText: m[0], newText: "", range: { start, end }, context: captureContext(ref, start, end) }, target, ref);
    const found = span && sentenceAt(target, span.start);
    // (The papers have few words: the same ones right beside it in another sentence are chance.)
    const alike = span && (target.slice(0, span.start).endsWith(ref.slice(start - 12, start)) || target.startsWith(ref.slice(end, end + 12), span.end));
    if (span && found !== own && !alike)
      return fail(
        seed,
        done,
        `${JSON.stringify(m[0])} of sentence ${own} (${JSON.stringify(ref.slice(start - 25, end + 25))}) was found in sentence ${found} (${JSON.stringify(target.slice(span.start - 25, span.end + 25))})`,
      );
  }
  return null;
};

/** Scenarios that need `jj` ({@link hasJj}). */
export const JJ_SCENARIOS: [string, Scenario][] = [["a Jujutsu project: accepting with some commits, or deciding and undoing everything", jujutsuRounds]];

export const SCENARIOS: [string, Scenario][] = [
  ["accepting everything at once gives the agent's text", acceptAll],
  ["accepting change by change, in random order, gives the agent's text", acceptOneByOne],
  ["rejecting everything, or undoing an accept of everything, leaves the paper", rejectOrUndoAll],
  ["accepting and rejecting at random, then undoing every decision in random order, gives the paper back", decideAndUndo],
  ["two agents on one paper: the first's text, the second's changes accepted or stale, all undone", twoAgents],
  ["a review base that moves between rounds: accepting everything gives the agent's text", movingBase],
  ["outdated Review and Diff snapshots are refused and overwrite nothing", staleSnapshots],
  ["every kind of decision and undo mixed: an undo takes back what it announces", mixedDecisions],
  ["a word's change is found in its own sentence after other edits, or not at all", wordPlaces],
];
