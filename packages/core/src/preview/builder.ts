/**
 * Building PDF previews: the build cache per version of the project, compiling a change before
 * and after, rendering the region where it lands, and whole pages for the page view. Isolation
 * and settings are in `env.ts`.
 */
import { randomBytes } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { filterOverrides, type Repo } from "../git.js";
import { inlineDiff } from "../inline.js";
import type { LanguageProfile, SetupAction, Typesetter } from "../lang/profile.js";
import { replaceFile, writeInside } from "../safefs.js";
import { type Eol, fromLf, isSafeRepoPath, lineOf, sha256 } from "../text.js";
import type { Token } from "../tokenizer.js";
import { type IsolatedSession, openIsolated, type PreviewConfig, type PreviewEnv, runIsolated } from "./env.js";
import {
  type ChangeSpan,
  type Located,
  locateChanges,
  type PageMarks,
  type PdfWord,
  pageMarks,
  parseWords,
  type SyncBox,
  type SyncPoint,
  syncPoints,
  wordDiff,
} from "./words.js";

/**
 * A cache record, or null when it is missing or can't be read: a record cut short (a crash while
 * it was written) is rebuilt, where it made every later preview of the change fail (release
 * readiness 0d3e305). Records are written whole (`replaceFile`).
 */
export async function readJson<T = any>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * The region to show: the full page width (so lines read as on paper) and the lines of the
 * change with some context above and below, on the page of its first box.
 */
export function cropRegion(
  boxes: SyncBox[],
  page: { width: number; height: number },
  context = 36,
  minHeight = 110,
): { page: number; x: number; y: number; w: number; h: number } | null {
  if (!boxes.length) return null;
  const p = boxes[0]!.page;
  const on = boxes.filter((b) => b.page === p);
  let top = Math.min(...on.map((b) => b.v - Math.max(b.H, 8))) - context;
  let bottom = Math.max(...on.map((b) => b.v + 3)) + context;
  if (bottom - top < minHeight) {
    const grow = (minHeight - (bottom - top)) / 2;
    top -= grow;
    bottom += grow;
  }
  // At a page edge, shift the region inwards instead of cutting it.
  if (top < 0) [top, bottom] = [0, bottom - top];
  if (bottom > page.height) [top, bottom] = [Math.max(0, top - (bottom - page.height)), page.height];
  return { page: p, x: 0, y: top, w: page.width, h: Math.max(1, bottom - top) };
}

export interface PreviewImage {
  /** Absolute path of a PNG. */
  file: string;
  page: number;
}

export type PreviewResult =
  | {
      status: "ready";
      before: PreviewImage | null;
      after: PreviewImage;
      /** Which other changes the preview includes, and why. */
      note?: string;
      /** The typesetter, for messages ("LaTeX log"). */
      typesetter?: string;
      /** The typesetter reported errors with the change that the document didn't have without it; the PDF came out anyway. */
      warning?: { message: string; log: string; count: number; missing?: Missing };
      /** How its marks were worked out (`MARKS_VERSION`): a preview cached with older marks is built again. */
      marksVersion?: number;
      /** Whole pages with the changed words marked, for a page viewer; other pages via `PreviewBuilder.page`. */
      pages?: PageView;
    }
  /** The change has no place on the page (preamble, macros, bibliography data, a file not in the document). */
  | { status: "no-spot"; message: string }
  /** No PDF: with the change (`change`), or already without it (`base`). */
  | { status: "failed"; message: string; log: string; cause?: "base" | "change"; missing?: Missing; typesetter?: string }
  /**
   * No preview: previews aren't set up, or (with `documents`) Stet can't tell which document the
   * change's `file` belongs to; `documents`: those to choose from (`preview.rootFile`).
   */
  | { status: "unavailable"; message: string; fix?: string; file?: string; documents?: string[] };

/**
 * Files the build couldn't find (LaTeX: `dsfont.sty`), and whether installing the preview image's extra fonts
 * may bring them (only for the small image with its own TeX).
 */
export interface Missing {
  files: string[];
  extras: boolean;
  /** The setup action that may bring them (`extras` is true then): its texts, for the offer. */
  action?: SetupAction;
}

/**
 * One version's page with the change: its image, size (points), the document's page count, and the
 * marked words (`marks`); where a change marks no word, the spot (`gaps`); where the page has
 * neither, the lines the change's source is on (`approx`), which the page view says is approximate.
 */
export interface PageSide extends PageMarks {
  page: number;
  count: number;
  width: number;
  height: number;
  file: string;
}

/** The pages of a preview: where the build is (to render other pages), and the change's page in each version. */
export interface PageView {
  base: string;
  key: string;
  after: PageSide;
  before: PageSide | null;
}

/** Where one change is on a page of one version of the whole document, with its marks. */
export interface ChangeSpot extends PageMarks {
  page: number;
}

/** A change in the whole document's preview: where it is before and after (null: not found on the pages). */
export interface DocumentChange {
  id: string;
  file: string;
  after: ChangeSpot | null;
  before: ChangeSpot | null;
  /** Not in this document: the one its file belongs to. */
  document?: string;
}

/**
 * The whole document with every change applied (`PreviewBuilder.documentPreview`): where each
 * change is in either version, and the pages' count. Pages come from `page(base, key, …)`.
 */
export type DocumentPreviewResult =
  | {
      status: "ready";
      base: string;
      key: string;
      /** The document compiled (its main file). */
      root: string;
      typesetter: string;
      pages: { after: number; before: number };
      /** In the order given: each change of the preview. */
      changes: DocumentChange[];
      /** The same places in both versions, to go from one to the other at the same spot (`syncPoints`). */
      sync: SyncPoint[];
      /** Changes not in the preview, and why (another base, overlapping one that is). Set by the service. */
      left?: { id: string; reason: string }[];
      warning?: { message: string; log: string; count: number; missing?: Missing };
      marksVersion?: number;
    }
  | Exclude<PreviewResult, { status: "ready" }>;

/** One change applied for a preview: a file's text at the base (LF), its line endings, and the edit. */
export interface PreviewChange {
  file: string;
  baseText: string;
  eol: Eol;
  range: { start: number; end: number };
  newText: string;
}

/**
 * A whole file as a change leaves it: added or renamed to (`text`), deleted (null), or a binary
 * file's bytes (`blob`, its git blob id: an image the change adds or replaces).
 */
export interface PreviewFile {
  file: string;
  text: string | null;
  eol: Eol;
  blob?: string;
}

export interface PreviewRequest {
  /** The commit the changes were proposed against. */
  base: string;
  /** Key of this preview in the cache (item id + a hash of everything applied). */
  key: string;
  /**
   * What is applied: the change shown (`target`) and those it can only be accepted with (the rest
   * of its move or linked part), or a whole round when the change doesn't compile alone.
   */
  changes: PreviewChange[];
  target: number;
  /** Files the changes shown with it add, delete or rename (an added chapter its \include needs). */
  files?: PreviewFile[];
  /**
   * The reviewer's text of the shown change's file now, when it differs from the base: a line
   * naming its document (LaTeX's `% !TEX root`) counts before it is committed.
   */
  current?: string;
}

