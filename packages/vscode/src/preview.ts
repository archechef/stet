/**
 * The preview panel: where a change lands on the compiled page, before and after; or, for
 * Markdown, the change rendered by VS Code's own Markdown renderer.
 *
 * Changes show up in the panel and the editor at once; previews compile in the background (one
 * at a time, the selected change first, then the next few) and appear here when ready. Without
 * the typesetter or its container image, the panel says what is missing; nothing else depends on it.
 */

import { createHash, randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { changeSummary, type DocumentPreviewResult, type Item, isLiveItem, type Missing, type PreviewEnv, type PreviewResult } from "@stet/core";
import * as vscode from "vscode";
import { localImages } from "./markdownPreview.js";
import { documentPage, type PanelResult, previewPage, type RenderedResult } from "./previewPage.js";
import type { Project } from "./project.js";
import { type Settings, setting } from "./settings.js";

type Target = { project: Project; item: Item };

/** A preview to build: see `PreviewPanel.queue`. */
type Queued = { t: Target; key: string; pages: boolean; why: "now" | "ahead" | "round"; retry?: boolean };

/** How soon each kind is built: what was asked for now first, a new round's changes last. */
const rank = (why: Queued["why"]) => (why === "now" ? 0 : why === "ahead" ? 1 : 2);

/**
 * A preview's key: the change, and the wording accepting it would write, its own and that of the
 * changes linked with it (the reviewer's saved drafts). Without the drafts, a saved wording kept
 * the preview of the agent's (interop review v0.24.0).
 */
function keyOf(t: Target): string {
  const snap = t.project.snapshot;
  const now = (id: string) => snap?.items.find((i) => i.id === id);
  const item = now(t.item.id) ?? t.item;
  // The changes linked with it, through any chain of linked groups.
  const linked = new Set([item.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of snap?.groups ?? [])
      if (g.kind === "linked" && g.items.some((id) => linked.has(id))) for (const id of g.items) if (!linked.has(id)) grew = !!linked.add(id);
  }
  const wording = [...linked]
    .sort()
    .map((id) => {
      const i = id === item.id ? item : now(id);
      return `${id}\u0000${i?.draft ?? i?.newText ?? ""}`;
    })
    .join("\u0001");
  const h = createHash("sha256").update(wording).digest("hex").slice(0, 16);
  return `${t.project.mainPath}|${item.id}|${item.baseCommit}|${item.range.start}|${h}`;
}

export class PreviewPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private current: Target | undefined;
  /** The key `current` had when it was shown: its wording may change under it since. */
  private shownKey: string | undefined;
  private readonly results = new Map<string, PanelResult>();
  /**
   * Previews to build, in order. `pages`: with the page view (the panel shows it; a hover doesn't).
   * `why`: asked for now (the change selected or hovered), the panel's next changes, or the first
   * changes of a round that just arrived. The next changes are dropped when the selection moves on.
   */
  private readonly queue: Queued[] = [];
  /** The one being built. */
  private active: { key: string; pages: boolean } | undefined;
  private running = false;
  /**
   * The whole document's view, when the panel shows it instead of one change: its project, the
   * change to open at, the preview once built, and what it was built from (`documentSig`).
   */
  private doc: { project: Project; around?: string; result?: DocumentPreviewResult; sig: string; build: number } | undefined;

  constructor(
    private readonly setup: (p: Project) => Promise<void>,
    /** The live changes after `t` in review order, for building ahead. */
    private readonly next: (t: Target, n: number) => Target[],
    /** Install the extra fonts (asks first) / a preview found files missing that they may bring. */
    private readonly extras: (p: Project) => Promise<void>,
    private readonly onMissing: (p: Project, missing: Missing) => void,
    /** The extension's folder: the page's script and style are in it. */
    private readonly extensionUri: vscode.Uri,
    /** Changes shown rendered rather than compiled (Markdown): which ones, and their rendering. */
    private readonly rendering: { applies(t: Target): boolean; render(t: Target): Promise<RenderedResult | PreviewResult> } | null = null,
    /** Show a change in the editor (a mark clicked in the whole document's view). */
    private readonly reveal: (p: Project, id: string) => void = () => undefined,
  ) {}

  get visible(): boolean {
    return !!this.panel;
  }

  /** The page shown, as HTML (for the integration test). */
  get html(): string | undefined {
    return this.panel?.webview.html;
  }

  /** Open the panel on a change (or move it there). */
  show(t: Target): void {
    this.doc = undefined;
    this.ensurePanel();
    this.follow(t);
  }

  /**
   * Open the panel on the whole document with every change to decide, at `around` (a change's id)
   * if given; it builds once, and again when the changes or their wording change.
   */
  showDocument(project: Project, around?: string): void {
    this.ensurePanel();
    this.current = undefined;
    this.shownKey = undefined;
    this.doc = { project, ...(around ? { around } : {}), sig: documentSig(project), build: 0 };
    this.render();
    void this.buildDocument(false);
  }

  /** Build the whole document's preview (`retry`: again where it failed), and show it. */
  private async buildDocument(retry: boolean): Promise<void> {
    const d = this.doc;
    if (!d) return;
    const build = ++d.build;
    delete d.result;
    this.render();
    let r: DocumentPreviewResult;
    try {
      r = await d.project.stet.previewDocument({ ...(d.around ? { around: d.around } : {}), ...(retry ? { retry } : {}) });
    } catch (e: any) {
      r = { status: "failed", message: "Stet couldn't build the preview.", log: String(e?.message ?? e) };
    }
    // Something newer was asked for meanwhile.
    if (this.doc !== d || d.build !== build) return;
    d.result = r;
    const missing = r.status === "failed" ? r.missing : r.status === "ready" ? r.warning?.missing : undefined;
    if (missing?.action) this.onMissing(d.project, missing);
    this.render();
  }

  private ensurePanel(): void {
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        "stet.preview",
        "Stet: PDF preview",
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        {
          enableScripts: true,
          localResourceRoots: [],
        },
      );
      this.panel.onDidDispose(() => {
        this.panel = undefined;
        this.current = undefined;
        this.doc = undefined;
        this.dropAhead(); // nothing to build ahead for while it's closed
      });
      this.panel.webview.onDidReceiveMessage((m) => {
        // Only what the page shown has a control for: a rendered change's page has none.
        if (!offers(this.html, m?.type)) return;
        const project = this.doc?.project ?? this.current?.project;
        if (m?.type === "setup" && project) void this.setup(project).then(() => this.refresh());
        if (m?.type === "extras" && project) void this.extras(project).then(() => this.refresh());
        if (m?.type === "root" && project) void this.chooseRoot(project, this.shownDocuments());
        if (m?.type === "retry") {
          if (this.doc) void this.buildDocument(true);
          else if (this.current) this.retry(this.current);
        }
        if (m?.type === "page" && Number.isInteger(m.n) && m.n >= 1) void this.sendPage(m.version, m.n);
        if (m?.type === "reveal" && this.doc && typeof m.id === "string") this.reveal(this.doc.project, m.id);
        // From one view to the other: the whole document at this change, or this change alone.
        if (m?.type === "document" && this.current) this.showDocument(this.current.project, this.current.item.id);
        // The change gone to is in another document: that one, at the change.
        else if (m?.type === "document" && this.doc && typeof m.id === "string") this.showDocument(this.doc.project, m.id);
        if (m?.type === "single" && this.doc && typeof m.id === "string") {
          const item = this.doc.project.snapshot.items.find((i) => i.id === m.id);
          if (item) this.show({ project: this.doc.project, item });
        }
      });
    }
  }

  /** The documents to choose from, where the preview shown couldn't tell which is the change's. */
  private shownDocuments(): string[] {
    const r = this.doc ? this.doc.result : this.current && this.results.get(keyOf(this.current));
    return r?.status === "unavailable" ? (r.documents ?? []) : [];
  }

  /**
   * Stet couldn't tell which document `t`'s file is in: the reviewer picks one of those it found,
   * kept as the project's document (preview.rootFile), and the previews are built again.
   */
  private async chooseRoot(project: Project, docs: string[]): Promise<void> {
    if (!docs.length) return;
    const pick = await vscode.window.showQuickPick(
      docs.map((d) => ({ label: d })),
      { title: "The document to compile for previews", placeHolder: "Used whenever a file doesn't say which document it belongs to" },
    );
    if (!pick) return;
    try {
      await project.stet.setPreviewRoot(pick.label);
    } catch (e) {
      return void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    }
    this.refresh();
  }

  /** The result for `t` if it is built (nothing is started). */
  peek(t: Target): PanelResult | undefined {
    return this.results.get(keyOf(t));
  }

  /** Build `t` in the background (for the hover), unless it is built or queued. */
  prefetch(t: Target): void {
    this.request(t, { why: "now", pages: false });
  }

  /**
   * Build `t` when nothing else waits: one of the first changes of a round that just arrived
   * (setting stet.previewsAhead), so it is ready when the reviewer gets to it.
   */
  prebuild(t: Target): void {
    this.request(t, { why: "round", pages: false });
  }

  /** Show `t` if the panel is open (the selection moved); in the whole document's view, go to it there. */
  follow(t: Target): void {
    if (!this.panel) return;
    if (this.doc) {
      if (this.doc.project === t.project) void this.panel.webview.postMessage({ type: "goto", id: t.item.id });
      return;
    }
    // The cursor moving within the same change: nothing to redraw or build.
    const key = keyOf(t);
    if (this.current && this.shownKey === key) return;
    this.current = t;
    this.shownKey = key;
    this.render();
    // The selection overtakes what was built ahead for the change before (performance review 27bf2c8, 4).
    this.dropAhead();
    this.request(t, { why: "now", pages: true });
    for (const n of this.next(t, 2)) this.request(n, { why: "ahead", pages: true });
  }

  /**
   * The project's changes were read again: if what the shown change would write changed (a draft
   * saved, for it or a change linked with it), build it again.
   */
  recheck(): void {
    // The whole document: built again when the changes to decide, or their wording, changed.
    const d = this.doc;
    if (this.panel && d) {
      const sig = documentSig(d.project);
      if (sig !== d.sig) {
        d.sig = sig;
        void this.buildDocument(false);
      }
      return;
    }
    const t = this.current;
    if (!this.panel || !t) return;
    const fresh = t.project.snapshot?.items.find((i) => i.id === t.item.id);
    if (!fresh) return;
    this.follow({ project: t.project, item: fresh });
  }

  /**
   * Build `t` again where it failed or reported errors (the reviewer installed what was missing):
   * the panel's Try again. The result kept for it came back however often it was opened.
   */
  retry(t: Target): void {
    const key = keyOf(t);
    this.results.delete(key);
    const at = this.queue.findIndex((q) => q.key === key);
    if (at >= 0) this.queue.splice(at, 1);
    this.queue.unshift({ t, key, pages: true, why: "now", retry: true });
    if (this.current && keyOf(this.current) === key) this.render();
    void this.pump();
  }

  /** Forget results (after setting previews up, or when the project changed under them). */
  refresh(): void {
    this.results.clear();
    if (this.doc) return void this.buildDocument(false);
    const t = this.current;
    this.current = undefined;
    if (t) this.follow(t);
  }

  private dropAhead(): void {
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i]!.why === "ahead") this.queue.splice(i, 1);
  }

  /**
   * Queue `t`, unless it is built (with its pages, if wanted) or being built. Asked for now, it
   * goes first, also when it was queued already; else after what was asked for now.
   */
  private request(t: Target, want: { why: Queued["why"]; pages: boolean }): void {
    const key = keyOf(t);
    const have = this.results.get(key);
    if (have && (!want.pages || have.status !== "ready" || have.pages)) return;
    if (this.active?.key === key && (!want.pages || this.active.pages)) return;
    const at = this.queue.findIndex((q) => q.key === key);
    const entry: Queued = at >= 0 ? this.queue.splice(at, 1)[0]! : { t, key, pages: false, why: want.why };
    entry.pages ||= want.pages;
    const sooner = rank(want.why) < rank(entry.why);
    if (sooner) entry.why = want.why;
    if (at >= 0 && !sooner && want.why !== "now")
      this.queue.splice(at, 0, entry); // keeps its place
    else if (entry.why === "now") this.queue.unshift(entry);
    else {
      // After everything as urgent or more.
      const i = this.queue.findIndex((q) => rank(q.why) > rank(entry.why));
      this.queue.splice(i < 0 ? this.queue.length : i, 0, entry);
    }
    void this.pump();
  }

  /** Build queued previews one after another. */
  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let q = this.queue.shift(); q; q = this.queue.shift()) {
        const { t, key, pages, retry } = q;
        this.active = { key, pages };
        let r: PanelResult;
        try {
          r = await (this.rendering?.applies(t) ? this.rendering.render(t) : t.project.stet.preview(t.item.id, { pages, ...(retry ? { retry } : {}) }));
        } catch (e: any) {
          r = { status: "failed", message: "Stet couldn't build the preview.", log: String(e?.message ?? e) };
        }
        this.active = undefined;
        this.results.set(key, r);
        const missing = r.status === "failed" ? r.missing : r.status === "ready" ? r.warning?.missing : undefined;
        if (missing?.action) this.onMissing(t.project, missing);
        if (this.current && keyOf(this.current) === key) this.render();
      }
    } finally {
      this.active = undefined;
      this.running = false;
    }
  }

  /** Another page for the page viewer: rendered in the container, then handed to the webview. */
  private async sendPage(version: unknown, n: number): Promise<void> {
    if (version !== "after" && version !== "before") return;
    // The page of what is shown: the whole document's, or the change's.
    const d = this.doc;
    const t = this.current;
    const r = t && this.results.get(keyOf(t));
    const from = d
      ? d.result?.status === "ready"
        ? { project: d.project, base: d.result.base, key: d.result.key }
        : null
      : t && r?.status === "ready" && r.pages
        ? { project: t.project, base: r.pages.base, key: r.pages.key }
        : null;
    if (!from || !this.panel) return;
    const got = await from.project.stet.previewPage(from.base, from.key, version, n).catch(() => null);
    if (!this.panel || this.doc !== d || this.current !== t) return;
    if (!got || !inPreviewCache(from.project, got.file)) return void this.panel.webview.postMessage({ type: "page", version, n, error: true });
    const src = `${this.panel.webview.asWebviewUri(vscode.Uri.file(got.file))}`;
    void this.panel.webview.postMessage({ type: "page", version, n, src, width: got.width, height: got.height });
  }

  private render(): void {
    if (this.panel && this.doc) {
      this.renderDocument(this.doc);
      return;
    }
    const t = this.current;
    if (!this.panel || !t) return;
    let r = this.results.get(keyOf(t));
    const w = this.panel.webview;
    // Images only from this project's preview cache.
    const inCache = (f: string | undefined) => inPreviewCache(t.project, f);
    if (r?.status === "ready" && (!inCache(r.after.file) || (r.before && !inCache(r.before.file)))) {
      r = { status: "unavailable", message: "This preview's files aren't in Stet's preview cache; not shown." };
    }
    const own = (...p: string[]) => vscode.Uri.joinPath(this.extensionUri, ...p);
    // A rendered change's images: the user's files before it, the agent's after it.
    const trees = r?.status === "rendered" ? renderedTrees(t) : null;
    const pictures =
      r?.status === "ready"
        ? [vscode.Uri.file(r.pages ? previewCacheRoot(t.project) : dirname(r.after.file))]
        : trees
          ? [...new Set([trees.before, trees.after])].map((f) => vscode.Uri.file(f))
          : [];
    w.options = { enableScripts: true, localResourceRoots: [own("dist"), own("media"), ...pictures] };
    if (r?.status === "rendered" && trees) {
      const allowed: string[] = [];
      const images = (root: string) => (path: string) => {
        const file = path.startsWith("/") ? join(root, path) : join(root, dirname(t.item.file), path);
        const rel = relative(root, file);
        if (rel.startsWith("..") || isAbsolute(rel)) return null;
        const uri = `${w.asWebviewUri(vscode.Uri.file(file))}`.replace(/"/g, "%22").replace(/'/g, "%27");
        allowed.push(uri);
        return uri;
      };
      r = { ...r, before: localImages(r.before, images(trees.before)), after: localImages(r.after, images(trees.after)), images: allowed };
    }
    // Which project, when the window has several: their ids are the same.
    const several = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    this.panel.title = `Preview ${t.item.id}${several ? ` (${t.project.name})` : ""}`;
    const img = (file: string) => `${w.asWebviewUri(vscode.Uri.file(file))}?v=${Date.now()}`;
    w.html = previewPage({
      item: t.item,
      result: r,
      rendered: !!this.rendering?.applies(t),
      img,
      inCache,
      cspSource: w.cspSource,
      nonce: randomBytes(16).toString("hex"),
      script: `${w.asWebviewUri(own("dist", "preview.js"))}`,
      style: `${w.asWebviewUri(own("media", "preview.css"))}`,
    });
  }

  private renderDocument(d: NonNullable<PreviewPanel["doc"]>): void {
    if (!this.panel) return;
    const w = this.panel.webview;
    const own = (...p: string[]) => vscode.Uri.joinPath(this.extensionUri, ...p);
    w.options = { enableScripts: true, localResourceRoots: [own("dist"), own("media"), vscode.Uri.file(previewCacheRoot(d.project))] };
    const several = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    this.panel.title = `Preview: all changes${several ? ` (${d.project.name})` : ""}`;
    const items = new Map(d.project.snapshot.items.map((i) => [i.id, i]));
    const describe = (id: string) => {
      const i = items.get(id);
      if (!i) return "";
      const [was, now] = changeSummary(i.oldText, i.draft ?? i.newText, 40);
      return !i.oldText ? `“${now}” inserted` : !(i.draft ?? i.newText) ? `“${was}” deleted` : `“${was}” → “${now}”`;
    };
    w.html = documentPage({
      ...(several ? { project: d.project.name } : {}),
      result: d.result,
      describe,
      ...(d.around ? { start: d.around } : {}),
      cspSource: w.cspSource,
      nonce: randomBytes(16).toString("hex"),
      script: `${w.asWebviewUri(own("dist", "preview.js"))}`,
      style: `${w.asWebviewUri(own("media", "preview.css"))}`,
    });
  }

  dispose(): void {
    this.panel?.dispose();
  }
}

