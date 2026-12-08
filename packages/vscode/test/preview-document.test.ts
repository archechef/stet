/** The preview of a change whose document Stet can't tell (feedback 2026-12-04). */
import type { PreviewResult } from "@stet/core";
import { describe, expect, it } from "vitest";
import { previewPage } from "../src/previewPage.js";

const page = (result: PreviewResult) =>
  previewPage({
    item: { id: "1.2", file: "x/y.tex", oldText: "a", newText: "b" },
    result,
    img: (f) => `webview:${f}`,
    inCache: () => true,
    cspSource: "webview:",
    nonce: "n0nce",
    script: "webview:/ext/dist/preview.js",
    style: "webview:/ext/media/preview.css",
  });

describe("a preview without its document", () => {
  it("says what to do, and offers to choose the document", () => {
    const h = page({
      status: "unavailable",
      message: "Stet can't tell which document x/y.tex belongs to, so it can't show this change in the PDF.",
      fix: "Add a line naming it at the top of x/y.tex: % !TEX root = paper.tex. Or choose the document for the whole project.",
      file: "x/y.tex",
      documents: ["x/paper.tex", "x/report.tex"],
    });
    expect(h).toContain("can&#39;t tell which document x/y.tex belongs to");
    expect(h).toContain("% !TEX root = paper.tex");
    expect(h).toContain('<button id="root">Choose document…</button>');
    expect(h).not.toContain('id="setup"');
  });

  it("offers no choice for other reasons previews are unavailable", () => {
    const h = page({ status: "unavailable", message: "PDF previews are switched off.", fix: "Set them up: stet preview setup" });
    expect(h).not.toContain('id="root"');
    expect(h).toContain('id="setup"');
  });
});

describe("Try again (interop review v0.24.0)", () => {
  it("is offered where a preview failed or reported errors, not where it built cleanly", () => {
    const failed = page({ status: "failed", cause: "base", message: "Your document doesn't compile without this change either.", log: "package not found" });
    expect(failed).toContain('<button id="retry"');
    const clean = page({ status: "ready", before: null, after: { file: "/p/.git/stet/previews/x/after.png", page: 1 } } as PreviewResult);
    expect(clean).not.toContain('id="retry"');
    const warned = page({
      status: "ready",
      before: null,
      after: { file: "/p/.git/stet/previews/x/after.png", page: 1 },
      warning: { message: "The document has errors with this change.", log: "! Undefined control sequence.", count: 1 },
    } as PreviewResult);
    expect(warned).toContain('<button id="retry"');
  });
});
