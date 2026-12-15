import { expect } from "vitest";
import { type Box, findWordsIn, type PdfWord, pageMarks, parseWords, syncPoints, wordDiff } from "../src/preview/words.js";
import { dumpFuzzCase, fuzzRng } from "./fuzz-support.js";

const PAGE_WIDTH = 600;
const PAGE_HEIGHT = 800;

function layout(tokens: string[], columns: number, rows: number, margin: number): PdfWord[] {
  return tokens.map((text, i) => {
    const line = Math.floor(i / columns);
    const x0 = margin + (i % columns) * 55;
    const y0 = 30 + (line % rows) * 24;
    return { text, page: 1 + Math.floor(line / rows), x0, y0, x1: x0 + 34, y1: y0 + 13 };
  });
}

const inside = (b: Box, w: PdfWord) => {
  const x = (w.x0 + w.x1) / 2;
  const y = (w.y0 + w.y1) / 2;
  return b.x0 <= x && x <= b.x1 && b.y0 <= y && y <= b.y1;
};

/** Use the planted edit's index and text to check the matcher independently of its output. */
export function checkPdfSeed(seed: number): void {
  const rng = fuzzRng(seed);
  const beforeContext = ["the", "original", "estimate"];
  const afterContext = ["agrees", "with", "measurements"];
  const prefix = ["abstract", "summary", "the", "control", "retains", "rapid", "baseline", "comparison"].slice(0, 6 + rng.int(3));
  const suffix = ["methods", "evidence", "reviewer", "conclusion", "appendix", "references"];
  const [old, replacement] = rng.pick([
    [["rapid"], ["reliable"]],
    [[], ["reliable"]],
    [["rapid"], []],
  ]);
  const text = (edit: string[]) => [...prefix, ...beforeContext, ...edit, ...afterContext, ...suffix];
  const makeLayout = (tokens: string[]) => layout(tokens, 4 + rng.int(5), 2 + rng.int(4), 20 + rng.int(10));
  const before = makeLayout(text(old));
  const after = makeLayout(text(replacement));
  const index = prefix.length + beforeContext.length;

  try {
    expect(wordDiff(before, makeLayout(text(old))), "wrap and pagination alone").toEqual({ inserted: [], removed: [] });
    const { removed, inserted } = wordDiff(before, after);
    for (const [words, differ, edit] of [
      [before, removed, old],
      [after, inserted, replacement],
    ] as const) {
      const expected = words.slice(index, index + edit.length);
      const page = words[index]!.page;
      const located = findWordsIn(words, beforeContext, edit, afterContext, page);
      expect(located, "planted edit was located").not.toBeNull();
      expect(located!.words, "the right occurrence on the right page").toEqual(edit.length ? expected : [words[index - 1]!, words[index]!]);
      expect(differ, "only the changed words, including when a distractor repeats them").toEqual(expected);

      const { marks, gaps } = pageMarks(words, differ, [located!], page, []);
      if (!edit.length) expect(gaps, "the empty side gets a gap").toHaveLength(1);
      expect(words.filter((w) => w.page === page && marks.some((b) => inside(b, w)))).toEqual(expected);
      for (const box of [...marks, ...(gaps ?? [])]) {
        expect(Object.values(box).every(Number.isFinite)).toBe(true);
        expect(box.x0).toBeGreaterThanOrEqual(0);
        expect(box.y0).toBeGreaterThanOrEqual(0);
        expect(box.x1).toBeGreaterThan(box.x0);
        expect(box.y1).toBeGreaterThan(box.y0);
        expect(box.x1).toBeLessThanOrEqual(PAGE_WIDTH);
        expect(box.y1).toBeLessThanOrEqual(PAGE_HEIGHT);
      }
    }

    const points = syncPoints(before, after, 3);
    expect(points.length).toBeGreaterThan(0);
    const order = (page: number, y: number) => page * PAGE_HEIGHT + y;
    let b = 0;
    let a = 0;
    const perPage = new Map<number, number>();
    for (const [afterPage, afterY, beforePage, beforeY] of points) {
      expect(order(beforePage, beforeY)).toBeGreaterThanOrEqual(b);
      expect(order(afterPage, afterY)).toBeGreaterThanOrEqual(a);
      const count = (perPage.get(afterPage) ?? 0) + 1;
      expect(count).toBeLessThanOrEqual(3);
      perPage.set(afterPage, count);
      b = order(beforePage, beforeY);
      a = order(afterPage, afterY);
    }

    const [x, y] = rng.pick([
      ["x", "y"],
      ["p", "q"],
      ["u", "v"],
    ]);
    const formula = rng.pick(["−", "="]);
    const joined = makeLayout(["then", `${x}${formula}${y}`, "follows"]);
    const tokens = (lhs: string, rhs: string) => layout(["then", lhs, formula, rhs, "follows"], 10, 4, 25);
    expect(wordDiff(joined, tokens(x!, y!)), "equivalent formula split into glyphs").toEqual({ inserted: [], removed: [] });
    const swapped = wordDiff(tokens(x!, y!), tokens(y!, x!));
    expect(swapped.inserted.map((w) => w.text)).toEqual([y, formula, x]);
    expect(swapped.removed.map((w) => w.text)).toEqual([x, formula, y]);
  } catch (error) {
    const dump = dumpFuzzCase("pdf-diff", seed, { before, after, beforeContext, afterContext, index, old, replacement });
    throw new Error(`PDF seed ${seed}${dump ? ` (${dump})` : ""}`, { cause: error });
  }
}

