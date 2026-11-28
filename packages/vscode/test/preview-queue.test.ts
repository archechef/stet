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
  const calls: { id: string; pages: boolean; done: (r: unknown) => void }[] = [];
  const p = {
    mainPath: "/p",
    name: "p",
    storeRoot: "/p/.git/stet",
    stet: {
      preview: (id: string, opts: { pages?: boolean } = {}) =>
        new Promise((done) => {
          calls.push({ id, pages: !!opts.pages, done });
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