const NO_SPOT: PreviewResult = {
  status: "no-spot",
  message: "This change has no place of its own on the page (for example the preamble, a macro or bibliography data).",
};

/**
 * The version of how a preview's page marks are worked out. A preview cached with an older one is
 * built again (its document is reused): 2 finds changes next to maths and says where none could be
 * marked (feedback 2026-12-07); before, an unmarked page stayed in the cache.
 */
export const MARKS_VERSION = 2;

const RESOLUTION = 200; // dpi of the rendered region: sharp enough to zoom in

const PAGE_RESOLUTION = 170; // dpi of whole pages in the page viewer

/** Builds kept: one per base commit and document (a project may have several documents). */
const KEEP_BASES = 4;

/** Source files read per base commit, kept in memory to choose each change's document. */
const KEEP_SOURCES = 3;

/** Compiled documents kept per base: the next change of the same linked part or round reuses one. */
const KEEP_DOCS = 3;

/** Builds previews for one project, with a cache under `root` (`<store>/previews`). */
export class PreviewBuilder {
  private readonly building = new Map<string, Promise<unknown>>();
  /** The source files of recent base commits, with their text (`sourcesAt`). */
  private readonly sources = new Map<string, Promise<Map<string, string>>>();
  /** Compiled documents a preview is reading now: never pruned under it. */
  private readonly inUse = new Set<string>();
  private readonly ts: Typesetter;
  private readonly tokenize: ((text: string) => Token[]) | undefined;

  /**
   * `profile`: the document's language, which has the typesetter. `identity`: what else makes a
   * build (the profile's version, the preview settings), a hash: builds are cached per base commit
   * and identity, so a build made with another profile, root or engine is never taken for this
   * one's (core profile review db49f7d, 2).
   */
  constructor(
    private readonly repo: Repo,
    private readonly root: string,
    private readonly cfg: PreviewConfig,
    private readonly env: PreviewEnv,
    profile: LanguageProfile,
    private readonly identity = "",
  ) {
    if (identity && !/^[0-9a-f]{1,64}$/.test(identity)) throw new Error("A preview build's identity is a hash.");
    if (!profile.typesetter) throw new Error(`${profile.name} has no PDF previews.`);
    this.ts = profile.typesetter;
    this.tokenize = profile.syntax?.tokenize;
  }

  /** Run one program of a build, isolated. */
  private run = (work: string, cmd: string[]) => runIsolated(this.env, this.cfg, this.ts, work, cmd);

  /**
   * The preview of a change: the region where it lands, after and before. With `pages`, also the
   * page view (whole pages with the changed words marked): a hover needs only the region, so the
   * pages are rendered when a page viewer asks, from the same build (performance review 27bf2c8, 5).
   */
  async preview(req: PreviewRequest, opts: { pages?: boolean; trace?: PreviewTrace; retry?: number } = {}): Promise<PreviewResult> {
    if (this.env.status !== "ready") return { status: "unavailable", message: this.env.message, ...(this.env.fix ? { fix: this.env.fix } : {}) };
    // Both name folders: a commit hash and an item id with a hash, nothing else.
    if (!/^[0-9a-f]{40,64}$/.test(req.base) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(req.key)) {
      return { status: "unavailable", message: "This change's record looks damaged; no preview." };
    }
    // The document this change is in: the build, its pages and the preview are that document's.
    const target = req.changes[req.target]!;
    const files = await this.sourcesAt(req.base);
    const seen = req.current !== undefined && files.has(target.file) ? new Map(files).set(target.file, req.current) : files;
    const root = this.ts.detectRoot(seen, this.cfg, target.file);
    if (!root) return this.noDocument(target.file, seen);
    const doc = docKey(root);
    const baseDir = this.baseDir(req.base);
    const itemDir = join(baseDir, "items", `${req.key}-${doc}`);
    const cached = await this.cachedResult(itemDir);
    // Tried again (`retry`: when): a result that failed or warned is built again, with the builds it
    // came from that failed or reported errors before then. A package installed since stayed
    // "not found" until the cache was cleared by hand (interop review v0.24.0).
    const redo = opts.retry !== undefined && !!cached && (cached.status !== "ready" || !!cached.warning);
    const r =
      (redo ? null : cached) ??
      (await this.once(itemDir, async () => {
        const base = await this.once(join(baseDir, `base-${doc}`), () => this.buildBase(req.base, baseDir, root, opts.retry));
        const result = await this.buildItem(req, base, baseDir, itemDir, opts.trace, opts.retry);
        await mkdir(itemDir, { recursive: true });
        await replaceFile(join(itemDir, "result.json"), JSON.stringify(result.status === "ready" ? { ...result, marksVersion: MARKS_VERSION } : result));
        return result;
      }));
    if (opts.pages && r.status === "ready" && !r.pages) return this.once(`${itemDir}#pages`, () => this.addPages(req, r, baseDir, itemDir));
    return r;
  }

  /** No preview, as Stet can't tell which document `file` is in: what to do about it, and the documents to choose from. */
  private noDocument(file: string, files: Map<string, string>): PreviewResult {
    const including = this.ts.documents?.(files, file) ?? [];
    const all = this.ts.documents?.(files) ?? [];
    const documents = including.length ? including : all;
    const inFile = this.ts.rootAdvice?.(file, documents);
    const list = (xs: string[]) => `${xs.slice(0, 3).join(", ")}${xs.length > 3 ? ", …" : ""}`;
    const which = !all.length
      ? "Stet found no document in the project to compile."
      : including.length > 1
        ? `${including.length} documents include it (${list(including)}).`
        : including.length
          ? ""
          : `None of the project's ${all.length} document${all.length > 1 ? "s" : ""} includes it (${list(all)}).`;
    return {
      status: "unavailable",
      message: `Stet can't tell which document ${file} belongs to, so it can't show this change in the PDF. ${which}`.trim(),
      fix:
        (inFile ? `${inFile}. Or choose` : "Choose") +
        ` one document for the whole project: in VS Code, Choose document… below; elsewhere, "rootFile" under "preview" in .git/stet/config.json (e.g. "${documents[0] ?? this.ts.rootHint}").`,
      file,
      documents,
    };
  }

  /**
   * The typesetter's source files at `base` (paths from the project's top) with their text, read
   * from git without checking anything out: to choose a change's document before building.
   */
  private sourcesAt(base: string): Promise<Map<string, string>> {
    let p = this.sources.get(base);
    if (!p) {
      p = this.readSources(base);
      this.sources.set(base, p);
      p.catch(() => this.sources.delete(base));
      for (const k of [...this.sources.keys()].slice(0, Math.max(0, this.sources.size - KEEP_SOURCES))) this.sources.delete(k);
    }
    return p;
  }

