/**
 * A stand-in for the `vscode` module in unit tests (vitest.config.ts maps "vscode" to it): the few
 * parts of VS Code's API that the tested modules use, recording what they are asked to do. Tests
 * import `fake` from here to set settings and read what was shown.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export const fake = {
  /** Settings by section and key ("editor" → "accessibilitySupport"). */
  settings: new Map<string, unknown>(),
  statusMessages: [] as { text: string; ms: number | undefined }[],
  notifications: [] as string[],
  /** What the next information messages answer (a button's text; undefined: dismissed). */
  notificationAnswers: [] as unknown[],
  /** The options the warnings were shown with (a modal's `detail`), as `warnings`. */
  warningOptions: [] as unknown[],
  /** The titles of the input boxes shown, and what the next ones answer (undefined: dismissed). */
  inputTitles: [] as string[],
  inputs: [] as (string | undefined)[],
  /** `activeTabGroup.activeTab.input`. */
  tab: undefined as unknown,
  /** Warnings and errors shown. */
  warnings: [] as string[],
  errors: [] as string[],
  /** What the next quick picks answer (undefined: dismissed). */
  quickPicks: [] as unknown[],
  /** The titles of the quick picks shown. */
  quickPickTitles: [] as string[],
  /** What the next warnings answer (a button's text; undefined: dismissed). */
  warningAnswers: [] as unknown[],
  /** The items the quick picks offered. */
  quickPickItems: [] as unknown[][],
  /** `window.activeTextEditor`: the last one shown. */
  editor: undefined as { document: { uri: Uri; getText(): string }; selection: Selection } | undefined,
  /** Context keys set with `setContext`. */
  context: new Map<string, unknown>(),
  /** `workspace.textDocuments`. */
  documents: [] as unknown[],
  /** Webview panels created, with their HTML. */
  webviews: [] as { title: string; webview: { html: string; receive?: (m: unknown) => void; posted: unknown[] } }[],
  reset() {
    this.webviews.length = 0;
    this.settings.clear();
    this.statusMessages.length = 0;
    this.notifications.length = 0;
    this.notificationAnswers.length = 0;
    this.warningOptions.length = 0;
    this.inputTitles.length = 0;
    this.inputs.length = 0;
    this.tab = undefined;
    this.warnings.length = 0;
    this.errors.length = 0;
    this.quickPicks.length = 0;
    this.quickPickTitles.length = 0;
    this.quickPickItems.length = 0;
    this.editor = undefined;
    this.warningAnswers.length = 0;
    this.context.clear();
    this.documents.length = 0;
  },
};

export const QuickPickItemKind = { Separator: -1, Default: 0 };
export const StatusBarAlignment = { Left: 1, Right: 2 };
export const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 };
export const CommentMode = { Editing: 0, Preview: 1 };
export const CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };

export class MarkdownString {
  value = "";
  appendText(t: string) {
    this.value += t;
    return this;
  }
}

export class Range {
  constructor(
    readonly startLine: number,
    readonly startCharacter: number,
    readonly endLine: number,
    readonly endCharacter: number,
  ) {}
  get start() {
    return { line: this.startLine, character: this.startCharacter };
  }
  get end() {
    return { line: this.endLine, character: this.endCharacter };
  }
}

export class Selection extends Range {
  constructor(start: { line: number; character: number }, end: { line: number; character: number }) {
    super(start.line, start.character, end.line, end.character);
  }
  get isEmpty() {
    return this.startLine === this.endLine && this.startCharacter === this.endCharacter;
  }
}

export const TextEditorRevealType = { InCenterIfOutsideViewport: 2 };

export class FileSystemError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export const commands = {
  async executeCommand(command: string, ...args: unknown[]) {
    if (command === "setContext") fake.context.set(String(args[0]), args[1]);
    return undefined;
  },
};

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class Disposable {
  constructor(private readonly fn: () => void = () => undefined) {}
  dispose() {
    this.fn();
  }
}

export class EventEmitter<T> {
  private readonly fns: ((e: T) => void)[] = [];
  event = (fn: (e: T) => void) => {
    this.fns.push(fn);
    return new Disposable();
  };
  fire(e: T) {
    for (const f of this.fns) f(e);
  }
  dispose() {}
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly fsPath: string,
    readonly query = "",
  ) {}
  get path() {
    return this.fsPath;
  }
  static file(path: string) {
    return new Uri("file", path);
  }
  static from(c: { scheme: string; path?: string; query?: string }) {
    return new Uri(c.scheme, c.path ?? "", c.query ?? "");
  }
  static joinPath(base: Uri, ...parts: string[]) {
    return new Uri(base.scheme, [base.fsPath, ...parts].join("/"));
  }
  toString() {
    return `${this.scheme}://${this.fsPath}${this.query ? `?${this.query}` : ""}`;
  }
}