/** What pdftotext writes for words placed on pages: a line a block's words are read from. */
function bbox(words: PdfWord[]): string {
  const xml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const word = (w: PdfWord) => `<word xMin="${w.x0}" yMin="${w.y0}" xMax="${w.x1}" yMax="${w.y1}">${xml(w.text)}</word>`;
  const pages = Array.from({ length: Math.max(...words.map((w) => w.page)) }, (_, k) => words.filter((w) => w.page === k + 1));
  return pages.map((on) => `<page width="${PAGE_WIDTH}" height="${PAGE_HEIGHT}"><block>${on.map(word).join("")}</block></page>`).join("\n");
}

/** A formula's letter with a sub- and a superscript stacked on it, drawn in either order. */
const scripts = (at: PdfWord, base: string, sub: string, sup: string, subFirst: boolean): PdfWord[] => {
  const small = (text: string, y0: number): PdfWord => ({ text, page: at.page, x0: at.x0 + 12, x1: at.x0 + 17, y0, y1: y0 + 7 });
  const both = [small(sub, at.y0 + 8), small(sup, at.y0 - 2)];
  return [{ ...at, text: base, x1: at.x0 + 10 }, ...(subFirst ? both : both.reverse())];
};

/**
 * What typesetting does to the same words: a word hyphenated at a line's end, ligatures, scripts
 * read in another order. None of it is a change; a comma, a script or one of several like phrases
 * that does change is marked alone.
 */
export function checkPdfTypesettingSeed(seed: number): void {
  const rng = fuzzRng(seed);
  const long = rng.pick(["representation", "approximation", "measurements"]);
  const ligature = rng.pick([
    ["final", "ﬁnal"],
    ["flow", "ﬂow"],
    ["efficient", "eﬃcient"],
  ]) as [string, string];
  const [old, replacement] = rng.pick([
    ["rapid", "reliable"],
    ["rapid", "rapid,"],
    ["rapid,", "rapid"],
    ["(rapid)", "rapid"],
  ]) as [string, string];
  // The phrase again and again, but for the words right around it.
  const twin = (k: number) => ["section", `number${"abcdef"[k]}`, "has", "the", "original", "estimate", "rapid", "still", "holding"];
  const twins = [0, 1, 2, 3].map(twin);
  const at = rng.int(twins.length + 1);
  const planted = (edit: string) => ["here", "the", "original", "estimate", edit, "agrees", "with", "evidence"];
  const tokens = (edit: string, fi: string) => [
    ...twins.slice(0, at).flat(),
    ...planted(edit),
    ...twins.slice(at).flat(),
    "a",
    fi,
    "word",
    "where",
    "MATHS",
    "follows",
    "from",
    long,
    "today",
  ];
  const typeset = (edit: string, fi: string, sub: string, columns: number, subFirst: boolean, hyphenate: boolean) => {
    const placed = layout(tokens(edit, fi), columns, 6, 25);
    const out = placed.flatMap((w, k) => {
      if (w.text === "MATHS") return scripts(w, "x", sub, "2", subFirst);
      // Cut at the end of its line: the rest starts the next one, before the words there.
      const next = placed[k + 1];
      if (w.text !== long || !hyphenate || !next || next.page !== w.page || next.y0 === w.y0) return [w];
      return [
        { ...w, text: `${long.slice(0, 6)}-` },
        { ...w, text: long.slice(6), x0: 2, x1: 22, y0: next.y0, y1: next.y1 },
      ];
    });
    return parseWords(bbox(out), 1);
  };
  const flip = rng.chance(0.5);
  const columns = 4 + rng.int(5);
  // A width at which the long word ends its line, so that it can be hyphenated there.
  const index = tokens(old, ligature[0]).indexOf(long);
  const ending = [4, 5, 6, 7, 8, 9].find((n) => (index + 1) % n === 0 && Math.floor(index / n) % 6 !== 5);
  const before = typeset(old, ligature[0], "i", columns, flip, false);
  const same = typeset(old, ligature[1], "i", ending ?? columns + 1, !flip, true);
  const after = typeset(replacement, ligature[1], "i", ending ?? columns + 1, !flip, true);
  try {
    expect(
      same.map((w) => w.text),
      "a hyphenated word is read as one",
    ).toContain(long);
    expect(wordDiff(before, same), "typeset differently, the same text").toEqual({ inserted: [], removed: [] });

    const { removed, inserted } = wordDiff(before, after);
    const place = (words: PdfWord[]) => words.findIndex((w) => w.text === "here") + 4;
    expect(removed, "the one phrase that changed").toEqual([before[place(before)]]);
    expect(inserted, "the one phrase that changed").toEqual([after[place(after)]]);
    for (const [words, edit] of [
      [before, old],
      [after, replacement],
    ] as const) {
      const target = words[place(words)]!;
      const found = findWordsIn(words, ["the", "original", "estimate"], [edit.replace(/\W/g, "")], ["agrees", "with", "evidence"], target.page);
      expect(found?.words, "found among the phrases like it").toEqual([target]);
    }

    const subscript = wordDiff(before, typeset(old, ligature[0], "j", columns, !flip, false));
    expect(
      subscript.removed.map((w) => w.text),
      "only the subscript",
    ).toEqual(["i"]);
    expect(
      subscript.inserted.map((w) => w.text),
      "only the subscript",
    ).toEqual(["j"]);
  } catch (error) {
    const dump = dumpFuzzCase("pdf-typesetting", seed, { before, same, after, old, replacement, ligature, long, columns, ending });
    throw new Error(`PDF typesetting seed ${seed}${dump ? ` (${dump})` : ""}`, { cause: error });
  }
}