  private async readSources(base: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const listed = (await this.repo.run(["ls-tree", "-r", "-z", "-l", "--full-tree", base])).split("\0").filter(Boolean);
    const want: { path: string; sha: string }[] = [];
    for (const line of listed) {
      const m = /^(\d+) blob ([0-9a-f]+)\s+(\d+)\t(.*)$/s.exec(line);
      if (!m || m[1] === "120000" || Number(m[3]) >= 4_000_000) continue;
      const path = m[4]!;
      // As the build's own reading of its tree: folders starting with "." left out.
      if (
        path
          .split("/")
          .slice(0, -1)
          .some((d) => d.startsWith(".")) ||
        !this.ts.source.test(path)
      )
        continue;
      want.push({ path, sha: m[2]! });
    }
    if (!want.length) return out;
    const r = await this.repo.runRaw(["cat-file", "--batch"], { input: `${want.map((w) => w.sha).join("\n")}\n` });
    let at = 0;
    for (const w of want) {
      const nl = r.stdout.indexOf(10, at);
      if (nl < 0) break;
      const size = Number(/ blob (\d+)$/.exec(r.stdout.subarray(at, nl).toString("utf8"))?.[1] ?? -1);
      if (size < 0) {
        at = nl + 1; // missing
        continue;
      }
      out.set(w.path, r.stdout.subarray(nl + 1, nl + 1 + size).toString("utf8"));
      at = nl + 1 + size + 1;
    }
    return out;
  }

  /** A built result of this change's folder, if it is there and points only into it. */
  private async cachedResult(itemDir: string): Promise<PreviewResult | null> {
    const cached = await readJson<PreviewResult>(join(itemDir, "result.json"));
    // Only images in this change's own folder: a tampered record must not point anywhere else.
    const pagesOk = (r: PreviewResult) =>
      r.status !== "ready" || !r.pages || [r.pages.after.file, r.pages.before?.file].every((f) => f === undefined || insideTree(f, this.root));
    return cached &&
      pagesOk(cached) &&
      (cached.status !== "ready" || cached.marksVersion === MARKS_VERSION) &&
      (cached.status !== "ready" || (insideDir(cached.after?.file, itemDir) && (cached.before === null || insideDir(cached.before?.file, itemDir))))
      ? cached
      : null;
  }

  /**
   * The page view of a built preview: its pages' images, rendered now, with the marks worked out
   * when it was built (`pages.json`). The result as it was if there is none (the words couldn't be read).
   */
  private async addPages(req: PreviewRequest, r: PreviewResult & { status: "ready" }, baseDir: string, itemDir: string): Promise<PreviewResult> {
    const now = await this.cachedResult(itemDir);
    if (now?.status === "ready" && now.pages) return now; // another caller was first
    const draft = await readJson<PageDraft>(join(itemDir, "pages.json"));
    if (!draft || !Number.isInteger(draft.after?.page) || (draft.before && !Number.isInteger(draft.before.page)) || !isDocKey(draft.doc)) return r;
    try {
      const base = await readFile(join(baseDir, `base-${draft.doc}`, "build.json"), "utf8").then((t) => JSON.parse(t) as { pdf: string | null });
      // The two pages at once.
      const [afterFile, beforeFile] = await Promise.all([
        this.renderPage(itemDir, "after.pdf", draft.after.page, join(itemDir, "pages", `after-${draft.after.page}.png`)),
        draft.before && base.pdf && safeRel(base.pdf)
          ? this.renderPage(
              join(baseDir, `base-${draft.doc}`, "src"),
              base.pdf,
              draft.before.page,
              join(baseDir, `pages-${draft.doc}`, `${draft.before.page}.png`),
            )
          : null,
      ]);
      const after: PageSide = { ...draft.after, file: afterFile };
      const before: PageSide | null = draft.before && beforeFile ? { ...draft.before, file: beforeFile } : null;
      // The key of this change's folder, which names its document too: other pages are asked for by it.
      const full: PreviewResult = { ...r, pages: { base: req.base, key: basename(itemDir), after, before } };
      await replaceFile(join(itemDir, "result.json"), JSON.stringify({ ...full, marksVersion: MARKS_VERSION }));
      return full;
    } catch {
      return r;
    }
  }

  /**
   * The whole document with every change of `req` applied (`ids`: the changes' ids, in order),
   * compiled once: its pages, and where each change is on them in either version, marked as in a
   * single change's page view. `req.target`: the change whose file says which document it is.
   */
  async documentPreview(req: PreviewRequest & { ids: string[] }, opts: { retry?: number } = {}): Promise<DocumentPreviewResult> {
    if (this.env.status !== "ready") return { status: "unavailable", message: this.env.message, ...(this.env.fix ? { fix: this.env.fix } : {}) };
    if (!/^[0-9a-f]{40,64}$/.test(req.base) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(req.key) || req.ids.length !== req.changes.length) {
      return { status: "unavailable", message: "These changes' records look damaged; no preview." };
    }
    const target = req.changes[req.target]!;
    const files = await this.sourcesAt(req.base);
    const seen = req.current !== undefined && files.has(target.file) ? new Map(files).set(target.file, req.current) : files;
    const root = this.ts.detectRoot(seen, this.cfg, target.file);
    if (!root) return this.noDocument(target.file, seen) as DocumentPreviewResult;
    const doc = docKey(root);
    const baseDir = this.baseDir(req.base);
    const itemDir = join(baseDir, "items", `${req.key}-${doc}`);
    const cached = await readJson<DocumentPreviewResult>(join(itemDir, "result.json"));
    const usable =
      cached &&
      (cached.status !== "ready" ||
        (cached.marksVersion === MARKS_VERSION && cached.key === basename(itemDir) && cached.base === req.base && Array.isArray(cached.sync)));
    const redo = opts.retry !== undefined && !!cached && (cached.status !== "ready" || !!cached.warning);
    if (usable && !redo) return this.withDocuments(cached, seen);
    const built = await this.once(itemDir, async () => {
      const base = await this.once(join(baseDir, `base-${doc}`), () => this.buildBase(req.base, baseDir, root, opts.retry));
      const result = await this.buildDocument(req, base, baseDir, itemDir, opts.retry);
      await mkdir(itemDir, { recursive: true });
      await replaceFile(join(itemDir, "result.json"), JSON.stringify(result.status === "ready" ? { ...result, marksVersion: MARKS_VERSION } : result));
      return result;
    });
    return this.withDocuments(built, seen);
  }

