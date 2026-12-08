/** When inline proposals are hidden by VS Code's settings, and where Stet fixes that (interop review v0.24.0). */
import { beforeEach, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { fixScope, usesHints } from "../src/editor.js";
import { fake } from "./fake-vscode.js";

beforeEach(() => fake.reset());

describe("where the fix for hidden proposals goes", () => {
  it("to the most specific scope that sets the value, for the language", () => {
    // Tinymist's default (`off` for Typst) is no setting of the user's: their settings.
    expect(fixScope({}).target).toBe("global");
    expect(fixScope({ globalLanguageValue: "off" }).target).toBe("global");
    // A workspace's `[typst]` value beat the user's: there.
    expect(fixScope({ globalLanguageValue: "on", workspaceLanguageValue: "off" }).target).toBe("workspace");
    expect(fixScope({ workspaceValue: "off" })).toEqual({ target: "workspace", name: "the workspace's settings" });
    expect(fixScope({ workspaceLanguageValue: "on", workspaceFolderValue: "off" }).target).toBe("workspaceFolder");
    expect(fixScope(undefined).target).toBe("global");
  });
});

describe("word wrap set for the document's language", () => {
  it("draws proposals as hints where the language wraps, though the editor's own setting doesn't", () => {
    const uri = vscode.Uri.file("/p/main.typ");
    fake.documents.push({ uri, languageId: "typst", getText: () => "" });
    expect(usesHints(uri)).toBe(false);
    fake.settings.set("[typst].editor.wordWrap", "on");
    expect(usesHints(uri)).toBe(true);
    // Another language's setting doesn't count.
    const tex = vscode.Uri.file("/p/main.tex");
    fake.documents.push({ uri: tex, languageId: "latex", getText: () => "" });
    expect(usesHints(tex)).toBe(false);
  });
});
