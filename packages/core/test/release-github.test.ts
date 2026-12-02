/**
 * scripts/github-release.mjs, run against a stand-in `gh` that keeps the release in a folder
 * (release readiness follow-up, P1): a retry never leaves other bytes, or checksums for other
 * files, under a version.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "../../../scripts/github-release.mjs");

// A `gh` for `release view|create|download|upload|edit`, its release in $FAKE_GH/release.
const FAKE_GH = `const fs = require("node:fs"), path = require("node:path");
const root = process.env.FAKE_GH, rel = path.join(root, "release"), state = path.join(root, "state.json");
const [, , , sub, tag, ...rest] = process.argv;
fs.appendFileSync(path.join(root, "log"), [sub, ...rest.filter((a) => !a.startsWith("-")).map((a) => path.basename(a))].join(" ") + "\\n");
const read = () => (fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")) : null);
const save = (s) => fs.writeFileSync(state, JSON.stringify(s));
const arg = (f) => rest[rest.indexOf(f) + 1];
const s = read();
if (sub === "view") {
  if (!s) { process.stderr.write("release not found\\n"); process.exit(1); }
  console.log(JSON.stringify({ assets: fs.readdirSync(rel).map((name) => ({ name })), isDraft: s.draft }));
} else if (sub === "create") { fs.mkdirSync(rel, { recursive: true }); save({ draft: rest.includes("--draft") }); }
else if (sub === "download") {
  if (process.env.FAKE_GH_DOWNLOAD_FAILS) { process.stderr.write("HTTP 502\\n"); process.exit(1); }
  fs.copyFileSync(path.join(rel, arg("--pattern")), path.join(arg("--dir"), arg("--pattern")));
} else if (sub === "upload") {
  // FAKE_GH_FAIL_UPLOAD=n: the run's n-th upload fails, as a dropped connection would.
  const n = Number(process.env.FAKE_GH_FAIL_UPLOAD ?? 0);
  const done = (s.uploads ?? 0) + 1;
  save({ ...s, uploads: done });
  if (n && done === n) { process.stderr.write("HTTP 502\\n"); process.exit(1); }
  fs.copyFileSync(rest[0], path.join(rel, path.basename(rest[0])));
} else if (sub === "edit") {
  if (process.env.FAKE_GH_FAIL_EDIT) { process.stderr.write("HTTP 502\\n"); process.exit(1); }
  save({ ...s, draft: false });
}
`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world() {
  const root = mkdtempSync(join(tmpdir(), "stet-gh-"));
  dirs.push(root);
  // Run by the script with Node (STET_TEST_GH): never the real gh, on any system.
  writeFileSync(join(root, "gh.cjs"), FAKE_GH);
  const build = (name: string, files: Record<string, string>) => {
    const d = join(root, name);
    mkdirSync(d);
    for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c);
    writeFileSync(join(root, "notes.md"), "Notes.\n");
    return d;
  };
  const run = (dir: string, env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [SCRIPT, "v1.2.3", dir, join(root, "notes.md")], {
      encoding: "utf8",
      env: { ...process.env, ...env, FAKE_GH: root, STET_TEST_GH: join(root, "gh.cjs") },
    });
  const published = () => (existsSync(join(root, "release")) ? readdirSync(join(root, "release")).sort() : []);
  const asset = (f: string) => readFileSync(join(root, "release", f), "utf8");
  const state = () => JSON.parse(readFileSync(join(root, "state.json"), "utf8"));
  const log = () => readFileSync(join(root, "log"), "utf8").trim().split("\n");
  return { root, build, run, published, asset, state, log };
}

const FILES = { "stet-1.2.3.mjs": "cli", "stet-vscode-1.2.3.vsix": "vsix", "SHA256SUMS.txt": "sums" };

describe("the GitHub release script", () => {
  it("makes a draft, uploads the checksums last, then publishes it", () => {
    const w = world();
    const r = w.run(w.build("a", FILES));
    expect(r.status, r.stderr).toBe(0);
    expect(w.published()).toEqual(Object.keys(FILES).sort());
    expect(w.state().draft).toBe(false);
    const uploads = w.log().filter((l) => l.startsWith("upload"));
    expect(uploads.at(-1)).toBe("upload SHA256SUMS.txt");
  });

  it("completes a release a stopped run left, with the same files", () => {
    const w = world();
    w.run(w.build("a", { "stet-1.2.3.mjs": "cli" })); // as if the run had stopped after one file
    const r = w.run(w.build("b", FILES));
    expect(r.status, r.stderr).toBe(0);
    expect(w.published()).toEqual(Object.keys(FILES).sort());
  });

  it("leaves a release stopped during an upload a draft, and completes it on retry with the same bytes, checksums last", () => {
    const w = world();
    const files = w.build("a", FILES);
    const r = w.run(files, { FAKE_GH_FAIL_UPLOAD: "2" });
    expect(r.status).not.toBe(0);
    expect(w.state().draft).toBe(true);
    expect(w.published()).toEqual(["stet-1.2.3.mjs"]);
    const again = w.run(files);
    expect(again.status, again.stderr).toBe(0);
    expect(w.state().draft).toBe(false);
    expect(w.published()).toEqual(Object.keys(FILES).sort());
    for (const [f, c] of Object.entries(FILES)) expect(w.asset(f)).toBe(c);
    expect(
      w
        .log()
        .filter((l) => l.startsWith("upload"))
        .at(-1),
    ).toBe("upload SHA256SUMS.txt");
  });

  it("leaves a complete release a draft when publishing it fails, and publishes it on retry without uploading again", () => {
    const w = world();
    const files = w.build("a", FILES);
    expect(w.run(files, { FAKE_GH_FAIL_EDIT: "1" }).status).not.toBe(0);
    expect(w.state().draft).toBe(true);
    expect(w.published()).toEqual(Object.keys(FILES).sort());
    const uploads = w.log().filter((l) => l.startsWith("upload")).length;
    const again = w.run(files);
    expect(again.status, again.stderr).toBe(0);
    expect(w.state().draft).toBe(false);
    expect(w.log().filter((l) => l.startsWith("upload")).length).toBe(uploads);
  });

  it("uploads nothing, the checksums included, when a published file differs", () => {
    const w = world();
    w.run(w.build("a", { "stet-1.2.3.mjs": "old cli" }));
    const r = w.run(w.build("b", { ...FILES, "stet-1.2.3.mjs": "new cli" }));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/stet-1\.2\.3\.mjs of release v1\.2\.3 differs.*new patch version/);
    expect(w.published()).toEqual(["stet-1.2.3.mjs"]);
    expect(w.asset("stet-1.2.3.mjs")).toBe("old cli");
  });

  it("fails, uploading nothing, when a published file can't be downloaded", () => {
    const w = world();
    w.run(w.build("a", { "stet-1.2.3.mjs": "cli" }));
    const r = w.run(w.build("b", FILES), { FAKE_GH_DOWNLOAD_FAILS: "1" });
    expect(r.status).not.toBe(0);
    expect(w.published()).toEqual(["stet-1.2.3.mjs"]);
  });
});