  /**
   * For a change on none of the pages whose file is only in another document: that document. The
   * preview had nothing to say about such a change (follow-up testing cdb7007). Worked out each
   * time, not kept with the pages: which document a file is in can change without them.
   */
  private withDocuments(r: DocumentPreviewResult, files: Map<string, string>): DocumentPreviewResult {
    if (r.status !== "ready" || !this.ts.documents) return r;
    const of = new Map<string, string | undefined>();
    const other = (file: string): string | undefined => {
      if (!of.has(file)) {
        const docs = this.ts.documents!(files, file);
        of.set(file, !docs.length || docs.includes(r.root) ? undefined : (this.ts.detectRoot(files, this.cfg, file) ?? docs[0]));
      }
      return of.get(file);
    };
    return {
      ...r,
      changes: r.changes.map(({ document: _, ...c }) => {
        const doc = c.after || c.before ? undefined : other(c.file);
        return doc && doc !== r.root ? { ...c, document: doc } : c;
      }),
    };
  }

  private async buildDocument(
    req: PreviewRequest & { ids: string[] },
    base: { dir: string; root: string; pdf: string | null; log: string },
    baseDir: string,
    itemDir: string,
    retry?: number,
  ): Promise<DocumentPreviewResult> {
    if (!base.pdf) return this.failure("base", "Your document doesn't compile without these changes either.", base.log) as DocumentPreviewResult;
    const applied = applyChanges(req.changes, req.target);
    const overlap: DocumentPreviewResult = { status: "failed", cause: "change", message: "The changes overlap; Stet can't apply them together.", log: "" };
    if (!applied) return overlap;
    for (const f of req.files ?? []) if (applied.files.has(f.file) || !isSafeRepoPath(f.file)) return overlap;
    await mkdir(itemDir, { recursive: true });
    const built = await this.compiledDoc(req, applied.files, base, baseDir, retry);
    if (!built.pdf) return this.failure("change", "The document doesn't compile with these changes.", built.log) as DocumentPreviewResult;
    this.inUse.add(built.dir);
    const [afterRun, beforeRun] = [openIsolated(this.env, this.cfg, this.ts, built.dir), openIsolated(this.env, this.cfg, this.ts, join(base.dir, "src"))];
    try {
      // Its PDF for its pages (the compiled document may be pruned), and the document it was
      // built in, for the pages before (`page`).
      await cp(join(built.dir, built.pdf), join(itemDir, "after.pdf"), { mode: constants.COPYFILE_FICLONE });
      await replaceFile(join(itemDir, "pages.json"), JSON.stringify({ doc: docKey(base.root) }));
      const count = async (run: IsolatedSession["run"], work: string, pdf: string) =>
        Number(/^Pages:\s+(\d+)/m.exec((await run(work, ["pdfinfo", pdf])).stdout)?.[1] ?? 0);
      const words = async (run: IsolatedSession["run"], work: string, pdf: string, n: number) => {
        if (!n) return [];
        const r = await run(work, ["pdftotext", "-bbox-layout", "-f", "1", "-l", String(n), pdf, "-"]);
        return r.code === 0 ? parseWords(r.stdout, 1) : [];
      };
      const [nAfter, nBefore] = await Promise.all([count(afterRun.run, built.dir, built.pdf), count(beforeRun.run, join(base.dir, "src"), base.pdf)]);
      const [aWords, bWords] = await Promise.all([
        words(afterRun.run, built.dir, built.pdf, nAfter),
        words(beforeRun.run, join(base.dir, "src"), base.pdf, nBefore),
      ]);
      // What differs between the two versions, the whole document at once; each change marks
      // the differences where it is (`pageMarks`), as on a single change's page.
      const { inserted, removed } = wordDiff(bWords, aWords);
      const lines = (text: string, from: number, to: number) => [lineOf(text, from), lineOf(text, Math.max(from, to - 1))];
      const plain = (t: string) => this.ts.plainWords(t);
      const spot = (words: PdfWord[], differ: PdfWord[], boxes: SyncBox[] | null, span: Span3): ChangeSpot | null => {
        if (!boxes?.length) return null;
        const { page, located } = locateChanges(words, boxes, [span], plain);
        return { page, ...pageMarks(words, differ, located, page, boxes) };
      };
      const changes: DocumentChange[] = [];
      for (const [k, c] of req.changes.entries()) {
        const id = req.ids[k]!;
        if (this.ts.noSpot(c.baseText, c.range.start, c.file === base.root)) {
          changes.push({ id, file: c.file, after: null, before: null });
          continue;
        }
        const text = applied.files.get(c.file)!;
        const at = applied.starts[k]!;
        const whole = shownWhole(c.baseText.slice(c.range.start, c.range.end), c.newText, this.tokenize);
        const [aBoxes, bBoxes] = await Promise.all([
          this.ts.locate(afterRun.run, built.dir, built.pdf, c.file, lines(text, at, at + c.newText.length), base.root),
          this.ts.locate(beforeRun.run, join(base.dir, "src"), base.pdf, c.file, lines(c.baseText, c.range.start, c.range.end), base.root),
        ]);
        changes.push({
          id,
          file: c.file,
          after: spot(aWords, inserted, aBoxes, around(text, at, at + c.newText.length, whole)),
          before: spot(bWords, removed, bBoxes, around(c.baseText, c.range.start, c.range.end, whole)),
        });
      }
      await utimes(baseDir, new Date(), new Date()).catch(() => undefined);
      const known = new Set(this.ts.errorsOf(base.log));
      const fresh = this.ts.errorsOf(built.log).filter((e) => !known.has(e));
      return {
        status: "ready",
        base: req.base,
        key: basename(itemDir),
        root: base.root,
        typesetter: this.ts.name,
        pages: { after: nAfter, before: nBefore },
        changes,
        sync: syncPoints(bWords, aWords),
        ...(fresh.length
          ? {
              warning: {
                message: `${this.ts.name} reported ${fresh.length === 1 ? "an error" : `${fresh.length} errors`} with these changes that the document doesn't have without them.`,
                log: this.ts.excerpt(built.log),
                count: fresh.length,
                ...this.missingIn(built.log),
              },
            }
          : {}),
      };
    } finally {
      this.inUse.delete(built.dir);
      await Promise.all([afterRun.close(), beforeRun.close()]);
    }
  }

  /** The folder of a base commit's builds, for this identity. */
  private baseDir(base: string): string {
    return join(this.root, this.identity ? `${base}-${this.identity}` : base);
  }

  /** Run `fn` once per key at a time in this process; later callers share the result. */
  /** A build to make again on a retry at `retry`: made before then, and it failed or reported errors. */
  private async staleBuild(file: string, build: { pdf: string | null; log: string }, retry: number | undefined): Promise<boolean> {
    if (retry === undefined || (build.pdf && !this.ts.errorsOf(String(build.log ?? "")).length)) return false;
    const made = await stat(file).catch(() => null);
    return !!made && made.mtimeMs < retry;
  }

