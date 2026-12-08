/** View options: Stet's settings switched from the panel, and the colours of proposed text. */
import * as vscode from "vscode";
import { announce } from "../announce.js";
import { usesHints } from "../editor.js";
import type { StetExtension } from "../extension.js";
import { offerContrastStyle } from "../questions.js";
import { type Settings, setting } from "../settings.js";

/**
 * Green for Stet's proposed text in word-wrapped editors. Inlay hints can't be coloured per hint,
 * only per kind in the user's colour customizations; Stet's hints are of kind "parameter".
 */
const HIGHLIGHT: Record<string, string> = {
  "editorInlayHint.parameterForeground": "#2DA44E",
  "editorInlayHint.parameterBackground": "#2EA04326",
};
const HIGHLIGHT_PREVIOUS = "stet.highlightPrevious";

type Colors = Record<string, unknown>;
type ColorScopes = { globalValue?: Colors; workspaceValue?: Colors; workspaceFolderValue?: Colors } | undefined;

/**
 * Whether proposed text is green where Stet's colours apply: in the user's settings (`user`), and
 * in effect (`effective`), where the workspace's or a folder's settings, or a block for the current
 * theme, may set these colours over the user's. `overriddenBy`: those settings, named. The toggle
 * said "now green" and ticked itself while a workspace colour still applied (usability review v0.25.0).
 */
export function highlightState(c: ColorScopes, theme: string): { user: boolean; effective: boolean; overriddenBy: string[] } {
  const scopes: [string, Colors | undefined][] = [
    ["your user settings", c?.globalValue],
    ["the workspace's settings", c?.workspaceValue],
    ["the folder's settings", c?.workspaceFolderValue],
  ];
  const themed = (v: Colors | undefined) => (v?.[`[${theme}]`] as Colors | undefined) ?? {};
  const value = (k: string) => {
    let out: unknown;
    for (const [, v] of scopes) if (v && k in v) out = v[k];
    for (const [, v] of scopes) if (k in themed(v)) out = themed(v)[k];
    return out;
  };
  const overriddenBy = scopes.flatMap(([name, v], i) => {
    const plain = i > 0 && Object.keys(HIGHLIGHT).some((k) => v && k in v && v[k] !== HIGHLIGHT[k]);
    const byTheme = Object.keys(HIGHLIGHT).some((k) => k in themed(v) && themed(v)[k] !== HIGHLIGHT[k]);
    return plain ? [name] : byTheme ? [`${name} (for the theme ${theme})`] : [];
  });
  return {
    user: Object.entries(HIGHLIGHT).every(([k, v]) => c?.globalValue?.[k] === v),
    effective: Object.entries(HIGHLIGHT).every(([k, v]) => value(k) === v),
    overriddenBy,
  };
}

export class ViewOptions {
  constructor(private readonly ext: StetExtension) {}

  /**
   * In a High Contrast theme, proposed text drawn as an inlay hint (the wrapping style) has no
   * border and no colour, and screen readers skip it: offer once to use the highlighted style,
   * which has the border.
   */
  async offerContrastStyle(uri: vscode.Uri): Promise<void> {
    const memo = "stet.askedContrastStyle";
    const kind = vscode.window.activeColorTheme.kind;
    const highContrast = kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight;
    const ask = offerContrastStyle({
      highContrast,
      inProject: !!this.ext.projectFor(uri),
      wrapsWithLine: usesHints(uri),
      askedBefore: !!this.ext.ctx.globalState.get<boolean>(memo),
    });
    if (!ask) return;
    await this.ext.ctx.globalState.update(memo, true);
    const use = "Use the highlighted style";
    const pick = await vscode.window.showInformationMessage(
      // Neither style is read by screen readers (decorations aren't): said so, not implied.
      "In High Contrast themes, proposed text that wraps with the line has no border or colour of its own. Use the highlighted style instead, which has a border? (It doesn't wrap with the line.) Screen readers read neither style; the Stet panel and each change's hover say what it proposes.",
      use,
      "Keep wrapping",
    );
    if (pick === use) await this.setOption("newTextStyle", "highlighted");
  }

