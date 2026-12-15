/** In-editor review: inline decorations, CodeLens actions, hovers, and diff documents. */

import { type Item, isLiveItem, movesOut } from "@stet/core";
import * as vscode from "vscode";
import { acceptAction, actionRow, type ChangeAction, changeActions, withIcon } from "./actions.js";
import { itemMarkdown } from "./markdown.js";
import type { Ref, TreeModel } from "./model.js";
import type { Project } from "./project.js";
import { moveNote } from "./rows.js";
import { setting } from "./settings.js";
import { ghostText, itemDiff, LineIndex, positionIn, toLf } from "./text.js";

export interface Located {
  item: Item;
  range: vscode.Range;
}

export interface Host {
  projectFor(uri: vscode.Uri): Project | undefined;
  allProjects(): Project[];
  model(p: Project): TreeModel;
  readonly onDidChange: vscode.Event<void>;
  /** The PDF preview of a change as hover Markdown, if previews are shown in hovers (starts building it if needed). */
  previewHover?(p: Project, item: Item): string | undefined;
}

/**
 * Where pending items sit in open documents. Cached per document version and per state of the
 * file's changes: a refresh of the project that leaves them as they were (a note, another file,
 * the watcher) keeps the cache, so the next hover needn't wait for the changes to be located again.
 */
export class Locator {
  private cache = new Map<string, { version: number; sig: string; located: Promise<Located[]> }>();

  constructor(private host: Host) {}

  /**
   * Each file's changes and their signature, per snapshot (its list of items is a new array at
   * every reload): every hover, CodeLens and inlay hint asked, and wrote 1,200 changes out as
   * JSON for it.
   */
  private files = new WeakMap<readonly Item[], Map<string, { inFile: Item[]; sig: string }>>();

  locate(doc: vscode.TextDocument): Promise<Located[]> {
    const key = doc.uri.toString();
    const p = this.host.projectFor(doc.uri);
    const rel = p?.relPath(doc.uri);
    // Locating a change depends on it and on the changes accepted before it in the same file.
    let byFile = p && this.files.get(p.snapshot.items);
    if (p && !byFile) this.files.set(p.snapshot.items, (byFile = new Map()));
    let entry = rel ? byFile?.get(rel) : undefined;
    if (p && rel && !entry) {
      const list = p.snapshot.items.filter((i) => i.kind === "modify" && i.file === rel);
      byFile!.set(rel, (entry = { inFile: list, sig: JSON.stringify(list) }));
    }
    const inFile = entry?.inFile ?? [];
    const sig = entry?.sig ?? "[]";
    const hit = this.cache.get(key);
    if (hit && hit.version === doc.version && hit.sig === sig) return hit.located;
    const located = p ? this.compute(doc, p, inFile.filter(isLiveItem)) : Promise.resolve([]);
    this.cache.set(key, { version: doc.version, sig, located });
    return located;
  }

  private async compute(doc: vscode.TextDocument, p: Project, items: Item[]): Promise<Located[]> {
    if (!items.length) return [];
    const lf = toLf(doc.getText());
    const idx = new LineIndex(lf);
    const out: Located[] = [];
    const where = await p.stet.locateMany(items, lf, p.snapshot.items).catch(() => new Map<string, { span: { start: number; end: number } | null }>());
    for (const item of items) {
      const span = where.get(item.id)?.span;
      if (!span) continue;
      const a = idx.position(span.start);
      const b = idx.position(span.end);
      out.push({ item, range: new vscode.Range(a.line, a.character, b.line, b.character) });
    }
    return out.sort((x, y) => x.range.start.compareTo(y.range.start));
  }

  forget(doc: vscode.TextDocument): void {
    this.cache.delete(doc.uri.toString());
  }
}

/**
 * How proposed text looks as a decoration (word wrap off): Stet's colours, and a border, so that
 * High Contrast themes, which give it no background, don't mark it by colour alone.
 */
export function insertedTextStyle(): vscode.DecorationRenderOptions {
  return {
    after: {
      color: new vscode.ThemeColor("stet.insertedText.foreground"),
      backgroundColor: new vscode.ThemeColor("stet.insertedText.background"),
      border: "1px dashed",
      borderColor: new vscode.ThemeColor("stet.insertedText.border"),
    },
  };
}

