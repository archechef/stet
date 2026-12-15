/** Relocating an item in changed text (spec §8). */
import { diffChars, diffLines } from "diff";
import { allIndexesOf, similarity } from "./text.js";

export interface Anchorable {
  oldText: string;
  /** The text replacing it (for accepted items: the text actually applied). See `insideNewText`. */
  newText?: string;
  range: { start: number; end: number };
  context: { before: string; after: string };
}

export interface Span {
  start: number;
  end: number;
}

export const CONTEXT_CHARS = 80;
const FUZZY_THRESHOLD = 0.8;
const FUZZY_MARGIN = 0.05;
/** A passage this long, added twice, is the same addition (`alreadyMade`). */
const ADDED_CHARS = 40;

export function captureContext(text: string, start: number, end: number): { before: string; after: string } {
  return { before: text.slice(Math.max(0, start - CONTEXT_CHARS), start), after: text.slice(end, end + CONTEXT_CHARS) };
}

/** A change accepted from the same base: where it was, and the text that replaced it. */
export interface Neighbour {
  range: Span;
  oldText: string;
  text: string;
  /**
   * An insertion at the same place as the item's own insertion: whether it comes before the
   * item's (it has the lower id: accepting them together puts them in id order).
   */
  first?: boolean;
}

/**
 * `anchor`, and if that fails, again with `neighbours` (changes accepted from the item's base)
 * made in `ref` too. A change right next to an accepted one has lost the context on that side:
 * a sentence rewritten up to the line break that the next change removes. With the neighbours in its reference, that context is the accepted text.
 */
export function anchorNear(item: Anchorable, target: string, ref: string | undefined, neighbours: Neighbour[]): Span | null {
  const { start, end } = item.range;
  const isInsertion = (r: Span, old: string) => !old && r.start === r.end;
  // Another insertion accepted at the same place: which side of it this one goes on is in the ids,
  // not in the text around them. Found with it in the reference first: with the context of one of
  // them changed (a label renamed in the sentence before), the text alone put them the wrong way
  // round.
  const sameSpot = isInsertion(item.range, item.oldText) && neighbours.some((n) => isInsertion(n.range, n.oldText) && n.range.start === start);
  // Likewise a change that touches an accepted one: the text on that side is the neighbour's, and
  // a line diff may align it either way. An insertion where a paragraph moved away from was put
  // where the paragraph went (fuzz seed 218: the two paragraphs swapped, an equal match either way).
  // Only white space between them counts as touching: a paragraph added by each of two agents, one
  // before the line break and one after it, went in the wrong way round, and undoing one was then
  // refused (fuzz seed 5200112).
  const touches = (from: number, to: number) => from <= to && (from === to || (ref !== undefined && !ref.slice(from, to).trim()));
  const touching = neighbours.some((n) => touches(n.range.end, start) || touches(end, n.range.start));
  // Elsewhere the place found without them is certain where its surroundings are as they were. If
  // not, the neighbours may have changed them, and the place found with them counts: a word was
  // changed in a paragraph moved there, which had the same word (fuzz seed 9200544).
  const alone = sameSpot || touching ? undefined : anchor(item, target, ref);
  if (alone && (!neighbours.length || inContext(item, target, alone))) return alone;
  if (ref === undefined) return alone ?? null;
  const others = neighbours
    .filter((n) => n.range.end <= start || n.range.start >= end)
    .filter((n) => ref.slice(n.range.start, n.range.end) === n.oldText)
    // As accepting made them (applyItems): at one place insertions before the change starting
    // there, and in id order (`neighbours` come in id order). Sorted by start alone, an insertion
    // and a deletion starting at one place looked like an overlap.
    .sort((a, b) => a.range.start - b.range.start || Number(a.range.end > a.range.start) - Number(b.range.end > b.range.start));
  /** Whether `n` is before the item: wholly before it, or an insertion at its place that comes first. */
  const before = (n: Neighbour) =>
    n.range.start === start && isInsertion(n.range, n.oldText) && isInsertion(item.range, item.oldText) ? !!n.first : n.range.end <= start;
  let text = "";
  let pos = 0;
  let shift = 0;
  let built = !!others.length;
  for (const n of others) {
    if (n.range.start < pos) {
      built = false; // neighbours overlapping each other: give up
      break;
    }
    text += ref.slice(pos, n.range.start) + n.text;
    pos = n.range.end;
    if (before(n)) shift += n.text.length - n.oldText.length;
  }
  text += ref.slice(pos);
  const range = { start: start + shift, end: end + shift };
  const near =
    built && text.slice(range.start, range.end) === item.oldText
      ? anchor({ ...item, range, context: captureContext(text, range.start, range.end) }, target, text)
      : null;
  return near ?? (alone === undefined ? anchor(item, target, ref) : alone);
}

