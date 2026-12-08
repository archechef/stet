/** PDF previews (§14): whether they can be built here, the container image, and the preview of a change. */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type StetConfig, validateConfig } from "../config.js";
import { notFound, StetError } from "../errors.js";
import { documentProfile, hasPdfPreview, type LanguageProfile } from "../lang/index.js";
import type { SetupAction } from "../lang/profile.js";
import { compareItemIds, type Item, isLive, linkedRest } from "../model.js";
import { imbalance, type ProfileOf } from "../parts.js";
import {
  type DocumentPreviewResult,
  PreviewBuilder,
  type PreviewChange,
  type PreviewFile,
  type PreviewRequest,
  type PreviewResult,
} from "../preview/builder.js";
import { detectPreviewEnv, type PreviewEnv, setupPreviewImage } from "../preview/env.js";
import type { Stet } from "../service.js";
import { sha256 } from "../text.js";

/**
 * The fewest changes of `pool` (same file, nearest first) that close what `item` opens, or open
 * what it closes (braces, environments, math). Empty if it is balanced or none complete it.
 */
export function completing(item: Item, pool: Item[], profileOf: ProfileOf): Item[] {
  const parity = profileOf(item.file).parts?.parity ?? [];
  let acc = imbalance(item, profileOf);
  const norm = (v: number[]) => v.reduce((n, x, k) => n + (parity.includes(k) ? x % 2 : Math.abs(x)), 0);
  if (!norm(acc)) return [];
  const out: Item[] = [];
  const near = pool.filter((p) => p.file === item.file).sort((a, b) => Math.abs(a.range.start - item.range.start) - Math.abs(b.range.start - item.range.start));
  for (const p of near) {
    const next = acc.map((x, k) => x + imbalance(p, profileOf)[k]!);
    if (norm(next) >= norm(acc)) continue;
    out.push(p);
    acc = next;
    if (!norm(acc)) return out;
  }

  return [];
}

/** Why a project in this language has no PDF previews. */
export function noPreviews(doc: LanguageProfile): string {
  if (doc.renderer)
    return `${doc.name} projects have no PDF previews; VS Code shows changes to ${doc.name} files rendered instead. Everything else works as usual.`;
  return `Stet has no PDF previews for ${doc.name} projects yet. Everything else works as usual.`;
}

export class Previews {
  constructor(private readonly stet: Stet) {}

  /** No builder for a language without previews. `identity`: what they were made for (see `current`). */
  private previews: { identity: string; env: PreviewEnv; builder: PreviewBuilder | null } | null = null;

  /** What PDF previews can use here, and what is missing. Never installs or downloads anything. */
  async previewStatus(recheck = false): Promise<PreviewEnv> {
    return (await this.current(recheck)).env;
  }

  /**
   * The project's configuration now, with the environment and builder for its language and preview
   * settings: made again when the language, an imported profile or a preview setting changed since
   * (core profile review db49f7d, 1). Its identity also names its builds in the cache (2).
   */
  private async current(recheck = false): Promise<{ cfg: StetConfig; env: PreviewEnv; builder: PreviewBuilder | null }> {
    const cfg = await this.stet.config();
    const doc = documentProfile(cfg);
    const identity = sha256(JSON.stringify([doc.id, doc.typesetter?.name ?? null, cfg.profileModules ?? [], cfg.preview])).slice(0, 16);
    if (!this.previews || recheck || this.previews.identity !== identity) {
      const pv = cfg.preview;
      const env = doc.typesetter ? await detectPreviewEnv(pv, doc.typesetter) : { status: "unavailable" as const, isolation: null, message: noPreviews(doc) };
      const builder = doc.typesetter ? new PreviewBuilder(this.stet.repo, join(this.stet.store.root, "previews"), pv, env, doc, identity) : null;
      this.previews = { identity, env, builder };
    }
    return { cfg, env: this.previews.env, builder: this.previews.builder };
  }

  /** What a front end may offer to set up besides the image, with its texts (LaTeX: TeX's extra fonts). */
  async previewSetupActions(): Promise<readonly SetupAction[]> {
    return documentProfile(await this.stet.config()).typesetter?.setupActions ?? [];
  }

