/**
 * The performance review of 27bf2c8: fewer git calls and store reads for a decision, and previews
 * that compile a document once and render whole pages only when a page viewer asks.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config.js";
import { LATEX } from "../src/lang/index.js";
import { PreviewBuilder, type PreviewRequest } from "../src/preview/builder.js";
import { localEngine, openIsolated } from "../src/preview/env.js";
import { edit, git, PAPER, setup, write } from "./helpers.js";

const posix = process.platform !== "win32";
const PV = defaultConfig("main").preview;

describe("decisions with fewer git calls and store reads", () => {
  it("tells the dirty files in one status call, as one call per file would (3)", async () => {
    const files = {
      "main.tex": PAPER,
      "a b.tex": "Spaces.\n",
      "draft[1].tex": "Brackets.\n",
      "draft1.tex": "No brackets.\n",
      "gone.tex": "Deleted.\n",
      "old.tex": "Renamed.\n",
      "sub/ch.tex": "Chapter.\n",
    };
    const { stet, repo } = await setup(files);
    edit(repo, "a b.tex", "Spaces.", "Spaces, edited.");
    edit(repo, "draft[1].tex", "Brackets.", "Brackets, staged.");
    git(repo, "add", "draft[1].tex");
    write(repo, "new.tex", "Untracked.\n");
    git(repo, "rm", "-q", "gone.tex");
    git(repo, "mv", "old.tex", "renamed.tex");
    const paths = ["main.tex", "a b.tex", "draft[1].tex", "draft1.tex", "new.tex", "gone.tex", "old.tex", "renamed.tex", "sub/ch.tex", "nothing.tex"];
    const one = new Set<string>();
    for (const p of paths) if ((await stet.repo.status([p])).length) one.add(p);
    expect([...(await stet.repo.dirtyPaths(paths))]).toEqual([...one]);
    expect([...one]).toEqual(["a b.tex", "draft[1].tex", "new.tex", "gone.tex", "old.tex", "renamed.tex"]);
    // Only the old path of a rename asked for: still dirty.
    expect([...(await stet.repo.dirtyPaths(["old.tex", "main.tex"]))]).toEqual(["old.tex"]);
  });

  it("reads HEAD's blobs of many files in one call, as one call per file would (3)", async () => {
    const { stet } = await setup({ "main.tex": PAPER, "a b.tex": "A.\n", "draft[1].tex": "B.\n", "sub/ch.tex": "C.\n" });
    const paths = ["main.tex", "a b.tex", "draft[1].tex", "sub/ch.tex", "missing.tex", "sub"];
    const each = new Map<string, string | null>();
    for (const p of paths.slice(0, 5)) each.set(p, await stet.repo.blobId("HEAD", p));
    const got = await stet.repo.blobIds("HEAD", paths.slice(0, 5));
    expect(got).toEqual(each);
    expect(got.get("missing.tex")).toBeNull();
    expect(got.get("sub/ch.tex")).toMatch(/^[0-9a-f]{40,64}$/);
  });

  it("accepts and commits changes in many files with one status and one ls-tree call", async () => {
    const files: Record<string, string> = { "main.tex": PAPER };
    for (let k = 0; k < 12; k++) files[`ch${k}.tex`] = `Chapter ${k} is short.\n`;
    const { stet, repo } = await setup(files);
    const { worktree: wt } = await stet.newAgent("a");
    for (let k = 0; k < 12; k++) edit(wt, `ch${k}.tex`, "is short", "is shorter");
    const { items } = await stet.submit("a", { title: "t" });
    const status = vi.spyOn(stet.repo, "status");
    const blob = vi.spyOn(stet.repo, "blobId");
    const r = await stet.accept(
      items.map((i) => i.id),
      { commit: true },
    );
    expect(r.committed).not.toBeNull();
    expect(status).not.toHaveBeenCalled();
    expect(blob).not.toHaveBeenCalled();
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").trim().split("\n")).toHaveLength(12);
  });

  it("rejects an ungrouped change without reading the whole history, and still asks about linked ones (2)", async () => {
    const { stet } = await setup({ "main.tex": PAPER, "other.tex": "Some other text.\n" });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "the problem of reviewing", "the task of reviewing");
    edit(wt, "main.tex", "proposed by an AI", "proposed by an agent");
    edit(wt, "other.tex", "Some other text.", "Some different text.");
    const r = await stet.submit("a", {
      title: "t",
      groups: [{ kind: "linked", title: "Terms", where: ['main.tex "task"', 'main.tex "agent"'], reason: "the same wording" }],
    });
    const plain = r.items.find((i) => i.file === "other.tex")!;
    // The same links as from the whole store, from every change.
    const { linkedRest } = await import("../src/model.js");
    const whole = await stet.lookup();
    for (const it of r.items) expect(linkedRest([it.id], await stet.lookupAround([it])).map((i) => i.id)).toEqual(linkedRest([it.id], whole).map((i) => i.id));
    const all = vi.spyOn(stet.store, "itemsReadOnly");
    const items = vi.spyOn(stet.store, "items");
    await stet.reject([plain.id], { reason: "no" });
    expect(all).not.toHaveBeenCalled();
    expect(items).not.toHaveBeenCalled();
    expect((await stet.store.getItem(plain.id))!.status).toBe("rejected");
    // A linked change still asks what to do with the rest.
    await expect(stet.reject(["1.1"])).rejects.toMatchObject({ code: "linked" });
    expect((await stet.reject(["1.1"], { mode: "all" })).map((i) => i.id).sort()).toEqual(["1.1", "1.2"]);
  });
});

describe("previews: one compile per document, whole pages when asked for (5–7)", () => {
  const ready = { status: "ready" as const, isolation: "process" as const, message: "", bin: "" };

  /**
   * Fake Poppler programs in `bin` that log their calls to `log`: pdfinfo says one 612×792 page of
   * three, pdftotext finds no words, pdftoppm writes an empty PNG.
   */
  function fakePoppler(dir: string): { bin: string; log: string } {
    const bin = join(dir, "bin");
    const log = join(dir, "calls.log");
    mkdirSync(bin, { recursive: true });
    writeFileSync(log, "");
    const tool = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    tool("pdfinfo", `printf 'Pages:          3\\nPage    1 size: 612 x 792 pts\\n'`);
    tool("pdftotext", `printf '<html><body><doc></doc></body></html>\\n'`);
    // The output name is the last argument; -singlefile writes <name>.png.
    tool("pdftoppm", `for a; do last="$a"; done; : > "$last.png"`);
    return { bin, log };
  }

  /** A typesetter that "compiles" in JavaScript and finds every change on page 1. */
  const typesetter = (compiles: string[]) => ({
    ...LATEX,
    typesetter: {
      ...LATEX.typesetter!,
      detectRoot: () => "main.tex",
      compile: async (_run: unknown, work: string) => {
        compiles.push(readFileSync(join(work, "main.tex"), "utf8"));
        await mkdir(join(work, "stet-build"), { recursive: true });
        await writeFile(join(work, "stet-build", "main.pdf"), "%PDF-1.4\n");
        return { pdf: join(work, "stet-build", "main.pdf"), log: "" };
      },
      noSpot: () => false,
      locate: async () => [{ page: 1, h: 72, v: 200, W: 400, H: 10 }],
    },
  });

  const two = (base: string, target: number): PreviewRequest => {
    const a = PAPER.indexOf("problem");
    const b = PAPER.indexOf("holds");
    return {
      base,
      key: `1.${target + 1}-same`,
      target,
      changes: [
        { file: "main.tex", baseText: PAPER, eol: "lf", range: { start: a, end: a + "problem".length }, newText: "task" },
        { file: "main.tex", baseText: PAPER, eol: "lf", range: { start: b, end: b + "holds".length }, newText: "stands" },
      ],
    };
  };

  it.skipIf(!posix)("compiles the document two linked changes make once, and keeps their regions apart (7)", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const base = git(repo, "rev-parse", "HEAD");
    const { bin } = fakePoppler(stet.store.root);
    const compiles: string[] = [];
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, { ...ready, bin }, typesetter(compiles), "ab");
    const first = await b.preview(two(base, 0));
    const second = await b.preview(two(base, 1));
    expect(first.status).toBe("ready");
    expect(second.status).toBe("ready");
    // The base, then the document with both changes: once for both.
    expect(compiles).toHaveLength(2);
    expect(compiles[1]).toContain("task");
    expect(compiles[1]).toContain("stands");
    if (first.status === "ready" && second.status === "ready") expect(first.after.file).not.toBe(second.after.file);
    // What came of the build is kept beside its tree, out of reach of what runs in the tree later.
    const { readdirSync } = await import("node:fs");
    const docs = join(stet.store.root, "previews", `${base}-ab`, "docs");
    const [doc] = readdirSync(docs);
    expect(existsSync(join(docs, doc!, "build.json"))).toBe(true);
    expect(existsSync(join(docs, doc!, "src", "build.json"))).toBe(false);
    expect(existsSync(join(docs, doc!, "src", "main.tex"))).toBe(true);
  });

  it.skipIf(!posix)("returns the region without whole pages, and renders them from the same build when asked (5, 6)", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const base = git(repo, "rev-parse", "HEAD");
    const { bin, log } = fakePoppler(stet.store.root);
    const compiles: string[] = [];
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, { ...ready, bin }, typesetter(compiles), "ab");
    const hover = await b.preview(two(base, 0));
    expect(hover).toMatchObject({ status: "ready" });
    expect(hover.status === "ready" && hover.pages).toBeFalsy();
    const calls = () => readFileSync(log, "utf8").trim().split("\n");
    // One pdfinfo and one pdftotext per version; no whole page (170 dpi) yet.
    expect(calls().filter((c) => c.startsWith("pdfinfo"))).toHaveLength(2);
    expect(calls().filter((c) => c.startsWith("pdftotext"))).toHaveLength(2);
    expect(calls().some((c) => c.includes(" -r 170 "))).toBe(false);
    writeFileSync(log, "");
    const panel = await b.preview(two(base, 0), { pages: true });
    expect(panel.status === "ready" && panel.pages).toMatchObject({ after: { page: 1, count: 3, width: 612, height: 792 }, before: { page: 1 } });
    if (panel.status === "ready" && panel.pages) {
      expect(existsSync(panel.pages.after.file)).toBe(true);
      expect(existsSync(panel.pages.before!.file)).toBe(true);
    }
    // Only the two pages rendered: nothing compiled, located or read again.
    expect(calls()).toHaveLength(2);
    expect(calls().every((c) => c.startsWith("pdftoppm") && c.includes(" -r 170 "))).toBe(true);
    expect(compiles).toHaveLength(2);
    // Kept: asked again, nothing runs.
    writeFileSync(log, "");
    expect(await b.preview(two(base, 0), { pages: true })).toEqual(panel);
    expect(readFileSync(log, "utf8")).toBe("");
  });
});

