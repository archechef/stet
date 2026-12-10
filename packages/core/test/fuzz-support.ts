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
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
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
