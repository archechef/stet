/**
 * The order PDF previews are built in (performance review 27bf2c8, 4 and 5): the selected change
 * first, never twice at once, whole pages only for the panel, a new round's changes last.
 */
import { beforeEach, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { PreviewPanel } from "../src/preview.js";
import type { Project } from "../src/project.js";
import { fake } from "./fake-vscode.js";

beforeEach(() => fake.reset());

/** A project whose previews finish when the test says: `calls` records each build asked for. */
function project() {
  const calls: { id: string; pages: boolean; done: (r: unknown) => void; retry?: boolean }[] = [];
  const p = {
    mainPath: "/p",
    name: "p",
    storeRoot: "/p/.git/stet",
    stet: {
      preview: (id: string, opts: { pages?: boolean; retry?: boolean } = {}) =>
        new Promise((done) => {
          calls.push({ id, pages: !!opts.pages, done, ...(opts.retry ? { retry: true } : {}) });
        }),
    },
  } as unknown as Project;
  return { p, calls };
}

const item = (id: string) => ({ id, baseCommit: "c0ffee", range: { start: 0, end: 0 }, newText: "", oldText: "", file: "main.tex", kind: "modify" }) as never;

/** Let the build loop take the next one. */
const tick = () => new Promise((r) => setTimeout(r, 0));

function panel(next: Record<string, string[]> = {}) {
  return new PreviewPanel(
    async () => undefined,
    (t, n) => (next[t.item.id] ?? []).slice(0, n).map((id) => ({ project: t.project, item: item(id) })),
    async () => undefined,
    () => undefined,
    vscode.Uri.file("/ext") as never,
  );
}

const ready = { status: "ready", before: null, after: { file: "/p/.git/stet/previews/x/after.png", page: 1 } };

describe("the preview queue", () => {
  it("builds the change selected next before what it was building ahead for the one before", async () => {
    const { p, calls } = project();
    const q = panel({ A: ["B", "C"] });
    q.show({ project: p, item: item("A") });
    await tick();
    expect(calls.map((c) => c.id)).toEqual(["A"]);
    // C selected while A builds: C next, B no longer needed.
    q.follow({ project: p, item: item("C") });
    calls[0]!.done(ready);
    await tick();
    expect(calls.map((c) => c.id)).toEqual(["A", "C"]);
    calls[1]!.done(ready);
    await tick();
    expect(calls.map((c) => c.id)).toEqual(["A", "C"]);
  });

  it("builds a change once while it is being built, however often it is hovered", async () => {
    const { p, calls } = project();
    const q = panel();
    const a = { project: p, item: item("A") };
    q.prefetch(a);
    q.prefetch(a);
    await tick();
    q.prefetch(a);
    expect(calls).toHaveLength(1);
    calls[0]!.done(ready);
    await tick();
    q.prefetch(a);
    await tick();
    expect(calls).toHaveLength(1);
    expect(q.peek(a)).toEqual(ready);
  });

  it("builds a hover's preview without whole pages, and adds them when the panel shows it", async () => {
    const { p, calls } = project();
    const q = panel();
    const a = { project: p, item: item("A") };
    q.prefetch(a);
    await tick();
    expect(calls[0]).toMatchObject({ id: "A", pages: false });
    calls[0]!.done(ready);
    await tick();
    q.show(a);
    await tick();
    expect(calls[1]).toMatchObject({ id: "A", pages: true });
  });

  it("builds a new round's changes after what the reviewer asks for", async () => {
    const { p, calls } = project();
    const q = panel();
    q.prefetch({ project: p, item: item("A") });
    await tick();
    q.prebuild({ project: p, item: item("R1") });
    q.prebuild({ project: p, item: item("R2") });
    q.prefetch({ project: p, item: item("H") });
    calls[0]!.done(ready);
    await tick();
    calls[1]!.done(ready);
    await tick();
    calls[2]!.done(ready);
    await tick();
    expect(calls.map((c) => c.id)).toEqual(["A", "H", "R1", "R2"]);
    // Hovered while queued for the round: it moves up.
    q.prebuild({ project: p, item: item("R3") });
    q.prebuild({ project: p, item: item("R4") });
    q.prefetch({ project: p, item: item("R4") });
    calls[3]!.done(ready);
    await tick();
    expect(calls.map((c) => c.id).slice(4)).toEqual(["R4"]);
  });
});

describe("a saved draft (interop review v0.24.0)", () => {
  /** A project with a snapshot: A, and B linked with it. */
  function withSnapshot() {
    const { p, calls } = project();
    const snap: { items: Record<string, unknown>[]; groups: unknown[] } = {
      items: [item("A"), item("B"), item("C")],
      groups: [{ id: "G1", kind: "linked", items: ["A", "B"] }],
    };
    (p as { snapshot: unknown }).snapshot = snap;
    const draft = (id: string, text: string) => {
      snap.items = snap.items.map((i) => (i.id === id ? { ...i, draft: text } : i));
    };
    return { p, calls, draft };
  }

  it("builds the change again when the reviewer saves a draft of it, opened again or still shown", async () => {
    const { p, calls, draft } = withSnapshot();
    const q = panel();
    q.show({ project: p, item: item("A") });
    await tick();
    calls[0]!.done(ready);
    await tick();
    // The same wording: nothing to build.
    q.recheck();
    q.show({ project: p, item: item("A") });
    await tick();
    expect(calls).toHaveLength(1);
    // A draft of the same length as the agent's text, saved while the panel shows A.
    draft("A", "x");
    q.recheck();
    await tick();
    expect(calls).toHaveLength(2);
    calls[1]!.done(ready);
    await tick();
    // Opened again, with the same draft: built already.
    q.show({ project: p, item: { ...(item("A") as object), draft: "x" } as never });
    await tick();
    expect(calls).toHaveLength(2);
  });

  it("builds it again for a draft of a change linked with it, not of another", async () => {
    const { p, calls, draft } = withSnapshot();
    const q = panel();
    q.show({ project: p, item: item("A") });
    await tick();
    calls[0]!.done(ready);
    await tick();
    draft("C", "unrelated");
    q.recheck();
    await tick();
    expect(calls).toHaveLength(1);
    draft("B", "linked");
    q.recheck();
    await tick();
    expect(calls).toHaveLength(2);
  });
});

describe("Try again (interop review v0.24.0)", () => {
  it("builds a failed preview again, asking core to retry, though a result is kept for it", async () => {
    const { p, calls } = project();
    const q = panel();
    const a = { project: p, item: item("A") };
    q.show(a);
    await tick();
    calls[0]!.done({ status: "failed", cause: "base", message: "Your document doesn't compile without this change either.", log: "package not found" });
    await tick();
    // Opened again: the kept result.
    q.prefetch(a);
    await tick();
    expect(calls).toHaveLength(1);
    q.retry(a);
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ id: "A", retry: true });
    calls[1]!.done(ready);
    await tick();
    expect(q.peek(a)).toEqual(ready);
  });
});
