/**
 * Randomised rounds: a generated LaTeX paper, random agent edits, and what the reviewer's
 * decisions must give. Accepting everything gives the agent's text, in any order; rejecting
 * everything leaves the paper as it was; undoing decisions takes it back exactly. Seeded: a
 * failure names its seed. `fuzz.perf.ts` runs many seeds (`npm run test:perf`, `FUZZ_SEED=<n>`,
 * `FUZZ_N`, `FUZZ_START`); `fuzz.test.ts` a few, and the seeds that found bugs.
 */
import { type Item, isLive, linkedRest } from "../src/model.js";
import { read, setup, write } from "./helpers.js";

/** mulberry32: small, seeded, good enough to pick edits. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: T[]) => xs[Math.floor(next() * xs.length)]! };
}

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

export async function round(seed: number) {
  const r = rng(seed);
  const secs = paper(r);
  const original = render(secs);
  const edited = secs.map((ps) => [...ps]);
  const k = { n: 0 };
  const done: string[] = [];
  for (let e = 0; e < 1 + r.int(6); e++) done.push(mutate(r, edited, k));
  let agentText = render(edited);
  if (r.next() < 0.3) {
    agentText = renameLabel(agentText, 1 + r.int(3));
    done.push("rename label");
  }
  const { stet, repo } = await setup({ "main.tex": original });
  const { worktree: wt } = await stet.newAgent("a");
  write(wt, "main.tex", agentText);
  const sub = await stet.submit("a", { title: "fuzz" });
  if (process.env.FUZZ_DUMP) (await import("node:fs")).writeFileSync(`${process.env.FUZZ_DUMP}-${seed}.json`, JSON.stringify({ original, agentText }));
  return { stet, repo, original, agentText, items: sub.items, done, r };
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

export const SCENARIOS: [string, Scenario][] = [
  ["accepting everything at once gives the agent's text", acceptAll],
  ["accepting change by change, in random order, gives the agent's text", acceptOneByOne],
  ["rejecting everything, or undoing an accept of everything, leaves the paper", rejectOrUndoAll],
  ["accepting and rejecting at random, then undoing every decision in random order, gives the paper back", decideAndUndo],
];
