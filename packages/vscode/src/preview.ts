/**
 * The preview panel: where a change lands on the compiled page, before and after; or, for
 * Markdown, the change rendered by VS Code's own Markdown renderer.
 *
 * Changes show up in the panel and the editor at once; previews compile in the background (one
 * at a time, the selected change first, then the next few) and appear here when ready. Without
 * the typesetter or its container image, the panel says what is missing; nothing else depends on it.
 */

import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Item, Missing, PreviewEnv, PreviewResult } from "@stet/core";
import * as vscode from "vscode";
import { localImages } from "./markdownPreview.js";
import { type PanelResult, previewPage, type RenderedResult } from "./previewPage.js";
import type { Project } from "./project.js";
import { type Settings, setting } from "./settings.js";

type Target = { project: Project; item: Item };

/** A preview to build: see `PreviewPanel.queue`. */
type Queued = { t: Target; key: string; pages: boolean; why: "now" | "ahead" | "round" };

/** How soon each kind is built: what was asked for now first, a new round's changes last. */
const rank = (why: Queued["why"]) => (why === "now" ? 0 : why === "ahead" ? 1 : 2);

const keyOf = (t: Target) => `${t.project.mainPath}|${t.item.id}|${t.item.baseCommit}|${t.item.range.start}|${t.item.newText.length}`;

export class PreviewPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private current: Target | undefined;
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
        this.dropAhead(); // nothing to build ahead for while it's closed
      });
      this.panel.webview.onDidReceiveMessage((m) => {
        if (m?.type === "setup" && this.current) void this.setup(this.current.project).then(() => this.refresh());
        if (m?.type === "extras" && this.current) void this.extras(this.current.project).then(() => this.refresh());
        if (m?.type === "root" && this.current) void this.chooseRoot(this.current);
        if (m?.type === "page" && this.current && Number.isInteger(m.n) && m.n >= 1) void this.sendPage(m.version, m.n);
      });
    }
    this.follow(t);
  }

  /**
   * Stet couldn't tell which document `t`'s file is in: the reviewer picks one of those it found,
   * kept as the project's document (preview.rootFile), and the previews are built again.
   */
  private async chooseRoot(t: Target): Promise<void> {
    const r = this.results.get(keyOf(t));
    const docs = r?.status === "unavailable" ? (r.documents ?? []) : [];
    if (!docs.length) return;
    const pick = await vscode.window.showQuickPick(
      docs.map((d) => ({ label: d })),
      { title: `The document to compile for previews of ${t.item.file}`, placeHolder: "Used whenever a file doesn't say which document it belongs to" },
    );
    if (!pick) return;
    try {
      await t.project.stet.setPreviewRoot(pick.label);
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

  /** Show `t` if the panel is open (the selection moved). */
  follow(t: Target): void {
    if (!this.panel) return;
    // The cursor moving within the same change: nothing to redraw or build.
    if (this.current && keyOf(this.current) === keyOf(t)) return;
    this.current = t;
    this.render();
    // The selection overtakes what was built ahead for the change before (performance review 27bf2c8, 4).
    this.dropAhead();
    this.request(t, { why: "now", pages: true });
    for (const n of this.next(t, 2)) this.request(n, { why: "ahead", pages: true });
  }

  /** Forget results (after setting previews up, or when the project changed under them). */
  refresh(): void {
    this.results.clear();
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
        const { t, key, pages } = q;
        this.active = { key, pages };
        let r: PanelResult;
        try {
          r = await (this.rendering?.applies(t) ? this.rendering.render(t) : t.project.stet.preview(t.item.id, { pages }));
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
    const t = this.current;
    const r = t && this.results.get(keyOf(t));
    if (!t || !this.panel || r?.status !== "ready" || !r.pages || (version !== "after" && version !== "before")) return;
    const got = await t.project.stet.previewPage(r.pages.base, r.pages.key, version, n).catch(() => null);
    if (!this.panel || this.current !== t) return;
    if (!got || !inPreviewCache(t.project, got.file)) return void this.panel.webview.postMessage({ type: "page", version, n, error: true });
    const src = `${this.panel.webview.asWebviewUri(vscode.Uri.file(got.file))}`;
    void this.panel.webview.postMessage({ type: "page", version, n, src, width: got.width, height: got.height });
  }

  private render(): void {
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
      const images = (root: string) => (path: string) => {
        const file = path.startsWith("/") ? join(root, path) : join(root, dirname(t.item.file), path);
        const rel = relative(root, file);
        return rel.startsWith("..") || isAbsolute(rel) ? null : `${w.asWebviewUri(vscode.Uri.file(file))}`;
      };
      r = { ...r, before: localImages(r.before, images(trees.before)), after: localImages(r.after, images(trees.after)) };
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
