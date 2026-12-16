/** Stet for VS Code (spec §12.2): review panel, in-editor review, threads and setup without a command line. */

import { closeSync, openSync, readSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CliCommand,
  doctor,
  foldPath,
  type Item,
  isLiveItem,
  parseId,
  pathExists,
  plural,
  SHARE_MODES,
  type ShareMode,
  STORE_SCHEMA,
  Stet,
} from "@stet/core";
import * as vscode from "vscode";
import type { ChangeAction } from "./actions.js";
import { announce } from "./announce.js";
import { AgentCommands } from "./commands/agents.js";
import { DIFF_SCHEME, Navigation } from "./commands/navigation.js";
import { NoteCommands } from "./commands/notes.js";
import { ReviewCommands } from "./commands/review.js";
import { ViewOptions } from "./commands/view.js";
import { Threads } from "./comments.js";
import type { El } from "./common.js";
import { DiffContent, EditorIntegration, fixScope, type Host, inlineNoticeLeft, inlineProblems, Locator, leaveInlineNotice } from "./editor.js";
import { EDIT_SCHEME, EditFiles } from "./edits.js";
import { clearOutput, errorText, output, warn } from "./log.js";
import {
  behindAgents,
  CANCELLED,
  type Cancelled,
  type CommandTarget,
  chooseTarget,
  commandTarget,
  filterFor,
  firstRounds,
  isCancelled,
  type PanelFilter,
  projectOfQuery,
  type TreeMode,
  TreeModel,
  type TreeView,
} from "./model.js";
import { inPreviewCache, PreviewPanel, previewPlace } from "./preview.js";
import { isRendered, PreviewCommands } from "./previews.js";
import { Project } from "./project.js";
import { LastReviewed } from "./resume.js";
import { REVIEW_SCHEME, ReviewFiles, type ReviewHost } from "./review.js";
import { itemLabel, statusView } from "./rows.js";
import { cliCommand, installCli, isManaged } from "./runtime.js";
import { saveDocuments } from "./save.js";
import { GROUP_BY, LONG_MODES, NEW_TEXT_STYLES, PREVIEW_PLACES, setting, type Toggle } from "./settings.js";
import { SetupWizard } from "./setup.js";
import { changeAt, changesAt, esc, noLinks, oneLine } from "./text.js";
import { ReviewTree } from "./tree.js";
import { UndoStack } from "./undo.js";
import { UnreadReplies } from "./unread.js";

