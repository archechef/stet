/**
 * Baselines of what 1.x keeps stable (README, *Compatibility*): a test compares what the current
 * build has with a recorded baseline, where additions pass and anything removed, renamed or retyped
 * fails. `STET_BASELINE_RECORD=1` writes the baseline anew from the current build: do that only
 * for a deliberate change, with a changelog note (in 1.x: only additions).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expect } from "vitest";

/** `value` as "path: type" lines, arrays by their first element (`items[].id: string`). */
export function shape(value: unknown, path = "", out = new Set<string>()): Set<string> {
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (path) out.add(`${path}: ${type}`);
  if (Array.isArray(value)) {
    if (value.length) shape(value[0], `${path}[]`, out);
  } else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) shape(v, path ? `${path}.${k}` : k, out);
  return out;
}

/**
 * The baseline in `file` (`{ name: lines }`) must be contained in `current`: every line of it still
 * there. Recording writes `current` instead.
 */
export function expectBaseline(file: string, current: Record<string, Iterable<string>>) {
  const now = Object.fromEntries(Object.entries(current).map(([k, v]) => [k, [...new Set(v)].sort()]));
  if (process.env.STET_BASELINE_RECORD) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(now, null, 2)}\n`);
    return;
  }
  if (!existsSync(file)) throw new Error(`No baseline ${file}: record it with STET_BASELINE_RECORD=1.`);
  const base: Record<string, string[]> = JSON.parse(readFileSync(file, "utf8"));
  const lost: Record<string, string[]> = {};
  for (const [name, lines] of Object.entries(base)) {
    const have = new Set(now[name] ?? []);
    const gone = lines.filter((l) => !have.has(l));
    if (gone.length) lost[name] = gone;
  }
  expect(lost, "removed, renamed or retyped since the 1.x baseline").toEqual({});
}
