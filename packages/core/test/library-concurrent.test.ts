/** Imports into the shared profile library from several processes at once (release readiness 0d3e305). */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const LIBRARY = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../dist/lang/library.js")).href;

describe("the profile library", () => {
  it("keeps every profile six processes import at once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stet-library-"));
    try {
      const imports = Array.from({ length: 6 }, (_, k) => {
        const script = `
          const { addToLibrary, readLibrary } = await import(${JSON.stringify(LIBRARY)});
          const ok = await addToLibrary(Buffer.from("export default { id: 'p${k}' }; // ${k}"), { id: "p${k}", name: "P${k}", defaultFiles: ["*.p${k}"] });
          if (!ok) process.exit(3);
        `;
        return promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, STET_PROFILE_LIBRARY: dir } });
      });
      await Promise.all(imports);
      const { readLibrary } = await import(LIBRARY);
      const before = process.env.STET_PROFILE_LIBRARY;
      process.env.STET_PROFILE_LIBRARY = dir;
      try {
        expect((await readLibrary()).map((e: { id: string }) => e.id).sort()).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]);
      } finally {
        process.env.STET_PROFILE_LIBRARY = before;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