/**
 * Tell the user once per state what PDF previews need, without nagging: nothing when they work
 * in a container, a one-time note otherwise. Returns true when the user asked to set them up.
 */
export async function previewNotice(env: PreviewEnv, memo: vscode.Memento, projectName: string, projectKey: string): Promise<boolean> {
  if (env.status === "ready" && env.isolation === "container") return false;
  // Per project and reason: one "Don't show again" silenced every project.
  const key = `stet.previewNotice:${projectKey}:${env.status}:${env.isolation ?? ""}:${env.message}`;
  if (memo.get<boolean>(key)) return false;
  const never = "Don't show again";
  if (env.status === "needs-setup") {
    const setup = "Set up";
    const pick = await vscode.window.showInformationMessage(
      `Stet can show PDF previews of changes in ${projectName}. They compile in an isolated container, whose image is built once${env.download ? ` (downloads ${env.download})` : ""}.`,
      setup,
      "Not now",
      never,
    );
    if (pick === never) await memo.update(key, true);
    return pick === setup;
  }
  const pick = await (env.status === "ready" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(
    `Stet PDF previews: ${env.message}${env.fix ? ` ${env.fix}` : ""} Everything else works as usual.`,
    never,
  );
  if (pick === never) await memo.update(key, true);
  return false;
}

export const previewCacheRoot = (p: Project) => join(p.storeRoot, "previews");

/** What the whole document's preview is built from: the changes to decide, where they are, and their wording. */
export function documentSig(p: Project): string {
  const live = (p.snapshot?.items ?? []).filter(isLiveItem).map((i) => [i.id, i.baseCommit, i.range.start, i.range.end, i.draft ?? i.newText]);
  return createHash("sha256").update(JSON.stringify(live)).digest("hex").slice(0, 16);
}

/** The controls that send each message, by their ids in the page (`previewPage.ts`). */
const CONTROLS: Record<string, string[]> = {
  setup: ["setup"],
  extras: ["extras"],
  root: ["root"],
  retry: ["retry"],
  document: ["all-changes", "switch-document"],
  reveal: ["open-change"],
  single: ["single-change"],
  page: ["next"],
};

/** Whether the page `html` has a control that sends `type` (text in a page has its quotes escaped, so it can't pass for one). */
export const offers = (html: string | undefined, type: unknown): boolean =>
  typeof type === "string" && Object.hasOwn(CONTROLS, type) && CONTROLS[type]!.some((id) => html?.includes(` id="${id}"`));

/** Where a rendered change's files are: the user's working copy before it, the agent's workspace after it. */
function renderedTrees(t: Target): { before: string; after: string } {
  const agent = t.project.snapshot.agents.find((a) => a.id === t.item.agent);
  return { before: t.project.mainPath, after: agent?.worktree ?? t.project.mainPath };
}

/** Whether `file` is in the project's preview cache (images are shown from nowhere else). */
export function inPreviewCache(p: Project, file: string | undefined): boolean {
  const cache = previewCacheRoot(p);
  return !!file && file.startsWith(cache + sep) && !relative(cache, file).split(sep).includes("..");
}

/** Where PDF previews are shown (setting stet.pdfPreviews). */
export type PreviewPlace = Settings["pdfPreviews"];
export const previewPlace = (): PreviewPlace => setting("pdfPreviews");
