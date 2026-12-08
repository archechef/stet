/** The PDF preview of the whole document with every change to decide, and going to a change in it. */
import type { DocumentPreviewResult } from "@stet/core";
import { beforeEach, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { PreviewPanel } from "../src/preview.js";
import { documentPage } from "../src/previewPage.js";
import type { Project } from "../src/project.js";
import { changeKey, documentNote } from "../src/webview/keys.js";
import { fake } from "./fake-vscode.js";

beforeEach(() => fake.reset());

const spot = (page: number) => ({ page, marks: [{ x0: 10, y0: 20, x1: 40, y1: 30 }] });
const READY: DocumentPreviewResult = {
  status: "ready",
  base: "c".repeat(40),
  key: "all-0123456789abcdef-0123456789ab",
  root: "main.typ",
  typesetter: "Typst",
  pages: { after: 3, before: 3 },
  changes: [
    { id: "1.1", file: "main.typ", after: spot(1), before: spot(1) },
    { id: "1.2", file: "main.typ", after: spot(3), before: null },
    { id: "1.4", file: "main.typ", after: null, before: null },
  ],
  left: [{ id: "2.1", reason: "proposed against another version of the project" }],
};

const page = (result: DocumentPreviewResult | undefined, start?: string) =>
  documentPage({
    result,
    describe: (id) => `change ${id}`,
    ...(start ? { start } : {}),
    cspSource: "webview:",
    nonce: "n0nce",
    script: "webview:/ext/dist/preview.js",
    style: "webview:/ext/media/preview.css",
  });
const data = (h: string) => JSON.parse(/<script type="application\/json" id="stet-pages">(.*?)<\/script>/s.exec(h)![1]!);

describe("the whole document's page", () => {
  it("lists every change with its page, says which are left out, and opens at the one asked for", () => {
    const h = page(READY, "1.2");
    expect(h).toContain(">1.1 · p. 1 · change 1.1</option>");
    expect(h).toContain(">1.2 · p. 3 · change 1.2</option>");
    expect(h).toContain(">1.4 · not on a page · change 1.4</option>");
    expect(h).toContain("1 change isn't in this preview");
    expect(h).toContain("2.1: proposed against another version of the project");
    for (const id of ["prev-change", "next-change", "open-change", "single-change", "show-after", "show-before", "prev", "next", "in", "out", "fit"])
      expect(h).toContain(`id="${id}"`);
    const d = data(h);
    expect(d).toMatchObject({ mode: "document", pages: { after: 3, before: 3 }, start: "1.2" });
    expect(d.changes.map((c: { id: string }) => c.id)).toEqual(["1.1", "1.2", "1.4"]);
    // Asked for a change it doesn't have: the first on a page.
    expect(data(page(READY, "9.9")).start).toBe("1.1");
  });

  it("offers what a single change's page offers where the build failed or warned", () => {
    const warned = page({ ...READY, warning: { message: "Typst reported an error with these changes.", log: "error: x", count: 1 } });
    expect(warned).toContain("Typst reported an error");
    expect(warned).toContain('id="retry"');
    expect(warned).toContain("Typst log");
    const failed = page({ status: "failed", cause: "change", message: "The document doesn't compile with these changes.", log: "error: y" });
    expect(failed).toContain('id="retry"');
    expect(failed).toContain("error: y");
    expect(page(undefined)).toContain("Compiling the document with all the changes");
    expect(page({ status: "unavailable", message: "PDF previews aren't set up.", fix: "Run stet preview setup." })).toContain('id="setup"');
  });
});

describe("keys and notes in the whole document's view", () => {
  it("N and P go to the next and previous change, Enter shows it", () => {
    expect(["n", "N", "p", "P", "Enter", "x"].map(changeKey)).toEqual(["next", "next", "previous", "previous", "open", null]);
  });

  it("says where a change isn't on the version shown", () => {
    expect(documentNote("1.2", "before", null, true)).toMatch(/1\.2 isn't on a page without the changes; it adds text, shown after/);
    expect(documentNote("1.4", "after", null, false)).toMatch(/no place of its own/);
    expect(documentNote("1.1", "after", spot(1), false)).toBe("");
  });
});

describe("the panel's whole document view", () => {
  function project() {
    const calls: { opts: Record<string, unknown>; done: (r: DocumentPreviewResult) => void }[] = [];
    const single: string[] = [];
    const items = [
      { id: "1.1", status: "pending", baseCommit: "c", range: { start: 0, end: 1 }, oldText: "a", newText: "b", file: "main.typ", kind: "modify" },
      { id: "1.2", status: "pending", baseCommit: "c", range: { start: 5, end: 6 }, oldText: "c", newText: "d", file: "main.typ", kind: "modify" },
    ] as Record<string, unknown>[];
    const p = {
      mainPath: "/p",
      name: "p",
      storeRoot: "/p/.git/stet",
      snapshot: { items, groups: [] },
      stet: {
        previewDocument: (opts: Record<string, unknown>) => new Promise<DocumentPreviewResult>((done) => calls.push({ opts, done })),
        preview: (id: string) => {
          single.push(id);
          return new Promise(() => undefined);
        },
      },
    } as unknown as Project;
    return { p, calls, single, items };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const panel = (reveal: (p: Project, id: string) => void = () => undefined) =>
    new PreviewPanel(
      async () => undefined,
      () => [],
      async () => undefined,
      () => undefined,
      vscode.Uri.file("/ext") as never,
      null,
      reveal,
    );

  it("builds it once at the change asked for, and goes to the change the cursor moves to", async () => {
    const { p, calls } = project();
    const q = panel();
    q.showDocument(p, "1.2");
    await tick();
    expect(calls.map((c) => c.opts)).toEqual([{ around: "1.2" }]);
    const view = fake.webviews[0]!;
    expect(view.title).toBe("Preview: all changes");
    calls[0]!.done(READY);
    await tick();
    expect(data(view.webview.html)).toMatchObject({ mode: "document", start: "1.2" });
    q.follow({ project: p, item: { id: "1.1" } as never });
    expect(view.webview.posted).toContainEqual({ type: "goto", id: "1.1" });
    expect(calls).toHaveLength(1);
  });

  it("builds it again when a change or its wording changes, and on Try again", async () => {
    const { p, calls, items } = project();
    const q = panel();
    q.showDocument(p);
    await tick();
    calls[0]!.done(READY);
    await tick();
    q.recheck();
    expect(calls).toHaveLength(1);
    items[0] = { ...items[0], draft: "mine" };
    q.recheck();
    await tick();
    expect(calls).toHaveLength(2);
    fake.webviews[0]!.webview.receive!({ type: "retry" });
    await tick();
    expect(calls[2]!.opts).toEqual({ retry: true });
  });

  it("shows a clicked change in the editor, and a change alone on request", async () => {
    const { p, calls, single } = project();
    const revealed: string[] = [];
    const q = panel((_p, id) => revealed.push(id));
    q.showDocument(p);
    await tick();
    calls[0]!.done(READY);
    await tick();
    const view = fake.webviews[0]!.webview;
    view.receive!({ type: "reveal", id: "1.2" });
    expect(revealed).toEqual(["1.2"]);
    view.receive!({ type: "single", id: "1.2" });
    await tick();
    expect(single).toEqual(["1.2"]);
    // And back: the whole document at that change.
    view.receive!({ type: "document" });
    await tick();
    expect(calls.at(-1)!.opts).toEqual({ around: "1.2" });
  });
});