const HOVER_WIDTH = 520;
const pngSizes = new Map<string, { width: number; height: number }>();
/** The hover size of a preview image: its width fixed, its height from the PNG's header. */
function hoverSize(file: string): string {
  if (!pngSizes.has(file)) {
    let size: { width: number; height: number } | null = null;
    try {
      const fd = openSync(file, "r");
      try {
        const b = Buffer.alloc(24);
        // PNG: an 8-byte signature, then the IHDR chunk, whose data start with width and height.
        if (readSync(fd, b, 0, 24, 0) === 24 && b.toString("latin1", 12, 16) === "IHDR") size = { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
      } finally {
        closeSync(fd);
      }
    } catch {
      // Not there (yet): the width alone, as before.
    }
    if (pngSizes.size > 500) pngSizes.clear();
    if (size) pngSizes.set(file, size); // not there yet: looked at again next time
  }

  const s = pngSizes.get(file);
  return s && s.width > 0 ? `width=${HOVER_WIDTH},height=${Math.round((HOVER_WIDTH * s.height) / s.width)}` : `width=${HOVER_WIDTH}`;
}

/**
 * The extension's hub: its projects, views and the helpers every part uses (which change a
 * command acts on, running an operation and refreshing). The parts (the panel, undo, previews,
 * setup and the commands) are its fields.
 */
export class StetExtension implements Host, vscode.Disposable {
  readonly panel = new ReviewTree(this);
  readonly replies = new UnreadReplies(this);
  readonly undos = new UndoStack(this);
  readonly last: LastReviewed;
  readonly previews = new PreviewCommands(this);
  readonly setupWizard = new SetupWizard(this);
  readonly reviewing = new ReviewCommands(this);
  readonly notes = new NoteCommands(this);
  readonly navigation = new Navigation(this);
  readonly agents = new AgentCommands(this);
  readonly view = new ViewOptions(this);

  projects = new Map<string, Project>();
  models = new Map<string, TreeModel>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  readonly tree: vscode.TreeView<El>;

  /** Decided changes, by round (the Review panel shows only open ones). */
  private readonly history: vscode.TreeView<El>;
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  readonly output = output();
  readonly locator: Locator;

  /** PDF previews: built in the background, shown when ready. */
  readonly preview: PreviewPanel;

  /** Review documents: a file with all its pending changes, editable (see review.ts). */
  readonly review: ReviewFiles;

  /** Editors for one change's wording (see edits.ts). */
  readonly edits: EditFiles;

  /** The read-only documents of the plain diffs (`stet-diff:`), told when what they show changes. */
  readonly diffContent = new DiffContent((u) => this.navigation.diffSide(u));
  private previewFollow: NodeJS.Timeout | undefined;
  private disposables: vscode.Disposable[] = [];

  constructor(readonly ctx: vscode.ExtensionContext) {
    this.replies.seen = { ...(ctx.workspaceState.get<Record<string, number>>(UnreadReplies.SEEN) ?? {}) };
    this.last = new LastReviewed(this);
    this.locator = new Locator(this);
    const host: ReviewHost = {
      project: (key) => this.projects.get(key),
      model: (p) => this.model(p),
      previews: () => previewPlace() !== "off",
      hover: (p, item, route) => this.hoverFor?.(p, item, route),
    };
    this.review = new ReviewFiles(host);
    this.edits = new EditFiles(host);
    this.preview = new PreviewPanel(
      (p) => this.previews.setupPreview(p),
      (t, n) => {
        const live = this.panel.itemsInOrder().filter((e) => e.project === t.project && e.node?.type === "item" && isLiveItem(e.node.item));
        const i = live.findIndex((e) => e.node?.type === "item" && e.node.item.id === t.item.id);
        return live.slice(i + 1, i + 1 + n).map((e) => ({ project: e.project, item: (e.node as { item: Item }).item }));
      },
      (p) => this.previews.installExtras(p),
      (p, missing) => void this.previews.offerExtras(p, missing),
      ctx.extensionUri,
      { applies: (t) => isRendered(t.project, t.item), render: (t) => this.previews.renderMarkdown(t) },
      // A change picked in the whole document's view: shown in its file, the focus left on the preview.
      (p, id) => void this.navigation.showItem({ path: p.mainPath, id }, true),
    );
    // Several changes can be selected (Ctrl/Shift+click) and accepted or rejected together.
    this.tree = vscode.window.createTreeView("stet.review", { treeDataProvider: this.panel, showCollapseAll: true, canSelectMany: true });
    this.history = vscode.window.createTreeView("stet.history", {
      showCollapseAll: true,
      treeDataProvider: {
        onDidChangeTreeData: this.panel.historyChanged.event,
        getChildren: (el?: El) => this.panel.childrenOf(el, "history"),
        getTreeItem: (el: El) => this.panel.treeItemOf(el, "history"),
        getParent: (el: El) => this.panel.getParent(el),
      },
    });
    this.status.command = "stet.review.focus";
    this.disposables.push(
      this.tree,
      this.history,
      this.panel.historyChanged,
      this.status,
      this.undos.undoButton,
      this.replies.button,
      this.output,
      this.tree.onDidChangeSelection((e) => {
        const el = e.selection[0];
        if (e.selection.length === 1 && el?.node?.type === "item" && isLiveItem(el.node.item) && !this.panel.selectedByStet(el))
          void this.navigation.showItem(el, true);
      }),
      this.tree.onDidChangeVisibility((e) => {
        if (e.visible) void this.panel.shown().catch((err) => warn("Showing the first proposal", err));
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.discover()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("stet.runtime")) void this.applyRuntime();
        if (e.affectsConfiguration("stet.groupBy") || e.affectsConfiguration("stet.historyRoundsPerFile")) {
          this.olderShown.clear();
          this.panel.treeChanged.fire(undefined);
          this.panel.historyChanged.fire(undefined);
        }
        if (e.affectsConfiguration("workbench.colorCustomizations") || e.affectsConfiguration("workbench.colorTheme")) void this.view.updateHighlightContext();
        // Settings that can hide inline proposals: checked again, and a notice may come again.
        if (e.affectsConfiguration("editor.inlayHints") || e.affectsConfiguration("editor.wordWrap") || e.affectsConfiguration("stet.newTextStyle")) {
          this.inlineAsked.clear();
          this.checkActiveInline();
        }
        // Only the projects whose setting changed: in a multi-root workspace each folder has its own.
        for (const p of this.projects.values()) if (e.affectsConfiguration("stet.shareEdits", vscode.Uri.file(p.mainPath))) void this.applyShareMode(p, true);
      }),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused) for (const p of this.projects.values()) p.scheduleRefresh(0);
      }),
      vscode.workspace.onDidCloseTextDocument((d) => this.locator.forget(d)),
      this.preview,
      this.review,
      this.edits,
      vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, this.diffContent),
      // The diff's left side (your text, read-only) follows your edits.
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.scheme !== "file" || !e.contentChanges.length) return;
        for (const d of vscode.workspace.textDocuments) {
          if (
            d.uri.scheme === DIFF_SCHEME &&
            new URLSearchParams(d.uri.query).get("side") === "current" &&
            this.navigation.currentOf(d.uri)?.toString() === e.document.uri.toString()
          )
            this.diffContent.fire(d.uri);
        }
      }),
      vscode.window.onDidChangeActiveTextEditor((ed) => {
        if (ed) void this.checkInline(ed.document);
        if (ed) void this.view.offerContrastStyle(ed.document.uri);
        void this.reviewing.updateFileContext();
      }),
      vscode.window.onDidChangeActiveColorTheme(() => {
        const uri = vscode.window.activeTextEditor?.document.uri;
        if (uri) void this.view.offerContrastStyle(uri);
      }),
      // Which the user chose last, a change in the panel or a place in a file: commands from the
      // palette act on that one.
      this.tree.onDidChangeSelection((e) => {
        if (!this.panel.selectedByStet(e.selection[0])?.keepPick) this.lastPick = "panel";
        if (e.selection[0]) this.panel.lastSelected = e.selection[0];
      }),
      // The preview follows the change under the cursor while it is open.
      vscode.window.onDidChangeTextEditorSelection((e) => {
        if (e.textEditor.document.uri.scheme !== "output") this.lastPick = "editor";
        if (!this.preview.visible) return;
        clearTimeout(this.previewFollow);
        this.previewFollow = setTimeout(async () => {
          const p = this.projectFor(e.textEditor.document.uri);
          const pos = e.textEditor.selection.active;
          const hit = p && (await this.locator.locate(e.textEditor.document)).find((l) => l.range.contains(pos));
          if (p && hit) this.preview.follow({ project: p, item: hit.item });
        }, 300);
      }),
      vscode.workspace.onDidSaveTextDocument((d) => this.projectFor(d.uri)?.scheduleChecks()),
    );
    const ages = setInterval(() => this.panel.refreshAges(), 5 * 60_000);
    this.disposables.push(new vscode.Disposable(() => clearInterval(ages)));
  }

  // -------------------------------------------------------------------------
  // Projects

  async discover(): Promise<void> {
    const found = new Map<string, Stet>();
    this.agentOf = null;
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      const loc = await Stet.locate(f.uri.fsPath).catch(() => null); // not a git repository
      if (!loc) continue;
      // Agent workspaces are for the agent; review happens in the project window. The panel
      // says so, rather than "not set up".
      if (loc.agentWorkspace) {
        this.agentOf ??= loc.mainPath;
        continue;
      }
      try {
        const stet = await Stet.open(f.uri.fsPath, loc);
        found.set(foldPath(stet.mainPath), stet);
      } catch (e) {
        // Not set up is no failure: the panel offers setup.
        if (await pathExists(join(loc.commonDir, "stet", "state.json"))) warn(`Opening ${loc.mainPath}`, e);
      }
    }
    for (const [key, p] of this.projects) {
      if (!found.has(key)) {
        p.dispose();
        this.projects.delete(key);
      }
    }
    for (const [key, stet] of found) {
      if (this.projects.has(key)) continue;
      const p = new Project(stet);
      this.projects.set(key, p);
      p.onDidChange(() => this.onProjectChanged());
      p.startWatching();
      await this.ensureRuntime(p).catch((e) => warn(`Runtime setup for ${p.mainPath}`, e));
      await this.applyShareMode(p, false);
      await p.refresh().catch((e) => warn(`Loading ${p.mainPath}`, e));
      void this.previews.checkPreviews(p);
    }
    await this.onProjectChanged();
  }

  /** Notices of hidden proposals shown in this window (not again until a setting they're about changes). */
  private readonly inlineAsked = new Set<string>();

  /**
   * Settings that hide inline proposals in a project file: say so, with a fix for that language,
   * once there are proposals in it to hide. Checked when the file gets focus, when proposals arrive
   * while it has it, and when the settings change; it was checked on focus only, so a proposal
   * arriving in the open file stayed hidden without a word (interop review v0.24.0).
   */
  private async checkInline(doc: vscode.TextDocument): Promise<void> {
    const project = this.projectFor(doc.uri);
    if (!project || !setting("inlineChanges")) return;
    const problems = inlineProblems(doc);
    if (!problems.length || !(await this.locator.locate(doc)).some((l) => l.item.newText.trim())) return;
    for (const p of problems) {
      const memo = `${p.key}:${doc.languageId}`;
      if (inlineNoticeLeft(this.ctx.globalState, p.key, doc.languageId) || this.inlineAsked.has(memo)) continue;
      this.inlineAsked.add(memo);
      // Where the value in effect comes from: a fix in the user's settings is no fix if the workspace sets it.
      const cfg = () => vscode.workspace.getConfiguration("editor", { uri: doc.uri, languageId: doc.languageId });
      const scope = fixScope(cfg().inspect(p.setting));
      const fix = `Fix for ${doc.languageId} files`;
      const leave = "Leave it";
      const pick = await vscode.window.showInformationMessage(`Stet: ${p.message} The fix sets it to “${p.value}” in ${scope.name}.`, fix, leave);
      if (pick === leave) await leaveInlineNotice(this.ctx.globalState, p.key, doc.languageId);
      if (pick !== fix) continue;
      const target = {
        global: vscode.ConfigurationTarget.Global,
        workspace: vscode.ConfigurationTarget.Workspace,
        workspaceFolder: vscode.ConfigurationTarget.WorkspaceFolder,
      }[scope.target];
      try {
        await cfg().update(p.setting, p.value, target, true);
      } catch (e) {
        void vscode.window.showErrorMessage(`Stet couldn't change editor.${p.setting} in ${scope.name}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      // Whether it took effect for this file.
      const now = cfg().get(p.setting);
      if (now !== p.value)
        void vscode.window.showWarningMessage(
          `Stet set editor.${p.setting} for ${doc.languageId} files in ${scope.name}, but it is still “${String(now)}” for ${vscode.workspace.asRelativePath(doc.uri)}. Look for it in your settings (Preferences: Open Settings).`,
        );
    }
  }

  /** `checkInline` for the file in the active editor. */
  private checkActiveInline(): void {
    const ed = vscode.window.activeTextEditor;
    if (ed && ed.document.uri.scheme === "file") void this.checkInline(ed.document);
  }

  /** A change's hover as in the file (set once the editor integration exists). */
  hoverFor?: (p: Project, item: Item, route: (a: ChangeAction) => ChangeAction) => vscode.MarkdownString;

  /** The PDF preview for a change's hover: the image once built, else a note while it builds. */
  previewHover(p: Project, item: Item): string | undefined {
    const place = previewPlace();
    if ((place !== "hover" && place !== "both") || item.kind !== "modify" || !p.pdfPreview(item.file)) return undefined;
    const t = { project: p, item };
    const r = this.preview.peek(t);
    if (!r) {
      this.preview.prefetch(t);
      return "*PDF preview: building… hover again in a moment.*";
    }
    if (r.status === "ready") {
      if (!inPreviewCache(p, r.after.file)) return undefined;
      return [
        `**PDF**, page ${r.after.page}${r.note ? ` · *${esc(r.note)}*` : ""}`,
        ...(r.warning ? [`⚠ ${esc(r.warning.message)}`] : []),
        // A fixed size: the image is rendered sharp enough to zoom in the panel, far wider than a
        // hover; and with its height known up front, the hover doesn't change size when it loads.
        `![PDF preview of ${esc(item.id)}](${vscode.Uri.file(r.after.file).toString()}|${hoverSize(r.after.file)})`,
      ].join("\n\n");
    }
    if (r.status === "failed")
      return `⚠ *${esc(r.message)}* The ${esc(r.typesetter ?? "build")} error is in *Preview in PDF*${r.missing?.action ? `, with the offer to install ${esc(r.missing.action.label)}` : ""}.`;
    return undefined; // no spot on the page, or previews unavailable (said once, elsewhere)
  }

  /** Point agents' tools at the CLI bundled with this extension, unless another `stet` is configured and present. */
  private async ensureRuntime(p: Project): Promise<void> {
    const bundled = await this.bundledCli((await p.stet.config()).cli, p.storeRoot);
    if (!bundled) return;
    const { cli, script } = bundled;
    if (await p.stet.setCli(cli)) {
      const runner = cli.env?.ELECTRON_RUN_AS_NODE ? "VS Code's runtime" : "Node.js";
      this.output.appendLine(`Agent workspaces of ${p.name} now run ${script} with ${runner} (${cli.command}).`);
      announce(`$(check) Stet: agents of ${p.name} now use ${runner}`, 5000);
    }
  }

  /**
   * This extension's CLI, installed in the store, for agents' tools to run; null to keep the one
   * configured: another `stet` the user set up, which is present.
   */
  async bundledCli(current: CliCommand | undefined, storeRoot: string): Promise<{ cli: CliCommand; script: string } | null> {
    const present = !!current && (await pathExists(current.command)) && (await Promise.all(current.args.slice(0, 1).map(pathExists))).every(Boolean);
    if (current && present && !isManaged(current, storeRoot)) return null;
    // Nothing into a store a newer Stet changed the format of (release readiness v1).
    const schema = await readFile(join(storeRoot, "state.json"), "utf8").then(
      (t) => (JSON.parse(t) as { schema?: unknown }).schema,
      () => undefined,
    );
    if (typeof schema === "number" && schema > STORE_SCHEMA) return null;
    const script = await installCli(this.ctx.asAbsolutePath("dist/stet.mjs"), storeRoot);
    return { cli: await cliCommand(setting("runtime"), script), script };
  }

  /**
   * Write `stet.shareEdits` to the project's Stet config, which the agents' `stet` reads too.
   * On startup only a value the user set: the default must not override `stet share <mode>`.
   */
  private async applyShareMode(p: Project, changed: boolean): Promise<void> {
    const conf = vscode.workspace.getConfiguration("stet", vscode.Uri.file(p.mainPath));
    const i = conf.inspect<ShareMode>("shareEdits");
    const set = i?.workspaceFolderValue ?? i?.workspaceValue ?? i?.globalValue;
    if (!changed && set === undefined) return;
    await this.run(p, async () => {
      if (await p.stet.setShareEdits(setting("shareEdits", vscode.Uri.file(p.mainPath)))) p.scheduleRefresh(0);
    });
  }

  async onProjectChanged(): Promise<void> {
    this.replies.baselineSeen();
    this.models.clear();
    this.panel.lines.clear();
    this.panel.lineBatches.clear();
    const all = [...this.projects.values()];
    const snaps = all.map((p) => p.snapshot);
    // Yours to review: changes waiting for the agent's revision don't count.
    const pending = snaps.reduce((n, s) => n + s.items.filter((i) => i.status === "pending").length, 0);
    const uncommitted = snaps.reduce((n, s) => n + s.uncommitted.length, 0);
    const sync = snaps.flatMap(behindAgents);
    const unshared = all.filter((p) => p.snapshot.unshared).map((p) => p.name);
    const missing = all.flatMap((p) => p.snapshot.missing.map((m) => ({ ...m, project: p.name })));
    // Shown only when something is wrong: accepted changes agents would never see.
    this.panel.missingMessage = missing.length
      ? `⚠ Agents don't get accepted ${missing.map((m) => m.id).join(", ")} (${missing[0]!.reason}${missing.length > 1 ? ", …" : ""}). ` +
        "Finish the review, or share your edits, to pass them on."
      : undefined;
    this.panel.showPanelMessage();
    // Redraw first: selecting the next change waits for the tree, not for the context keys.
    this.panel.treeChanged.fire(undefined);
    void this.review.refresh();
    void this.edits.refresh();
    // A draft saved for the change the preview shows: it is built again with that wording.
    this.preview.recheck();
    // New proposals in the file in front: hidden ones are said so now, not at the next focus.
    this.checkActiveInline();
    for (const d of vscode.workspace.textDocuments) if (d.uri.scheme === DIFF_SCHEME) this.diffContent.fire(d.uri);
    void this.reviewing.updateFileContext();
    this.panel.historyChanged.fire(undefined);
    this.changed.fire();
    this.tree.badge = pending ? { value: pending, tooltip: `${plural(pending, "proposed change")} to review` } : undefined;
    if (all.length) {
      const fresh = all.reduce((n, p) => n + this.replies.unreadOf(p, () => true), 0);
      const view = statusView({
        pending,
        unread: fresh,
        uncommitted,
        behind: sync,
        unshared,
        missing,
        projects: all.map((p) => ({
          name: p.name,
          pending: p.snapshot.items.filter((i) => i.status === "pending").length,
          uncommitted: p.snapshot.uncommitted.length,
        })),
      });
      this.status.text = view.text;
      this.status.tooltip = view.tooltip;
      this.status.accessibilityInformation = { label: view.spoken, role: "button" };
      this.status.show();
      this.replies.showButton(fresh);
    } else {
      this.status.hide();
      this.replies.showButton(0);
    }
    const context: [string, boolean][] = [
      ["stet.active", all.length > 0],
      ["stet.previews", [...this.projects.values()].some((p) => !this.previews.noPreviews.has(foldPath(p.mainPath)))],
      ["stet.agentWorkspace", !all.length && !!this.agentOf],
      ["stet.hasAgents", snaps.some((s) => s.agents.some((a) => a.state === "active"))],
      ["stet.uncommitted", uncommitted > 0],
      ["stet.unshared", unshared.length > 0],
      ["stet.openNotes", snaps.some((s) => s.notes.some((n) => n.state === "open"))],
    ];
    await Promise.all(context.map(([k, v]) => vscode.commands.executeCommand("setContext", k, v)));
    this.newRounds();
  }

  /** The rounds of each project seen so far, by project key: to tell when a new one arrives. */
  private readonly seenRounds = new Map<string, Set<string>>();

  /**
   * Rounds that just arrived, not those there when the window opens: an agent's first one is shown
   * in the list, and the PDF previews of the first changes are built, in the panel's order, after
   * whatever the reviewer asked for (setting stet.previewsAhead).
   */
  private newRounds(): void {
    const ahead = setting("previewsAhead");
    for (const p of this.projects.values()) {
      if (!p.loaded) continue;
      const key = foldPath(p.mainPath);
      const ids = p.snapshot.changesets.map((c) => c.id);
      const seen = this.seenRounds.get(key);
      this.seenRounds.set(key, new Set(ids));
      const fresh = seen ? ids.filter((id) => !seen.has(id)) : [];
      const first = firstRounds(p.snapshot.changesets, fresh);
      if (first.length) void this.panel.showFirst(p, first).catch((e) => warn("Showing the first proposal", e));
      if (!fresh.length || !ahead || previewPlace() === "off") continue;
      const wanted = this.panel
        .itemsInOrder()
        .flatMap((e) => (e.project === p && e.node?.type === "item" ? [e.node.item] : []))
        .filter((i) => fresh.includes(i.changeset) && i.status === "pending" && i.kind === "modify" && p.pdfPreview(i.file))
        .slice(0, ahead);
      for (const item of wanted) this.preview.prebuild({ project: p, item });
    }
  }

  projectFor(uri: vscode.Uri): Project | undefined {
    return [...this.projects.values()].find((p) => p.relPath(uri) !== null);
  }

  model(p: Project, mode: TreeMode = "review"): TreeModel {
    const key = `${mode}|${p.mainPath}`;
    let m = this.models.get(key);
    if (!m)
      this.models.set(
        key,
        (m = new TreeModel(
          p.snapshot,
          mode,
          mode === "review" ? filterFor(this.panel.filter, p.mainPath) : null,
          p.profile,
          p.effect,
          () => this.treeView(p),
          p.pdfPreview,
        )),
      );
    return m;
  }

  /** History by file: the extra rounds each file shows after *Show older rounds*, by project, agent and file. */
  private olderShown = new Map<string, number>();

  /** How the trees group changes (stet.groupBy, stet.historyRoundsPerFile). */
  treeView(p: Project): TreeView {
    const per = setting("historyRoundsPerFile");
    return {
      groupBy: setting("groupBy"),
      roundsPerFile: per,
      more: (agent, file) => this.olderShown.get(`${p.mainPath}|${agent}|${file}`) ?? 0,
    };
  }

  /** *Show older rounds* on a file in History: that file shows as many rounds more. */
  showOlderRounds(arg: unknown): void {
    const el = arg as El | undefined;
    if (el?.node?.type !== "older") return;
    const key = `${el.project.mainPath}|${el.node.agent.id}|${el.node.file}`;
    this.olderShown.set(key, (this.olderShown.get(key) ?? 0) + el.node.rounds);
    this.panel.historyChanged.fire(undefined);
  }

  /** Select a decided change in the History view, opening it; not one among rounds it doesn't show (stet.historyRoundsPerFile). */
  async revealInHistory(item: Item, project: Project): Promise<void> {
    const find = (el?: El): El | undefined => {
      for (const c of this.panel.childrenOf(el, "history")) {
        if (c.project !== project) continue;
        const hit = c.node?.type === "item" ? (c.node.item.id === item.id ? c : undefined) : find(c);
        if (hit) return hit;
      }
      return undefined;
    };
    const selected = () => {
      const n = this.history.selection[0]?.node;
      return n?.type === "item" && n.item.id === item.id && this.history.selection[0]!.project === project;
    };
    // VS Code 1.101 can lose rows' children while it loads a view it opens (fixed in later versions):
    // the change had no row there, and revealing it selected nothing, without an error. A redraw
    // loads them; VS Code reveals only once it is done.
    for (const again of [false, true]) {
      if (again) this.panel.historyChanged.fire(undefined);
      const el = find();
      if (!el) return;
      await this.history.reveal(el, { select: true, focus: false }).then(undefined, (e: unknown) => warn("Showing a change in History", e));
      // VS Code reports the selection a moment later.
      for (let i = 0; i < 10 && !selected(); i++) await new Promise((r) => setTimeout(r, 20));
      if (selected()) return;
    }
  }

  allProjects(): Project[] {
    return [...this.projects.values()];
  }

  // -------------------------------------------------------------------------
  // Targets for commands (tree element, item id from CodeLens/hover, or tree selection / cursor)

  private findItem(id: string): { project: Project; item: Item } | undefined {
    const ed = vscode.window.activeTextEditor;
    const ps = this.allProjects();
    const first = ed ? this.projectFor(ed.document.uri) : undefined;
    for (const p of first ? [first, ...ps.filter((x) => x !== first)] : ps) {
      const item = this.model(p).item(id);
      if (item) return { project: p, item };
    }
    return undefined;
  }

  /** The row a command acts on (see `CommandTarget`); undefined also when "which one?" was cancelled. */
  async target(arg: unknown): Promise<El | undefined> {
    const t = await this.resolve(commandTarget<El>(arg));
    return isCancelled(t) ? undefined : t;
  }

  private async resolve(t: CommandTarget<El>): Promise<El | Cancelled | undefined> {
    switch (t.kind) {
      case "ref": {
        // Resolve strictly within the given project.
        const p = this.projects.get(foldPath(t.ref.path));
        if (!p) return undefined;
        const model = this.model(p);
        const ref = parseId(t.ref.id);
        if (ref.kind === "part") {
          const owner = model.group(ref.group);
          return owner?.parts?.[ref.index] ? { project: p, node: { type: "part", group: owner, index: ref.index } } : undefined;
        }
        if (ref.kind === "group") {
          const group = model.group(ref.id);
          return group && { project: p, node: { type: "group", group } };
        }
        const item = model.item(t.ref.id);
        return item && { project: p, node: { type: "item", item, parent: "" } };
      }
      // A key pressed in the panel or in History: that view's selection, whatever else was picked last.
      case "view":
        return t.view === "panel" ? this.panel.panelSelection() : this.history.selection[0];
      case "id": {
        const ref = parseId(t.id);
        if (ref.kind === "group") {
          for (const p of this.allProjects()) {
            const group = this.model(p).group(ref.id);
            if (group) return { project: p, node: { type: "group", group } };
          }
          return undefined;
        }
        const f = this.findItem(t.id);
        return f && { project: f.project, node: { type: "item", item: f.item, parent: "" } };
      }
      case "row":
        return t.row;
      case "none":
        return chooseTarget(this.tree.visible ? this.panel.panelSelection() : undefined, this.lastPick, () => this.atCursor());
    }
  }

  /**
   * The change under the cursor of the active editor. In Stet's own editors (a review's editable
   * diff, a change's editor) that change or none: falling back to the list's selection there
   * accepted another change than the one the cursor was in (usability review v0.25.0, P1).
   */
  private async atCursor(): Promise<El | Cancelled | undefined> {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return undefined;
    const uri = ed.document.uri;
    if (uri.scheme === REVIEW_SCHEME || uri.scheme === EDIT_SCHEME) {
      let hits: { project: Project; item: Item }[] = [];
      try {
        if (uri.scheme === REVIEW_SCHEME) hits = this.review.itemsAt(ed.document, ed.selection.active);
        else {
          const t = this.edits.target(uri);
          if (t.item) hits = [{ project: t.project, item: t.item }];
        }
      } catch {
        hits = [];
      }
      if (hits.length)
        return this.whichOne(
          hits[0]!.project,
          hits.map((h) => h.item),
        );
      void vscode.window.showInformationMessage(
        "The cursor isn't in a proposed change. Put it in one (its Accept row is above it), or select one in the Stet panel and run the command from there.",
      );
      return CANCELLED;
    }
    const p = this.projectFor(uri);
    if (!p) return undefined;
    const located = await this.locator.locate(ed.document);
    const several = changesAt(located, ed.selection.active);
    if (several.length)
      return this.whichOne(
        p,
        several.map((l) => l.item),
      );
    const hit = changeAt(located, ed.selection.active);
    return hit && { project: p, node: { type: "item", item: hit.item, parent: "" } };
  }

  /** One of the changes at the cursor: the only one, or the one the user picks (Escape: `CANCELLED`). */
  private async whichOne(p: Project, items: Item[]): Promise<El | Cancelled> {
    if (items.length === 1) return { project: p, node: { type: "item", item: items[0]!, parent: "" } };
    const pick = await vscode.window.showQuickPick(
      // The full id: the label's number is the change's within its round, so 2.1 showed as "1".
      items.map((item) => ({
        label: `${item.id}: ${itemLabel(item, this.model(p).get).replace(/^\S+\s+/, "")}`,
        description: item.agent,
        detail: `${item.id}: “${oneLine(item.oldText, 50)}” → “${oneLine(item.newText, 50)}”`,
        item,
      })),
      { title: "The cursor is in several proposed changes: which one?" },
    );
    return pick ? { project: p, node: { type: "item", item: pick.item, parent: "" } } : CANCELLED;
  }

  /** The project folder, when this window's folder is an agent's workspace of it (and no project is open). */
  agentOf: string | null = null;

  /** Open the project an agent workspace belongs to, in a new window. */
  async openAgentProject(): Promise<void> {
    if (!this.agentOf) return void vscode.window.showInformationMessage("This window has no agent workspace of a Stet project.");
    await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(this.agentOf), { forceNewWindow: true });
  }

  /** Whether the user last picked a change in the panel or moved in a file (see `target`). */
  private lastPick: "panel" | "editor" = "panel";

  async targetItem(arg: unknown): Promise<{ project: Project; item: Item } | undefined> {
    const target = commandTarget<El>(arg);
    let t = await this.resolve(target);
    if (isCancelled(t)) return undefined;
    // From the palette or a key binding, with a round or group selected in the panel: the change
    // under the cursor.
    if (t?.node?.type !== "item" && target.kind === "none") {
      const here = await this.atCursor();
      if (isCancelled(here)) return undefined;
      t = here ?? t;
    }
    if (t?.node?.type === "item") return { project: t.project, item: t.node.item };
    void vscode.window.showInformationMessage("Select a proposed change in the Stet panel, or put the cursor on one.");
    return undefined;
  }

  /** The unsaved text of open, modified documents for `files`, by file. */
  unsavedTexts(p: Project, files: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const d of vscode.workspace.textDocuments) {
      const rel = p.relPath(d.uri);
      if (rel && files.includes(rel) && d.isDirty) out[rel] = d.getText();
    }
    return out;
  }

  /**
   * Save unsaved wording for `ids` (their change tabs) and `files` (their Review-file tabs): it
   * becomes the changes' wording, as a save would. False if a save failed (it said why).
   */
  async saveWording(p: Project, ids: string[], files: string[]): Promise<boolean> {
    const of = (uri: vscode.Uri) => this.projects.get(foldPath(projectOfQuery(uri.query)));
    for (const d of vscode.workspace.textDocuments) {
      if (!d.isDirty || of(d.uri) !== p) continue;
      const mine =
        (d.uri.scheme === REVIEW_SCHEME && files.includes(ReviewFiles.fileOf(d.uri))) ||
        (d.uri.scheme === EDIT_SCHEME && ids.some((id) => id.toUpperCase() === EditFiles.idOf(d.uri).toUpperCase()));
      if (mine && !(await d.save())) return false;
    }
    return true;
  }

  /** Save open, modified documents for `files` (without: all of the project's); throws if one isn't saved (`saveDocuments`). */
  async saveFiles(p: Project, files?: readonly string[]): Promise<void> {
    await saveDocuments(vscode.workspace.textDocuments, (d) => p.relPath(d.uri), files);
  }

  async run<T>(p: Project | undefined, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e: any) {
      void vscode.window.showErrorMessage(noLinks(e?.message ?? String(e)));
      return undefined;
    } finally {
      await p?.refresh().catch((e) => warn(`Loading ${p.mainPath}`, e));
    }
  }

  // -------------------------------------------------------------------------
  // The project's checks and settings

  async doctor(): Promise<void> {
    const folder = this.allProjects()[0]?.mainPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!folder) return;
    const checks = await doctor(folder);
    const icon = { ok: "✓", warn: "!", error: "✗", info: "·" };
    clearOutput();
    this.output.appendLine(`Stet doctor — ${folder}\n`);
    for (const c of checks) this.output.appendLine(`${icon[c.status]} ${c.name}: ${c.message}${c.fix ? `\n    fix: ${c.fix}` : ""}`);
    this.output.show(true);
  }

  async refresh(): Promise<void> {
    await this.discover();
    await this.applyRuntime();
    await this.refreshWorkspaces();
    await Promise.all(this.allProjects().map((p) => p.refresh()));
  }

  /**
   * Rewrite the active agents' instructions, MCP config and guardrail files, e.g. after an update.
   * Agent sessions read them when they start; running sessions need a restart.
   */
  private async refreshWorkspaces(): Promise<void> {
    const done: string[] = [];
    const failed: string[] = [];
    for (const p of this.allProjects()) {
      const results = await p.stet.refreshWorkspaces().catch((e) => {
        failed.push(`${p.name}: ${e?.message ?? e}`);
        return [];
      });
      for (const r of results) {
        if (r.error) failed.push(`${r.agent}: ${r.error}`);
        else if (r.result) {
          done.push(r.agent);
          const skipped = r.result.skipped.map((s) => `${s.file} (${s.reason})`);
          this.output.appendLine(`Refreshed workspace of ${r.agent}: ${r.result.written.join(", ")}${skipped.length ? `; skipped ${skipped.join(", ")}` : ""}`);
        }
      }
    }
    if (failed.length) {
      for (const f of failed) this.output.appendLine(`Could not refresh agent workspace ${f}`);
      void vscode.window.showWarningMessage(`Stet: could not refresh ${failed.length} agent workspace(s). See the Stet output for details.`);
    } else if (done.length) {
      announce(`$(check) Stet: refreshed ${done.join(", ")}. Restart running agent sessions to load the new instructions.`, 6000);
    }
  }

  /** Re-check how agents run `stet` (after a Refresh or a change of `stet.runtime`). */
  async applyRuntime(): Promise<void> {
    for (const p of this.allProjects()) {
      await this.ensureRuntime(p).catch((e) => void vscode.window.showErrorMessage(`Stet: ${e?.message ?? e}`));
    }
  }

  dispose(): void {
    for (const p of this.projects.values()) p.dispose();
    for (const d of this.disposables) d.dispose();
    this.changed.dispose();
    this.panel.treeChanged.dispose();
  }
}