describe("several commands of a build in one container", () => {
  /**
   * A stand-in for Podman: `run` runs its command in the folder mounted at /work, as the container
   * would, and logs each start to `log`; `rm` and `version` succeed.
   */
  function fakePodman(dir: string): { podman: string; log: string } {
    const podman = join(dir, "podman");
    const log = join(dir, "podman.log");
    writeFileSync(log, "");
    writeFileSync(
      podman,
      `#!/bin/sh
[ "$1" = run ] || exit 0
echo run >> '${log}'
while [ $# -gt 0 ]; do
  case "$1" in
    --volume) case "$2" in *:/work) work="\${2%:/work}";; esac; shift 2;;
    localhost/img) shift; break;;
    *) shift;;
  esac
done
cd "$work" && exec "$@"
`,
    );
    chmodSync(podman, 0o755);
    return { podman, log };
  }

  it.skipIf(!posix)("runs them in one container, with their words, output, errors and exit codes as given", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const dir = stet.store.root;
    const { podman, log } = fakePodman(dir);
    const work = join(dir, "work");
    mkdirSync(join(work, "sub dir"), { recursive: true });
    writeFileSync(join(work, "sub dir", "f.txt"), "in the sub folder\n");
    const env = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/bin", podman, image: "localhost/img", memoryLimit: false };
    const s = openIsolated(env, { ...PV, timeout: 5 }, LATEX.typesetter!, work);
    try {
      const odd = ["it's", "a b", "$HOME", "`x`", "é ü"];
      expect(await s.run(work, ["printf", "%s|", ...odd])).toEqual({ code: 0, stdout: `${odd.join("|")}|`, stderr: "" });
      expect(await s.run(work, ["sh", "-c", "echo out; echo err >&2; exit 3"])).toEqual({ code: 3, stdout: "out\n", stderr: "err\n" });
      expect((await s.run(join(work, "sub dir"), ["cat", "f.txt"])).stdout).toBe("in the sub folder\n");
      // Output with lines like the loop's own, and a lot of it.
      const big = await s.run(work, ["sh", "-c", "printf '@@STET@@ 0 0 0\\n'; seq 1 50000"]);
      expect(big.stdout.startsWith("@@STET@@ 0 0 0\n1\n")).toBe(true);
      expect(big.stdout.trim().split("\n")).toHaveLength(50001);
      // Several at once: one after another, each its own answer.
      const all = await Promise.all([1, 2, 3].map((n) => s.run(work, ["echo", String(n)])));
      expect(all.map((r) => r.stdout)).toEqual(["1\n", "2\n", "3\n"]);
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["run"]);
      // A word with a line break can't go through the loop: a container of its own.
      expect((await s.run(work, ["printf", "%s", "two\nlines"])).stdout).toBe("two\nlines");
      expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
    } finally {
      await s.close();
    }
  });

  it.skipIf(!posix)(
    "stops a command that runs over its time, and runs the next in a container of its own",
    async () => {
      const { stet } = await setup({ "main.tex": PAPER });
      const dir = stet.store.root;
      const { podman, log } = fakePodman(dir);
      const work = join(dir, "work");
      mkdirSync(work, { recursive: true });
      const env = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/bin", podman, image: "localhost/img", memoryLimit: false };
      const s = openIsolated(env, { ...PV, timeout: 1 }, LATEX.typesetter!, work);
      try {
        const slow = await s.run(work, ["sleep", "5"]);
        expect(slow.code).toBe(-1);
        expect(slow.stderr).toMatch(/Stopped after 1 s/);
        expect((await s.run(work, ["echo", "next"])).stdout).toBe("next\n");
        expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["run", "run"]);
      } finally {
        await s.close();
      }
    },
    15_000,
  );
});