/** Whether the item's whole context is around `span`. */
const inContext = ({ context }: Anchorable, target: string, span: Span) =>
  target.startsWith(context.after, span.end) && target.slice(0, span.start).endsWith(context.before);

/**
 * Several insertions at one spot (entries appended to a .bib file, paragraphs added at the end of
 * a section) have the same position and surroundings, so once one of them is applied the others
 * could land before it. Give each later one (in item order) the earlier ones' text as part of
 * the context before it, so it finds its place after them. Changes `items` in place.
 */
export function chainInsertions(
  items: { id: string; file: string; kind: string; oldText: string; newText: string; range: Span; context: { before: string; after: string } }[],
  order: (a: string, b: string) => number,
): void {
  const spots = new Map<string, typeof items>();
  for (const it of items) {
    if (it.kind !== "modify" || it.oldText !== "" || it.range.start !== it.range.end) continue;
    const key = `${it.file}\0${it.range.start}`;
    spots.set(key, [...(spots.get(key) ?? []), it]);
  }
  for (const list of spots.values()) {
    list.sort((a, b) => order(a.id, b.id));
    let earlier = "";
    for (const it of list) {
      if (earlier) it.context = { ...it.context, before: (it.context.before + earlier).slice(-CONTEXT_CHARS) };
      earlier += it.newText;
    }
  }
}

/**
 * Map an offset from `ref` to `target` through a line diff.
 * Inside changed lines, through a character diff of them; null where the offset itself changed.
 */
type Mapper = ((offset: number, isEnd: boolean) => number | null) & {
  /** Whether [start, end) of the target lies in text unchanged from the reference (somewhere), also within changed lines. */
  unchanged(start: number, end: number): boolean;
  /** Whether [start, end) of the target lies in whole lines unchanged from the reference. */
  inLines(start: number, end: number): boolean;
};

/**
 * Recently built mappers. Locating many items of one file against the same two texts (an editor
 * buffer, an accept, a sync) then costs one line diff instead of one per item.
 */
const mapperCache: { ref: string; target: string; map: Mapper }[] = [];
const MAPPER_CACHE_SIZE = 4;

function makeMapper(ref: string, target: string): Mapper {
  const hit = mapperCache.find((c) => c.ref === ref && c.target === target);
  if (hit) return hit.map;
  const map = buildMapper(ref, target);
  mapperCache.unshift({ ref, target, map });
  mapperCache.length = Math.min(mapperCache.length, MAPPER_CACHE_SIZE);
  return map;
}

/** Unchanged stretches between two texts, in order; everything between them changed. */
type Stretch = { refStart: number; refEnd: number; tgtStart: number };

/** The stretch of `equal` holding `offset` (ends inclusive for range ends), mapped; null if none. */
function inStretches(equal: Stretch[], offset: number, isEnd: boolean): number | null {
  let lo = 0;
  let hi = equal.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = equal[mid]!;
    if (isEnd ? offset <= s.refStart : offset < s.refStart) hi = mid - 1;
    else if (isEnd ? offset > s.refEnd : offset >= s.refEnd) lo = mid + 1;
    else return s.tgtStart + (offset - s.refStart);
  }
  return null;
}

/** The unchanged stretches of a diff. */
function stretches(changes: { value: string; added?: boolean; removed?: boolean }[]): Stretch[] {
  const equal: Stretch[] = [];
  let r = 0;
  let t = 0;
  for (const ch of changes) {
    const len = ch.value.length;
    if (ch.added) t += len;
    else if (ch.removed) r += len;
    else {
      equal.push({ refStart: r, refEnd: r + len, tgtStart: t });
      r += len;
      t += len;
    }
  }
  return equal;
}

/**
 * Changed lines larger than this are not compared character by character: a section rewritten
 * as a whole has nothing of the change's to find, and a character diff of it is slow.
 */
const HUNK_CHARS = 20_000;
const HUNK_EDITS = 4_000;

/** The text two strings start and end with alike, as unchanged stretches. */
function edges(a: string, b: string): Stretch[] {
  let p = 0;
  while (p < a.length && p < b.length && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a.charCodeAt(a.length - 1 - q) === b.charCodeAt(b.length - 1 - q)) q++;
  const out: Stretch[] = [];
  if (p) out.push({ refStart: 0, refEnd: p, tgtStart: 0 });
  if (q) out.push({ refStart: a.length - q, refEnd: a.length, tgtStart: b.length - q });
  return out;
}