/** Returned by `activate`, for the integration test (VS Code's commands don't resolve inlay hints). */
export interface TestApi {
  editor: EditorIntegration;
  preview: PreviewPanel;
  tree: ReviewTree;
  threads: Threads;
}

export async function activate(ctx: vscode.ExtensionContext): Promise<TestApi> {
  const ext = new StetExtension(ctx);
  const editor = new EditorIntegration(ext, ext.locator);
  const threads = new Threads(ext, ext.locator, () => ext.allProjects());
  // Arguments are `unknown`: a command can be run from anywhere (a menu, a key, a link, another
  // extension). Targets are read with `commandTarget`; the casts below are for arguments only
  // Stet's own CodeLenses and the comments API pass.
  // A command that fails says why, and the failure is kept in the output channel. Unhandled, VS
  // Code showed only "running the command failed" from the Command Palette, and nothing from menus.
  const reg = (id: string, fn: (...a: unknown[]) => unknown) =>
    ctx.subscriptions.push(
      vscode.commands.registerCommand(id, async (...a: unknown[]) => {
        try {
          return await fn(...a);
        } catch (e) {
          warn(`Command ${id}`, e);
          void vscode.window.showErrorMessage(noLinks(errorText(e)));
          return undefined;
        }
      }),
    );
  // Decisions and moves run one after another. Pressing `a` again before the panel has moved on
  // would otherwise act on the old selection, i.e. the change just accepted.
  let queue: Promise<unknown> = Promise.resolve();
  const inOrder =
    (fn: (...a: unknown[]) => Promise<unknown>) =>
    (...a: unknown[]) =>
      (queue = queue.then(
        () => fn(...a),
        () => fn(...a),
      ));
  ctx.subscriptions.push(ext, editor, threads);
  reg("stet.setup", () => ext.setupWizard.setup());
  reg("stet.importProfile", () => ext.setupWizard.importProfile());
  reg("stet.newAgent", () => ext.agents.newAgent());
  reg("stet.openAgent", (a) => ext.agents.openAgent(a));
  reg("stet.copyAgentPath", (a) => ext.agents.copyAgentPath(a));
  reg("stet.archiveAgent", (a) => ext.agents.archiveAgent(a));
  reg("stet.agentNotify", (a) => ext.agents.agentNotify(a));
  reg("stet.agentNotifyOff", (a) => ext.agents.agentNotify(a));
  reg("stet.agentPing", (a) => ext.agents.agentPing(a));
  reg(
    "stet.undo",
    inOrder((a) => ext.undos.undo(a)),
  );
  reg("stet.preview", (a) => ext.previews.showPreview(a));
  reg("stet.previewAll", (a) => ext.previews.showDocumentPreview(a));
  reg("stet.previewRendered", (a) => ext.previews.showPreview(a));
  reg("stet.openAgentProject", () => ext.openAgentProject());
  reg(
    "stet.undoLast",
    inOrder(() => ext.undos.undoLast()),
  );
  reg("stet.filter", (f) => (f !== undefined ? ext.panel.setFilter(f as PanelFilter | null) : ext.panel.pickFilter()));
  reg("stet.clearFilter", () => ext.panel.setFilter(null));
  reg("stet.reviewFile", (a) => ext.reviewing.reviewFile(a));
  reg(
    "stet.reviewAccept",
    inOrder((u, a) => ext.reviewing.reviewAccept(u as vscode.Uri, a)),
  );
  // Not in order itself: the command it runs is (it would wait for itself).
  reg("stet.reviewRun", (u, c, a) => ext.reviewing.reviewRun(u as string, c as string, a as unknown[] | undefined));
  reg("stet.editSave", (u) => ext.reviewing.editSave(u as string));
  reg("stet.editReset", (u) => ext.reviewing.editReset(u));
  reg("stet.editAccept", (u) => ext.reviewing.editAccept(u));
  ext.hoverFor = (p, item, route) => editor.hoverMarkdown(p, item, route);
  reg("stet.clearDraft", (a) => ext.reviewing.clearDraft(a));
  reg("stet.previewSetup", () => ext.previews.setupPreview());
  // View options: settings you may switch back and forth, from the panel.
  const toggle = (key: Toggle) => () => ext.view.setOption(key, !setting(key));
  reg("stet.toggleDiffProposals", toggle("diffShowsProposals"));
  reg("stet.toggleInlineChanges", toggle("inlineChanges"));
  reg("stet.toggleCodeLens", toggle("codeLens"));
  reg("stet.toggleAutoAdvance", toggle("autoAdvance"));
  for (const v of LONG_MODES) reg(`stet.longChanges.${v}`, () => ext.view.setOption("longChanges", v));
  for (const v of SHARE_MODES) reg(`stet.shareEdits.${v}`, () => ext.view.setOption("shareEdits", v));
  for (const v of PREVIEW_PLACES) reg(`stet.pdfPreviews.${v}`, () => ext.view.setOption("pdfPreviews", v));
  for (const v of NEW_TEXT_STYLES) reg(`stet.newTextStyle.${v}`, () => ext.view.setOption("newTextStyle", v));
  for (const v of GROUP_BY) reg(`stet.groupBy.${v}`, () => ext.view.setOption("groupBy", v));
  reg("stet.historyRoundsPerFile", () => ext.view.pickHistoryRounds());
  reg("stet.showOlderRounds", (a) => ext.showOlderRounds(a));
  reg("stet.acceptFile", (a) => ext.reviewing.decideFile("Accept", a));
  reg("stet.rejectFile", (a) => ext.reviewing.decideFile("Reject", a));
  reg("stet.refresh", () => ext.refresh());
  reg("stet.doctor", () => ext.doctor());
  reg("stet.finishReview", (a) => ext.reviewing.finishReview(a));
  reg("stet.showReplies", () => ext.replies.show());
  reg("stet.resumeReview", () => ext.last.resume());
  reg("stet.shareEdits", () => ext.reviewing.shareEdits());
  reg("stet.toggleHighlight", () => ext.view.setHighlight(!ext.view.highlighted()));
  reg("stet.highlightOn", () => ext.view.setHighlight(true));
  reg("stet.highlightOff", () => ext.view.setHighlight(false));
  reg(
    "stet.accept",
    inOrder((a, all) => ext.reviewing.accept(a, all)),
  );
  reg(
    "stet.acceptOnly",
    inOrder((a) => ext.reviewing.acceptOnly(a)),
  );
  reg("stet.changeActions", (a) => ext.reviewing.changeActions(a));
  reg(
    "stet.reject",
    inOrder((a, all) => ext.reviewing.reject(a, all)),
  );
  reg(
    "stet.edit",
    inOrder((a, all) => ext.reviewing.edit(a, all)),
  );
  reg("stet.comment", (a, all) => ext.reviewing.comment(a, all));
  reg(
    "stet.revise",
    inOrder((a, all) => ext.reviewing.revise(a, all)),
  );
  reg(
    "stet.acceptGroup",
    inOrder((a) => ext.reviewing.acceptAll(a)),
  );
  reg(
    "stet.rejectGroup",
    inOrder((a) => ext.reviewing.rejectAll(a)),
  );
  reg("stet.ungroup", (a) => ext.reviewing.ungroup(a));
  reg("stet.showItem", (a, keepFocus) => ext.navigation.showItem(a, keepFocus === true));
  reg("stet.showDiff", (a, all) => ext.navigation.showDiff(a, all));
  reg(
    "stet.next",
    inOrder(() => ext.panel.step(1)),
  );
  reg(
    "stet.previous",
    inOrder(() => ext.panel.step(-1)),
  );
  reg("stet.replyThread", (r) => ext.notes.replyThread(r as vscode.CommentReply, threads));
  reg("stet.noteForAgent", () => ext.notes.noteForAgent());
  reg("stet.resolveNote", (a) => ext.notes.resolveNote(a));
  reg("stet.sendDraftNote", (t) => ext.notes.sendDraftNote(t as vscode.CommentThread));
  reg("stet.discardDraftNote", (t) => ext.notes.discardDraftNote(t as vscode.CommentThread));
  reg("stet.resolveAllNotes", () => ext.notes.resolveAllNotes());
  reg("stet.reopenNote", (a) => ext.notes.reopenNote(a));
  reg("stet.showNote", (a) => ext.notes.showNote(a));
  await ext.view.updateHighlightContext();
  await ext.discover();
  return { editor, preview: ext.preview, tree: ext.panel, threads };
}

export function deactivate(): void {}
