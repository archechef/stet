/**
 * A stand-in for the `vscode` module in unit tests (vitest.config.ts maps "vscode" to it): the few
 * parts of VS Code's API that the tested modules use, recording what they are asked to do. Tests
 * import `fake` from here to set settings and read what was shown.
 */

export const fake = {
  /** Settings by section and key ("editor" → "accessibilitySupport"). */
  settings: new Map<string, unknown>(),
  statusMessages: [] as { text: string; ms: number | undefined }[],
  notifications: [] as string[],
  /** Warnings and errors shown. */
  warnings: [] as string[],
  errors: [] as string[],
  /** What the next quick picks answer (undefined: dismissed). */
  quickPicks: [] as unknown[],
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
    this.warnings.length = 0;
    this.errors.length = 0;
    this.quickPicks.length = 0;
    this.context.clear();
    this.documents.length = 0;
  },
};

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

export const ViewColumn = { Active: -1, Beside: -2, One: 1 };

export const workspace = {
  workspaceFolders: undefined as unknown[] | undefined,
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
    return undefined;
  },
  async showWarningMessage(text: string) {
    fake.warnings.push(text);
    return undefined;
  },
  async showErrorMessage(text: string) {
    fake.errors.push(text);
    return undefined;
  },
  async showQuickPick() {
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