function buildMapper(ref: string, target: string): Mapper {
  const lines = diffLines(ref, target);
  const equal = stretches(lines);
  const lastEqual = !lines.length || (!lines.at(-1)!.added && !lines.at(-1)!.removed);
  // The changed lines between two unchanged stretches, compared character by character when an
  // offset falls in them (once each). A change in a line you edited elsewhere, a word deleted
  // before a sentence you reworded, kept its place only through its context, and with enough of
  // that rewritten it could not be located.
  const hunks = new Map<number, Stretch[]>();
  /** The changed lines after unchanged stretch `k` (-1: at the start), and their character diff. */
  const hunk = (k: number) => {
    const prev = equal[k];
    const next = equal[k + 1];
    const r0 = prev?.refEnd ?? 0;
    const t0 = prev ? prev.tgtStart + (prev.refEnd - prev.refStart) : 0;
    const r1 = next?.refStart ?? ref.length;
    const t1 = next?.tgtStart ?? target.length;
    if (!hunks.has(k)) {
      const a = ref.slice(r0, r1);
      const b = target.slice(t0, t1);
      const d = a.length > HUNK_CHARS || b.length > HUNK_CHARS ? undefined : diffChars(a, b, { maxEditLength: HUNK_EDITS });
      // Too large to compare (a long line): at least what it starts and ends with is unchanged. A
      // sentence of a 20,000-character line was taken for another one's like words (release
      // readiness follow-up, P1).
      hunks.set(k, d ? stretches(d) : edges(a, b));
    }
    return { r0, t0, r1, t1, inner: hunks.get(k)! };
  };
  /** The last unchanged stretch ending at or before `pos` (of the reference, or with `tgt` of the target); -1 if none. */
  const before = (pos: number, tgt: boolean) => {
    let k = -1;
    for (let lo = 0, hi = equal.length - 1; lo <= hi; ) {
      const mid = (lo + hi) >> 1;
      const s = equal[mid]!;
      if ((tgt ? s.tgtStart + (s.refEnd - s.refStart) : s.refEnd) <= pos) {
        k = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return k;
  };
  const inHunk = (offset: number, isEnd: boolean): number | null => {
    const h = hunk(before(offset, false));
    if (offset < h.r0 || offset > h.r1) return null;
    const at = inStretches(h.inner, offset - h.r0, isEnd);
    return at === null ? null : h.t0 + at;
  };
  const map = (offset: number, isEnd: boolean) => {
    const at = inStretches(equal, offset, isEnd);
    if (at !== null) return at;
    // Offset at the very end of the text.
    if (offset === ref.length && isEnd !== undefined && lastEqual) return target.length;
    return inHunk(offset, isEnd);
  };
  const inLines = (start: number, end: number) => equal.some((s) => s.tgtStart <= start && end <= s.tgtStart + (s.refEnd - s.refStart));
  // Unchanged lines, and unchanged characters of changed lines: two like sentences on one line,
  // one reworded, had the other's words taken for the change's own (release readiness v1, P1).
  const unchanged = (start: number, end: number) => {
    if (inLines(start, end)) return true;
    const h = hunk(before(start, true));
    if (start < h.t0 || end > h.t1) return false;
    return h.inner.some((s) => h.t0 + s.tgtStart <= start && end <= h.t0 + s.tgtStart + (s.refEnd - s.refStart));
  };
  return Object.assign(map, { unchanged, inLines });
}

/**
 * Find where `item` (defined against `ref`) now lives in `target`.
 * `ref` may be omitted when the base text is unavailable; steps 1–2 are then skipped.
 * Null if the old text isn't there, or only as part of the item's new text (the change is
 * already in `target`).
 */
export function anchor(item: Anchorable, target: string, ref?: string): Span | null {
  const span = findOldText(item, target, ref);
  if (!span || item.newText === undefined || !insideNewText(item.oldText, item.newText, target, span)) return span;
  // The change's own reference looked the same: its new text is the text next to it there too (a
  // sentence deleted and inserted again after a display turned into an align). Not made yet: taken
  // as made, it went stale, and accepting the deletion alone dropped the sentence (bug report
  // 2026-11-30).
  return ref !== undefined && ref.slice(item.range.start, item.range.end) === item.oldText && insideNewText(item.oldText, item.newText, ref, item.range)
    ? span
    : null;
}

/**
 * Whether `target` already has the change made at its place: the item's new text, with the text
 * around it as the change would leave it (`ref` with the change made). An agent whose workspace was
 * behind proposed again what the reviewer had accepted since (a proof, a clause), and syncing
 * inserted it a second time (bug report 2026-11-30). Also a passage of its own (`ADDED_CHARS` or
 * more) that `target` gained since `ref`, wherever it went, if it is the text of a change accepted
 * since (`accepted`): a proof the agent put in another place than the one accepted. Not for a
 * replacement whose old text is still at its place: the same sentence written elsewhere by the
 * reviewer left a proposal for this place (release readiness v1, P1). False for a deletion: its
 * result has no text of its own to find.
 */
export function alreadyMade(item: Anchorable & { newText: string }, target: string, ref: string, accepted: readonly string[] = []): boolean {
  const { start, end } = item.range;
  const added = item.newText.trim();
  if (!added || !target.includes(added) || ref.slice(start, end) !== item.oldText) return false;
  // A replacement whose old text is still at its place isn't made, whatever like text is elsewhere
  // (a word changed the same way in a like section; release readiness follow-up, P1).
  if (item.oldText && anchor(item, target, ref) !== null) return false;
  const made = ref.slice(0, start) + item.newText + ref.slice(end);
  const range = { start, end: start + item.newText.length };
  if (
    target.includes(item.newText) &&
    findOldText({ oldText: item.newText, range, context: captureContext(made, range.start, range.end) }, target, made) !== null
  )
    return true;
  return added.length >= ADDED_CHARS && !ref.includes(added) && accepted.some((t) => t.includes(added));
}

/**
 * Whether the old text found at `span` is part of the new text, i.e. the change has already been
 * made there. When the new text contains the old (pk → \pk, H → \Hash), the old text is still
 * found after the change; applying it again gave \\pk and \\Hashash.
 */
export function insideNewText(oldText: string, newText: string, target: string, span: Span): boolean {
  if (newText.length <= oldText.length) return false;
  for (let k = newText.indexOf(oldText); k >= 0; k = newText.indexOf(oldText, k + 1)) {
    const s = span.start - k;
    if (s >= 0 && target.startsWith(newText, s)) return true;
    if (k >= newText.length) break; // an empty old text matches at every offset
  }
  return false;
}

/** The one place where the old text appears with its whole context, or null. */
function exactWithContext({ oldText, context }: Anchorable, target: string): Span | null {
  const hits = allIndexesOf(target, context.before + oldText + context.after);
  if (hits.length !== 1) return null;
  const s = hits[0]! + context.before.length;
  return { start: s, end: s + oldText.length };
}

/** Characters right before and after a change that tell its place from one with other words around it. */
const NEXT_TO_CHARS = 12;
/** Old text shorter than this says little about where it belongs. */
const FEW_CHARS = 40;

/** Whether the text right before, and right after, the item is there too with the item at `at`. */
function nextTo({ oldText, context }: Anchorable, text: string, at: number): [boolean, boolean] {
  const before = context.before.slice(-NEXT_TO_CHARS);
  const after = context.after.slice(0, NEXT_TO_CHARS);
  return [!!before && text.startsWith(before, at - before.length), !!after && text.startsWith(after, at + oldText.length)];
}

function findOldText(item: Anchorable, target: string, ref?: string): Span | null {
  const { oldText, range, context } = item;
  const check = (s: number, e: number) => target.slice(s, e) === oldText;

  // 1. Fast path.
  if (ref !== undefined && ref === target) return check(range.start, range.end) ? { ...range } : null;

  const mapper = ref !== undefined ? makeMapper(ref, target) : null;
  /** How well the text around [s, e) matches the item's recorded context (0–1). */
  const contextScore = (s: number, e: number) =>
    (similarity(target.slice(Math.max(0, s - context.before.length), s), context.before) +
      similarity(target.slice(e, e + context.after.length), context.after)) /
    2;
  // Where the old text is in text unchanged from the reference but not at the item's place, it
  // is another occurrence (the mapped path would have found the item's own): never the item's.
  // An undo found another accepted change's words there and reverted that one.
  const elsewhere = (sp: Span) => !!oldText && !!mapper?.unchanged(sp.start, sp.end);

  // Both ends of the change's place are still there, with other text between: the reviewer
  // rewrote it there. Its old text found elsewhere is another occurrence (the same word in a like
  // section, written since), never the change's own (release readiness follow-up, P1).
  let rewritten = false;
  // 2. Mapped path.
  if (ref !== undefined) {
    const map = mapper!;
    if (oldText) {
      const s = map(range.start, false);
      const e = map(range.end, true);
      // The ends of the text before and after it: there even when the change's own first or last
      // characters were rewritten.
      const from = map(range.start, true);
      const to = map(range.end, false);
      if (from !== null && to !== null && from <= to && !target.slice(from, to).includes(oldText)) rewritten = true;
      if (s !== null && e !== null && e - s === oldText.length && check(s, e)) {
        // The line diff can pair the item's sentence with the same sentence elsewhere: sections
        // that share lines, swapped, have it map into the other section, whose own text surrounds
        // it there. Where the item's whole context is found once, somewhere else, and hardly at
        // the mapped place, that is the item's own (decisions review db49f7d, 1). Where the
        // mapped place still has most of its context (you edited near it), it stays.
        // The cheap score first: searching the whole file for the context, for each of 1,200
        // changes, was most of locating them.
        if (contextScore(s, e) < FUZZY_THRESHOLD) {
          const exact = exactWithContext(item, target);
          if (exact && exact.start !== s) return exact;
          // Nor exactly. A few words found inside changed lines, with other words on both sides,
          // are not the change's own: a word was changed in the paragraph that had moved before
          // it (fuzz seed 5100037), or in another sentence after its own was deleted. Its own
          // place is the one with the same words right around it, if any, and the reference has
          // no second one.
          if (oldText.length < FEW_CHARS && !map.inLines(s, e) && !nextTo(item, target, s).some(Boolean)) {
            const own = allIndexesOf(target, oldText).filter((k) => nextTo(item, target, k).every(Boolean));
            const unique = own.length === 1 && allIndexesOf(ref, oldText).filter((k) => nextTo(item, ref, k).every(Boolean)).length === 1;
            return unique ? { start: own[0]!, end: own[0]! + oldText.length } : null;
          }
        }
        return { start: s, end: e };
      }
    } else {
      // A pure insertion where the target has new text of its own lands before or after that
      // text. Prefer the side its context says (an insertion after another one at the same spot
      // carries that one's text in its context, see `chainInsertions`); else the side where the
      // following text still matches. At least one side of the context must still match.
      const sides = [map(range.start, true), map(range.start, false) ?? (range.start === ref.length ? target.length : null)];
      const at = [...new Set(sides.filter((s): s is number => s !== null))];
      const tail = context.before.slice(-20);
      const head = context.after.slice(0, 20);
      const s = at.find((s) => tail && target.slice(0, s).endsWith(tail));
      if (s !== undefined) return { start: s, end: s };
      // Only the following text matches here: the full context may still be found elsewhere.
      const exact = exactWithContext(item, target);
      if (exact) return exact;
      // The following text must be there: at the end of the file it is empty, and an insertion
      // whose preceding text is gone (the document rewritten) would otherwise land at the end.
      const t = head ? at.find((s) => target.slice(s).startsWith(head)) : undefined;
      if (t !== undefined) return { start: t, end: t };
      // An insertion into a file that was empty: at the end of what is there now.
      if (!ref && !tail && !head) return { start: target.length, end: target.length };
    }
  }

  if (rewritten) return null;
  // 3. Exact search with full context.
  const exact = exactWithContext(item, target);
  if (exact && !elsewhere(exact)) return exact;

  // 4. Fuzzy: candidate positions scored by context similarity.
  const candidates = new Set<number>();
  if (oldText) {
    for (const i of allIndexesOf(target, oldText)) if (!elsewhere({ start: i, end: i + oldText.length })) candidates.add(i);
  } else {
    const tail = context.before.slice(-20);
    const head = context.after.slice(0, 20);
    if (tail) for (const i of allIndexesOf(target, tail)) candidates.add(i + tail.length);
    if (head) for (const i of allIndexesOf(target, head)) candidates.add(i);
  }
  if (candidates.size > 5000) return null;
  const scored = [...candidates].map((s) => {
    const e = s + oldText.length;
    const before = target.slice(Math.max(0, s - context.before.length), s);
    const after = target.slice(e, e + context.after.length);
    const score = (similarity(before, context.before) + similarity(after, context.after)) / 2;
    return { s, e, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < FUZZY_THRESHOLD) return null;
  const second = scored[1];
  if (second && second.score > best.score - FUZZY_MARGIN) return null;
  return { start: best.s, end: best.e };
}
