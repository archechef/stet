import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

/** mulberry32: small and seeded so failures can be replayed. */
export function fuzzRng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!,
  };
}

const MAX_SEED = 0xffffffff;

export function fuzzSeedRange(env: NodeJS.ProcessEnv): { first: number; last: number } {
  const integer = (name: string, value: string, min: number) => {
    const n = Number(value);
    if (!/^\d+$/.test(value) || !Number.isInteger(n) || n < min || n > MAX_SEED) {
      throw new Error(`${name} must be an integer from ${min} to ${MAX_SEED}. Got ${JSON.stringify(value)}.`);
    }
    return n;
  };
  if (env.FUZZ_SEED !== undefined) {
    const seed = integer("FUZZ_SEED", env.FUZZ_SEED, 0);
    return { first: seed, last: seed };
  }
  const first = integer("FUZZ_START", env.FUZZ_START ?? "1", 0);
  const count = integer("FUZZ_N", env.FUZZ_N ?? "60", 1);
  const last = first + count - 1;
  if (last > MAX_SEED) throw new Error(`FUZZ_START and FUZZ_N select a seed above ${MAX_SEED}.`);
  return { first, last };
}

/** A prefix, rather than a path shared by every scenario using the same seed. */
export function dumpFuzzCase(scenario: string, seed: number, inputs: unknown): string | undefined {
  const prefix = process.env.FUZZ_DUMP;
  if (!prefix) return undefined;
  const path = `${prefix}-${scenario}-${seed}-${randomUUID()}.json`;
  writeFileSync(path, `${JSON.stringify({ scenario, seed, inputs }, null, 2)}\n`);
  return path;
}

/** One operation of a run and what it left, for the dump of a failure. */
export interface FuzzStep {
  what: string;
  result: unknown;
}

/** A run being recorded: what it started from, what it did, and the agent's edits left out of it. */
export interface FuzzRun {
  inputs: Record<string, unknown>;
  steps: FuzzStep[];
  /** Numbers of the agent's edits (from 1, in order) not made, and how many there were. */
  skip: ReadonlySet<number>;
  edits: number;
}
const running = new AsyncLocalStorage<FuzzRun>();
export const fuzzRun = (): FuzzRun | undefined => running.getStore();

/** `FUZZ_SKIP=2,3`: the edits a failure was found not to need (see `runFuzz`), left out of its replay. */
export function fuzzSkip(env: NodeJS.ProcessEnv): Set<number> {
  const list = (env.FUZZ_SKIP ?? "").split(",").filter(Boolean);
  if (list.some((n) => !/^[1-9]\d*$/.test(n))) throw new Error(`FUZZ_SKIP must be edit numbers, as 2,3. Got ${JSON.stringify(env.FUZZ_SKIP)}.`);
  return new Set(list.map(Number));
}

/**
 * Run a scenario for `seed`. One that fails is run again with each of the agent's edits left out in
 * turn, to find the few it takes: the failure, those edits, and (with FUZZ_DUMP) a file with the
 * inputs, every operation and what it left. Null when it passes.
 */
export async function runFuzz(name: string, seed: number, scenario: (seed: number) => unknown, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const attempt = async (skip: ReadonlySet<number>) => {
    const run: FuzzRun = { inputs: {}, steps: [], skip, edits: 0 };
    const error = await running.run(run, async () => {
      try {
        return ((await scenario(seed)) as string | null | undefined) ?? null;
      } catch (e) {
        return e instanceof Error && e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : String(e);
      }
    });
    return error === null ? null : { error, run };
  };
  const first = await attempt(fuzzSkip(env));
  if (!first) return null;
  let least = first;
  for (let again = true; again; ) {
    again = false;
    for (let n = 1; n <= first.run.edits; n++) {
      if (least.run.skip.has(n)) continue;
      const smaller = await attempt(new Set([...least.run.skip, n]));
      if (!smaller) continue;
      least = smaller;
      again = true;
    }
  }
  const skip = [...least.run.skip].sort((a, b) => a - b).join(",");
  const dump = first.run.edits
    ? dumpFuzzCase(name.replace(/\W+/g, "-").slice(0, 40), seed, { skip, error: least.error, ...least.run.inputs, steps: least.run.steps })
    : undefined;
  return [
    `${name}, seed ${seed}: ${first.error}`,
    ...(least !== first ? [`The same without edits ${skip}: ${least.error}`] : []),
    ...(dump ? [`Inputs and operations: ${dump}`] : []),
    `Replay: ${skip ? `FUZZ_SKIP=${skip} ` : ""}FUZZ_SEED=${seed} npm run test:perf -- packages/core/test/fuzz.perf.ts -t '${name}'`,
  ].join("\n");
}
