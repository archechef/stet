/** Replies you haven't seen yet: counted per change and note, remembered per workspace, and the way to them. */
import { type Item, isLiveItem, type Note, plural } from "@stet/core";
import * as vscode from "vscode";
import type { El } from "./common.js";
import type { StetExtension } from "./extension.js";
import { unreadReplies } from "./model.js";
import type { Project } from "./project.js";
import { noLinks, oneLine, STATUS_TEXT } from "./text.js";

/** A change or note with replies you haven't seen. */
export type UnreadThread = { project: Project; unread: number } & ({ item: Item; note?: undefined } | { note: Note; item?: undefined });

/** How a thread with new replies is listed: what it is on, whose, and the latest reply. */
export function replyRow(t: UnreadThread, where = ""): { label: string; description: string; detail: string } {
  const x = t.item ?? t.note;
  const state = t.item
    ? isLiveItem(t.item)
      ? STATUS_TEXT[t.item.status]
      : `${STATUS_TEXT[t.item.status]}, in History`
    : t.note.state === "resolved"
      ? "resolved note, in History"
      : "note";
  return {
    label: `${x.id} ${x.file}`,
    description: `${x.agent}${where} · ${state}${t.unread > 1 ? ` · ${t.unread} new` : ""}`,
    detail: `“${oneLine(lastReply(x), 200)}”`,
  };
}

const lastReply = (x: Item | Note): string => x.thread.findLast((e) => e.author === "agent")?.text ?? "";

export class UnreadReplies {
  constructor(private readonly ext: StetExtension) {}

  /** How many entries of each thread you have seen, by `project|id`; `project|*` marks a project counted from. */
  seen: Record<string, number> = {};
  static readonly SEEN = "stet.seenThreads";

  private seenKey = (p: Project, id: string) => `${p.mainPath}|${id}`;

  /** Agent replies on a change or note you haven't seen. */
  unread(p: Project, x: { id: string; thread: readonly { author: string }[] }): number {
    return unreadReplies(x.thread, this.seen[this.seenKey(p, x.id)] ?? 0);
  }

  /** Unread replies on the changes and notes of `p` that match `pred`. */
  unreadOf(p: Project, pred: (x: { agent: string }) => boolean): number {
    const s = p.snapshot;
    return [...s.items.filter((i) => isLiveItem(i) || i.thread.length), ...s.notes].filter(pred).reduce((n, x) => n + this.unread(p, x), 0);
  }

  /**
   * " in paper-typst" when the window has several projects: ids repeat across projects, and with
   * a screen reader these results are all the feedback there is.
   */
  inWhich(p: Project): string {
    return this.ext.projects.size > 1 ? ` in ${p.name}` : "";
  }

  /** New replies beside the status bar's counts: that item opens the Review list, where a reply on a decided change isn't. */
  readonly button = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49.5);

  showButton(count: number): void {
    void vscode.commands.executeCommand("setContext", "stet.unread", count > 0);
    if (!count) return void this.button.hide();
    const label = `${count} new repl${count === 1 ? "y" : "ies"}`;
    this.button.text = `$(comment-unresolved) ${label}`;
    this.button.tooltip = `Stet: ${label} from agents. Click to go to ${count === 1 ? "it" : "them"}.`;
    this.button.accessibilityInformation = { label: `Stet: ${label} from agents, go to ${count === 1 ? "it" : "them"}`, role: "button" };
    this.button.command = "stet.showReplies";
    this.button.show();
  }

  /** Every change (decided ones too) and note with new replies, open ones first. */
  threads(): UnreadThread[] {
    const all = this.ext
      .allProjects()
      .flatMap((project): UnreadThread[] => [
        ...project.snapshot.items.map((item) => ({ project, item, unread: this.unread(project, item) })),
        ...project.snapshot.notes.map((note) => ({ project, note, unread: this.unread(project, note) })),
      ]);
    const open = (t: UnreadThread) => (t.item ? isLiveItem(t.item) : t.note.state === "open");
    const news = all.filter((t) => t.unread);
    return [...news.filter(open), ...news.filter((t) => !open(t))];
  }

  /** Go to the new reply, or to the one picked of several. */
  async show(): Promise<void> {
    const ts = this.threads();
    if (!ts.length) return void vscode.window.showInformationMessage("No new replies from agents.");
    const picked =
      ts.length === 1
        ? ts[0]
        : (
            await vscode.window.showQuickPick(
              ts.map((t) => ({ ...replyRow(t, this.inWhich(t.project)), t })),
              { title: `${plural(ts.length, "thread")} with new replies`, placeHolder: "Go to…", matchOnDescription: true, matchOnDetail: true },
            )
          )?.t;
    if (picked) await this.goTo(picked);
  }

  private async goTo(t: UnreadThread): Promise<void> {
    const { project } = t;
    if (t.note) {
      await this.ext.notes.showNote({ project, node: { type: "note", note: t.note } } satisfies El);
      if (t.note.state === "open") return; // its thread is there, at its passage
    } else {
      const el: El = { project, node: { type: "item", item: t.item, parent: "" } };
      if (isLiveItem(t.item)) return this.ext.navigation.showItem(el);
      // Its row last: opening the diff marks it read, which redraws History, and a redraw after the
      // row was selected may lose the selection.
      await this.ext.navigation.showDiff(el);
      await this.ext.revealInHistory(t.item, project);
    }
    // A decided change's diff and a resolved note's passage don't show the conversation: the reply itself.
    const x = t.item ?? t.note;
    const reply = "Reply…";
    const text = noLinks(
      `${x.agent} on ${x.id}${this.inWhich(project)} (${t.item ? STATUS_TEXT[t.item.status] : "resolved note"}): “${oneLine(lastReply(x), 400)}”`,
    );
    const pick = await vscode.window.showInformationMessage(text, ...(t.item ? [reply] : []));
    if (pick === reply && t.item) await vscode.commands.executeCommand("stet.comment", { path: project.mainPath, id: t.item.id });
  }

  /** You saw the thread of a change or note (went to it, replied). */
  markRead(p: Project, x: { id: string; thread: readonly unknown[] }): void {
    const k = this.seenKey(p, x.id);
    if ((this.seen[k] ?? 0) >= x.thread.length) return;
    this.seen[k] = x.thread.length;
    void this.ext.ctx.workspaceState.update(UnreadReplies.SEEN, this.seen);
    void this.ext.onProjectChanged();
  }

  /** The first time a project is seen here, its replies so far count as read: no flood of old ones. */
  baselineSeen(): void {
    let changed = false;
    for (const p of this.ext.projects.values()) {
      const mark = this.seenKey(p, "*");
      if (this.seen[mark]) continue;
      for (const x of [...p.snapshot.items, ...p.snapshot.notes]) if (x.thread.length) this.seen[this.seenKey(p, x.id)] = x.thread.length;
      if (!p.snapshot.items.length && !p.snapshot.notes.length && !p.snapshot.agents.length) continue; // not loaded yet
      this.seen[mark] = 1;
      changed = true;
    }
    if (changed) void this.ext.ctx.workspaceState.update(UnreadReplies.SEEN, this.seen);
  }
}
