/** The CLI killed before its writes, then run again (see `crash-points.ts`); `crash-points.perf.ts` tries every write. */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crashEverywhere, OPERATIONS, representative } from "./crash-points.js";
import { CLI_DIST } from "./helpers.js";

// POSIX only: SIGKILL.
describe.skipIf(process.platform === "win32" || !existsSync(CLI_DIST))("killed before a write, then run again", () => {
  for (const name of Object.keys(OPERATIONS)) {
    it(name, async () => {
      const { writes, tried, bad } = await crashEverywhere(name, representative);
      expect(bad, bad.join("\n")).toEqual([]);
      expect(tried).toBeGreaterThan(5);
      expect(writes.length).toBeGreaterThan(tried);
    }, 300_000);
  }
});