  /** Set one of Stet's settings from the panel's View options (where it is set already, or for the user). */
  async setOption<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
    if (key === "shareEdits") return this.setShareOption(value as Settings["shareEdits"]);
    const conf = vscode.workspace.getConfiguration("stet");
    const i = conf.inspect(key);
    const target = i?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await conf.update(key, value, target);
  }

  /** *History: rounds per file…*: how many of a file's latest rounds History shows, grouped by file. */
  async pickHistoryRounds(): Promise<void> {
    const now = setting("historyRoundsPerFile");
    const picks = [1, 3, 5, 10, 0].map((n) => ({
      label: `${n === now ? "$(check) " : ""}${n ? `The latest ${n === 1 ? "round" : `${n} rounds`}` : "All rounds"}`,
      n,
    }));
    const pick = await vscode.window.showQuickPick(picks, {
      title: "History grouped by file: rounds shown per file",
      placeHolder: "A file's older rounds stay one click away (Show older rounds)",
    });
    if (pick) await this.setOption("historyRoundsPerFile", pick.n);
  }

  /**
   * Share my edits, set from View options: for one project, which is asked for when the window has
   * several; set on its workspace folder, so another paper's agents don't see this one's drafts. The project's own config follows (`applyShareMode`).
   */
  private async setShareOption(value: Settings["shareEdits"]): Promise<void> {
    const p = await this.ext.setupWizard.pickProject();
    if (!p) return;
    const uri = vscode.Uri.file(p.mainPath);
    const folders = vscode.workspace.workspaceFolders ?? [];
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    const conf = vscode.workspace.getConfiguration("stet", uri);
    const target =
      folders.length > 1 && folder
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : folders.length
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
    await conf.update("shareEdits", value, target);
    if (folders.length > 1) announce(`$(check) Share my edits: ${String(value)}, for ${p.name} only`, 4000);
  }

  private colorCustomizations(): Record<string, unknown> {
    return { ...(vscode.workspace.getConfiguration("workbench").inspect<Record<string, unknown>>("colorCustomizations")?.globalValue ?? {}) };
  }

  /** Where Stet's colours are set, and whether they are in effect (`highlightState`). */
  private highlightNow() {
    const wb = vscode.workspace.getConfiguration("workbench");
    return highlightState(wb.inspect<Colors>("colorCustomizations"), wb.get<string>("colorTheme") ?? "");
  }

  /** Whether proposed text is green in word-wrapped editors too: Stet's colours, in effect here. */
  highlighted(): boolean {
    return this.highlightNow().effective;
  }

  async updateHighlightContext(): Promise<void> {
    await vscode.commands.executeCommand("setContext", "stet.highlighted", this.highlighted());
  }

  /** View options: green proposed text in word-wrapped editors, or back to the theme's colours. */
  async setHighlight(on: boolean): Promise<void> {
    // Settings over the user's would keep their colour: said before anything changes.
    const now = this.highlightNow();
    const over = now.overriddenBy;
    if (on && over.length) {
      const open = "Open workspace settings";
      // Already set for the user (the tick shows what is in effect): the way back is to take it out.
      const anyway = now.user ? "Turn it off in my user settings" : "Set it in my user settings anyway";
      const pick = await vscode.window.showWarningMessage(
        `Proposed text can't turn green here: ${over.join(" and ")} set${over.length === 1 ? "s" : ""} its colour (workbench.colorCustomizations), which wins over Stet's plain colours in your user settings.`,
        { modal: true, detail: "Remove those colours there for Stet's green to apply. Set in your user settings, it applies in other workspaces." },
        open,
        anyway,
      );
      if (pick === open) return void (await vscode.commands.executeCommand("workbench.action.openWorkspaceSettingsFile"));
      if (pick !== anyway) return;
      if (now.user) return this.setHighlight(false);
    }
    const cc = this.colorCustomizations();
    if (on) {
      // Keep the user's own values for these keys, to restore them when switched off.
      const previous = Object.fromEntries(
        Object.keys(HIGHLIGHT)
          .filter((k) => k in cc && cc[k] !== HIGHLIGHT[k])
          .map((k) => [k, cc[k]]),
      );
      await this.ext.ctx.globalState.update(HIGHLIGHT_PREVIOUS, previous);
      Object.assign(cc, HIGHLIGHT);
    } else {
      for (const k of Object.keys(HIGHLIGHT)) delete cc[k];
      Object.assign(cc, this.ext.ctx.globalState.get<Record<string, unknown>>(HIGHLIGHT_PREVIOUS) ?? {});
      await this.ext.ctx.globalState.update(HIGHLIGHT_PREVIOUS, undefined);
    }
    await vscode.workspace
      .getConfiguration("workbench")
      .update("colorCustomizations", Object.keys(cc).length ? cc : undefined, vscode.ConfigurationTarget.Global);
    await this.updateHighlightContext();
    if (on && !this.highlighted()) {
      void vscode.window.showInformationMessage(
        "Stet's green is set in your user settings, for other workspaces; here proposed text keeps the colour this workspace's settings give it. Untick it in View options to undo.",
      );
    } else if (on) {
      void vscode.window.showInformationMessage(
        "Stet: proposed text is now green in word-wrapped editors too (without word wrap it always is). " +
          "This colours parameter-name hints in your user settings; other extensions' parameter hints turn green as well. Untick it in View options to undo.",
      );
    }
  }
}