/**
 * How much new text is shown inline after a change: `stet.inlineTextLength`, 0 for no limit of
 * Stet's own. Longer text is shortened, and shown in full as `stet.longChanges` says.
 *
 * Without word wrap, long text would run off the screen: 80 characters unless set. With it, the
 * text wraps with the line as VS Code's inlay hints, which VS Code cuts after
 * `editor.inlayHints.maximumLength` characters per line (43 unless set; Stet sets no limit for the
 * file languages of documents, `configurationDefaults` in package.json). Where that limit holds,
 * Stet shortens the text to it itself, so the rest is shown in full instead of cut without a word.
 */
export function inlineMax(uri: vscode.Uri): number {
  const own = setting("inlineTextLength");
  if (!(wraps(uri) && usesHints(uri))) return own > 0 ? own : 80;
  // The document's language decides VS Code's limit: it is set per language.
  const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  const vsLimit = vscode.workspace.getConfiguration("editor", doc ?? uri).get<number>("inlayHints.maximumLength", 43);
  return Math.min(own > 0 ? own : 2000, vsLimit > 0 ? vsLimit : Number.POSITIVE_INFINITY);
}

/**
 * VS Code settings that break inline proposals with word wrap, for a document: they are inlay
 * hints, which VS Code hides unless a key is held. (VS Code's length limit for them is handled by
 * `inlineMax`: text beyond it is shown in full elsewhere.)
 */
export function inlineProblems(doc: vscode.TextDocument): { key: string; message: string; setting: string; value: unknown }[] {
  if (!usesHints(doc.uri)) return [];
  const ed = vscode.workspace.getConfiguration("editor", { uri: doc.uri, languageId: doc.languageId });
  const out: { key: string; message: string; setting: string; value: unknown }[] = [];
  const enabled = ed.get<string>("inlayHints.enabled", "on");
  if (enabled !== "on") {
    out.push({
      key: "enabled",
      message: `VS Code's inline hints are set to “${enabled}” in ${doc.languageId} files (editor.inlayHints.enabled), so proposed text ${enabled === "off" ? "isn't shown" : "only shows while you hold Ctrl+Alt"} with word wrap on.`,
      setting: "inlayHints.enabled",
      value: "on",
    });
  }
  return out;
}

/** What Stet keeps of a notice about hidden proposals: anything with `get` and `update`, as `ExtensionContext.globalState`. */
export type NoticeMemory = { get<T>(key: string): T | undefined; update(key: string, value: unknown): Thenable<void> | Promise<void> };

/**
 * The key of "Leave it" on `key`'s notice for `languageId` files, set only when the user picks it.
 * Versions up to 0.24.0 stored `stet.inlineNotice:…` as soon as the notice appeared, before any
 * answer; read as "Leave it", it kept Tinymist's `inlayHints.enabled: off` hiding proposals in Typst
 * files with no notice at all. That key is no longer read.
 */
const inlineNoticeKey = (key: string, languageId: string) => `stet.inlineNoticeLeft:${key}:${languageId}`;

/** Whether the user chose "Leave it" on the notice of `key` for `languageId` files: then Stet doesn't ask again. */
export function inlineNoticeLeft(memory: NoticeMemory, key: string, languageId: string): boolean {
  return !!memory.get<boolean>(inlineNoticeKey(key, languageId));
}

/** Remember "Leave it" on that notice. */
export function leaveInlineNotice(memory: NoticeMemory, key: string, languageId: string): Thenable<void> | Promise<void> {
  return memory.update(inlineNoticeKey(key, languageId), true);
}

/**
 * Whether the editor of `uri` wraps lines: in its document's language, which may set it (Tinymist
 * turns word wrap on for Typst). Read for the file alone, a Typst file wrapped by the language's
 * setting got decorations, which word wrap ignores (interop review v0.24.0).
 */
const wraps = (uri: vscode.Uri) => {
  const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  return vscode.workspace.getConfiguration("editor", doc ? { uri, languageId: doc.languageId } : uri).get<string>("wordWrap", "off") !== "off";
};

/** Where a setting's effective value comes from: the values `inspect` gives, at each scope. */
export type SettingScopes = {
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
  globalLanguageValue?: unknown;
  workspaceLanguageValue?: unknown;
  workspaceFolderLanguageValue?: unknown;
};

/**
 * Where to fix a setting for one language so the fix takes effect: in the most specific scope that
 * sets it at all (a folder's, the workspace's, else the user's), for that language. The fix went to
 * the user's settings, and a workspace's `[typst]` value kept proposals hidden (interop review
 * v0.24.0).
 */
