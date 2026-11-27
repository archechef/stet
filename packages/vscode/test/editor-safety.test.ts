/**
 * The editor never goes ahead on a file it couldn't save, keeps an Undo that failed for another
 * try, and keeps a note whose recipient wasn't picked (maintainer review b5c54ee: 7; round 2: 6, 9).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoteCommands } from "../src/commands/notes.js";
import type { Threads } from "../src/comments.js";
import type { StetExtension } from "../src/extension.js";
import type { Project } from "../src/project.js";
import { saveDocuments } from "../src/save.js";
import { UndoStack } from "../src/undo.js";
import { fake } from "./fake-vscode.js";

beforeEach(() => fake.reset());

/** `StetExtension.run`: errors shown, not thrown. */
async function run<T>(_p: unknown, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e: any) {
    fake.errors.push(e.message);
    return undefined;
  }
}

describe("saving before Stet works on the files", () => {
  const doc = (file: string, saves: boolean) => ({ file, isDirty: true, save: vi.fn(async () => saves) });

  it("stops, naming the file, when a save is refused", async () => {
    const a = doc("a.tex", true);
    const b = doc("b.tex", false);
    await expect(saveDocuments([a, b], (d) => d.file, ["a.tex", "b.tex"])).rejects.toThrow(/b\.tex could not be saved, so Stet did nothing/);
    expect(a.save).toHaveBeenCalled();
  });

  it("saves only the files asked for, or all of the project's", async () => {
    const a = doc("a.tex", true);
    const other = doc("", true);
    await saveDocuments([a, other], (d) => d.file, ["b.tex"]);
    expect(a.save).not.toHaveBeenCalled();
    await saveDocuments([a, other], (d) => d.file);
    expect(a.save).toHaveBeenCalled();
    expect(other.save).not.toHaveBeenCalled(); // not a file of the project
  });
});

describe("Undo after a failure", () => {
  function stack(undoMany: () => Promise<unknown>) {
    const stet = {
      getItem: async (id: string) => ({ id, status: "accepted", history: [] }),
      undoFiles: async () => ["main.tex"],
      undoMany: vi.fn(undoMany),
    };
    const project = { stet } as unknown as Project;
    const ext = { run, saveFiles: vi.fn(async () => undefined), replies: { inWhich: () => "" } } as unknown as StetExtension;
    const undo = new UndoStack(ext);
    undo.noteDecision(project, [{ id: "1.1", history: [{ at: "", status: "accepted", by: "user", decision: "d1" }] }], "accept");
    return { undo, stet, ext };
  }

  it("keeps the decision when undoing it fails, and undoes it on the next try", async () => {
    let calls = 0;
    const { undo, stet } = stack(async () => {
      if (++calls === 1) throw new Error("disk full");
      return { reopened: [{ id: "1.1" }], restored: [] };
    });
    await undo.undoLast();
    expect(fake.errors).toEqual(["disk full"]);
    expect(fake.context.get("stet.canUndo")).toBe(true);
    await undo.undoLast();
    expect(stet.undoMany).toHaveBeenCalledTimes(2);
    expect(fake.context.get("stet.canUndo")).toBe(false);
    expect(fake.statusMessages.at(-1)?.text).toMatch(/Undid the accept of 1\.1/);
  });

  it("saves every file the undo writes, the rest of a linked change included", async () => {
    const { undo, ext } = stack(async () => ({ reopened: [{ id: "1.1" }], restored: [] }));
    await undo.undoLast();
    expect(ext.saveFiles).toHaveBeenCalledWith(expect.anything(), ["main.tex"]);
  });
});

describe("a note typed in a new comment thread", () => {
  function setup() {
    const addNote = vi.fn(async () => ({ id: "N1" }));
    const project = {
      relPath: () => "main.tex",
      snapshot: {
        agents: [
          { id: "a", kind: "claude", state: "active" },
          { id: "b", kind: "codex", state: "active" },
        ],
      },
      stet: { addNote },
    } as unknown as Project;
    const uri = { toString: () => "file:///p/main.tex" };
    fake.documents.push({ uri, getText: () => "line one\nline two\n", validateRange: (r: unknown) => r });
    const ext = { run, projectFor: () => project } as unknown as StetExtension;
    const notes = new NoteCommands(ext);
    const thread = {
      uri,
      range: { start: { line: 0 }, end: { line: 0 } },
      comments: [] as unknown[],
      contextValue: undefined as string | undefined,
      dispose: vi.fn(),
    };
    const threads = { noteForThread: () => undefined, itemForThread: async () => undefined, isOwn: () => false } as unknown as Threads;
    return { notes, thread, threads, addNote };
  }

  it("stays in its thread when the agent picker is dismissed, and is sent from there later", async () => {
    const { notes, thread, threads, addNote } = setup();
    fake.quickPicks.push(undefined);
    await notes.replyThread({ thread, text: "Shorten this." } as never, threads);
    expect(thread.dispose).not.toHaveBeenCalled();
    expect(thread.contextValue).toBe("draftNote");
    expect((thread.comments[0] as { body: { value: string } }).body.value).toBe("Shorten this.");
    expect(fake.warnings).toEqual([]);
    expect(addNote).not.toHaveBeenCalled();

    fake.quickPicks.push({ label: "b" });
    await notes.sendDraftNote(thread as never);
    expect(addNote).toHaveBeenCalledWith("b", expect.objectContaining({ file: "main.tex" }), "Shorten this.");
    expect(thread.dispose).toHaveBeenCalled();
  });

  it("adds a reply in its thread to the note", async () => {
    const { notes, thread, threads, addNote } = setup();
    fake.quickPicks.push(undefined);
    await notes.replyThread({ thread, text: "Shorten this." } as never, threads);
    fake.quickPicks.push({ label: "a" });
    await notes.replyThread({ thread, text: "And keep the citation." } as never, threads);
    expect(addNote).toHaveBeenCalledWith("a", expect.anything(), "Shorten this.\n\nAnd keep the citation.");
  });

  it("can be discarded", async () => {
    const { notes, thread, threads, addNote } = setup();
    fake.quickPicks.push(undefined);
    await notes.replyThread({ thread, text: "Shorten this." } as never, threads);
    notes.discardDraftNote(thread as never);
    expect(thread.dispose).toHaveBeenCalled();
    await notes.sendDraftNote(thread as never);
    expect(addNote).not.toHaveBeenCalled();
  });
});
