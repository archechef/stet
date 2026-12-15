/**
 * *Resume last review*: where the user was in this workspace, kept across windows (their filter and
 * the change they were on last), and the way back there. A reopened window shows everything, so new
 * work is seen; the command is the choice to go on where you stopped (usability review v0.25.0).
 */
import { foldPath, type Item, isLiveItem, plural } from "@stet/core";
import * as vscode from "vscode";
import { announce } from "./announce.js";
import type { StetExtension } from "./extension.js";
import { filterFor, filterText, matchesFilter, type PanelFilter } from "./model.js";
import type { Project } from "./project.js";

interface LastReview {
  filter?: PanelFilter | null;
  /** The project's folder and the change. */
  path?: string;
  id?: string;
}

/**
 * The change to go back to for `id`: itself while it is open, else the newest version of it the
 * agent sent since, if that is. Undefined when it was decided.
 */
export function resumeAt(items: readonly Item[], id: string): Item | undefined {
  let it = items.find((i) => i.id === id);
  const seen = new Set<string>();
  while (it && !isLiveItem(it) && !seen.has(it.id)) {
    seen.add(it.id);
    const was = it.id;
    it = items.find((i) => i.supersedes === was);
  }
  return it && isLiveItem(it) ? it : undefined;
}

/** What is left, yours and the agent's apart: "3 waiting for you · 1 awaiting revision". */
export function leftText(items: readonly Pick<Item, "status">[]): string {
  const revising = items.filter((i) => i.status === "needs_revision").length;
  return [`${items.filter((i) => i.status === "pending").length} waiting for you`, ...(revising ? [`${revising} awaiting revision`] : [])].join(" · ");
}

export class LastReviewed {
  static readonly KEY = "stet.lastReview";
  /** As the last window left it, until it is resumed. */
  private before: LastReview | undefined;
  private now: LastReview = {};

  constructor(private readonly ext: StetExtension) {
    this.before = ext.ctx.workspaceState.get<LastReview>(LastReviewed.KEY);
  }

  /** The user went to this change. */
  at(p: Project, item: Pick<Item, "id" | "status">): void {
    if (!isLiveItem(item) || (this.now.id === item.id && this.now.path === p.mainPath)) return;
    this.save({ ...this.now, path: p.mainPath, id: item.id });
  }

  filtered(filter: PanelFilter | null): void {
    this.save({ ...this.now, filter });
  }

  private save(l: LastReview): void {
    this.now = l;
    void this.ext.ctx.workspaceState.update(LastReviewed.KEY, l);
  }

  async resume(): Promise<void> {
    const last = this.before?.filter || this.before?.id ? this.before : this.now;
    this.before = undefined;
    if (!last.filter && !last.id)
      return void vscode.window.showInformationMessage("No review to resume here yet: pick a change in the Review list to start one.");
    const ps = this.ext.allProjects();
    const open = ps.flatMap((p) => p.snapshot.items.filter(isLiveItem).map((item) => ({ p, item })));
    const shows = (f: PanelFilter) =>
      open.some(({ p, item }) => {
        const own = filterFor(f, p.mainPath)!;
        return !own.project && matchesFilter(item, own);
      });
    // A filter that matches nothing any more would show an empty list.
    const gone = last.filter && !shows(last.filter) ? ` Your filter (${filterText(last.filter)}) matches nothing now, so everything is shown.` : "";
    await this.ext.panel.setFilter(last.filter && !gone ? last.filter : null);

    const p = last.path === undefined ? undefined : this.ext.projects.get(foldPath(last.path));
    const was = p && last.id !== undefined ? resumeAt(p.snapshot.items, last.id) : undefined;
    const rows = this.ext.panel.itemsInOrder();
    const row = rows.find((e) => e.project === p && e.node?.type === "item" && e.node.item.id === was?.id);
    // Decided since, or hidden by the filter: the next one to decide, of the same project first.
    const pending = rows.filter((e) => e.node?.type === "item" && e.node.item.status === "pending");
    const to = row ?? pending.find((e) => e.project === p) ?? pending[0];
    const left = leftText(open.map((o) => o.item));
    if (to?.node?.type !== "item")
      return void vscode.window.showInformationMessage(
        `Nothing is waiting for your decision${open.length ? `: ${plural(open.length, "change")} awaiting the agent's revision` : ""}.${gone}`,
      );
    const id = to.node.item.id;
    if (this.ext.tree.visible) await this.ext.panel.select(to, false);
    await this.ext.navigation.showItem(to);
    const here =
      !row && last.id
        ? `${last.id} was decided or is not shown: at ${id}`
        : id === last.id || !last.id
          ? `At ${id}`
          : `At ${id}, the new version of ${last.id}`;
    if (gone) void vscode.window.showInformationMessage(`${here}. ${left}.${gone}`);
    else announce(`$(debug-continue) ${here}${this.ext.replies.inWhich(to.project)} · ${left}`, 8000);
  }
}
