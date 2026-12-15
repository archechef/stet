/** The PDF preview of the whole document with every change to decide, and going to a change in it. */
import type { DocumentPreviewResult } from "@stet/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { PreviewPanel } from "../src/preview.js";
import { documentPage } from "../src/previewPage.js";
import type { Project } from "../src/project.js";
import { barKey, changeKey, documentNote, elsewhereNote, pageTyped, syncedSpot, viewerKey } from "../src/webview/keys.js";
import { fakePage } from "./fake-dom.js";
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
  sync: [[2, 100, 1, 700]],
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
    for (const id of [
      "prev-change",
      "next-change",
      "open-change",
      "single-change",
      "show-after",
      "show-before",
      "prev",
      "next",
      "in",
      "out",
      "fit",
      "pagein",
      "keys-help",
    ])
      expect(h).toContain(`id="${id}"`);
    // The changes on one row, the page on the next; the keys behind "?", not in the bar.
    expect(h.indexOf('id="next-change"')).toBeLessThan(h.indexOf('<div class="row"', h.indexOf('id="single-change"')));
    expect(h.indexOf('id="show-after"')).toBeGreaterThan(h.indexOf('id="single-change"'));
    expect(h).toMatch(/<p id="keys"[^>]*hidden>.*Home\/End: first and last page/);
    const d = data(h);
    expect(d).toMatchObject({ mode: "document", pages: { after: 3, before: 3 }, start: "1.2", sync: [[2, 100, 1, 700]] });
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

describe("going between pages and versions of the whole document (feedback on the preview of all changes)", () => {
  // After: page 1 is the title page; a change added half a page, so page 2's text was further up, partly on page 1.
  const sync: [number, number, number, number][] = [
    [1, 100, 1, 100],
    [2, 100, 1, 500],
    [2, 400, 2, 50],
    [3, 100, 2, 450],
  ];

  it("switching to Before shows the same text, not the page last shown there", () => {
    expect(syncedSpot(sync, "after", 2, 120)).toEqual({ page: 1, y: 520 });
    expect(syncedSpot(sync, "after", 2, 390)).toEqual({ page: 2, y: 40 });
    expect(syncedSpot(sync, "after", 3, 300)).toEqual({ page: 2, y: 650 });
    // And back.
    expect(syncedSpot(sync, "before", 1, 520)).toEqual({ page: 2, y: 120 });
    expect(syncedSpot(sync, "before", 2, 60)).toEqual({ page: 2, y: 410 });
  });

  it("on a page with no text in common, goes to the nearest that has", () => {
    // After's page 4 is all new: the last pair before it.
    expect(syncedSpot(sync, "after", 4, 300)).toEqual({ page: 2, y: 450 });
    // Before's page 3 doesn't exist in the pairs: the last one before it.
    expect(syncedSpot(sync, "before", 3, 10)).toEqual({ page: 3, y: 100 });
    // No pairs at all: the page number is kept (null).
    expect(syncedSpot([], "after", 2, 100)).toBeNull();
  });

  it("goes straight to a page: typed, Home and End", () => {
    expect(pageTyped("17", 40)).toEqual({ page: 17 });
    expect(pageTyped(" 40 ", 40)).toEqual({ page: 40 });
    const at = { side: "after" as const, shown: { after: 5, before: 4 }, count: 40, hasBefore: true };
    expect(viewerKey("Home", at)).toEqual({ side: "after", page: 1 });
    expect(viewerKey("End", at)).toEqual({ side: "after", page: 40 });
    expect(viewerKey("End", { ...at, shown: { after: 40, before: 4 } })).toBeNull();
  });
});

