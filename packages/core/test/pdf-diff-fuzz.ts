import { expect } from "vitest";
import { type Box, findWordsIn, type PdfWord, pageMarks, syncPoints, wordDiff } from "../src/preview/words.js";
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