  /**
   * Build the container image previews run in, or do one of `previewSetupActions` (`action`;
   * `extras`: the action "extras"). It downloads packages: call it only on the user's request.
   */
  async setupPreview(opts: { action?: string; extras?: boolean } = {}): Promise<{ ok: boolean; log: string; status: PreviewEnv }> {
    const cfg0 = await this.stet.config();
    const doc = documentProfile(cfg0);
    const action = opts.action ?? (opts.extras ? "extras" : undefined);
    const known = !action || !!doc.typesetter?.setupActions?.some((a) => a.id === action);
    const r = !doc.typesetter
      ? { ok: false, log: noPreviews(doc) }
      : !known
        ? { ok: false, log: `${doc.typesetter.name} previews have nothing to set up as '${action}'.` }
        : await setupPreviewImage(cfg0.preview, doc.typesetter, action ? { action } : {});
    // Settings the typesetter changed with the image (LaTeX: the one with the extra fonts from now on).
    const settings = "settings" in r ? r.settings : undefined;
    if (r.ok && settings) {
      await this.stet.store.withLock(async () => {
        const cfg = await this.stet.config();
        await this.stet.store.saveConfig(validateConfig({ ...cfg, preview: { ...cfg.preview, ...settings } }));
      });
    }
    // Previews built before (failed ones included) were made with the old image.
    if (r.ok) await rm(join(this.stet.store.root, "previews"), { recursive: true, force: true });
    return { ...r, status: await this.previewStatus(true) };
  }

  /**
   * The region of the compiled paper where a change lands, before and after (as images in the
   * preview cache). Text changes in .tex files only; slow (it compiles), so callers show the
   * change first and the preview once it is ready. `pages`: with the page view (whole pages, the
   * changed words marked), which a hover doesn't need; rendered from the same build when asked for.
   * `retry`: build again what failed or reported errors (after installing a missing package).
   */
  async preview(id: string, opts: { pages?: boolean; retry?: boolean } = {}): Promise<PreviewResult> {
    // A second early: file times lag the clock a little, and a build made now must count as new.
    const retry = opts.retry ? { retry: Date.now() - 1000 } : {};
    const item = await this.stet.store.getItem(id.toUpperCase());
    if (!item) throw notFound(`Unknown item '${id}'.`);
    const { cfg, builder } = await this.current();
    // Changes to the text of the document's own source files (the typesetter's: .tex files).
    const doc = documentProfile(cfg);
    if (!doc.typesetter || !builder) return { status: "no-spot", message: noPreviews(doc) };
    const isTex = (i: Item) => i.kind === "modify" && hasPdfPreview(cfg, this.stet.profile(cfg, i.file), i.file);
    if (!isTex(item))
      return { status: "no-spot", message: `Only changes to the text of ${doc.typesetter?.sourceName ?? "the document's source files"} have a PDF preview.` };
    const change = async (i: Item): Promise<PreviewChange | null> => {
      const t = await this.stet.textAt(i.baseCommit, i.file);
      // The wording accepting would write: the reviewer's own where they saved one, for linked
      // companions too. The preview showed the agent's wording, under the same cache key, after a
      // draft was saved (release readiness 0d3e305).
      const wording = isLive(i.status) ? (i.draft ?? i.newText) : (i.resolution?.appliedText ?? i.newText);
      return t && { file: i.file, baseText: t.text, eol: t.eol, range: i.range, newText: wording };
    };
    // Apply what accepting it would apply: one end of a move or of a linked part alone can leave
    // the document broken (\begin{proof} without its \end). Whatever file they are in: the
    // bibliography entry a citation needs, the chapter its \include adds (core profile review db49f7d, 6).
    const together = (list: Item[]) => list.filter((i) => i.id !== item.id && i.baseCommit === item.baseCommit);
    const unit = isLive(item.status) ? together(linkedRest([item.id], await this.stet.lookupAround([item]))) : [];
    // The reviewer's text of the file now: a line naming its document (% !TEX root) counts before it is committed.
    const now = await this.stet
      .workingView()
      .read(item.file)
      .catch(() => null);
    const atBase = await this.stet.textAt(item.baseCommit, item.file);
    const current = now && "text" in now && atBase && now.text !== atBase.text ? { current: now.text } : {};
    const request = async (all: Item[], tag: string): Promise<PreviewRequest | null> => {
      const others = all.filter((i) => i.kind !== "binary");
      const texts = others.filter((i) => i.kind === "modify");
      const changes = [await change(item), ...(await Promise.all(texts.map(change)))];
      if (changes.some((c) => !c)) return null;
      const files = await this.wholeFiles(all);
      const sig = [
        ...changes.map((c) => `${c!.file}:${c!.range.start}:${c!.range.end}:${c!.newText}`),
        ...files.map((f) => `${f.file}=${f.blob ? `blob:${f.blob}` : f.text === null ? "-" : sha256(f.text)}`),
      ].join("\u0000");
      return {
        base: item.baseCommit,
        key: `${item.id}${tag}-${sha256(sig).slice(0, 12)}`,
        changes: changes as PreviewChange[],
        target: 0,
        ...(files.length ? { files } : {}),
        ...current,
      };
    };
    const first = await request(unit, "");
    if (!first) return { status: "no-spot", message: `${item.file} isn't in the text this change was proposed against.` };
    const list = (xs: Item[]) => xs.map((i) => i.id).join(", ");
    // Tried in turn, until one compiles without new errors: the change with what is accepted with
    // it; plus the changes of its round that complete it (an environment opened in one change and
    // closed in another); its whole round. Else the best of them.
    const round = together((await this.stet.store.items()).filter((i) => i.changeset === item.changeset && isLive(i.status)));
    const pair = completing(
      item,
      round.filter((i) => !unit.includes(i)),
      (f) => this.stet.profile(cfg, f),
    );
    const tries: { others: Item[]; tag: string; note: (x: Item[]) => string }[] = [
      { others: unit, tag: "", note: (x) => `Shown together with ${list(x)}, which ${x.length === 1 ? "is" : "are"} accepted with it.` },
      ...(pair.length
        ? [
            {
              others: [...unit, ...pair],
              tag: "-pair",
              note: (x: Item[]) =>
                `On its own this change breaks the document, so it is shown with ${list(x)}, which complete${x.length === 1 ? "s" : ""} it. Accept them together.`,
            },
          ]
        : []),
      ...(round.length > unit.length + pair.length
        ? [
            {
              others: round,
              tag: "-round",
              note: (x: Item[]) => `On its own this change breaks the document, so it is shown with the rest of its round (${list(x)}).`,
            },
          ]
        : []),
    ];
    let best: { r: PreviewResult; note: string; req: PreviewRequest } | null = null;
    const errors = (x: PreviewResult) => (x.status === "ready" ? (x.warning?.count ?? 0) : Infinity);
    for (const t of tries) {
      const req = t === tries[0] ? first : await request(t.others, t.tag);
      if (!req) continue;
      const r = await builder.preview(req, retry);
      if (r.status !== "ready" && (r.status !== "failed" || r.cause !== "change")) return r; // the base itself, or no spot
      const note = t.others.length ? t.note(t.others) : "";
      if (!best || errors(r) < errors(best.r)) best = { r, note, req };
      if (r.status === "ready" && !r.warning) break;
    }
    // The page view of the one shown only: the builds tried before it need none.
    const r = opts.pages && best!.r.status === "ready" && !best!.r.pages ? await builder.preview(best!.req, { pages: true, ...retry }) : best!.r;
    if (r.status !== "ready") return tries.length > 1 ? { ...r, message: `${r.message} Not together with the other changes of its round either.` } : r;
    const note = best!.note;
    return note ? { ...r, note } : r;
  }