describe("the page box and G (usability review v0.25.0)", () => {
  it("takes only a page number in range, and says what is wrong with anything else", () => {
    // Mixed text went to page 2; a word or a page past the end was put back without a word.
    expect(pageTyped("2abc", 2)).toEqual({ error: "Type a page number from 1 to 2." });
    expect(pageTyped("banana", 40)).toEqual({ error: "Type a page number from 1 to 40." });
    expect(pageTyped("99", 40)).toEqual({ error: "Type a page number from 1 to 40." });
    expect(pageTyped("0", 40)).toEqual({ error: "Type a page number from 1 to 40." });
    expect(pageTyped("1.5", 40)).toHaveProperty("error");
    expect(pageTyped("3", 1)).toEqual({ error: "There is only page 1." });
    expect(pageTyped("2", 2)).toEqual({ page: 2 });
  });

  it("G goes to the page box from the bar's buttons as from the page, not while typing or choosing", () => {
    expect(barKey("G", "BUTTON")).toBe("page");
    expect(barKey("g", "DIV")).toBe("page");
    expect(barKey("g", "INPUT")).toBeNull();
    expect(barKey("g", "select")).toBeNull();
    expect(barKey("n", "BUTTON")).toBeNull();
  });

  it("says where the keys work, and has a place for what is wrong with a page typed", () => {
    const h = page(READY);
    expect(h).toMatch(/<p id="keys"[^>]*hidden>With the page selected \(click it\):.*G \(also from the bar\): type a page number/);
    expect(h).toMatch(/<span id="pageerr" class="warn" role="alert" hidden>/);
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
    // Only where the page offers it: not while it builds, nor after a clean build.
    const { webview } = fake.webviews[0]!;
    webview.receive!({ type: "retry" });
    calls[1]!.done({ ...READY, warning: { message: "Typst reported an error.", log: "error: x", count: 1 } });
    await tick();
    expect(calls).toHaveLength(2);
    webview.receive!({ type: "retry" });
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

  it("switches to the document of a change in another one", async () => {
    const { p, calls } = project();
    const q = panel();
    q.showDocument(p, "1.1");
    await tick();
    calls[0]!.done(READY);
    await tick();
    fake.webviews[0]!.webview.receive!({ type: "document", id: "1.2" });
    await tick();
    expect(calls.at(-1)!.opts).toEqual({ around: "1.2" });
  });
});

describe("the whole document's page at work (follow-up testing cdb7007)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  /** The page's script run on the page of `result`, with every page it asks for sent at once. */
  async function open(result: DocumentPreviewResult, start?: string) {
    const p = fakePage(page(result, start));
    for (const [k, v] of Object.entries(p.globals)) vi.stubGlobal(k, v);
    vi.resetModules();
    // Not a literal: the script is type-checked with the DOM's types (tsconfig.webview.json), the tests without them.
    const script: string = "../src/webview/preview.js";
    await import(/* @vite-ignore */ script);
    /** Answer the pages asked for since the last time. */
    let answered = 0;
    const answer = () => {
      for (; answered < p.posted.length; answered++) {
        const m = p.posted[answered]!;
        if (m.type === "page") p.send({ ...m, src: `${m.version}${m.n}`, width: 100, height: 100 });
      }
    };
    answer();
    return { ...p, answer };
  }

  const ways: [string, (p: Awaited<ReturnType<typeof open>>) => void, string][] = [
    ["Previous page", (p) => p.click("prev"), "1"],
    ["Next page", (p) => p.click("next"), "3"],
    ["Page Up on the page", (p) => p.frame.fire("keydown", { key: "PageUp" }), "1"],
    ["End on the page", (p) => p.frame.fire("keydown", { key: "End" }), "3"],
    ["Before", (p) => p.click("show-before"), "1"],
    ["B on the page", (p) => p.frame.fire("keydown", { key: "b" }), "1"],
    ["Next change", (p) => p.click("next-change"), "3"],
  ];
  for (const [how, act, want] of ways)
    it(`clears the error of a wrong page number when ${how} puts a valid page there`, async () => {
      const p = await open(READY, "1.1");
      p.click("next"); // page 2
      p.answer();
      p.el("pagein").value = "2abc";
      p.el("pagein").fire("change");
      expect([p.el("pageerr").hidden, p.el("pagein").getAttribute("aria-invalid")]).toEqual([false, "true"]);
      act(p);
      p.answer();
      expect(p.el("pagein").value).toBe(want);
      expect([p.el("pageerr").hidden, p.el("pageerr").textContent, p.el("pagein").getAttribute("aria-invalid")]).toEqual([true, "", null]);
    });

  const TWO: DocumentPreviewResult = {
    ...READY,
    changes: [READY.changes[0]!, { id: "1.3", file: "ch/extra.typ", after: null, before: null, document: "supplement.typ" }],
  };

  it("says which document it shows, and which changes are in another", () => {
    const h = page(TWO);
    expect(h).toContain("Document: <strong>main.typ</strong>, with the change to decide");
    expect(h).toContain("1 change is in another document.");
    expect(h).toContain(">1.3 · in supplement.typ · change 1.3</option>");
  });

  it("says so when the change selected is in another document, and offers to switch", async () => {
    const p = await open(TWO, "1.1");
    expect([p.el("marknote").hidden, p.el("switch").hidden]).toEqual([true, true]);
    p.send({ type: "goto", id: "1.3" });
    p.answer();
    expect(p.el("marknote").textContent).toBe("1.3 is in another document, supplement.typ. This preview shows main.typ.");
    expect([p.el("marknote").hidden, p.el("switch").hidden, p.el("switch-document").textContent]).toEqual([false, false, "Show supplement.typ"]);
    expect(p.el("pagein").value).toBe("1"); // the document stays
    p.click("switch-document");
    expect(p.posted.at(-1)).toEqual({ type: "document", id: "1.3" });
    p.send({ type: "goto", id: "1.1" });
    p.answer();
    expect([p.el("marknote").hidden, p.el("switch").hidden]).toEqual([true, true]);
  });

  it("says so when the change selected is left out of the preview, until one in it is selected", async () => {
    const p = await open(READY, "1.1");
    p.send({ type: "goto", id: "2.1" });
    expect(p.el("marknote").textContent).toBe(elsewhereNote("2.1", "main.typ"));
    expect(p.el("switch").hidden).toBe(true);
    p.send({ type: "goto", id: "1.1" });
    p.answer();
    expect(p.el("marknote").hidden).toBe(true);
  });

  it("opened at a change on no page, shows the first page and the note", async () => {
    const p = await open(READY, "1.4");
    expect(p.posted).toContainEqual({ type: "page", version: "after", n: 1 });
    expect(p.el("marknote").textContent).toMatch(/1\.4 has no place of its own/);
  });
});
