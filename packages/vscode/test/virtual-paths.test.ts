/**
 * Stet's review and change editors carry the path of the file they are of: an extension that
 * compiles the Typst document in focus (Tinymist) reads it, and was given `/ch/two.typ` and
 * `/1.1/two.typ`, files that aren't there (interop review v0.24.0).
 */
import { beforeEach, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { EDIT_SCHEME, EditFiles } from "../src/edits.js";
import type { Project } from "../src/project.js";
import { REVIEW_SCHEME, ReviewFiles } from "../src/review.js";
import { fake } from "./fake-vscode.js";

beforeEach(() => fake.reset());

const project = { mainPath: "/home/u/paper", fileUri: (rel: string) => vscode.Uri.file(`/home/u/paper/${rel}`) } as unknown as Project;

describe("the paths of Stet's own documents (interop review v0.24.0)", () => {
  it("a review document has its file's path, and says which file in its query", () => {
    const all = ReviewFiles.uriFor(project, "ch/two.typ");
    const some = ReviewFiles.uriFor(project, "ch/two.typ", ["1.1", "1.2"]);
    for (const u of [all, some]) {
      expect(u.scheme).toBe(REVIEW_SCHEME);
      expect(u.fsPath).toBe("/home/u/paper/ch/two.typ");
      expect(ReviewFiles.fileOf(u)).toBe("ch/two.typ");
    }
    expect(new URLSearchParams(some.query).get("ids")).toBe("1.1,1.2");
  });

  it("a change's editor has its file's path, and says which change in its query", () => {
    const u = EditFiles.uriFor(project, { id: "1.1", file: "ch/two.typ" } as never);
    expect(u.scheme).toBe(EDIT_SCHEME);
    expect(u.fsPath).toBe("/home/u/paper/ch/two.typ");
    expect(EditFiles.idOf(u)).toBe("1.1");
    // Two changes of one file: two documents.
    expect(`${EditFiles.uriFor(project, { id: "1.2", file: "ch/two.typ" } as never)}`).not.toBe(`${u}`);
  });

  it("still reads the tabs an older version left open", () => {
    expect(ReviewFiles.fileOf(vscode.Uri.from({ scheme: REVIEW_SCHEME, path: "/ch/two.typ", query: "p=%2Fhome%2Fu%2Fpaper" }))).toBe("ch/two.typ");
    expect(EditFiles.idOf(vscode.Uri.from({ scheme: EDIT_SCHEME, path: "/1.1/two.typ", query: "p=%2Fhome%2Fu%2Fpaper" }))).toBe("1.1");
  });
});
