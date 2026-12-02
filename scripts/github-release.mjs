#!/usr/bin/env node
// The GitHub release of a tag, with the files of one build: `node scripts/github-release.mjs
// <tag> <dir> <notes.md>`. Run by the release workflow before any registry publishes, so the
// release's files are the one set every channel gets.
//
// Safe to run again: files already published must be byte for byte the ones in <dir>. All of them
// are checked before anything is uploaded, then the missing ones are added, SHA256SUMS.txt last.
// A new release is made as a draft and published once complete, so a stopped run leaves nothing
// public. A file that can't be downloaded fails the run (it may be there): it is never taken for
// missing (release readiness follow-up, P1).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const SUMS = "SHA256SUMS.txt";

function gh(args, { allowFail = false } = {}) {
  // Tests set STET_TEST_GH to a stand-in script, run with Node (a script on PATH doesn't run as `gh` on Windows).
  const stub = process.env.STET_TEST_GH;
  const r = stub ? spawnSync(process.execPath, [stub, ...args], { encoding: "utf8" }) : spawnSync("gh", args, { encoding: "utf8" });
  if (r.error) throw r.error;
  if (r.status !== 0 && !allowFail) throw new Error(`gh ${args[0]} ${args[1] ?? ""} failed: ${(r.stderr || r.stdout).trim()}`);
  return r;
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const [tag, dir, notes] = process.argv.slice(2);
if (!tag || !dir || !notes) fail("usage: github-release.mjs <tag> <dir> <notes.md>");
const version = tag.replace(/^v/, "");
// Checksums last: they name the other files, which must be there first.
const files = readdirSync(dir)
  .sort((a, b) => (a === SUMS) - (b === SUMS) || a.localeCompare(b))
  .map((f) => join(dir, f));

const view = gh(["release", "view", tag, "--json", "assets,isDraft"], { allowFail: true });
let release;
if (view.status === 0) release = JSON.parse(view.stdout);
else if (/release not found/i.test(view.stderr)) release = null;
else fail(`Couldn't read the release ${tag}: ${view.stderr.trim()}. Run the job again.`);

if (!release) {
  gh(["release", "create", tag, "--verify-tag", "--draft", "--title", `Stet ${version}`, "--notes-file", notes]);
  release = { assets: [], isDraft: true };
}

// 1. Every file already there, checked before anything is uploaded.
const published = new Set(release.assets.map((a) => a.name));
const tmp = mkdtempSync(join(tmpdir(), "stet-release-"));
try {
  for (const f of files) {
    const name = basename(f);
    if (!published.has(name)) continue;
    gh(["release", "download", tag, "--pattern", name, "--dir", tmp, "--clobber"]);
    if (!readFileSync(join(tmp, name)).equals(readFileSync(f)))
      fail(`${name} of release ${tag} differs from this run's. Published files are never replaced: release a new patch version instead.`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// 2. The missing ones, checksums last; then the release is published.
for (const f of files) if (!published.has(basename(f))) gh(["release", "upload", tag, f]);
if (release.isDraft) gh(["release", "edit", tag, "--draft=false"]);
console.log(`Release ${tag}: ${files.length} files, ${files.filter((f) => !published.has(basename(f))).length} uploaded.`);