export function fixScope(s: SettingScopes | undefined): { target: "workspaceFolder" | "workspace" | "global"; name: string } {
  const set = (...v: unknown[]) => v.some((x) => x !== undefined);
  if (set(s?.workspaceFolderLanguageValue, s?.workspaceFolderValue)) return { target: "workspaceFolder", name: "this folder's settings" };
  if (set(s?.workspaceLanguageValue, s?.workspaceValue)) return { target: "workspace", name: "the workspace's settings" };
  return { target: "global", name: "your user settings" };
}

/**
 * How new text is drawn (setting stet.newTextStyle). Decorations can be coloured (green) but are
 * ignored by word wrap; inlay hints wrap with the line but take the theme's inlay hint colour
 * (made green by Stet: Highlight proposed text). "auto" picks by the word wrap setting.
 */
export function usesHints(uri: vscode.Uri): boolean {
  const style = setting("newTextStyle");
  return style === "wrapping" || (style === "auto" && wraps(uri));
}

/**
 * What to mark for a located item: only the parts that change. A whole formula may be one item,
 * but a changed exponent should not look like a rewritten equation.
 */
function marks(
  doc: vscode.TextDocument,
  shownItem: Item,
  range: vscode.Range,
  project?: Project,
): { removed: vscode.Range[]; inserted: { at: vscode.Position; text: string }[] } {
  // The user's wording, if they have one: that's what accepting it will put here.
  const item = shownItem.draft !== undefined ? { ...shownItem, newText: shownItem.draft } : shownItem;
  const here = toLf(doc.getText(range));
  // The located text is the item's old text; if not (e.g. while typing), mark the whole span.
  const d =
    here === item.oldText
      ? itemDiff(item, project?.profile(item.file))
      : { removed: here ? [[0, here.length] as [number, number]] : [], inserted: item.newText ? [{ at: here.length, text: item.newText }] : [] };
  const pos = (offset: number) => {
    const p = positionIn(range.start, here, offset);
    return new vscode.Position(p.line, p.character);
  };
  return {
    removed: d.removed.map(([a, b]) => new vscode.Range(pos(a), pos(b))),
    inserted: d.inserted.map((i) => ({ at: pos(i.at), text: i.text })),
  };
}

/**
 * The same new text at the same place once: two agents proposing the same fix showed it twice
 * ("laidlaid"). Both changes stay in the hover, the CodeLens and the panel.
 */
