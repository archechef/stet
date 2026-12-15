/** The CLI killed before every one of its writes in turn, then run again (see `crash-points.ts`). */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { crashEverywhere, OPERATIONS } from "./crash-points.js";
import { CLI_DIST } from "./helpers.js";

// POSIX only: SIGKILL.
describe.skipIf(process.platform === "win32" || !existsSync(CLI_DIST))("killed before every write, then run again", () => {
  for (const name of Object.keys(OPERATIONS)) {
    it(name, async () => {
      const { writes, tried, bad } = await crashEverywhere(name);
      expect(bad, bad.join("\n")).toEqual([]);
      console.log(`${name}: ${tried} of ${writes.length} writes`);
      expect(tried).toBeGreaterThan(writes.length - 3);
    }, 300_000);
  }
});