export class TabInputText {
  constructor(readonly uri: Uri) {}
}
export class TabInputTextDiff {
  constructor(
    readonly original: Uri,
    readonly modified: Uri,
  ) {}
}

export const ViewColumn = { Active: -1, Beside: -2, One: 1 };

/** A glob under a folder: `findFiles` lists every file under the folder (but .git's). */
export class RelativePattern {
  constructor(
    readonly base: { uri: Uri } | Uri,
    readonly pattern: string,
  ) {}
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === ".git" ? [] : e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)],
  );
}

export const workspace = {
  workspaceFolders: undefined as unknown[] | undefined,
  fs: {
    async stat(u: Uri) {
      try {
        return statSync(u.fsPath);
      } catch (e) {
        throw new FileSystemError(String(e), "FileNotFound");
      }
    },
  },
  async openTextDocument(u: Uri) {
    const text = readFileSync(u.fsPath, "utf8");
    return { uri: u, getText: () => text };
  },
  async findFiles(p: RelativePattern) {
    const base = "uri" in p.base ? p.base.uri : p.base;
    return filesUnder(base.fsPath).map((f) => Uri.file(f));
  },
  asRelativePath(u: Uri) {
    const folder = (this.workspaceFolders as { uri: Uri }[] | undefined)?.find((f) => u.fsPath.startsWith(f.uri.fsPath + "/"));
    return folder ? relative(folder.uri.fsPath, u.fsPath) : u.fsPath;
  },
  get textDocuments() {
    return fake.documents;
  },
  /** Settings as `fake.settings` has them: `editor.wordWrap`, and for a language `[typst].editor.wordWrap`. */
  getConfiguration(section?: string, scope?: unknown) {
    const lang = (scope as { languageId?: string } | undefined)?.languageId;
    return {
      get<T>(key: string, fallback?: T): T | undefined {
        const k = section ? `${section}.${key}` : key;
        if (lang && fake.settings.has(`[${lang}].${k}`)) return fake.settings.get(`[${lang}].${k}`) as T;
        return fake.settings.has(k) ? (fake.settings.get(k) as T) : fallback;
      },
    };
  },
};

export const window = {
  setStatusBarMessage(text: string, ms?: number) {
    fake.statusMessages.push({ text, ms });
    return new Disposable();
  },
  async showInformationMessage(text: string) {
    fake.notifications.push(text);
    return fake.notificationAnswers.shift();
  },
  async showWarningMessage(text: string, options?: unknown) {
    fake.warnings.push(text);
    fake.warningOptions.push(options);
    const answer = fake.warningAnswers.shift();
    // A function: what the user does in the editor while the message is open.
    return typeof answer === "function" ? answer() : answer;
  },
  async showErrorMessage(text: string) {
    fake.errors.push(text);
    return undefined;
  },
  get activeTextEditor() {
    return fake.editor;
  },
  async showTextDocument(document: { uri: Uri; getText(): string }) {
    const at = { line: 0, character: 0 };
    fake.editor = Object.assign({ document, selection: new Selection(at, at) }, { revealRange() {} });
    return fake.editor;
  },
  async showInputBox(options?: { title?: string }) {
    fake.inputTitles.push(options?.title ?? "");
    return fake.inputs.shift();
  },
  get tabGroups() {
    return { activeTabGroup: { activeTab: { input: fake.tab }, viewColumn: 1, tabs: [] }, all: [] };
  },
  async showQuickPick(items: unknown, options?: { title?: string }) {
    fake.quickPickItems.push(items as unknown[]);
    fake.quickPickTitles.push(options?.title ?? "");
    return fake.quickPicks.shift();
  },
  async withProgress<T>(_options: unknown, fn: () => Promise<T>) {
    return fn();
  },
  createStatusBarItem() {
    return { text: "", tooltip: "", command: "", accessibilityInformation: undefined, show() {}, hide() {}, dispose() {} };
  },
  createWebviewPanel(_type: string, title: string) {
    const panel = {
      title,
      webview: {
        html: "",
        options: {},
        cspSource: "fake:",
        asWebviewUri: (u: Uri) => u,
        /** What the page sent: the panel's handler, for a test to send messages as the page would. */
        receive: undefined as ((m: unknown) => void) | undefined,
        onDidReceiveMessage(fn: (m: unknown) => void) {
          this.receive = fn;
          return new Disposable();
        },
        /** What the extension posted to the page. */
        posted: [] as unknown[],
        async postMessage(m: unknown) {
          this.posted.push(m);
          return true;
        },
      },
      onDidDispose: () => new Disposable(),
      dispose() {},
    };
    fake.webviews.push(panel);
    return panel;
  },
  createTextEditorDecorationType(options: unknown) {
    return { options, dispose() {} };
  },
};
