/** Reviewer notes (spec §7.8) and replies in comment threads. */
import { isNoteId, type Note, oneLine, plural } from "@stet/core";
import * as vscode from "vscode";
import { announce } from "../announce.js";
import { StetComment, type Threads } from "../comments.js";
import type { El } from "../common.js";
import type { StetExtension } from "../extension.js";
import type { Project } from "../project.js";
import { resolveNotesQuestion } from "../questions.js";
import { LineIndex, toLf } from "../text.js";

/** The passage a note was left on, for a message. */
const passageText = (n: Note): string => (n.text.trim() ? `It was left on “${oneLine(n.text, 200)}”.` : "It was left on an empty line.");

export class NoteCommands {
  constructor(private readonly ext: StetExtension) {}

  /** An agent of `p` to address, asked for when there is more than one. */
  private async pickNoteAgent(p: Project): Promise<string | undefined> {
    const agents = p.snapshot.agents.filter((a) => a.state === "active");
    if (!agents.length) return void vscode.window.showInformationMessage("Notes go to an agent: create an agent workspace first (Stet: New agent workspace).");
    if (agents.length === 1) return agents[0]!.id;
    const pick = await vscode.window.showQuickPick(
      agents.map((a) => ({ label: a.id, description: a.kind })),
      { title: "Note for which agent?" },
    );
    return pick?.label;
  }

  /** Leave a note for an agent on the selected passage (or the current line). */
  async noteForAgent(): Promise<void> {
    const ed = vscode.window.activeTextEditor;
    const p = ed && this.ext.projectFor(ed.document.uri);
    const file = p && ed ? p.relPath(ed.document.uri) : null;
    if (!ed || !p || !file) return void vscode.window.showInformationMessage("Open a file of your Stet project and select the passage the note is about.");
    const agent = await this.pickNoteAgent(p);
    if (!agent) return;
    const body = await vscode.window.showInputBox({
      title: `Note for ${agent}`,
      prompt: "What should the agent do with this passage? It receives the note at its next sync.",
      placeHolder: "e.g. shorten this paragraph, and keep the citation",
    });
    if (!body) return;
    await this.addNote(
      p,
      file,
      ed.document,
      ed.selection.isEmpty ? new vscode.Range(ed.selection.active.line, 0, ed.selection.active.line, Number.MAX_SAFE_INTEGER) : ed.selection,
      agent,
      body,
    );
  }

  /** Leave a note on `range` of `doc` (as shown, unsaved edits included). False if it failed (it said why). */
  private async addNote(p: Project, file: string, doc: vscode.TextDocument, range: vscode.Range, agent: string, body: string): Promise<boolean> {
    const text = toLf(doc.getText());
    const idx = new LineIndex(text);
    const r = doc.validateRange(range);
    const start = idx.offset(r.start.line, r.start.character);
    const end = idx.offset(r.end.line, r.end.character);
    const made = await this.ext.run(p, async () => {
      const n = await p.stet.addNote(agent, { file, start, end, text }, body);
      announce(`$(note) ${n.id} for ${agent}: it arrives at the agent's next sync.`, 5000);
      return true;
    });
    return !!made;
  }

  /** The note a command is about: a tree element, a comment thread, or an id. */
  private noteTarget(arg: unknown): { project: Project; note: Note } | undefined {
    if (arg && typeof arg === "object" && "project" in arg && (arg as El).node?.type === "note") {
      const el = arg as El & { node: { type: "note"; note: Note } };
      return { project: el.project, note: el.node.note };
    }
    const id = typeof arg === "string" ? arg : (arg as vscode.CommentThread | undefined)?.contextValue;
    if (!id || !isNoteId(id)) return undefined;
    const uri = (arg as vscode.CommentThread | undefined)?.uri;
    const ps = uri && typeof arg !== "string" ? [this.ext.projectFor(uri)].filter((x): x is Project => !!x) : this.ext.allProjects();
    for (const project of ps) {
      const note = project.snapshot.notes.find((n) => n.id === id.toUpperCase());
      if (note) return { project, note };
    }
    return undefined;
  }

  async reopenNote(arg: unknown): Promise<void> {
    const t = this.noteTarget(arg);
    if (!t) return;
    const ok = await this.ext.run(t.project, async () => {
      await t.project.stet.reopenNote(t.note.id);
      return true;
    });
    if (ok) announce(`$(note) Note ${t.note.id} is open again; the agent is told.`);
  }

  async resolveNote(arg: unknown): Promise<void> {
    const t = this.noteTarget(arg);
    if (!t) return;
    const ok = await this.ext.run(t.project, async () => {
      await t.project.stet.resolveNote(t.note.id);
      return true;
    });
    if (ok) announce(`$(check) Note ${t.note.id} resolved.`);
  }

