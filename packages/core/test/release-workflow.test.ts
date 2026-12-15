/** The release workflow: who gets a publishing token, and what runs with it (security audit 0d80bf7, P3). */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const text = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

describe("publishing to Open VSX", () => {
  const job = /^ {2}openvsx:\n((?: {4}.*\n|\n)+)/m.exec(text(".github/workflows/release.yml"))![1]!;
  const [head, ...steps] = job.split(/^ {6}- /m);

  it("gives the token to the publish step only", () => {
    // The job itself knows only whether there is one.
    expect(head!.match(/secrets\.\w+.*/g)).toEqual(["secrets.OVSX_PAT != '' }}"]);
    const withToken = steps.filter((s) => s.includes("OVSX_PAT"));
    expect(withToken).toHaveLength(1);
    expect(withToken[0]).toMatch(/^name: Publish to Open VSX\n/);
    // In the environment, not on the command line, where other processes see it.
    expect(withToken[0]!.split("run:")[1]).not.toContain("OVSX_PAT");
  });

  it("runs a publisher pinned by a lock file, its install scripts off", () => {
    expect(job).not.toMatch(/\bnpx\b|npm (exec|install|i)\b/);
    expect(job).toContain("npm ci --ignore-scripts --prefix .github/ovsx");
    const { dependencies } = JSON.parse(text(".github/ovsx/package.json"));
    expect(dependencies.ovsx).toMatch(/^\d+\.\d+\.\d+$/);
    const { packages } = JSON.parse(text(".github/ovsx/package-lock.json")) as { packages: Record<string, Record<string, unknown>> };
    expect(packages["node_modules/ovsx"]!.version).toBe(dependencies.ovsx);
    for (const [path, p] of Object.entries(packages)) {
      if (!path) continue;
      expect(p.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(p.integrity, path).toMatch(/^sha512-/);
    }
  });
});