function first(seen: Set<string>, i: { at: vscode.Position; text: string }): boolean {
  const key = `${i.at.line}:${i.at.character}\0${i.text}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

export function once<T extends { at: vscode.Position; text: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((i) => first(seen, i));
}

/** New text as it goes inline: where, whose, and the span of its change. */
export interface Inserted {
  at: vscode.Position;
  text: string;
  id: string;
  span: { start: { line: number; character: number }; end: { line: number; character: number } };
}

/**
 * The new text to show inline, each once (`once`). Where changes compete for the same passage,
 * theirs say whose they are ("1.1: efficient · 2.1: reliable"): two alternatives read as one
 * replacement, "efficientreliable" (follow-up testing cdb7007).
 */
export function alternatives(list: readonly Inserted[], max: number): { at: vscode.Position; text: string; id: string }[] {
  const before = (a: { line: number; character: number }, b: { line: number; character: number }) =>
    a.line < b.line || (a.line === b.line && a.character < b.character);
  const same = (a: { line: number; character: number }, b: { line: number; character: number }) => a.line === b.line && a.character === b.character;
  const compete = (a: Inserted, b: Inserted) => a.id !== b.id && (same(a.at, b.at) || (before(a.span.start, b.span.end) && before(b.span.start, a.span.end)));
  const shown = once([...list]);
  const taken = new Set<string>();
  return shown.map((i) => {
    if (!shown.some((o) => compete(i, o))) return { at: i.at, text: ghostText(i.text, max), id: i.id };
    const place = `${i.at.line}:${i.at.character}`;
    const label = `${taken.has(place) ? " · " : ""}${i.id}: `;
    taken.add(place);
    return { at: i.at, text: label + ghostText(i.text, Math.max(1, max - label.length)), id: i.id };
  });
}

/**
 * The area a change's hover answers to: the change plus the word before and after it (up to 30
 * characters each), so a short change, or an insertion that takes no room, is easy to hit.
 */
export function hoverArea(doc: vscode.TextDocument, range: vscode.Range): vscode.Range {
  const before = /\S{0,30}\s*$/.exec(doc.lineAt(range.start.line).text.slice(0, range.start.character))![0];
  const after = /^\s*\S{0,30}/.exec(doc.lineAt(range.end.line).text.slice(range.end.character))![0];
  return new vscode.Range(range.start.line, range.start.character - before.length, range.end.line, range.end.character + after.length);
}

/** How far `pos` is from `range`, in characters on its line (lines away count as far). */
function distance(range: vscode.Range, pos: vscode.Position): number {
  if (range.contains(pos)) return 0;
  const edge = pos.isBefore(range.start) ? range.start : range.end;
  return edge.line === pos.line ? Math.abs(edge.character - pos.character) : 1e6 * Math.abs(edge.line - pos.line);
}

const previewsOn = () => setting("pdfPreviews") !== "off";

export class EditorIntegration
  implements vscode.CodeLensProvider, vscode.HoverProvider, vscode.InlayHintsProvider, vscode.CodeActionProvider, vscode.Disposable
{
  private readonly removed = vscode.window.createTextEditorDecorationType({
    textDecoration: "line-through",
    color: new vscode.ThemeColor("stet.removedText.foreground"),
    backgroundColor: new vscode.ThemeColor("stet.removedText.background"),
    overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.modifiedForeground"),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  /** New text as coloured decorations (when word wrap is off; see usesHints). */
  private readonly inserted = vscode.window.createTextEditorDecorationType(insertedTextStyle());
  /** Where half of a move goes or comes from (instead of its text). */
  private readonly moveLabel = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor("editorCodeLens.foreground"), fontStyle: "italic", margin: "0 0 0 1em" },
  });
  /** A move whose text changed on the way: the changes, in a warning colour so they're not missed. */
  private readonly moveChanged = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor("editorWarning.foreground"), fontStyle: "italic", fontWeight: "bold", margin: "0 0 0 1em" },
  });
  private readonly lensChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensChanged.event;
  private readonly hintsChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeInlayHints = this.hintsChanged.event;
  private disposables: vscode.Disposable[] = [];
  private timer: NodeJS.Timeout | undefined;
  /** Which change each inline hint shows, for its tooltip (see resolveInlayHint). */
  private hintItems = new WeakMap<vscode.InlayHint, { uri: vscode.Uri; item: Item }>();
  private providers: vscode.Disposable[] = [];
  private providerRoots: string | null = null;

  constructor(
    private host: Host,
    private locator: Locator,
  ) {
    this.registerProviders();
    this.disposables.push(
      {
        dispose: () => {
          for (const d of this.providers) d.dispose();
        },
      },
      host.onDidChange(() => {
        this.registerProviders();
        this.update();
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.update()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length) this.update(300);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("stet") || e.affectsConfiguration("editor.wordWrap") || e.affectsConfiguration("editor.inlayHints")) this.update();
      }),
    );
  }

  update(delay = 0): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.lensChanged.fire();
      this.hintsChanged.fire();
      for (const ed of vscode.window.visibleTextEditors) void this.decorate(ed);
    }, delay);
  }

  private async decorate(ed: vscode.TextEditor): Promise<void> {
    const on = setting("inlineChanges");
    const located = on ? await this.locator.locate(ed.document) : [];
    // The moved-in half of a move shows a note instead of its text (see moveNote).
    const project = this.host.projectFor(ed.document.uri);
    const all = located.map(({ item, range }) => {
      const m = marks(ed.document, item, range, project);
      return {
        removed: m.removed,
        inserted: item.move && !movesOut(item) ? [] : m.inserted.map((i) => ({ ...i, id: item.id, span: range })),
      };
    });
    ed.setDecorations(
      this.removed,
      all.flatMap((m) => m.removed.map((r) => ({ range: r }))),
    );
    const max = inlineMax(ed.document.uri);
    ed.setDecorations(
      this.inserted,
      usesHints(ed.document.uri)
        ? []
        : alternatives(
            all.flatMap((m) => m.inserted),
            max,
          ).map((i) => ({
            range: new vscode.Range(i.at, i.at),
            renderOptions: { after: { contentText: i.text } },
          })),
    );
    const notes = this.moveNotes(ed.document, located);
    const deco = (n: (typeof notes)[number]) => ({ range: new vscode.Range(n.at, n.at), renderOptions: { after: { contentText: n.text } } });
    ed.setDecorations(this.moveLabel, notes.filter((n) => !n.changed).map(deco));
    ed.setDecorations(this.moveChanged, notes.filter((n) => n.changed).map(deco));
  }

  /** Notes for the halves of moves in a document: after the moved-out passage, at the insertion point. */
  private moveNotes(doc: vscode.TextDocument, located: Located[]): { at: vscode.Position; text: string; changed: boolean }[] {
    const p = this.host.projectFor(doc.uri);
    if (!p) return [];
    const model = this.host.model(p);
    const lineOf = new Map(located.map((l) => [l.item.id, l.range.start.line + 1]));
    const out: { at: vscode.Position; text: string; changed: boolean }[] = [];
    for (const { item, range } of located) {
      const note = moveNote(item, model.get, (id) => lineOf.get(id) ?? null);
      if (!note) continue;
      // The moved-out passage usually ends with its line break: put the note on its last line of text.
      const last = range.end.character === 0 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line;
      out.push({ at: movesOut(item) ? doc.lineAt(last).range.end : range.start, ...note });
    }
    return out;
  }

  /** The proposed new text, each part right where it goes (after the struck-through text it replaces). */
  async provideInlayHints(doc: vscode.TextDocument, range: vscode.Range): Promise<vscode.InlayHint[]> {
    if (!setting("inlineChanges") || !usesHints(doc.uri)) return [];
    const max = inlineMax(doc.uri);
    const hints: vscode.InlayHint[] = [];
    const project = this.host.projectFor(doc.uri);
    const items = new Map<string, Item>();
    const all: Inserted[] = [];
    for (const { item, range: span } of await this.locator.locate(doc)) {
      if (!item.newText || item.move || !range.intersection(span)) continue;
      items.set(item.id, item);
      all.push(...marks(doc, item, span, project).inserted.map((i) => ({ ...i, id: item.id, span })));
    }
    for (const ins of alternatives(all, max)) {
      if (!range.contains(ins.at)) continue;
      // Kind "parameter": its colour can be set apart from other hints (Stet: Highlight proposed text).
      const hint = new vscode.InlayHint(ins.at, ins.text, vscode.InlayHintKind.Parameter);
      // The tooltip is the change's full hover (actions, PDF preview), made when it's hovered.
      this.hintItems.set(hint, { uri: doc.uri, item: items.get(ins.id)! });
      hints.push(hint);
    }
    return hints;
  }

  async provideCodeLenses(doc: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!setting("codeLens")) return [];
    const p = this.host.projectFor(doc.uri);
    if (!p) return [];
    const model = this.host.model(p);
    const lenses: vscode.CodeLens[] = [];
    const ref = (id: string): Ref => ({ path: p.mainPath, id });
    const located = await this.locator.locate(doc);
    const onLine = new Map<number, number>();
    for (const { range } of located) onLine.set(range.start.line, (onLine.get(range.start.line) ?? 0) + 1);
    for (const { item, range } of located) {
      const at = new vscode.Range(range.start, range.start);
      const tag = item.status === "needs_revision" ? " (revision requested)" : "";
      // Several changes on one line: Reject… and More… name theirs, or "Show CodeLens commands
      // for current line" lists them alike.
      const whose = (onLine.get(range.start.line) ?? 0) > 1 ? ` ${item.id}` : "";
      // The two decisions everyone needs, and More… for the rest (the same list as everywhere).
      const accept = acceptAction(model, p.mainPath, item);
      lenses.push(
        new vscode.CodeLens(at, { title: `${item.id}${tag}: ${withIcon(accept)}`, tooltip: accept.detail, command: accept.command, arguments: accept.args }),
        new vscode.CodeLens(at, {
          title: withIcon({ icon: "close", label: `${item.move ? "Reject move" : "Reject"}${whose}…` }),
          tooltip: `Reject ${item.id}, with an optional reason for the agent`,
          command: "stet.reject",
          arguments: [ref(item.id)],
        }),
        new vscode.CodeLens(at, {
          title: withIcon({ icon: "ellipsis", label: `More${whose}…` }),
          tooltip: `Every action on ${item.id} (also Ctrl+. in the change)`,
          command: "stet.changeActions",
          arguments: [ref(item.id)],
        }),
      );
    }
    return lenses;
  }

  resolveInlayHint(hint: vscode.InlayHint): vscode.InlayHint {
    const of = this.hintItems.get(hint);
    const p = of && this.host.projectFor(of.uri);
    if (of && p) hint.tooltip = this.hoverMarkdown(p, of.item);
    return hint;
  }

  async provideHover(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Hover | undefined> {
    const p = this.host.projectFor(doc.uri);
    if (!p) return undefined;
    const located = await this.locator.locate(doc);
    // Over a change itself: that change (several, if they meet there). Next to one: the nearest.
    const on = located.filter(({ range }) => range.contains(pos) || range.end.isEqual(pos));
    const near = located
      .map((l) => ({ ...l, area: hoverArea(doc, l.range) }))
      .filter(({ area }) => area.contains(pos))
      .sort((x, y) => distance(x.range, pos) - distance(y.range, pos));
    const hits = on.length ? on : near.slice(0, 1);
    if (!hits.length) return undefined;
    // The hover stays open while the mouse is anywhere in this area, not just over the changed text.
    const area = hits.map((h) => hoverArea(doc, h.range)).reduce((a, b) => a.union(b));
    return new vscode.Hover(
      hits.map(({ item }) => this.hoverMarkdown(p, item)),
      area,
    );
  }

  /** A change's hover: what it is, its PDF preview, and its actions. */
  hoverMarkdown(p: Project, item: Item, route: (a: ChangeAction) => ChangeAction = (a) => a): vscode.MarkdownString {
    const model = this.host.model(p);
    const actions = changeActions(model, p.mainPath, item, { previews: previewsOn() }).map(route);
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = { enabledCommands: [...new Set(actions.map((a) => a.command))] };
    md.supportHtml = false;
    md.appendMarkdown(itemMarkdown(item, model));
    const pdf = this.host.previewHover?.(p, item);
    if (pdf) md.appendMarkdown(`\n\n${pdf}`);
    md.appendMarkdown(`\n\n${actionRow(actions)}`);
    return md;
  }

  /** Ctrl+. (Quick Fix) in a change: its actions, as everywhere else. */
  async provideCodeActions(doc: vscode.TextDocument, range: vscode.Range | vscode.Selection): Promise<vscode.CodeAction[]> {
    const p = this.host.projectFor(doc.uri);
    if (!p) return [];
    const pos = range.start;
    const located = await this.locator.locate(doc);
    const on = located.filter((l) => l.range.contains(pos) || l.range.end.isEqual(pos));
    const hits = on.length ? on : located.filter((l) => hoverArea(doc, l.range).contains(pos)).slice(0, 1);
    const model = this.host.model(p);
    return hits.flatMap(({ item }) =>
      changeActions(model, p.mainPath, item, { previews: previewsOn() }).map((a) => {
        const ca = new vscode.CodeAction(`Stet ${item.id}: ${a.label}`, vscode.CodeActionKind.QuickFix);
        ca.command = { title: a.label, command: a.command, arguments: a.args };
        return ca;
      }),
    );
  }

  /**
   * The CodeLens, hover, inlay hint and Quick Fix providers, for the files of the open projects:
   * every file there, not only .tex and .typ (agents change .sty, .bib, .latexmkrc, Makefiles
   * too). Registered again when the projects change.
   */
  private registerProviders(): void {
    const roots = this.host.allProjects().map((p) => p.mainPath);
    const key = roots.join("\n");
    if (key === this.providerRoots) return;
    this.providerRoots = key;
    for (const d of this.providers) d.dispose();
    const selector: vscode.DocumentFilter[] = roots.map((r) => ({ scheme: "file", pattern: new vscode.RelativePattern(vscode.Uri.file(r), "**") }));
    this.providers = selector.length
      ? [
          vscode.languages.registerCodeLensProvider(selector, this),
          vscode.languages.registerHoverProvider(selector, this),
          // New text as inlay hints: unlike decoration text, they take part in word wrap.
          vscode.languages.registerInlayHintsProvider(selector, this),
          vscode.languages.registerCodeActionsProvider(selector, this, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
        ]
      : [];
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.removed.dispose();
    this.inserted.dispose();
    this.moveLabel.dispose();
    this.moveChanged.dispose();
    this.lensChanged.dispose();
    this.hintsChanged.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

/** Read-only documents for `stet.showDiff`: `stet-diff:/<project>/<item>/<side>/<file>`. */
export class DiffContent implements vscode.TextDocumentContentProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  constructor(private resolveSide: (uri: vscode.Uri) => Promise<string>) {}
  /** What `uri` shows has changed (VS Code reads it again). */
  fire(uri: vscode.Uri): void {
    this.emitter.fire(uri);
  }
  provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    return this.resolveSide(uri);
  }
}