describe("checking Podman quickly", () => {
  it("takes `podman version` for local Podman only, not for a remote service", () => {
    expect(localEngine('{"Client":{"Version":"5.7.0"}}')).toBe(true);
    expect(localEngine('{"Client":{"Version":"5.7.0"},"Server":{"Version":"5.7.0"}}')).toBe(false);
    expect(localEngine("Cannot connect to Podman")).toBe(false);
    expect(localEngine("null")).toBe(false);
  });
});

describe("records kept between operations", () => {
  it("reads what another process wrote since, and only that", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "the problem of reviewing", "the task of reviewing");
    edit(wt, "main.tex", "proposed by an AI", "proposed by an agent");
    const { items } = await stet.submit("a", { title: "t" });
    const { Stet } = await import("../src/service.js");
    const other = await Stet.open(repo);
    // Kept in this one; the other decides; this one sees it at once.
    expect((await stet.listItems()).map((i) => i.status)).toEqual(["pending", "pending"]);
    await other.accept([items[0]!.id]);
    expect((await stet.listItems()).map((i) => i.status)).toEqual(["accepted", "pending"]);
    // Two writes in quick succession, each seen.
    await other.reject([items[1]!.id]);
    expect((await stet.listItems()).map((i) => i.status)).toEqual(["accepted", "rejected"]);
    await other.undo(items[1]!.id);
    expect((await stet.listItems()).map((i) => i.status)).toEqual(["accepted", "pending"]);
    // Its own writes too, and copies: changing what it got changes nothing kept.
    const got = await stet.listItems();
    got[1]!.status = "rejected";
    expect((await stet.listItems())[1]!.status).toBe("pending");
    await stet.reject([items[1]!.id]);
    expect((await other.listItems()).map((i) => i.status)).toEqual(["accepted", "rejected"]);
  });
});
