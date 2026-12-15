/** Undo: the decisions made in this window, latest last, and the *Undo* button after each. */
import { type Item, plural } from "@stet/core";
import * as vscode from "vscode";
import { announce } from "./announce.js";
import type { StetExtension } from "./extension.js";
import type { Project } from "./project.js";
import { undidText } from "./questions.js";

/** How many decisions *Undo* can go back. */
const UNDO_DEPTH = 50;
type Decision = "accept" | "rejection" | "revision request";
/** How long *Undo* stays in the status bar after a decision. */
const UNDO_SHOWN_MS = 15_000;

export class UndoStack {
  constructor(private readonly ext: StetExtension) {}

  /** *Undo* for a few seconds after each decision. */
  readonly undoButton = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);

  /** Decisions made in this window, latest last, for *Undo* (`u`): one per press, back to the oldest. */
  private decisions: { project: Project; ids: string[]; what: Decision; decisions: Record<string, string>; revising: string[] }[] = [];
  private undoTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Remember a decision for *Undo* (`u` in the panel), and offer the button for a few seconds.
   * `items`: as the decision left them, with the decision's id in their history: Undo takes back
   * that decision only, not a later one made in the CLI or another window. `revising`: the linked
   * changes a rejection asked the agent to revise, which Undo takes back with it.
   */
  noteDecision(p: Project, items: readonly Pick<Item, "id" | "history">[], what: Decision, revising: string[] = []): void {
    if (!items.length) return;
    const ids = items.map((i) => i.id);
    const decisions = Object.fromEntries(items.flatMap((i) => (i.history.at(-1)?.decision ? [[i.id, i.history.at(-1)!.decision!]] : [])));
    this.decisions.push({ project: p, ids, what, decisions, revising });
    if (this.decisions.length > UNDO_DEPTH) this.decisions.shift();
    this.showUndo();
  }

  private showUndo(): void {
    // The panel's title has Undo while there is something to undo: mouse users had only the
    // status-bar button for 15 seconds.
    void vscode.commands.executeCommand("setContext", "stet.canUndo", this.decisions.length > 0);
    const d = this.decisions.at(-1);
    if (!d) return void this.undoButton.hide();
    // Ids repeat across projects: which project's 1.1 (follow-up testing cdb7007).
    const label = `Undo the ${d.what} of ${d.ids.length > 3 ? `${d.ids.length} changes` : d.ids.join(", ")}${d.revising.length ? `, and the revision request for ${d.revising.join(", ")}` : ""}${this.ext.replies.inWhich(d.project)}`;
    this.undoButton.text = `$(discard) Undo`;
    this.undoButton.tooltip = `${label} (u in the Stet panel)`;
    this.undoButton.accessibilityInformation = { label, role: "button" };
    this.undoButton.command = "stet.undoLast";
    this.undoButton.show();
    clearTimeout(this.undoTimer);
    this.undoTimer = setTimeout(() => this.undoButton.hide(), UNDO_SHOWN_MS);
  }

  /** Finish review committed `p`'s accepts: they can't be undone here any more. */
  forgetAccepts(p: Project): void {
    this.decisions = this.decisions.filter((d) => !(d.project === p && d.what === "accept"));
    this.showUndo();
    this.undoButton.hide();
  }

  /**
   * Undo the latest decision made here that isn't undone yet (all the changes it decided); each
   * press goes one further back. Says so when it was decided again since or committed.
   */
  async undoLast(): Promise<void> {
    // Taken off the stack once undone, or known to be past undoing (decided again, committed):
    // an undo that fails otherwise stays there for another try (maintainer review b5c54ee round 2, 6).
    const d = this.decisions.at(-1);
    this.undoButton.hide();
    if (!d)
      return void vscode.window.showInformationMessage(
        "Nothing more to undo: every decision made in this window is undone, committed, or older than this session.",
      );
    const state: Record<Decision, string> = { accept: "accepted", rejection: "rejected", "revision request": "needs_revision" };
    const undone: string[] = [];
    const restored: string[] = [];
    let settled = false;
    await this.ext.run(d.project, async () => {
      const todo: string[] = [];
      for (const id of d.ids) {
        const it = await d.project.stet.getItem(id);
        // Decided again since.
        if (!it || it.status !== state[d.what]) continue;
        if (it.resolution?.committed) {
          settled = true;
          throw new Error(`The accept of ${it.id} is committed already, so Stet can't take it back.`);
        }
        todo.push(id);
      }
      if (todo.length) {
        // Everything the undo writes, the rest of a linked change included.
        await this.ext.saveFiles(d.project, await d.project.stet.undoFiles(todo));
        // All at once, with progress when it takes a moment: one by one, 400 changes took 16 s
        // without a word.
        const r = await vscode.window.withProgress(
          {
            location: todo.length > 20 ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.Window,
            title: `Stet: undoing the ${d.what} of ${plural(todo.length, "change")}${this.ext.replies.inWhich(d.project)}…`,
          },
          () => d.project.stet.undoMany(todo, { decisions: d.decisions }),
        );
        undone.push(...r.reopened.map((i) => i.id));
        restored.push(...r.restored.map((i) => i.id));
      }
      settled = true;
    });
    if (settled) this.decisions = this.decisions.filter((x) => x !== d);
    void vscode.commands.executeCommand("setContext", "stet.canUndo", this.decisions.length > 0);
    if (!settled) return; // it said why; the same decision is next again
    if (undone.length) announce(undidText(d.what, undone, restored, this.ext.replies.inWhich(d.project)), 5000);
    else announce(`$(info) The ${d.what} of ${d.ids.join(", ")}${this.ext.replies.inWhich(d.project)} was already undone or decided again`, 5000);
  }

  /** Undo a decision from the History: the change is pending again (an accept is taken out of your file). */
  async undo(arg: unknown): Promise<void> {
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    const { project: p, item } = t;
    const r = await this.ext.run(p, async () => {
      // Everything the undo writes: core undoes the rest of a linked change too (maintainer
      // review b5c54ee round 2, 5).
      await this.ext.saveFiles(p, await p.stet.undoFiles([item.id]));
      return p.stet.undo(item.id);
    });
    if (r) {
      const what = item.status === "accepted" ? "accept" : item.status === "needs_revision" ? "revision request" : "rejection";
      const ids = (xs: Item[]) => xs.map((i) => i.id);
      announce(undidText(what, ids(r.reopened), ids(r.restored), this.ext.replies.inWhich(p)), 5000);
    }
  }
}
