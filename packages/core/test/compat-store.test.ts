/**
 * Projects reviewed with older releases, reopened by the current build: listed, decided, undone
 * and synced (release readiness: compatibility baselines for 1.x). v0.17.0 is the oldest store 1.x
 * must open (the first that marks its format), v0.23.0 the last 0.x. Each fixture holds the
 * project, its store and the agents' workspaces as that release left them: committed and
 * uncommitted accepts, a rejection with its reason, a stale change, a linked group, a comment, a
 * note not yet delivered; v0.23.0 also the reviewer's wording for a change, a note answered by the
 * agent, an archived agent, and an accept interrupted before its records were written.
 * `node scripts/make-store-fixture.mjs <tag>` makes one again; a change that breaks this test
 * breaks every project set up with an older Stet.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { Stet } from "../src/service.js";
import { read } from "./helpers.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const TAGS = ["v0.17.0", "v0.23.0"];

interface Manifest {
  root: string;
  ids: Record<"committed" | "uncommitted" | "rejected" | "stale" | "pending" | "linkedGroup" | "otherAgent" | "note", string> & { linked: string[] };
  extras?: {
    draft?: { id: string; text: string };
    answeredNote?: string;
    archived?: { agent: string; withdrawn: string[] };
    interrupted?: string[];
  };
  statuses: Record<string, string>;
  working: string;
}

/** Regular files and folders of a (gzipped, ustar) tar: all the fixture has, without a tar program. */
function untar(file: string, into: string) {
  const buf = gunzipSync(readFileSync(file));
  const field = (o: number, n: number) => buf.toString("utf8", o, o + n).replace(/\0.*$/s, "");
  for (let o = 0; o + 512 <= buf.length; ) {
    const name = field(o, 100);
    if (!name) break;
    const size = Number.parseInt(field(o + 124, 12).trim() || "0", 8);
    const type = field(o + 156, 1) || "0";
    const path = join(into, field(o + 345, 155), name);
    if (type === "5") mkdirSync(path, { recursive: true });
    else if (type === "0") {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, buf.subarray(o + 512, o + 512 + size));
    } else throw new Error(`unexpected tar entry ${name} (type ${type})`);
    o += 512 + Math.ceil(size / 512) * 512;
  }
}

const roots: string[] = [];
afterEach(() => {
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

/** The fixture unpacked in a new folder, with the paths the store and git's worktree links record moved there. */
function restore(tag: string): { repo: string; root: string; m: Manifest } {
  const root = mkdtempSync(join(tmpdir(), "stet-compat-"));
  roots.push(root);
  untar(join(FIXTURES, `store-${tag}.tar.gz`), root);
  const m: Manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  const moved = (s: string) => (s === m.root || s.startsWith(`${m.root}/`) ? join(root, ...s.slice(m.root.length).split("/").filter(Boolean)) : s);
  const json = (text: string) => JSON.stringify(JSON.parse(text, (_k, v) => (typeof v === "string" ? moved(v) : v)));
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".json")) writeFileSync(p, `${json(readFileSync(p, "utf8"))}\n`);
      else if (p.endsWith(".jsonl"))
        writeFileSync(
          p,
          readFileSync(p, "utf8")
            .split("\n")
            .map((l) => (l.trim() ? json(l) : l))
            .join("\n"),
        );
    }
  };
  walk(join(root, "paper", ".git", "stet"));
  // git's links between the project and the agents' worktrees (git takes forward slashes everywhere).
  const gitPath = (s: string) => s.replace(m.root, root.replaceAll("\\", "/"));
  for (const agent of readdirSync(join(root, "paper", ".git", "worktrees"))) {
    const gitdir = join(root, "paper", ".git", "worktrees", agent, "gitdir");
    writeFileSync(gitdir, gitPath(readFileSync(gitdir, "utf8")));
    const dotGit = join(root, "paper.stet", agent, ".git");
    writeFileSync(dotGit, gitPath(readFileSync(dotGit, "utf8")));
  }
  return { repo: join(root, "paper"), root, m };
}