  private once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let p = this.building.get(key) as Promise<T> | undefined;
    if (!p) {
      p = fn().finally(() => this.building.delete(key));
      this.building.set(key, p);
    }
    return p;
  }

  /** Export and compile the base once per base commit and document (`root`). */
  private async buildBase(
    base: string,
    baseDir: string,
    root: string,
    retry?: number,
  ): Promise<{ dir: string; root: string; pdf: string | null; log: string }> {
    const dir = join(baseDir, `base-${docKey(root)}`);
    const done = join(dir, "build.json");
    const prior = await readJson<{ root: string; pdf: string | null; log: string }>(done);
    if (prior && !(await this.staleBuild(done, prior, retry))) return { dir, ...prior };
    if (prior) {
      // Built again: its pages too, rendered from the build that failed.
      await rm(dir, { recursive: true, force: true });
      await rm(join(baseDir, `pages-${docKey(root)}`), { recursive: true, force: true });
    }
    await mkdir(baseDir, { recursive: true });
    await this.prune(baseDir);
    const tmp = `${dir}.tmp-${randomBytes(4).toString("hex")}`;
    try {
      await this.exportTree(base, join(tmp, "src"));
      const r = await this.ts.compile(this.run, join(tmp, "src"), root, this.cfg);
      // Where the typesetter put it, relative to the tree (core profile review db49f7d, 3).
      const info = { root, pdf: r.pdf && pdfIn(join(tmp, "src"), r.pdf), log: r.log };
      await writeFile(join(tmp, "build.json"), JSON.stringify(info));
      await rename(tmp, dir).catch(async () => rm(tmp, { recursive: true, force: true })); // someone else was first
      const now = JSON.parse(await readFile(done, "utf8"));
      return { dir, ...now };
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  private async buildItem(
    req: PreviewRequest,
    base: { dir: string; root: string; pdf: string | null; log: string },
    baseDir: string,
    itemDir: string,
    trace?: PreviewTrace,
    retry?: number,
  ): Promise<PreviewResult> {
    if (!base.pdf) return this.failure("base", "Your document doesn't compile without this change either.", base.log);
    const target = req.changes[req.target]!;
    if (this.ts.noSpot(target.baseText, target.range.start, target.file === base.root)) return NO_SPOT;

    const applied = applyChanges(req.changes, req.target);
    const overlap: PreviewResult = { status: "failed", cause: "change", message: "The changes to preview overlap; Stet can't apply them together.", log: "" };
    if (!applied) return overlap;
    for (const f of req.files ?? []) if (applied.files.has(f.file) || !isSafeRepoPath(f.file)) return overlap;
    await mkdir(itemDir, { recursive: true });
    // The document these changes make, compiled once: the other changes of a linked part, or of
    // a round shown together, make the same one (performance review 27bf2c8, 7).
    const doc = await this.compiledDoc(req, applied.files, base, baseDir, retry);
    if (!doc.pdf) return this.failure("change", "The document doesn't compile with this change.", doc.log);
    this.inUse.add(doc.dir);
    try {
      return await this.fromDoc(
        req,
        applied,
        { ...base, root: base.root, pdf: base.pdf },
        baseDir,
        itemDir,
        { dir: doc.dir, pdf: doc.pdf, log: doc.log },
        trace,
      );
    } finally {
      this.inUse.delete(doc.dir);
    }
  }

  /** The rest of `buildItem`: the regions, the page view's marks, and the errors, from the compiled document. */
  private async fromDoc(
    req: PreviewRequest,
    applied: NonNullable<ReturnType<typeof applyChanges>>,
    base: { dir: string; root: string; pdf: string; log: string },
    baseDir: string,
    itemDir: string,
    doc: { dir: string; pdf: string; log: string },
    trace?: PreviewTrace,
  ): Promise<PreviewResult> {
    const target = req.changes[req.target]!;
    const docPdf = join(doc.dir, doc.pdf);

    const after = applied.files.get(target.file)!;
    const lines = (text: string, from: number, to: number) => [lineOf(text, from), lineOf(text, Math.max(from, to - 1))];
    const { after: spansAfter, before: spansBefore } = changeSpans(req, applied, this.tokenize);
    // Both versions at once, each in one container for all its commands.
    const [afterAt, beforeAt] = await Promise.all([
      this.region(
        doc.dir,
        docPdf,
        target.file,
        lines(after, applied.start, applied.start + target.newText.length),
        join(itemDir, "after.png"),
        base.root,
        spansAfter,
        trace && ((t) => trace("after", t)),
      ),
      this.region(
        join(base.dir, "src"),
        join(base.dir, "src", base.pdf),
        target.file,
        lines(target.baseText, target.range.start, target.range.end),
        join(itemDir, "before.png"),
        base.root,
        spansBefore,
        trace && ((t) => trace("before", t)),
      ),
    ]);
    if (!afterAt) return NO_SPOT;
    // This version's PDF, for the page view and its other pages (the compiled document may be
    // pruned), and the page view's marks: its images are rendered when a viewer asks (addPages).
    await cp(docPdf, join(itemDir, "after.pdf"), { mode: constants.COPYFILE_FICLONE });
    // Never the marks of an earlier build of this folder.
    await rm(join(itemDir, "pages.json"), { force: true });
    const draft = await this.pageDraft(itemDir, afterAt, base, beforeAt).catch(() => null);
    if (draft) await replaceFile(join(itemDir, "pages.json"), JSON.stringify({ ...draft, doc: docKey(base.root) }));
    await utimes(baseDir, new Date(), new Date()).catch(() => undefined);
    // Errors only this version has: the PDF is there, but the reviewer should know.
    const known = new Set(this.ts.errorsOf(base.log));
    const fresh = this.ts.errorsOf(doc.log).filter((e) => !known.has(e));
    return {
      status: "ready",
      typesetter: this.ts.name,
      before: beforeAt?.img ?? null,
      after: afterAt.img,
      ...(fresh.length
        ? {
            warning: {
              message: `${this.ts.name} reported ${fresh.length === 1 ? "an error" : `${fresh.length} errors`} with this change that the document doesn't have without it.`,
              log: this.ts.excerpt(doc.log),
              count: fresh.length,
              ...this.missingIn(doc.log),
            },
          }
        : {}),
    };
  }

  /**
   * The base's copy with `files` (the changes applied) and `req.files` in it, compiled: once per
   * resulting document, kept for the next change that makes the same one. Reusing the base's
   * build in the copy makes the run quick.
   */
  private async compiledDoc(
    req: PreviewRequest,
    files: Map<string, string>,
    base: { dir: string; root: string },
    baseDir: string,
    retry?: number,
  ): Promise<{ dir: string; pdf: string | null; log: string }> {
    const eolOf = (file: string) => req.changes.find((c) => c.file === file)!.eol;
    const written = [
      ...[...files].map(([file, text]) => ({ file, text: fromLf(text, eolOf(file)) as string | null })),
      ...(req.files ?? []).map((f) => ({ file: f.file, text: f.text === null ? null : fromLf(f.text, f.eol), ...(f.blob ? { blob: f.blob } : {}) })),
    ].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)) as { file: string; text: string | null; blob?: string }[];
    const id = sha256(JSON.stringify([base.root, ...written.map((w) => [w.file, w.blob ? `blob:${w.blob}` : w.text])])).slice(0, 24);
    // The tree in `src/`, what came of it in `build.json` beside it: out of reach of the
    // programs that run in the tree later (finding a change on the page), as for the base.
    const dir = join(baseDir, "docs", id);
    const tree = join(dir, "src");
    return this.once(dir, async () => {
      const prior = await readJson<{ pdf: string | null; log: string }>(join(dir, "build.json"));
      const stale = !!prior && (await this.staleBuild(join(dir, "build.json"), prior, retry));
      if (prior && (prior.pdf === null || safeRel(prior.pdf)) && existsSync(tree) && !stale) {
        await utimes(dir, new Date(), new Date()).catch(() => undefined);
        return { dir: tree, pdf: prior.pdf, log: String(prior.log ?? "") };
      }
      if (stale) await rm(dir, { recursive: true, force: true });
      await mkdir(join(baseDir, "docs"), { recursive: true });
      await this.pruneDocs(join(baseDir, "docs"));
      const tmp = `${dir}.tmp-${randomBytes(4).toString("hex")}`;
      const work = join(tmp, "src");
      try {
        // Copy-on-write where the filesystem can (btrfs, XFS, APFS): figures aren't duplicated.
        await mkdir(tmp, { recursive: true });
        await cp(join(base.dir, "src"), work, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
        // The base's PDF must not pass for this build's if this one produces none.
        for (const out of this.ts.outputs(base.root)) await rm(join(work, out), { force: true });
        for (const w of written) {
          // An image the change adds: its bytes from git (the agent's workspace shares the repository's objects).
          if (w.blob) await writeInside(work, w.file, await this.blobBytes(w.blob));
          else if (w.text === null) await rm(join(work, w.file), { force: true });
          else await writeInside(work, w.file, w.text);
        }
        const built = await this.ts.compile(this.run, work, base.root, this.cfg);
        const info = { pdf: built.pdf ? pdfIn(work, built.pdf) : null, log: built.log };
        await writeFile(join(tmp, "build.json"), JSON.stringify(info));
        // A folder of an older layout is built again; another process may have been first, with
        // the same document: either is it.
        if (!existsSync(tree)) await rm(dir, { recursive: true, force: true });
        await rename(tmp, dir).catch(() => undefined);
        return { dir: existsSync(tree) ? tree : work, ...info };
      } finally {
        if (existsSync(tree)) await rm(tmp, { recursive: true, force: true });
      }
    });
  }

  /** A blob's bytes. Only a blob id is taken: anything else would name another object. */
  private async blobBytes(blob: string): Promise<Buffer> {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(blob)) throw new Error(`Not a blob id: ${blob}`);
    const r = await this.repo.runRaw(["cat-file", "blob", blob]);
    if (r.code !== 0) throw new Error(`Git has no blob ${blob}.`);
    return r.stdout;
  }

  /** Keep the newest few compiled documents of a base (each is a copy of the project). */
  private async pruneDocs(docs: string): Promise<void> {
    const dirs = (await readdir(docs, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && /^[0-9a-f]+$/.test(d.name));
    const stamped = await Promise.all(dirs.map(async (d) => ({ p: join(docs, d.name), t: (await stat(join(docs, d.name))).mtimeMs })));
    stamped.sort((a, b) => b.t - a.t);
    for (const d of stamped.filter((x) => !this.inUse.has(join(x.p, "src"))).slice(KEEP_DOCS - 1)) await rm(d.p, { recursive: true, force: true });
  }

  /**
   * The page view without its images: the change's page in each version, with the changed words
   * marked (a word diff of the two versions, where the changes are). From what finding the
   * regions read: page sizes and words (performance review 27bf2c8, 6).
   */
  private async pageDraft(itemDir: string, a: Region, base: { dir: string; pdf: string }, b: Region | null): Promise<PageDraft | null> {
    if (!a.info.count) return null;
    const bWork = join(base.dir, "src");
    const aPage = a.img.page;
    const bPage = b?.img.page ?? null;
    // Three pages on each side: text that moves to the next page isn't a change.
    const aWords = await this.wordsAround(a, itemDir, "after.pdf");
    const bWords = b?.info.count ? await this.wordsAround(b, bWork, base.pdf) : [];
    const { inserted, removed } = wordDiff(bWords, aWords);
    return {
      after: { page: aPage, ...a.info, ...pageMarks(aWords, inserted, a.found, aPage, a.lines) },
      before: b?.info.count && bPage ? { page: bPage, ...b.info, ...pageMarks(bWords, removed, b.found, bPage, b.lines) } : null,
    };
  }

  /** The words of a region's page and the pages on either side: those it read, else read now. */
  private async wordsAround(r: Region, work: string, pdfRel: string): Promise<PdfWord[]> {
    const first = Math.max(1, r.img.page - 1);
    const last = Math.min(r.info.count, r.img.page + 1);
    if (r.words && r.words.first <= first && r.words.last >= last) return r.words.list.filter((w) => w.page >= first && w.page <= last);
    return this.pageWords(work, pdfRel, first, last);
  }

  /**
   * Another page of a preview (the reviewer scrolled on): its image, rendered once and cached.
   * Null for a page that doesn't exist or a preview that isn't built.
   */
  async page(base: string, key: string, version: "after" | "before", n: number): Promise<{ file: string; width: number; height: number } | null> {
    if (this.env.status !== "ready" || !/^[0-9a-f]{40,64}$/.test(base) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key) || !Number.isInteger(n) || n < 1)
      return null;
    const baseDir = this.baseDir(base);
    const itemDir = join(baseDir, "items", key);
    if (version === "after") {
      const info = existsSync(join(itemDir, "after.pdf")) ? await this.pdfInfo(itemDir, "after.pdf", n) : null;
      if (!info || n > info.count) return null;
      return { file: await this.renderPage(itemDir, "after.pdf", n, join(itemDir, "pages", `after-${n}.png`)), width: info.width, height: info.height };
    }
    // The document the preview was built in, as its page view recorded.
    const doc = (await readJson<{ doc?: unknown }>(join(itemDir, "pages.json")))?.doc;
    if (!isDocKey(doc)) return null;
    const build = await readJson<{ pdf: string | null }>(join(baseDir, `base-${doc}`, "build.json"));
    if (!build?.pdf || !safeRel(build.pdf)) return null;
    const work = join(baseDir, `base-${doc}`, "src");
    const info = await this.pdfInfo(work, build.pdf, n);
    if (!info || n > info.count) return null;
    return { file: await this.renderPage(work, build.pdf, n, join(baseDir, `pages-${doc}`, `${n}.png`)), width: info.width, height: info.height };
  }

  private async pdfInfo(work: string, pdfRel: string, page: number): Promise<{ count: number; width: number; height: number } | null> {
    const r = await this.run(work, ["pdfinfo", "-f", String(page), "-l", String(page), pdfRel]);
    const count = Number(/^Pages:\s+(\d+)/m.exec(r.stdout)?.[1] ?? 0);
    const size = /Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)/.exec(r.stdout);
    return count && size ? { count, width: Number(size[1]), height: Number(size[2]) } : null;
  }

  private async pageWords(work: string, pdfRel: string, first: number, last: number): Promise<PdfWord[]> {
    const r = await this.run(work, ["pdftotext", "-bbox-layout", "-f", String(first), "-l", String(last), pdfRel, "-"]);
    return r.code === 0 ? parseWords(r.stdout, first) : [];
  }

  /** A whole page as an image (once: it's cached at `out`). */
  private async renderPage(work: string, pdfRel: string, n: number, out: string): Promise<string> {
    if (existsSync(out)) return out;
    await mkdir(dirname(out), { recursive: true });
    const name = `.page-${randomBytes(4).toString("hex")}`;
    const r = await this.run(work, ["pdftoppm", "-f", String(n), "-l", String(n), "-r", String(PAGE_RESOLUTION), "-png", "-singlefile", pdfRel, name]);
    if (r.code !== 0) throw new Error(`pdftoppm failed: ${r.stderr.slice(0, 200)}`);
    await rename(join(work, `${name}.png`), out);
    return out;
  }

  /** A failed build, with what's missing if a file couldn't be found (a package not in the preview's TeX). */
  private failure(cause: "base" | "change", message: string, log: string): PreviewResult {
    const m = this.missingIn(log);
    const say = m.missing
      ? ` ${m.missing.files.join(", ")} ${m.missing.files.length === 1 ? "isn't" : "aren't"} in ${this.ts.installHint(this.env, m.missing.extras, m.missing.files)}.`
      : "";
    return { status: "failed", cause, message: message + say, log: this.ts.excerpt(log), typesetter: this.ts.name, ...m };
  }

  private missingIn(log: string): { missing?: Missing } {
    const files = this.ts.missingFiles(log);
    const action = this.env.extrasAvailable ? this.ts.setupActions?.find((a) => a.bringsMissing) : undefined;
    return files.length ? { missing: { files, extras: !!action, ...(action ? { action } : {}) } } : {};
  }

  /**
   * Locate source lines in a PDF (the typesetter's `locate`) and render that region to `out`.
   * `found`: where the changes (`spans`) are on the page, for the page view's marks.
   */
  private async region(
    work: string,
    pdf: string,
    file: string,
    lines: number[],
    out: string,
    root: string,
    spans: Span3[] = [],
    trace?: (t: PreviewTraceSide) => void,
  ): Promise<Region | null> {
    const session = openIsolated(this.env, this.cfg, this.ts, work);
    try {
      return await this.regionIn(session.run, work, pdf, file, lines, out, root, spans, trace);
    } finally {
      await session.close();
    }
  }

  /** `region`, its commands run with `run`. */
  private async regionIn(
    run: IsolatedSession["run"],
    work: string,
    pdf: string,
    file: string,
    lines: number[],
    out: string,
    root: string,
    spans: Span3[],
    trace?: (t: PreviewTraceSide) => void,
  ): Promise<Region | null> {
    const pdfRel = relTo(work, pdf);
    const boxes = await this.ts.locate(run, work, pdfRel, file, lines, root);
    if (!boxes?.length) return null;

    // The words of the changes, on the pages found and the one after (a paragraph may go on).
    let shown = boxes;
    let at = boxes[0]!.page;
    let located: Located[] = [];
    let read: Region["words"];
    if (spans.length) {
      const pages = boxes.map((b) => b.page);
      // A page more on either side, for the page view's word diff (it needs the change's page and
      // its neighbours): read once here.
      const from = Math.max(1, Math.min(...pages) - 1);
      const last = Math.max(...pages) + 2;
      const text = await run(work, ["pdftotext", "-bbox-layout", "-f", String(from), "-l", String(last), pdfRel, "-"]);
      const all = text.code === 0 ? parseWords(text.stdout, from) : [];
      if (text.code === 0) read = { first: from, last, list: all };
      trace?.({ lines: boxes, words: all });
      ({ page: at, located, shown } = locateChanges(all, boxes, spans, (t) => this.ts.plainWords(t)));
    }
    const info = await run(work, ["pdfinfo", "-f", String(at), "-l", String(at), pdfRel]);
    const size = /Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)/.exec(info.stdout) ?? /Page size:\s+([\d.]+)\s+x\s+([\d.]+)/.exec(info.stdout);
    if (!size) return null;
    const count = Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1] ?? 0);
    const crop = cropRegion(shown, { width: Number(size[1]), height: Number(size[2]) });
    if (!crop) return null;
    const px = (pt: number) => String(Math.round((pt * RESOLUTION) / 72));
    const name = `.region-${randomBytes(4).toString("hex")}`;
    const r = await run(work, [
      "pdftoppm",
      "-f",
      String(crop.page),
      "-l",
      String(crop.page),
      "-r",
      String(RESOLUTION),
      "-x",
      px(crop.x),
      "-y",
      px(crop.y),
      "-W",
      px(crop.w),
      "-H",
      px(crop.h),
      "-png",
      "-singlefile",
      pdfRel,
      name,
    ]);
    if (r.code !== 0) return null;
    await rename(join(work, `${name}.png`), out);
    return {
      img: { file: out, page: crop.page },
      found: located,
      lines: boxes,
      info: { count, width: Number(size[1]), height: Number(size[2]) },
      ...(read ? { words: read } : {}),
    };
  }

  /** Check out `rev` into `dir`, with symbolic links as plain files (none may lead out of the build). */
  private async exportTree(rev: string, dir: string): Promise<void> {
    await mkdir(dir, { recursive: true });
    const index = join(dirname(dir), "index");
    const env = { GIT_INDEX_FILE: index };
    await this.repo.run(["read-tree", rev], { env });
    // Configured filter programs stay off (as everywhere Stet handles files), and links come out as files.
    const filters = (await filterOverrides(this.repo)).flatMap((c) => ["-c", c]);
    await this.repo.run([...filters, "-c", "core.symlinks=false", "checkout-index", "--all", "--force", `--prefix=${dir.replace(/\\/g, "/")}/`], { env });
    await rm(index, { force: true });
  }

  /** Keep the builds of the newest few base commits. */
  private async prune(current: string): Promise<void> {
    const dirs = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    const bases = await Promise.all(
      dirs
        .filter((d) => d.isDirectory() && join(this.root, d.name) !== current)
        .map(async (d) => ({ p: join(this.root, d.name), t: (await stat(join(this.root, d.name))).mtimeMs })),
    );
    bases.sort((a, b) => b.t - a.t);
    for (const b of bases.slice(KEEP_BASES - 1)) await rm(b.p, { recursive: true, force: true });
  }
}

