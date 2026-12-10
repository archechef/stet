/**
 * Crash drills (`npm run test:perf`; POSIX only, it kills with SIGKILL): the built CLI is killed
 * at points spread over an operation (accept, accept and commit, reject, undo, commit, submit,
 * sync), then the project is used again. Whatever point the process died at, the next command
 * must find a readable store and no lock in the way, and running the operation again must leave
 * exactly the state one complete run leaves: the change applied once or not at all, never twice,
 * never half; no journal left behind. `CRASH_POINTS` sets how many points per operation (12).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Stet } from "../src/service.js";
import { CLI_DIST, git, PAPER, read, setup, write } from "./helpers.js";

const POINTS = Number(process.env.CRASH_POINTS ?? 12);
if (!Number.isSafeInteger(POINTS) || POINTS < 1) throw new Error("CRASH_POINTS must be a positive integer.");
const FROM = "effective in practice";
const TO = "effective in real use";

const cli = (cwd: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

/** Run the CLI and kill it after `ms` (or let it finish); how long it ran. */
function killedAfter(cwd: string, args: string[], ms: number): Promise<{ killed: boolean; took: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [CLI_DIST, ...args], { cwd, stdio: "ignore", env: { ...process.env, NO_COLOR: "1" } });
    let killed = false;
    const timer = setTimeout(() => {
      killed = child.kill("SIGKILL");
    }, ms);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve({ killed, took: Date.now() - t0 });
    });
  });
}

const count = (s: string, sub: string) => s.split(sub).length - 1;

interface Drill {
  /** The project before the operation, and what to run (in which folder). */
  prepare(): Promise<{ stet: Stet; repo: string; wt: string; id: string; cwd: string; args: string[] }>;
  /** After the operation ran again to its end: what must hold, or an error. */
  check(p: { stet: Stet; repo: string; wt: string; id: string }): Promise<string | null>;
}

/** A project with one agent and one pending change. */
async function proposal() {
  const { stet, repo } = await setup({ "main.tex": PAPER });
  const { worktree: wt } = await stet.newAgent("a");
  write(wt, "main.tex", read(wt, "main.tex").replace(FROM, TO));
  const id = (await stet.submit("a", { title: "Wording" })).items[0]!.id;
  return { stet, repo, wt, id };
}

const status = async (stet: Stet, id: string) => (await stet.store.items()).find((i) => i.id === id)?.status;

