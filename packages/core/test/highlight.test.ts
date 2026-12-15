/**
 * The PDF preview's highlighting, over a corpus of realistic LaTeX changes (`highlight-corpus.ts`):
 * every change is marked where it is, after and before, and a page where nothing could be marked
 * says so (`gaps`, `approx`) instead of showing an unmarked page.
 *
 * Two ways, the same checks:
 * - from recorded page words (`fixtures/highlight/<case>.json`: SyncTeX's boxes and `pdftotext`'s
 *   words of each version, as a real build read them), always;
 * - end to end, where TeX (latexmk, synctex) and Poppler are on the PATH: the preview builder
 *   compiles each case. `scripts/highlight-tex.sh` runs them in the preview's TeX image.
 *   `STET_HIGHLIGHT_RECORD=1` writes the recordings anew; `STET_HIGHLIGHT_SHOW=1` prints what each case marks.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { LATEX, TYPST } from "../src/lang/index.js";
import { plainWords } from "../src/lang/latex-preview.js";
import { plainWords as typstWords } from "../src/lang/typst-preview.js";
import { applyChanges, changeSpans, PreviewBuilder, type PreviewRequest, type PreviewTraceSide } from "../src/preview/builder.js";
import { which } from "../src/preview/env.js";
import { type Box, locateChanges, normWord, type PageMarks, type PdfWord, pageMarks, wordDiff } from "../src/preview/words.js";
import { git, setup } from "./helpers.js";
import { CASES, type HighlightCase, type SideExpect, startOf, TYPST_CASES } from "./highlight-corpus.js";
import { requireRenderers } from "./render-test-tools.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/highlight/", import.meta.url));
const RECORD = process.env.STET_HIGHLIGHT_RECORD === "1";
const filename = (c: HighlightCase) => (c.language === "typst" ? "main.typ" : "main.tex");

/** A case's change as a preview request against its document's text. */
function request(c: HighlightCase, base = "0".repeat(40)): PreviewRequest {
  const start = startOf(c);
  return {
    base,
    key: `${c.name}-1`,
    target: 0,
    changes: [{ file: filename(c), baseText: c.text, eol: "lf", range: { start, end: start + c.find.length }, newText: c.replace }],
  };
}

/** One version's page as the page view shows it: its number and marks, and the words on it. */
interface Shown extends PageMarks {
  page: number;
  words: PdfWord[];
}

/** The checks: what must be marked and what not, the page, and never a page with nothing on it. */
function check(name: string, side: "after" | "before", shown: Shown | null, exp: SideExpect): void {
  const at = `${name}, ${side}`;
  expect(shown, `${at}: no page`).not.toBeNull();
  const s = shown!;
  const words = s.words.filter((w) => w.page === s.page);
  const inside = (w: PdfWord, boxes: Box[] = []) => {
    const [x, y] = [(w.x0 + w.x1) / 2, (w.y0 + w.y1) / 2];
    return boxes.some((b) => x >= b.x0 - 0.5 && x <= b.x1 + 0.5 && y >= b.y0 - 0.5 && y <= b.y1 + 0.5);
  };
  const same = (w: PdfWord, t: string) => (normWord(t) ? normWord(w.text) === normWord(t) : w.text.includes(t));
  const marked = words.filter((w) => inside(w, s.marks)).map((w) => w.text);
  // The words a gap is next to: the one ending at it and the one starting at it, on its line.
  const line = (w: PdfWord, g: Box) => w.y0 < g.y1 && w.y1 > g.y0;
  const nextTo = (g: Box) => [
    words.filter((w) => line(w, g) && Math.abs(w.x1 - g.x0) <= 6).map((w) => w.text)[0] ?? "",
    words.filter((w) => line(w, g) && Math.abs(w.x0 - g.x1) <= 6).map((w) => w.text)[0] ?? "",
  ];
  const gaps = (s.gaps ?? []).map(nextTo);
  const say = `${at}: marked ${JSON.stringify(marked)}${gaps.length ? `, gaps at ${JSON.stringify(gaps)}` : ""}${s.approx ? ", approximate" : ""}`;
  if (process.env.STET_HIGHLIGHT_SHOW) console.log(say);
  // Never a page shown with nothing on it: marks, the spot of a change, or its lines as approximate.
  expect(s.marks.length + (s.gaps?.length ?? 0) + (s.approx?.length ?? 0), `${say}: nothing shown`).toBeGreaterThan(0);
  if (exp.page !== undefined) expect(s.page, `${at}: page`).toBe(exp.page);
  if (exp.only) expect(marked, `${at}: the marked words`).toEqual(exp.only);
  for (const m of exp.marked ?? [])
    expect(
      words.some((w) => same(w, m) && inside(w, s.marks)),
      `${say}: '${m}' isn't marked`,
    ).toBe(true);
  for (const u of exp.unmarked ?? []) {
    expect(
      words.some((w) => same(w, u)),
      `${at}: expected unmarked word '${u}' is missing`,
    ).toBe(true);
    expect(
      words.some((w) => same(w, u) && inside(w, s.marks)),
      `${say}: '${u}' is marked`,
    ).toBe(false);
  }
  // A gap next to the word before the spot or the one after it ("" for either).
  if (exp.gap) {
    const [b, a] = exp.gap;
    const near = (x: string, t: string) => !!x && (normWord(t) ? normWord(x) === normWord(t) : x.includes(t));
    expect(
      gaps.some(([l, r]) => (b && near(l!, b)) || (a && near(r!, a))),
      `${say}: no gap at ${JSON.stringify(exp.gap)}`,
    ).toBe(true);
  }
  if (exp.right) for (const b of [...s.marks, ...(s.gaps ?? [])]) expect(b.x0, `${say}: not in the right column`).toBeGreaterThan(306);
  expect(!!s.approx, `${say}: approximate`).toBe(!!exp.approx);
}

