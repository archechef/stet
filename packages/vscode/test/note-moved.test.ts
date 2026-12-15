/** Show note after the note's file was renamed, or its passage rewritten (follow-up testing cdb7007). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Stet } from "@stet/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NoteCommands } from "../src/commands/notes.js";
import type { StetExtension } from "../src/extension.js";
import { fake, Selection, Uri } from "./fake-vscode.js";

const TEXT = "# Title\n\nFirst paragraph.\n\nThe passage in question.\n";
let dir = "";
beforeEach(() => {
  fake.reset();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "stet-note-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function project() {
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "T");
  git("config", "user.email", "t@e.x");
  writeFileSync(join(dir, "main.md"), TEXT);
  writeFileSync(join(dir, "other.md"), "Something else.\nA second line.\n");
  git("add", "main.md", "other.md");
  git("commit", "-qm", "x");
  const stet = await Stet.init(dir);
  await stet.newAgent("a");
  const note = await stet.addNote("a", { file: "main.md", fromLine: 5 }, "Shorter, please.");
  const p = {
    stet,
    mainPath: dir,
    snapshot: { notes: [note] },
    fileUri: (f: string) => Uri.file(join(dir, f)),
    relPath: (u: Uri) => relative(dir, u.fsPath),
    refresh: async () => void (p.snapshot.notes = await stet.listNotes()),
  };
  const ext = {
    allProjects: () => [p],
    projectFor: () => p,
    replies: { markRead() {} },
    navigation: { columnFor: () => 1 },
    run: async (_: unknown, fn: () => Promise<unknown>) => {
      const r = await fn();
      await p.refresh();
      return r;
    },
  } as unknown as StetExtension;
  return { stet, notes: new NoteCommands(ext) };
}
const shown = () => fake.editor && relative(dir, fake.editor.document.uri.fsPath);

describe("Show note", () => {
  it("says where a note on a renamed file was and on what, and attaches it to the file picked", async () => {
    const { stet, notes } = await project();
    renameSync(join(dir, "main.md"), join(dir, "chapter.md"));
    fake.warningAnswers.push("Choose its file…");
    fake.quickPicks.push({ label: "chapter.md" });
    await notes.showNote("N1");
    expect(fake.errors).toEqual([]);
    expect(fake.warnings[0]).toContain("N1 is on main.md, which isn't in the project any more");
    expect(fake.warnings[0]).toContain("“The passage in question.”");
    expect(fake.quickPickTitles).toEqual(["Which file is main.md now?"]);
    expect(fake.quickPickItems[0]).toEqual([{ label: "chapter.md", description: "has the passage" }, { label: "other.md" }]);
    expect((await stet.getNote("N1")).file).toBe("chapter.md");
    expect(shown()).toBe("chapter.md");
    expect(fake.editor!.selection.start.line).toBe(4);
  });

  it("changes nothing when dismissed", async () => {
    const { stet, notes } = await project();
    renameSync(join(dir, "main.md"), join(dir, "chapter.md"));
    await notes.showNote("N1");
    fake.warningAnswers.push("Choose its file…");
    await notes.showNote("N1");
    expect((await stet.getNote("N1")).file).toBe("main.md");
  });

  it("attaches it to the selection where the file picked, or its own, doesn't have the passage", async () => {
    const { stet, notes } = await project();
    renameSync(join(dir, "main.md"), join(dir, "chapter.md"));
    const select = (line: number, to: number) => () => {
      fake.editor!.selection = new Selection({ line, character: 0 }, { line, character: to });
      return "Attach to selection";
    };
    fake.warningAnswers.push("Choose its file…", select(1, 8));
    fake.quickPicks.push({ label: "other.md" });
    await notes.showNote("N1");
    expect(fake.warnings[1]).toContain("other.md doesn't have the passage of N1");
    expect(await stet.getNote("N1")).toMatchObject({ file: "other.md", text: "A second" });
    // The passage rewritten since, in a file that is there.
    writeFileSync(join(dir, "other.md"), "New text altogether.\n");
    fake.warningAnswers.push(select(0, 3));
    await notes.showNote("N1");
    expect(fake.warnings[2]).toContain("The passage of N1 is no longer in other.md");
    expect(await stet.getNote("N1")).toMatchObject({ file: "other.md", text: "New" });
    // Nothing selected: left where it is, and said.
    writeFileSync(join(dir, "other.md"), "Other.\n");
    fake.warningAnswers.push("Attach to selection");
    await notes.showNote("N1");
    expect(fake.notifications.at(-1)).toContain("N1 stays where it was");
    expect((await stet.getNote("N1")).text).toBe("New");
  });
});
