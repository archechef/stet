/** What keys do in the PDF preview page, and its pictures' alt text: plain functions, run in the webview and tested here. */

/**
 * What a key does to a page in its frame, as the mouse does: the arrow keys move it (by a tenth of
 * how far it can move), + and − zoom. Null for other keys.
 */
export function frameKey(key: string): { move: [number, number]; zoom?: undefined } | { zoom: number; move?: undefined } | null {
  const step = 0.1;
  const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[key]) return { move: moves[key] };
  if (key === "+" || key === "=") return { zoom: 1.25 };
  if (key === "-") return { zoom: 0.8 };
  return null;
}

/**
 * What a key does in the page viewer: Page Down and Page Up turn the shown version's pages, Home
 * and End go to its first and last page, A and B show the page after and before the change. Null
 * when the key does nothing there.
 */
export function viewerKey(
  key: string,
  s: { side: "after" | "before"; shown: { after: number; before: number }; count: number; hasBefore: boolean },
): { side: "after" | "before"; page: number } | null {
  if (key === "PageDown" && s.shown[s.side] < s.count) return { side: s.side, page: s.shown[s.side] + 1 };
  if (key === "PageUp" && s.shown[s.side] > 1) return { side: s.side, page: s.shown[s.side] - 1 };
  if (key === "Home" && s.shown[s.side] > 1) return { side: s.side, page: 1 };
  if (key === "End" && s.shown[s.side] < s.count) return { side: s.side, page: s.count };
  if (key === "a" || key === "A") return { side: "after", page: s.shown.after };
  if ((key === "b" || key === "B") && s.hasBefore) return { side: "before", page: s.shown.before };
  return null;
}

/** The alt text of a page picture: which page, with or without the change, what the change is, how many places are marked, and the note when none are (`markNote`). */
export function pageAlt(page: number, side: "after" | "before", what: string, marks: number, note = ""): string {
  return (
    `Page ${page} ${side === "after" ? "with" : "without"} the change: ${what}` +
    (marks ? `, ${marks} changed place${marks > 1 ? "s" : ""} marked` : note ? `. ${note}` : "")
  );
}

/**
 * What the page view says over the change's page when it marks no word, so an unmarked page is
 * never taken for a page without the change (feedback 2026-12-07): the spot of a change with no
 * words of its own here (`gaps`), the lines its source is on (`approx`), or that it couldn't be
 * found at all. Empty when words are marked, and on other pages.
 */
export function markNote(side: "after" | "before", s: { marks: unknown[]; gaps?: unknown[]; approx?: unknown[] }, onChangePage: boolean): string {
  if (!onChangePage || s.marks.length) return "";
  if (s.gaps?.length)
    return side === "after"
      ? "Nothing to mark on this page: the change removes text here, or typesets nothing visible. A thin bar shows where."
      : "Nothing to mark on this page: the change adds text here, or typesets nothing visible. A thin bar shows where.";
  if (s.approx?.length)
    return "Stet couldn't tell the change's words on the page (maths and macros can print differently from their source). The dashed band shows the lines its source is on.";
  return "Stet couldn't find the change on this page, so nothing is marked. Look for it near the top of the page or on the next one.";
}

/**
 * What a key does in the whole document's view, besides turning pages: N and P go to the next and
 * previous change, Enter shows the current one in the editor. Null for other keys.
 */
export function changeKey(key: string): "next" | "previous" | "open" | null {
  if (key === "n" || key === "N") return "next";
  if (key === "p" || key === "P") return "previous";
  if (key === "Enter") return "open";
  return null;
}

/** The note over a page of the whole document when the change gone to isn't on it, or marks nothing. */
export function documentNote(
  id: string,
  side: "after" | "before",
  spot: { marks: unknown[]; gaps?: unknown[]; approx?: unknown[] } | null,
  other: boolean,
): string {
  if (!spot)
    return other
      ? `${id} isn't on a page ${side === "after" ? "with" : "without"} the changes; ${side === "after" ? "it removes text, shown before" : "it adds text, shown after"}.`
      : `${id} has no place of its own on the pages (for example the preamble, a macro, or bibliography data), or Stet couldn't find it.`;
  return markNote(side, spot, true).replace(/^Nothing to mark on this page: the change/, `Nothing of ${id} to mark here: it`);
}

/** The note when the change gone to isn't in the document shown: in another one, or left out of the preview. */
export function elsewhereNote(id: string, root: string, document?: string): string {
  return document ? `${id} is in another document, ${document}. This preview shows ${root}.` : `${id} isn't in this preview of ${root}.`;
}

/**
 * The same place in the other version of the whole document: from `page` and `y` (PDF points from
 * the page's top) of version `from`, by the pair of `sync` nearest to it on that page, moved by the
 * distance from it; on a page with no pair (all new, or all removed), the last pair before it, or
 * else the first after. Null without pairs, where the view keeps the page number. Before and after
 * weren't linked at all: Before stayed on the page last shown there, often the title page (feedback
 * on the whole document's preview).
 */
export function syncedSpot(
  sync: readonly (readonly [number, number, number, number])[],
  from: "after" | "before",
  page: number,
  y: number,
): { page: number; y: number } | null {
  const [p, q, op, oq] = from === "after" ? [0, 1, 2, 3] : [2, 3, 0, 1];
  let best: readonly [number, number, number, number] | null = null;
  let score = Number.POSITIVE_INFINITY;
  for (const s of sync) {
    const d = s[p]! === page ? Math.abs(s[q]! - y) : s[p]! < page ? 1e6 * (page - s[p]!) - s[q]! : 2e6 * (s[p]! - page) + s[q]!;
    if (d < score) {
      score = d;
      best = s;
    }
  }
  if (!best) return null;
  return { page: best[op]!, y: Math.max(0, best[oq]! + (best[p] === page ? y - best[q]! : 0)) };
}

/**
 * The page typed in the whole document's page box, of `count`: the page, or what is wrong with the
 * entry. Only a whole number in range is a page: `2abc` went to page 2, and `banana` or 99 were
 * quietly put back (usability review v0.25.0).
 */
export function pageTyped(text: string, count: number): { page: number } | { error: string } {
  const t = text.trim();
  const n = /^\d+$/.test(t) ? Number(t) : Number.NaN;
  const pages = Math.max(1, count);
  if (n >= 1 && n <= pages) return { page: n };
  return { error: pages === 1 ? "There is only page 1." : `Type a page number from 1 to ${pages}.` };
}

/**
 * Whether a key pressed outside the page goes to the page box (G), as on the page: from the bar's
 * buttons too, but not while typing in a box or choosing in a list (usability review v0.25.0: G
 * only worked with the page focused, which nothing said).
 */
export function barKey(key: string, tag: string): "page" | null {
  if (key !== "g" && key !== "G") return null;
  return ["INPUT", "SELECT", "TEXTAREA"].includes(tag.toUpperCase()) ? null : "page";
}