/**
 * Apply `changes` (several files, each change against its file's base text) and say where the
 * target change starts in its file's new text. Null if two changes in a file overlap.
 */
export function applyChanges(changes: PreviewChange[], target: number): { files: Map<string, string>; start: number; starts: number[] } | null {
  const files = new Map<string, string>();
  let start = -1;
  const starts: number[] = changes.map(() => -1);
  for (const file of new Set(changes.map((c) => c.file))) {
    const list = changes
      .map((c, k) => ({ c, k }))
      .filter((x) => x.c.file === file)
      .sort((a, b) => a.c.range.start - b.c.range.start || a.k - b.k);
    for (let i = 1; i < list.length; i++) if (list[i]!.c.range.start < list[i - 1]!.c.range.end) return null;
    let text = list[0]!.c.baseText;
    let shift = 0;
    for (const { c, k } of list) {
      starts[k] = c.range.start + shift;
      if (k === target) start = c.range.start + shift;
      shift += c.newText.length - (c.range.end - c.range.start);
    }
    for (const { c } of [...list].reverse()) text = text.slice(0, c.range.start) + c.newText + text.slice(c.range.end);
    files.set(file, text);
  }
  return start < 0 ? null : { files, start, starts };
}

/**
 * Where a change is in one version's PDF: its region's image, its words found on the page, the
 * page's size and the document's page count, and the words read on the way (pages `first` to `last`).
 */