  /**
   * Resolve every open note, in every project (the Review panel's *Resolve all notes*). They move
   * to History, where each can be reopened.
   */
  async resolveAllNotes(): Promise<void> {
    const open = this.ext.allProjects().flatMap((project) => project.snapshot.notes.filter((n) => n.state === "open").map((note) => ({ project, note })));
    if (!open.length) return void vscode.window.showInformationMessage("There are no open notes to resolve.");
    const q = resolveNotesQuestion(open.map((o) => o.note));
    const ok = await vscode.window.showWarningMessage(q.message, { modal: true, detail: q.detail }, "Resolve");
    if (ok !== "Resolve") return;
    const done: string[] = [];
    for (const p of new Set(open.map((o) => o.project))) {
      await this.ext.run(p, async () => {
        for (const { note } of open.filter((o) => o.project === p)) {
          await p.stet.resolveNote(note.id);
          done.push(note.id);
        }
      });
    }
    if (done.length) announce(`$(check-all) Resolved ${done.length === 1 ? `note ${done[0]}` : plural(done.length, "note")}.`);
  }

  /** Reply in a note's thread (from the editor). */
  async replyNote(p: Project, note: Note, text: string): Promise<void> {
    const ok = await this.ext.run(p, async () => {
      await p.stet.replyNote(note.id, text, "user");
      return true;
    });
    if (ok) {
      this.ext.replies.markRead(p, note);
      announce(`$(comment) Reply on note ${note.id} sent.`);
    }
  }