  /**
   * Whole files a set of changes adds, deletes, renames or replaces (`PreviewRequest.files`): the
   * changes that aren't edits of a text.
   */
  private async wholeFiles(all: Item[]): Promise<PreviewFile[]> {
    const files: PreviewFile[] = [];
    for (const i of all.filter((x) => x.kind !== "modify" && x.kind !== "binary")) {
      if (i.kind === "rename-file" && i.oldFile) files.push({ file: i.oldFile, text: null, eol: "lf" });
      const eol = i.kind === "rename-file" ? ((await this.stet.textAt(i.baseCommit, i.oldFile!))?.eol ?? "lf") : "lf";
      files.push({ file: i.file, text: i.kind === "delete-file" ? null : i.newText, eol });
    }
    // Binary files (an image the document shows): written byte for byte from git. They were
    // left out, and a document showing an image the change adds didn't compile (feedback 2026-12-07).
    for (const i of all.filter((x) => x.kind === "binary")) {
      if (i.oldFile) files.push({ file: i.oldFile, text: null, eol: "lf" });
      files.push(i.newBlob ? { file: i.file, text: null, eol: "lf", blob: i.newBlob } : { file: i.file, text: null, eol: "lf" });
    }
    return files;
  }

  /**
   * The whole document with every change still to be decided, as accepting them all would make it
   * (the reviewer's saved wording where there is one): its pages, and where each change is on them.
   * Changes are applied against one base commit: `around`'s, else the one most of them have. Those
   * proposed against another, or overlapping one taken already, are listed in `left`. `around`
   * also says which document it is, when the project has several. `retry`: as for `preview`.
   */
  async previewDocument(opts: { around?: string; retry?: boolean } = {}): Promise<DocumentPreviewResult> {
    const { cfg, builder } = await this.current();
    const doc = documentProfile(cfg);
    if (!doc.typesetter || !builder) return { status: "no-spot", message: noPreviews(doc) };
    const live = (await this.stet.store.items()).filter((i) => isLive(i.status)).sort((a, b) => compareItemIds(a.id, b.id));
    const isTex = (i: Item) => i.kind === "modify" && hasPdfPreview(cfg, this.stet.profile(cfg, i.file), i.file);
    const anchor = opts.around ? live.find((i) => i.id === opts.around!.toUpperCase()) : undefined;
    if (opts.around && !anchor) throw notFound(`No change ${opts.around.toUpperCase()} to be decided.`);
    // The base: the given change's, else the one most text changes were proposed against.
    const counts = new Map<string, number>();
    for (const i of live.filter(isTex)) counts.set(i.baseCommit, (counts.get(i.baseCommit) ?? 0) + 1);
    const base = anchor?.baseCommit ?? [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!base) return { status: "no-spot", message: `No changes to ${doc.typesetter.sourceName} to preview: none is waiting for a decision.` };
    const left: { id: string; reason: string }[] = [];
    for (const i of live.filter((x) => x.baseCommit !== base))
      left.push({ id: i.id, reason: "proposed against another version of the project (its agent's next sync brings it to this one)" });
    // Changes of a text that overlap one taken already: left out (the earlier taken first).
    const texts: Item[] = [];
    for (const i of live.filter((x) => x.baseCommit === base && x.kind === "modify")) {
      const hit = texts.find((t) => t.file === i.file && t.range.start < i.range.end && i.range.start < t.range.end);
      if (hit) left.push({ id: i.id, reason: `overlaps ${hit.id}, which is in the preview` });
      else texts.push(i);
    }
    const shown = texts.filter(isTex);
    if (!shown.length) return { status: "no-spot", message: `No changes to ${doc.typesetter.sourceName} to preview with this base.` };
    const changes: PreviewChange[] = [];
    const ids: string[] = [];
    for (const i of texts) {
      const t = await this.stet.textAt(i.baseCommit, i.file);
      if (!t) {
        left.push({ id: i.id, reason: `${i.file} isn't in the version it was proposed against` });
        continue;
      }
      changes.push({ file: i.file, baseText: t.text, eol: t.eol, range: i.range, newText: i.draft ?? i.newText });
      ids.push(i.id);
    }
    if (!ids.length) return { status: "no-spot", message: "None of the changes is in the version it was proposed against." };
    const files = await this.wholeFiles(live.filter((x) => x.baseCommit === base && x.kind !== "modify"));
    const target = Math.max(0, anchor ? ids.indexOf(anchor.id) : ids.findIndex((id) => shown.some((i) => i.id === id)));
    const now = await this.stet
      .workingView()
      .read(changes[target]!.file)
      .catch(() => null);
    const atBase = changes[target]!.baseText;
    const sig = [
      ...changes.map((c) => `${c.file}:${c.range.start}:${c.range.end}:${c.newText}`),
      ...files.map((f) => `${f.file}=${f.blob ? `blob:${f.blob}` : f.text === null ? "-" : sha256(f.text)}`),
    ].join("\u0000");
    const req = {
      base,
      key: `all-${sha256(sig).slice(0, 16)}`,
      changes,
      ids,
      target,
      ...(files.length ? { files } : {}),
      ...(now && "text" in now && now.text !== atBase ? { current: now.text } : {}),
    };
    // A second early: file times lag the clock a little, and a build made now must count as new.
    const r = await builder.documentPreview(req, opts.retry ? { retry: Date.now() - 1000 } : {});
    // Only the changes of the document's own sources are shown; the others are in the build.
    if (r.status !== "ready") return r;
    const ofDoc = new Set(shown.map((i) => i.id));
    return { ...r, changes: r.changes.filter((c) => ofDoc.has(c.id)), ...(left.length ? { left: left.sort((a, b) => compareItemIds(a.id, b.id)) } : {}) };
  }

  /**
   * The document previews compile when a change's own file doesn't say (`preview.rootFile`), or
   * null to leave it to Stet. Previews built for another document are kept for it.
   */
  async setPreviewRoot(file: string | null): Promise<void> {
    await this.stet.store.withLock(async () => {
      const cfg = await this.stet.config();
      const ts = documentProfile(cfg).typesetter;
      if (file !== null) {
        if (!ts?.source.test(file)) throw new StetError(`${file} isn't one of the document's ${ts?.sourceName ?? "source files"}.`);
        if (!(await this.stet.workingView().read(file))) throw new StetError(`${file} isn't in the project.`);
      }
      await this.stet.store.saveConfig(validateConfig({ ...cfg, preview: { ...cfg.preview, rootFile: file } }));
    });
  }

  /** Another page of a built preview (the page viewer scrolled on), or null. */
  async previewPage(base: string, key: string, version: "after" | "before", n: number): Promise<{ file: string; width: number; height: number } | null> {
    return (await this.current()).builder?.page(base, key, version, n) ?? null;
  }
}