interface Region {
  img: PreviewImage;
  found: Located[];
  /** SyncTeX's boxes of the change's lines: where the page view points when no word could be marked. */
  lines: SyncBox[];
  info: { count: number; width: number; height: number };
  words?: { first: number; last: number; list: PdfWord[] };
}

/** A page view without its images (`pages.json`): they are rendered when a page viewer asks. */
interface PageDraft {
  after: Omit<PageSide, "file">;
  before: Omit<PageSide, "file"> | null;
  /** The document's key (`docKey`): where its base build and page images are. */
  doc?: string;
}

/** A document's key in the cache: its base build is `base-<key>`, its page images `pages-<key>`. */
const docKey = (root: string) => sha256(root).slice(0, 12);
const isDocKey = (k: unknown): k is string => typeof k === "string" && /^[0-9a-f]{12}$/.test(k);

/** A change in one version's text: its text, and some text on either side. */
type Span3 = ChangeSpan;

/**
 * What finding the changes on one version's page starts from (for tests that record a real build
 * and replay it): SyncTeX's boxes of the change's lines, the words read around them, the changes.
 */
export type PreviewTrace = (side: "after" | "before", t: PreviewTraceSide) => void;

export interface PreviewTraceSide {
  lines: SyncBox[];
  words: PdfWord[];
}

