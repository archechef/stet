/** Review documents of a file, and your wording of a change (drafts) saved from them. */
import { captureContext } from "../anchor.js";
import { notFound, StetError } from "../errors.js";
import { type Item, isLive } from "../model.js";
import { mapReviewEdits, type ReviewChange, type ReviewDocument, reviewDocument } from "../review.js";
import type { Stet } from "../service.js";
import { toLf } from "../text.js";

export class Drafts {
  constructor(private readonly stet: Stet) {}

  /**
   * `text` (the reviewer's current text of `file`, LF) with every pending change to it applied, in
   * the reviewer's wording where they have one, and where each change is in the result. `only`:
   * just these changes (the review of one change, with what accepting it takes along).
   * `skipped`: those not in it, as they overlap another, or (`unplaced`) aren't found in `text`.
   */
  async reviewOf(file: string, text: string, only?: string[]): Promise<ReviewDocument & { items: Item[]; unplaced: string[] }> {
    const items = (await this.stet.store.items()).filter((i) => i.file === file && i.kind === "modify" && isLive(i.status) && (!only || only.includes(i.id)));
    const changes: ReviewChange[] = [];
    const unplaced: string[] = [];
    for (const it of items) {
      const span = await this.stet.anchorItem(it, text);
      if (span) changes.push({ id: it.id, start: span.start, end: span.end, text: it.draft ?? it.newText });
      else unplaced.push(it.id);
    }
    const doc = reviewDocument(text, changes);
    return { ...doc, skipped: [...doc.skipped, ...unplaced], items, unplaced };
  }

  /**
   * The reviewer saved the review document `doc` as `edited`: their edits become their wording for
   * those changes, which stay pending. Returns the changes whose wording changed, or an error.
   */
  async saveReview(doc: ReviewDocument, edited: string): Promise<{ changed: string[] } | { error: string }> {
    const mapped = mapReviewEdits(doc, toLf(edited));
    if ("error" in mapped) return mapped;
    return this.stet.store.withLock(async () => {
      // Changes that grew over words reworded next to them: the same change, written wider
      // (old and new text both take in those words), if the words are as the change's base has them.
      const wider = new Map<string, Item>();
      // Edited, but decided (or gone) since this document was opened: refused with the rest, as
      // saving the others alone dropped these edits without a word (release readiness follow-up).
      const decided: string[] = [];
      for (const [id, g] of mapped.grown) {
        const it = await this.stet.store.getItem(id);
        if (!it || !isLive(it.status)) {
          decided.push(id);
          continue;
        }
        const r = doc.regions.find((x) => x.id === id)!;
        const before = doc.content.slice(r.start - g.before, r.start);
        const after = doc.content.slice(r.end, r.end + g.after);
        const ref = await this.stet.refText(it);
        const { start, end } = it.range;
        if (
          it.kind !== "modify" ||
          it.move ||
          ref === undefined ||
          ref.slice(start - before.length, start) !== before ||
          ref.slice(end, end + after.length) !== after
        ) {
          return { error: `You reworded text next to ${id} that you changed yourself since: edit that in your file itself, or only ${id}'s own words here.` };
        }
        const range = { start: start - before.length, end: end + after.length };
        wider.set(id, {
          ...it,
          range,
          oldText: before + it.oldText + after,
          newText: before + it.newText + after,
          context: captureContext(ref, range.start, range.end),
        });
      }
      // Only what this save edited: the regions whose text differs from what the document showed.
      // Each of those must still show the wording stored now: saved from another view (a change's
      // Diff) since this document was opened, it was overwritten by the older text here (release
      // readiness v1, P1). Checked for all before writing any.
      const writes: Item[] = [];
      const conflicts: string[] = [];
      for (const [id, text] of mapped.texts) {
        const r = doc.regions.find((x) => x.id === id);
        const displayed = r ? doc.content.slice(r.start, r.end) : undefined;
        if (text === displayed && !wider.has(id)) continue;
        const it = wider.get(id) ?? (await this.stet.store.getItem(id));
        if (!it || !isLive(it.status)) {
          if (!decided.includes(id)) decided.push(id);
          continue;
        }
        const stored = (await this.stet.store.getItem(id))!;
        if (displayed !== undefined && (stored.draft ?? stored.newText) !== displayed) {
          conflicts.push(id);
          continue;
        }
        if (text === it.newText) delete it.draft;
        else it.draft = text;
        writes.push(it);
      }
      if (decided.length)
        return {
          error:
            `${decided.join(", ")} ${decided.length > 1 ? "were" : "was"} decided since this review was opened, and you edited ${decided.length > 1 ? "them" : "it"} here; nothing was saved. ` +
            "Copy your edits, close this review and open it again.",
        };
      if (conflicts.length)
        return {
          error:
            `Your wording for ${conflicts.join(", ")} changed in another view since this review was opened; nothing was saved. ` +
            "Copy your edits, close this review and open it again.",
        };
      for (const it of writes) await this.stet.store.putItem(it);
      return { changed: writes.map((i) => i.id) };
    });
  }

  /**
   * The reviewer's wording for a pending change, without accepting it (accepting later uses it).
   * The agent's own text drops the wording. Returns whether anything changed.
   *
   * `expected`: the wording the editor started from. When it changed since (saved in another
   * view), nothing is saved: an older editor's save replaced the newer wording (bug hunt v0.22.1).
   */
  async setDraft(id: string, text: string, expected?: string): Promise<boolean> {
    return this.stet.store.withLock(async () => {
      const it = await this.stet.store.getItem(id.toUpperCase());
      if (!it) throw notFound(`Unknown change '${id}'.`);
      if (it.kind !== "modify") throw new StetError(`${it.id} changes a whole file; it can only be accepted or rejected.`);
      if (!isLive(it.status)) throw new StetError(`${it.id} is ${it.status} already; there is no wording to change.`);
      const lf = toLf(text);
      if (lf === (it.draft ?? it.newText)) return false;
      if (expected !== undefined && toLf(expected) !== (it.draft ?? it.newText))
        throw new StetError(
          `Your wording for ${it.id} changed in another view since this editor opened it; nothing was saved. ` +
            "Copy your text, close this editor and open the change again.",
          { code: "scope_changed" },
        );
      if (lf === it.newText) delete it.draft;
      else it.draft = lf;
      await this.stet.store.putItem(it);
      return true;
    });
  }

  /** Drop the reviewer's wording for a change: the agent's text again. */
  async clearDraft(id: string): Promise<void> {
    await this.stet.store.withLock(async () => {
      const it = await this.stet.store.getItem(id.toUpperCase());
      if (!it || it.draft === undefined) return;
      delete it.draft;
      await this.stet.store.putItem(it);
    });
  }
}