/** A recording: each version's SyncTeX boxes and page words, as the build read them. */
interface Recording {
  after: PreviewTraceSide;
  before: PreviewTraceSide | null;
}

/** The page view from a recording: what the builder works out from the same words (`pageDraft`). */
function replay(c: HighlightCase, rec: Recording): { after: Shown; before: Shown | null } {
  const req = request(c);
  const applied = applyChanges(req.changes, req.target)!;
  const spans = changeSpans(req, applied);
  const plain = c.language === "typst" ? typstWords : plainWords;
  const a = locateChanges(rec.after.words, rec.after.lines, spans.after, plain);
  const b = rec.before ? locateChanges(rec.before.words, rec.before.lines, spans.before, plain) : null;
  const around = (words: PdfWord[], page: number) => words.filter((w) => w.page >= page - 1 && w.page <= page + 1);
  const aWords = around(rec.after.words, a.page);
  const bWords = b ? around(rec.before!.words, b.page) : [];
  const { inserted, removed } = wordDiff(bWords, aWords);
  return {
    after: { page: a.page, words: aWords, ...pageMarks(aWords, inserted, a.located, a.page, rec.after.lines) },
    before: b ? { page: b.page, words: bWords, ...pageMarks(bWords, removed, b.located, b.page, rec.before!.lines) } : null,
  };
}

const round = (w: PdfWord): PdfWord => ({ ...w, x0: +w.x0.toFixed(2), y0: +w.y0.toFixed(2), x1: +w.x1.toFixed(2), y1: +w.y1.toFixed(2) });

describe("preview highlighting, from recorded pages (feedback 2026-12-07)", () => {
  for (const c of [...CASES, ...TYPST_CASES]) {
    it(`marks ${c.what}`, () => {
      const file = join(FIXTURES, `${c.name}.json`);
      if (!existsSync(file)) throw new Error(`No recording of ${c.name}: run the end-to-end test with STET_HIGHLIGHT_RECORD=1 (scripts/highlight-tex.sh).`);
      const shown = replay(c, JSON.parse(readFileSync(file, "utf8")) as Recording);
      check(c.name, "after", shown.after, c.after);
      check(c.name, "before", shown.before, c.before);
    });
  }
});

const toolchains = [
  { name: "LaTeX", profile: LATEX, cases: CASES, tools: ["latexmk", "synctex"] },
  { name: "Typst", profile: TYPST, cases: TYPST_CASES, tools: ["typst"] },
];
const pv = { ...defaultConfig("main").preview, isolation: "process" as const, timeout: 120 };
for (const { name, profile, cases, tools } of toolchains) {
  const programs = [...tools, "pdftotext", "pdfinfo", "pdftoppm"];
  const available = await Promise.all(programs.map((program) => which(program)));
  const missing = programs.filter((_, i) => !available[i]);
  requireRenderers(missing);
  describe.skipIf(missing.length > 0)(`preview highlighting with real ${name}`, () => {
    for (const c of cases) {
      it(`marks ${c.what}`, async () => {
        const { stet, repo } = await setup({ [filename(c)]: c.text });
        const env = { status: "ready" as const, isolation: "process" as const, message: "", bin: dirname(available[0]!) };
        const builder = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), pv, env, profile, "ab12");
        const rec: Partial<Recording> = { before: null };
        const r = await builder.preview(request(c, git(repo, "rev-parse", "HEAD")), { pages: true, trace: (side, t) => (rec[side] = t) });
        expect(r.status, JSON.stringify(r).slice(0, 2000)).toBe("ready");
        if (r.status !== "ready" || !r.pages || !rec.after) throw new Error("no page view");
        if (RECORD) {
          mkdirSync(FIXTURES, { recursive: true });
          const keep = (t: PreviewTraceSide) => ({ lines: t.lines, words: t.words.map(round) });
          writeFileSync(join(FIXTURES, `${c.name}.json`), `${JSON.stringify({ after: keep(rec.after), before: rec.before ? keep(rec.before) : null })}\n`);
        }
        const words = (t: PreviewTraceSide | null | undefined) => t?.words ?? [];
        check(c.name, "after", { ...r.pages.after, words: words(rec.after) }, c.after);
        check(c.name, "before", r.pages.before && { ...r.pages.before, words: words(rec.before) }, c.before);
      });
    }
  });
}