/**
 * Every change of a preview in the shown change's file, in each version's own text, the one asked
 * for first: what is looked for on each version's page. `applied`: `applyChanges(req.changes, req.target)`.
 */
export function changeSpans(
  req: Pick<PreviewRequest, "changes" | "target">,
  applied: NonNullable<ReturnType<typeof applyChanges>>,
  tokenize?: (text: string) => Token[],
): { after: ChangeSpan[]; before: ChangeSpan[] } {
  const target = req.changes[req.target]!;
  const after = applied.files.get(target.file)!;
  const same = req.changes
    .map((c, k) => ({ c, k }))
    .filter((x) => x.c.file === target.file)
    .sort((a, b) => (a.k === req.target ? -1 : b.k === req.target ? 1 : 0));
  const whole = same.map(({ c }) => shownWhole(c.baseText.slice(c.range.start, c.range.end), c.newText, tokenize));
  return {
    after: same.map(({ c, k }, n) => around(after, applied.starts[k]!, applied.starts[k]! + c.newText.length, whole[n])),
    before: same.map(({ c }, n) => around(c.baseText, c.range.start, c.range.end, whole[n])),
  };
}

/**
 * Where a change's context before it starts: about 300 characters back, moved to the start of the
 * paragraph there (inline maths never runs over a blank line), else of its line. Cut inside `$…$`,
 * the maths was read as words and the words up to the change as maths, and their context was lost.
 */
function contextStart(text: string, start: number): number {
  const from = Math.max(0, start - 300);
  if (from === 0) return 0;
  const par = text.lastIndexOf("\n\n", from);
  if (par >= 0 && from - par <= 3000) return par + 2;
  if (par < 0 && from <= 3000) return 0;
  return text.lastIndexOf("\n", from) + 1;
}

const around = (text: string, start: number, end: number, whole = false): Span3 => ({
  before: text.slice(contextStart(text, start), start),
  text: text.slice(start, end),
  after: text.slice(end, end + 300),
  whole,
});

/** Does the editor show this change whole (mostly rewritten), rather than the words that differ? */
const shownWhole = (oldText: string, newText: string, tokenize?: (text: string) => Token[]): boolean => {
  const d = inlineDiff(oldText, newText, tokenize);
  return (
    d.removed.length <= 1 &&
    d.inserted.length <= 1 &&
    (d.removed[0]?.[1] ?? 0) - (d.removed[0]?.[0] ?? 0) === oldText.length &&
    (d.inserted[0]?.text ?? "") === newText
  );
};

/** Whether `file` is somewhere below `root` (no `..`). */
function insideTree(file: unknown, root: string): boolean {
  return typeof file === "string" && file.startsWith(root + sep) && !file.slice(root.length).split(/[\\/]/).includes("..");
}

/** Whether `file` is a file directly in `dir` (no other folder, no `..`). */
export function insideDir(file: unknown, dir: string): boolean {
  return typeof file === "string" && dirname(file) === dir && !basename(file).startsWith(".");
}

/** A PDF the typesetter made in `work`, relative to it (forward slashes); null if it is outside. */
export function pdfIn(work: string, pdf: string): string | null {
  const rel = relative(work, isAbsolute(pdf) ? pdf : join(work, pdf)).replace(/\\/g, "/");
  return safeRel(rel) ? rel : null;
}

/** A path in a build tree: relative, without `..`, and to a PDF. */
const safeRel = (p: string) => {
  const s = p.replace(/\\/g, "/");
  return !isAbsolute(s) && !/^[a-zA-Z]:/.test(s) && /\.pdf$/i.test(s) && !s.split("/").some((x) => x === ".." || x === "" || x === ".");
};

const relTo = (work: string, p: string) => (p.startsWith(work) ? p.slice(work.length + 1) : p).replace(/\\/g, "/");