const DRILLS: Record<string, Drill> = {
  accept: {
    async prepare() {
      const p = await proposal();
      return { ...p, cwd: p.repo, args: ["accept", p.id, "--no-commit"] };
    },
    async check({ stet, repo, id }) {
      const text = read(repo, "main.tex");
      if (count(text, TO) !== 1 || text.includes(FROM)) return `the change is in the file ${count(text, TO)} times`;
      return (await status(stet, id)) === "accepted" ? null : `${id} is ${await status(stet, id)}`;
    },
  },
  "accept --commit": {
    async prepare() {
      const p = await proposal();
      return { ...p, cwd: p.repo, args: ["accept", p.id, "--commit"] };
    },
    async check({ stet, repo, id }) {
      // Killed between the accept and its commit, the change is accepted and not committed yet
      // (\`stet commit\` commits it): consistent, nothing lost.
      if (count(read(repo, "main.tex"), TO) !== 1) return "the change isn't in the file once";
      const head = git(repo, "show", "HEAD:main.tex");
      const dirty = !!git(repo, "status", "--porcelain", "--", "main.tex");
      if (count(head, TO) !== (dirty ? 0 : 1)) return "the commit holds the change, and the file is changed again";
      return (await status(stet, id)) === "accepted" ? null : `${id} is ${await status(stet, id)}`;
    },
  },
  reject: {
    async prepare() {
      const p = await proposal();
      return { ...p, cwd: p.repo, args: ["reject", p.id, "-m", "no"] };
    },
    async check({ stet, repo, id }) {
      if (read(repo, "main.tex").includes(TO)) return "a rejected change is in the file";
      return (await status(stet, id)) === "rejected" ? null : `${id} is ${await status(stet, id)}`;
    },
  },
  undo: {
    async prepare() {
      const p = await proposal();
      await p.stet.accept([p.id], { commit: false });
      return { ...p, cwd: p.repo, args: ["undo", p.id] };
    },
    async check({ stet, repo, id }) {
      const text = read(repo, "main.tex");
      if (text.includes(TO) || count(text, FROM) !== 1) return "the undo left the change, or the text twice";
      return (await status(stet, id)) === "pending" ? null : `${id} is ${await status(stet, id)}`;
    },
  },
  commit: {
    async prepare() {
      const p = await proposal();
      await p.stet.accept([p.id], { commit: false });
      return { ...p, cwd: p.repo, args: ["commit", "-m", "Wording"] };
    },
    async check({ repo }) {
      if (count(git(repo, "show", "HEAD:main.tex"), TO) !== 1) return "the commit doesn't hold the change once";
      if (git(repo, "status", "--porcelain", "--", "main.tex")) return "main.tex left uncommitted";
      return Number(git(repo, "rev-list", "--count", "HEAD")) === 2 ? null : "not exactly one commit made";
    },
  },
  submit: {
    async prepare() {
      const { stet, repo } = await setup({ "main.tex": PAPER });
      const { worktree: wt } = await stet.newAgent("a");
      write(wt, "main.tex", read(wt, "main.tex").replace(FROM, TO));
      return { stet, repo, wt, id: "", cwd: wt, args: ["submit", "-t", "Wording"] };
    },
    async check({ stet }) {
      const live = (await stet.store.items()).filter((i) => i.status === "pending");
      return live.length === 1 && live[0]!.newText.includes("real use") ? null : `pending after submit: ${live.map((i) => i.id).join(", ") || "none"}`;
    },
  },
  sync: {
    async prepare() {
      const p = await proposal();
      await p.stet.accept([p.id], { commit: true });
      write(p.repo, "main.tex", read(p.repo, "main.tex").replace("\\end{document}", "Reviewer's line.\n\\end{document}"));
      git(p.repo, "commit", "-qam", "reviewer");
      return { ...p, cwd: p.wt, args: ["sync"] };
    },
    async check({ stet, repo, wt }) {
      if (read(wt, "main.tex") !== read(repo, "main.tex")) return "the workspace isn't on the reviewer's text";
      const agent = await stet.store.getAgent("a");
      if (agent?.syncing) return "a sync recovery marker was left behind";
      if (agent?.lastTip !== git(wt, "rev-parse", "HEAD")) return "the agent's recorded tip doesn't match its worktree";
      return null;
    },
  },
};

describe.skipIf(process.platform === "win32" || !existsSync(CLI_DIST))("crash drills: killed at any point, then used again", () => {
  for (const [name, drill] of Object.entries(DRILLS))
    it(name, async () => {
      // How long one complete run takes, to spread the kill points over it.
      const full = await drill.prepare();
      const { took } = await killedAfter(full.cwd, full.args, 60_000);
      expect(await drill.check(full), "a complete run").toBeNull();
      const bad: string[] = [];
      let interrupted = 0;
      for (let k = 0; k < POINTS; k++) {
        const ms = Math.round(((k + 0.5) / POINTS) * took);
        const p = await drill.prepare();
        const { killed } = await killedAfter(p.cwd, p.args, ms);
        if (killed) interrupted++;
        // The next command finds a readable store and no lock in the way…
        const look = cli(p.repo, "--json", "review", "--all");
        if (look.code !== 0) {
          bad.push(`killed at ${ms} ms: stet review failed: ${look.out.slice(0, 300)}`);
          continue;
        }
        // …and the operation run again ends where one complete run ends (an "already" refusal is fine).
        const again = cli(p.cwd, ...p.args);
        if (
          again.code !== 0 &&
          !/already|is (accepted|rejected), not pending|is pending: only|nothing to commit|no accepted|up to date|no changes/i.test(again.out)
        )
          bad.push(`killed at ${ms} ms${killed ? "" : " (had finished)"}: running it again failed: ${again.out.slice(0, 300)}`);
        const err = await drill.check(p);
        if (err) bad.push(`killed at ${ms} ms${killed ? "" : " (had finished)"}: ${err}`);
        for (const journal of ["txn.json", "batch.json", "delivering.json"]) {
          if (existsSync(join(p.stet.store.root, journal))) bad.push(`killed at ${ms} ms: ${journal} was left behind`);
        }
      }
      console.log(`${name}: ${interrupted}/${POINTS} attempts interrupted the process over ${took} ms, ${bad.length} failed`);
      expect(bad).toEqual([]);
    });
});