for (const tag of TAGS)
  describe(`a store written by ${tag}`, () => {
    it("opens with every item as it was, the working copy untouched", async () => {
      const { repo, m } = restore(tag);
      const stet = await Stet.open(repo);
      // An accept interrupted before its records were written is finished by the next operation.
      await stet.store.withLock(() => stet.recoverInterrupted());
      const want = { ...m.statuses };
      for (const id of m.extras?.interrupted ?? []) want[id] = "accepted";
      const items = await stet.listItems();
      expect(Object.fromEntries(items.map((i) => [i.id, i.status]))).toEqual(want);
      const lookup = await stet.lookup();
      const g = lookup.group(m.ids.linkedGroup);
      expect(g?.kind).toBe("linked");
      expect([...(g?.items ?? [])].sort()).toEqual([...m.ids.linked].sort());
      expect(lookup.item(m.ids.pending)?.thread.map((t) => t.text)).toEqual(["Is 'all' right here?"]);
      expect((await stet.getNote(m.ids.note)).deliveredAt).toBeNull();
      expect(read(repo, "main.tex")).toBe(m.working);
      if (m.extras?.draft) expect(lookup.item(m.extras.draft.id)?.draft).toBe(m.extras.draft.text);
      if (m.extras?.answeredNote) {
        const n = await stet.getNote(m.extras.answeredNote);
        expect(n.deliveredAt).not.toBeNull();
        expect(n.thread.map((t) => t.text)).toContain("Yes, it is.");
      }
      if (m.extras?.archived) {
        const agent = (await stet.listAgents()).find((a) => a.id === m.extras!.archived!.agent);
        expect(agent?.state).toBe("archived");
        for (const id of m.extras.archived.withdrawn) expect(lookup.item(id)?.status).toBe("withdrawn");
      }
    });

    it("tells the agent about the decisions made with the older release", async () => {
      const { repo, m } = restore(tag);
      const stet = await Stet.open(repo);
      const fb = await stet.feedback("a", { ack: false });
      const of = (type: string) => fb.filter((e) => e.type === type).flatMap((e) => e.items ?? []);
      expect(of("accepted")).toEqual(expect.arrayContaining([m.ids.committed, m.ids.uncommitted]));
      expect(of("rejected")).toContain(m.ids.rejected);
      expect(JSON.stringify(fb)).toMatch(/keep the plain wording/);
    });

    it("accepts, undoes and syncs with the current build", async () => {
      const { repo, root, m } = restore(tag);
      const stet = await Stet.open(repo);

      if (!m.extras?.interrupted) await stet.accept(m.ids.linked);
      await stet.accept([m.ids.pending]);
      expect(read(repo, "main.tex")).toContain("\\label{sec:approach}");
      expect(read(repo, "main.tex")).toContain("Section~\\ref{sec:approach} needs");
      for (const id of m.ids.linked) expect((await stet.lookup()).item(id)?.status).toBe("accepted");
      // In the reviewer's wording where they gave one.
      expect(read(repo, "main.tex")).toContain(`They hold for ${m.extras?.draft?.text ?? "all inputs"} we tried.`);

      await stet.undo(m.ids.pending);
      expect(read(repo, "main.tex")).toContain("They hold for every input we tried.");
      await stet.undo(m.ids.uncommitted);
      expect(read(repo, "main.tex")).toContain("Our method is simple and works well in practice.");
      expect((await stet.lookup()).item(m.ids.stale)?.status).toBe("stale");

      const sync = await stet.sync("a");
      expect(sync.notes.map((n) => n.note.id)).toEqual([m.ids.note]);
      const ws = join(root, "paper.stet", "a");
      const text = read(ws, "main.tex");
      expect(text).toContain("We study how to review proposed changes.");
      expect(text).toContain("\\label{sec:approach}");
      expect(text).toContain("The results are convincing.");
      expect(text).toContain("The algorithm runs in linear time.");
      // Undone changes are pending again, and pending changes stay in the agent's workspace.
      for (const id of [m.ids.pending, m.ids.uncommitted]) expect((await stet.lookup()).item(id)?.status).toBe("pending");
      expect(text).toContain("Our method is simple and effective.");
      expect(text).toContain("They hold for all inputs we tried.");
    });
  });