  /**
   * Create a note from a comment thread the user started on a line without a proposed change:
   * "cancelled" when no agent was picked, "invalid" when the thread isn't on a file of a project.
   */
  async noteFromThread(thread: vscode.CommentThread, text: string): Promise<"made" | "cancelled" | "failed" | "invalid"> {
    const p = this.ext.projectFor(thread.uri);
    const file = p?.relPath(thread.uri);
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === thread.uri.toString());
    if (!p || !file || !doc || !thread.range) return "invalid";
    const agent = await this.pickNoteAgent(p);
    if (!agent) return "cancelled";
    const r = thread.range;
    return (await this.addNote(p, file, doc, new vscode.Range(r.start.line, 0, r.end.line, Number.MAX_SAFE_INTEGER), agent, text)) ? "made" : "failed";
  }

  /**
   * Notes typed in a new thread and not sent (the agent picker was dismissed, the write failed):
   * kept in their thread, with *Send note* and *Discard note*, until sent or discarded
   * (maintainer review b5c54ee round 2, 9). A reply there adds to the note.
   */
  private readonly drafts = new WeakMap<vscode.CommentThread, string>();

  private keepDraft(thread: vscode.CommentThread, text: string): void {
    this.drafts.set(thread, text);
    thread.comments = [new StetComment(new vscode.MarkdownString().appendText(text), { name: "You · not sent yet" }, new Date())];
    thread.contextValue = "draftNote";
    thread.label = "Note not sent: Send note picks the agent";
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
  }

  /** Send a new thread's note: made, it leaves the thread; else the thread keeps it as a draft. */
  private async sendFromThread(thread: vscode.CommentThread, text: string): Promise<void> {
    const r = await this.noteFromThread(thread, text);
    if (r === "invalid") {
      void vscode.window.showWarningMessage("Comments go on a proposed change, or become a note for an agent: open a Stet project file.");
      thread.dispose();
    } else if (r === "made") {
      this.drafts.delete(thread);
      thread.dispose();
    } else this.keepDraft(thread, text);
  }

  async sendDraftNote(thread: vscode.CommentThread | undefined): Promise<void> {
    const text = thread && this.drafts.get(thread);
    if (thread && text !== undefined) await this.sendFromThread(thread, text);
  }

  discardDraftNote(thread: vscode.CommentThread | undefined): void {
    if (!thread) return;
    this.drafts.delete(thread);
    thread.dispose();
  }

  async showNote(arg: unknown): Promise<void> {
    const t = this.noteTarget(arg);
    if (!t) return;
    this.ext.replies.markRead(t.project, t.note);
    const gone = await vscode.workspace.fs.stat(t.project.fileUri(t.note.file)).then(
      () => false,
      (e: unknown) => e instanceof vscode.FileSystemError && e.code === "FileNotFound",
    );
    if (gone) return this.reattachNote(t);
    const doc = await vscode.workspace.openTextDocument(t.project.fileUri(t.note.file));
    const text = toLf(doc.getText());
    const span = t.project.stet.locateNoteInText(t.note, text);
    const idx = new LineIndex(text);
    const range = span
      ? new vscode.Range(idx.position(span.start).line, idx.position(span.start).character, idx.position(span.end).line, idx.position(span.end).character)
      : new vscode.Range(0, 0, 0, 0);
    const ed = await vscode.window.showTextDocument(doc, { preserveFocus: true, preview: true, viewColumn: this.ext.navigation.columnFor(doc.uri) });
    ed.selection = new vscode.Selection(range.start, range.end);
    ed.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    if (!span) await this.attachToSelection(t, `The passage of ${t.note.id} is no longer in ${t.note.file}. ${passageText(t.note)}`);
  }

  /**
   * The note's file is gone (renamed or deleted): VS Code's own message about it led nowhere
   * (follow-up testing cdb7007). Says where the note was and on what, and lets the reviewer pick
   * its file now; those that hold the passage come first, marked, and none is taken by itself.
   */
  private async reattachNote(t: { project: Project; note: Note }): Promise<void> {
    const { project: p, note } = t;
    const choose = "Choose its file…";
    const go = await vscode.window.showWarningMessage(
      `${note.id} is on ${note.file}, which isn't in the project any more (renamed or deleted?). ${passageText(note)} Your note: “${oneLine(note.body, 120)}”`,
      choose,
    );
    if (go !== choose) return;
    const places = await p.stet.notePlaces(note.id);
    const pick = await vscode.window.showQuickPick(
      places.map((f) => ({ label: f.file, ...(f.holds ? { description: "has the passage" } : {}) })),
      { title: `Which file is ${note.file} now?`, placeHolder: `${note.id} is attached to the passage there` },
    );
    if (!pick) return;
    const doc = await vscode.workspace.openTextDocument(p.fileUri(pick.label));
    const text = toLf(doc.getText());
    const span = p.stet.locateNoteInText(note, text);
    if (span) {
      if (await this.moveNote(p, note, pick.label, { ...span, text })) await this.showNote(note.id);
      return;
    }
    await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.ext.navigation.columnFor(doc.uri) });
    await this.attachToSelection(t, `${pick.label} doesn't have the passage of ${note.id}. ${passageText(note)}`);
  }

  /** Offer to put a note whose passage isn't found on what the reviewer selects instead. */
  private async attachToSelection(t: { project: Project; note: Note }, why: string): Promise<void> {
    const attach = "Attach to selection";
    // The message stays while the passage is selected in the editor.
    if ((await vscode.window.showWarningMessage(`${why} Select where it belongs now, then choose ${attach}.`, attach)) !== attach) return;
    const ed = vscode.window.activeTextEditor;
    const file = ed && this.ext.projectFor(ed.document.uri) === t.project ? t.project.relPath(ed.document.uri) : null;
    if (!ed || !file || ed.selection.isEmpty)
      return void vscode.window.showInformationMessage(
        `${t.note.id} stays where it was: select the passage in a file of the project first, then choose Show note again.`,
      );
    const text = toLf(ed.document.getText());
    const idx = new LineIndex(text);
    const { start, end } = ed.selection;
    const to = { start: idx.offset(start.line, start.character), end: idx.offset(end.line, end.character), text };
    await this.moveNote(t.project, t.note, file, to);
  }

  private async moveNote(p: Project, note: Note, file: string, to: { start: number; end: number; text: string }): Promise<boolean> {
    const ok = await this.ext.run(p, async () => {
      await p.stet.moveNote(note.id, { file, start: to.start, end: to.end, text: to.text });
      return true;
    });
    if (ok) announce(`$(note) ${note.id} is attached to ${file} now.`);
    return !!ok;
  }

  async replyThread(reply: vscode.CommentReply, threads: Threads): Promise<void> {
    const note = threads.noteForThread(reply.thread);
    if (note) return this.replyNote(note.project, note.note, reply.text);
    const draft = this.drafts.get(reply.thread);
    // A new thread away from proposed changes (or one holding a note not sent yet): a note for
    // an agent on those lines.
    if (draft !== undefined) return this.sendFromThread(reply.thread, `${draft}\n\n${reply.text}`);
    const hit = await threads.itemForThread(reply.thread);
    if (!hit) {
      if (!threads.isOwn(reply.thread)) await this.sendFromThread(reply.thread, reply.text);
      return;
    }
    if (!threads.isOwn(reply.thread)) reply.thread.dispose();
    const ok = await this.ext.run(hit.project, async () => {
      await hit.project.stet.comment(hit.item.id, reply.text, "user");
      return true;
    });
    if (ok) {
      this.ext.replies.markRead(hit.project, hit.item);
      announce(`$(comment) Reply on ${hit.item.id} sent.`);
    }
  }
}
