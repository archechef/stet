/** Deciding changes: accept, reject, edit, comment, revise, review a file, finish the review. */
import { type Group, type Item, isLiveItem, itemEffect, partId, pendingInRound, plural, roundOf, StetError } from "@stet/core";
import * as vscode from "vscode";
import { acceptAction, acceptQuestion, changeActions, withIcon } from "../actions.js";
import { announce } from "../announce.js";
import { inProject } from "../comments.js";
import type { El } from "../common.js";
import { EDIT_SCHEME, EditFiles } from "../edits.js";
import type { StetExtension } from "../extension.js";
import { commandTarget, fromPanel, type Ref } from "../model.js";
import { previewPlace } from "../preview.js";
import type { Project } from "../project.js";
import {
  bulkQuestion,
  dissolveQuestion,
  FINISH_SAVE,
  failedAcceptActions,
  fileQuestion,
  finishQuestion,
  hiddenText,
  manyQuestion,
  rejectManyTitle,
  rejectTitle,
  reviewCount,
  type ScopeQuestion,
  scopeQuestion,
} from "../questions.js";
import { REVIEW_SCHEME, ReviewFiles } from "../review.js";
import { actionsTitle } from "../rows.js";
import { editedPart, editFrame, noLinks, oneLine, toLf } from "../text.js";
import { saveBoxWording } from "../wording.js";

/** Longest change (one line) edited in an input box; that box shows about this many characters. */
const SHORT_EDIT = 80;

/** What Accept all / Reject all act on: a group's, part's, round's or file's pending changes. */
interface DecisionScope {
  project: Project;
  ids: string[];
  what: string;
  changeset: boolean;
  linked: boolean;
  /** A file's changes (the panel grouped by file). */
  file?: string;
}

export class ReviewCommands {
  constructor(private readonly ext: StetExtension) {}

  /** Whether the active file has pending changes (the editor title's Review button). */
  async updateFileContext(): Promise<void> {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const p = uri && this.ext.projectFor(uri);
    const rel = p?.relPath(uri!);
    const has = !!rel && p!.snapshot.items.some((i) => i.file === rel && i.kind === "modify" && isLiveItem(i));
    await vscode.commands.executeCommand("setContext", "stet.fileHasChanges", has);
  }

  /**
   * Open the review of a file: the file now ↔ the file with all its pending changes, editable.
   * From a file's row (the panel grouped by file), the changes of that row's agent, when another
   * agent has changes in the file too.
   */
  /** The title of a file's review: how many of its changes it shows, and why not the rest. */
  private async reviewTitle(p: Project, file: string, shown: Item[], agent?: string): Promise<string> {
    const doc = await p.stet.reviewOf(
      file,
      await this.ext.navigation.currentText(p, file),
      shown.map((i) => i.id),
    );
    return `${file}${inProject(p)}: yours ↔ ${reviewCount(shown.length, doc.skipped.length - doc.unplaced.length, doc.unplaced.length)}${agent !== undefined ? ` of ${agent}` : ""} (editable)`;
  }

  async reviewFile(arg: unknown): Promise<void> {
    let p: Project | undefined;
    let file: string | null | undefined;
    let agent: string | undefined;
    if (arg instanceof vscode.Uri) {
      p = this.ext.projectFor(arg);
      file = p?.relPath(arg);
    } else if (arg && typeof arg === "object" && (arg as { node?: { type?: string } }).node?.type === "file") {
      // A file's row (the panel grouped by file).
      const row = arg as { project: { mainPath: string }; node: { file: string; agent: { id: string } } };
      p = this.ext.allProjects().find((x) => x.mainPath === row.project.mainPath);
      file = row.node.file;
      agent = row.node.agent.id;
    } else if (arg !== undefined) {
      const t = await this.ext.targetItem(arg);
      if (t) [p, file] = [t.project, t.item.file];
    } else {
      const uri = vscode.window.activeTextEditor?.document.uri;
      p = uri && this.ext.projectFor(uri);
      file = p && uri ? p.relPath(uri) : undefined;
    }
    if (!p || !file) return void vscode.window.showInformationMessage("Open a file of a Stet project, or select one of its changes in the Stet panel.");
    const all = p.snapshot.items.filter((i) => i.file === file && i.kind === "modify" && isLiveItem(i));
    const others = agent !== undefined && all.some((i) => i.agent !== agent);
    const shown = others ? all.filter((i) => i.agent === agent) : all;
    if (!shown.length) {
      // Added, deleted, renamed or binary: nothing to edit, but its diff (follow-up testing cdb7007).
      const whole = p.snapshot.items.find((i) => i.file === file && isLiveItem(i) && (agent === undefined || i.agent === agent));
      if (whole) return this.ext.navigation.showDiff({ path: p.mainPath, id: whole.id } satisfies Ref);
    }
    if (!shown.length) return void vscode.window.showInformationMessage(`${file} has no pending changes${others ? ` of ${agent}'s` : ""}.`);
    const right = ReviewFiles.uriFor(p, file, others ? shown.map((i) => i.id) : undefined);
    await vscode.commands.executeCommand(
      "vscode.diff",
      this.ext.navigation.diffLeft(p, file),
      right,
      await this.reviewTitle(p, file, shown, others ? agent : undefined),
      { preview: false, viewColumn: this.ext.navigation.columnFor(right) },
    );
  }

  /** An action from a review document: its unsaved edits first, so a decision uses what the user sees. */
  async reviewRun(uri: string, command: string, args: unknown[] = []): Promise<void> {
    // More… only opens a menu: the buffer stays as it is until an action is chosen, which then
    // saves (usability review v0.25.0: opening and cancelling the menu had saved the draft, and an
    // edit outside the changes kept the menu from opening at all).
    if (command === "stet.changeActions") return this.changeActions(args[0], uri);
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri);
    if (doc?.isDirty && !(await doc.save())) return; // the save failed (and said why)
    await vscode.commands.executeCommand(command, ...args);
  }

  /** ✓ Accept in a review document: its unsaved edits first, so the accept uses what the user sees. */
  async reviewAccept(uri: vscode.Uri, ref: unknown): Promise<void> {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (doc?.isDirty && !(await doc.save())) return; // the save failed (and said why)
    await this.accept(ref);
  }

  /** Drop the user's wording for a change: the agent's text again. */
  async clearDraft(arg: unknown): Promise<void> {
    const t = await this.ext.targetItem(arg);
    if (t) await this.ext.run(t.project, () => t.project.stet.clearDraft(t.item.id));
  }

  async accept(arg: unknown, all?: unknown): Promise<void> {
    const many = this.selectedMany(arg, all);
    if (many) return this.acceptMany(many.project, many.items, fromPanel(arg));
    // From the palette in a review or a change's editor: its unsaved wording first, as its ✓ Accept does.
    if (commandTarget(arg).kind === "none") {
      const doc = vscode.window.activeTextEditor?.document;
      if (doc?.isDirty && (doc.uri.scheme === REVIEW_SCHEME || doc.uri.scheme === EDIT_SCHEME) && !(await doc.save())) return;
    }
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    const { project: p, item } = t;
    const c = await this.acceptWhat(p, item);
    if (c) await this.ext.panel.decide(p, item.id, fromPanel(arg), () => this.doAccept(p, c.ids, { overrideLinked: c.overrideLinked }));
  }

  /**
   * What to accept with `item`: itself (with the other half of its move), or, if it is linked with
   * other pending changes, what the user picks (`acceptQuestion`). Undefined if they cancelled.
   */
  private async acceptWhat(p: Project, item: Item): Promise<{ ids: string[]; overrideLinked: boolean } | undefined> {
    const q = acceptQuestion(this.ext.model(p), item);
    if (!q) return { ids: this.ext.model(p).withMove(item), overrideLinked: false };
    const pick = await vscode.window.showQuickPick(
      q.choices.map((c) => ({ label: c.label, detail: c.detail, c })),
      { title: q.title },
    );
    return pick?.c;
  }

  /**
   * With several changes selected, an action that takes one says which one it took: Request revision,
   * Comment, Edit and Diff acted on one without a word.
   */
  onlyOne(action: string, item: Item, arg: unknown, all: unknown): void {
    const els: El[] = Array.isArray(all) ? (all as El[]) : arg === "panel" ? [...this.ext.tree.selection] : [];
    const n = els.filter((e) => e?.node?.type === "item").length;
    if (n > 1) announce(`$(info) ${action} takes one change at a time: ${item.id}, not the other ${n - 1} selected.`, 6000);
  }

  /**
   * The pending changes selected in the panel, when there are several: a menu or button of a row
   * passes the selection as its second argument, a key in the panel uses the panel's selection.
   * Undefined for one change, so the usual one-change path runs.
   */
  private selectedMany(arg: unknown, all: unknown): { project: Project; items: Item[] } | undefined {
    const els: El[] = Array.isArray(all) ? (all as El[]) : arg === "panel" ? [...this.ext.tree.selection] : [];
    const items = els.filter((e) => e?.node?.type === "item" && isLiveItem((e.node as { item: Item }).item));
    if (items.length < 2) return undefined;
    const project = items[0]!.project;
    if (items.some((e) => e.project !== project)) {
      void vscode.window.showInformationMessage("Select changes of one project at a time.");
      return { project, items: [] };
    }
    return {
      project,
      items: items.map((e) => this.ext.model(project).item((e.node as { item: Item }).item.id)).filter((i): i is Item => !!i && isLiveItem(i)),
    };
  }

  /** Accept several selected changes; asks whether to take along what they are linked with. */
  private async acceptMany(p: Project, items: Item[], panel: boolean): Promise<void> {
    if (!items.length) return;
    const ids = [...new Set(items.flatMap((i) => this.ext.model(p).withMove(i)))];
    const rest = this.ext.model(p).linkedRest(ids);
    // Other parts of their groups too, as a single Accept asks: a label's part was accepted
    // without its references, unasked.
    const others = this.ext.model(p).otherParts(ids);
    let take = ids;
    let overrideLinked = false;
    if (rest.length || others.length) {
      const q = manyQuestion(
        "Accept",
        ids.length,
        rest.map((r) => r.id),
        others.map((o) => o.id),
      );
      const pick = await vscode.window.showQuickPick(q.choices, { title: q.title });
      if (!pick) return;
      if (pick.withRest) take = [...ids, ...rest.map((r) => r.id), ...(pick.withGroups ? others.map((o) => o.id) : [])];
      else overrideLinked = true;
    }
    await this.ext.panel.decide(p, ids[0]!, panel, () => this.doAccept(p, take, { overrideLinked }));
  }

  /** Reject several selected changes with one reason; asks about what they are linked with. */
  private async rejectMany(p: Project, items: Item[], panel: boolean): Promise<void> {
    if (!items.length) return;
    const ids = [...new Set(items.flatMap((i) => this.ext.model(p).withMove(i)))];
    const rest = this.ext.model(p).linkedRest(ids);
    let mode: "all" | "only" | undefined;
    if (rest.length) {
      const q = manyQuestion(
        "Reject",
        ids.length,
        rest.map((r) => r.id),
      );
      const pick = await vscode.window.showQuickPick(q.choices, { title: q.title });
      if (!pick) return;
      mode = pick.withRest ? "all" : "only";
    }
    const reason = await this.reason(rejectManyTitle(ids.length, rest.length, mode));
    if (reason === undefined) return;
    await this.ext.panel.decide(p, ids[0]!, panel, () =>
      this.ext.run(p, async () => {
        const r = await p.stet.reject(ids, { ...(reason ? { reason } : {}), ...(mode ? { mode } : {}) });
        const warnings = await p.stet.partlyDecided(r);
        this.ext.undos.noteDecision(p, r, "rejection");
        this.rejected(p, r, warnings);
      }),
    );
  }

  /** Accept only this change of a linked group (breaks it; the agent is asked to repair it). */
  async acceptOnly(arg: unknown): Promise<void> {
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    const { project: p, item } = t;
    const own = this.ext.model(p).withMove(item);
    const rest = this.ext.model(p).linkedRest(own);
    await this.ext.panel.decide(p, item.id, fromPanel(arg), () => this.doAccept(p, own, { overrideLinked: rest.length > 0 }));
  }

  /** More…: every action on a change, the same list as in its hover and under Ctrl+. in the editor. */
  /** Every action on a change, in a menu; `via`: the review document it was opened from, whose edits the chosen action saves first. */
  async changeActions(arg: unknown, via?: string): Promise<void> {
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    const { project: p, item } = t;
    const actions = changeActions(this.ext.model(p), p.mainPath, item, {
      previews: previewPlace() !== "off",
      lost: !(await this.ext.panel.placeOf(p, item)).found,
    });
    type Pick = vscode.QuickPickItem & { action?: (typeof actions)[number] };
    const items: Pick[] = [];
    actions.forEach((a, i) => {
      if (i > 0 && actions[i - 1]!.tier !== a.tier) items.push({ label: "", kind: vscode.QuickPickItemKind.Separator });
      items.push({
        label: withIcon(a),
        description: a.key ? `${a.key === a.key.toUpperCase() ? "Shift+" : ""}${a.key.toUpperCase()} in the panel` : undefined,
        detail: a.detail,
        action: a,
      });
    });
    const pick = await vscode.window.showQuickPick(items, {
      title: actionsTitle(item, this.ext.model(p).get),
      placeHolder: "What to do with this change",
      matchOnDetail: true,
    });
    if (!pick?.action) return;
    if (via) await this.reviewRun(via, pick.action.command, pick.action.args);
    else await vscode.commands.executeCommand(pick.action.command, ...pick.action.args);
  }

  /** What an item must be decided with: "the linked group" or "part 2 “Section 3”". */
  private unitName(p: Project, item: Item): string {
    const part = this.ext.model(p).partOf(item);
    return part ? `part ${part.index + 1} “${part.group.parts![part.index]!.title}”` : "the linked group";
  }

  private async doAccept(
    p: Project,
    ids: string[],
    opts: { overrideLinked?: boolean; edited?: Record<string, string>; confirmEffects?: boolean } = {},
  ): Promise<void> {
    // Files that take effect once accepted (a latexmkrc, .gitattributes, AGENTS.md…): asked
    // explicitly, with what they set off.
    const model = this.ext.model(p);
    const cfg = await p.stet.config();
    const affected = new Set(ids);
    for (const id of ids) {
      const item = model.item(id);
      if (item) for (const partner of model.withMove(item)) affected.add(partner);
    }
    const effects = [...affected].flatMap((id) => {
      const item = model.item(id);
      const reason = item && itemEffect(item, cfg);
      return item && reason ? [{ item, reason }] : [];
    });
    if (effects.length) {
      const ok = `Accept ${effects.length > 1 ? "them" : "it"}`;
      const pick = await vscode.window.showWarningMessage(
        `${effects.map(({ item }) => item.id).join(", ")} ${effects.length > 1 ? "change files that take" : "changes a file that takes"} effect once accepted.`,
        {
          modal: true,
          detail:
            effects.map(({ item, reason }) => `${item.id} ${item.file}: ${reason}.`).join("\n") +
            "\n\nLook at the content first (Diff this change, or the hover).",
        },
        ok,
      );
      if (pick !== ok) return;
      opts = { ...opts, confirmEffects: true };
    }
    const files = ids.flatMap((id) => {
      const it = this.ext.model(p).item(id);
      return it ? [it.file, ...(it.oldFile ? [it.oldFile] : [])] : [];
    });
    // Your wording typed in a Review-file or change tab and not saved yet: saved first, so the
    // accept uses it. A save it refuses stops the accept.
    if (!(await this.ext.saveWording(p, ids, files))) return;
    await this.ext.run(p, async () => {
      // Your unsaved edits of these files are saved only for an accept that will work (D7). With
      // none, there is nothing to save, and the accept itself checks the same (performance
      // review 27bf2c8, 1).
      const unsaved = this.ext.unsavedTexts(p, files);
      if (Object.keys(unsaved).length) {
        try {
          await p.stet.checkAccept(ids, { ...opts, unsaved });
        } catch (e) {
          if (this.offerInstead(p, ids, e)) return;
          throw e;
        }
        await this.ext.saveFiles(p, files);
      }
      let r: Awaited<ReturnType<typeof p.stet.accept>>;
      try {
        r = await p.stet.accept(ids, opts);
      } catch (e) {
        if (this.offerInstead(p, ids, e)) return;
        throw e;
      }
      this.ext.undos.noteDecision(p, r.accepted, "accept");
      const msg = [
        `Accepted ${r.accepted.map((i) => i.id).join(", ")}${this.ext.replies.inWhich(p)}${r.committed ? ` (committed ${r.committed.slice(0, 7)})` : ""}.`,
      ];
      if (r.stale.length) msg.push(`Now stale (overlapped): ${r.stale.map((i) => i.id).join(", ")}.`);
      msg.push(...r.warnings);
      if (r.warnings.length) void vscode.window.showWarningMessage(noLinks(msg.join(" ")));
      else announce(`$(check) ${msg.join(" ")}`, 4000);
    });
  }

  /**
   * A change that can't be found in your file any more: the failed accept offers Reject… and
   * Request revision…, as its More… list does. False for other failures.
   */
  private offerInstead(p: Project, ids: string[], e: unknown): boolean {
    const instead = failedAcceptActions(ids, e);
    if (!instead.length) return false;
    const ref: Ref = { path: p.mainPath, id: ids[0]! };
    void vscode.window.showErrorMessage(noLinks((e as Error).message), ...instead).then((pick) => {
      if (pick) void vscode.commands.executeCommand(pick === "Reject…" ? "stet.reject" : "stet.revise", ref);
    });
    return true;
  }

  /**
   * The pending changes a group, a changeset, or a change's group stands for (Accept all /
   * Reject all). Tells the user and returns undefined when there is nothing to act on.
   */
  private async scope(arg: unknown): Promise<DecisionScope | undefined> {
    const t = await this.ext.target(arg);
    if (!t?.node) return undefined;
    const p = t.project;
    const model = this.ext.model(p);
    let n = t.node;
    if (n.type === "item") {
      const it = n.item;
      const g = model.linkedGroup(it) ?? it.groups.map((x) => model.group(x)).find((x): x is Group => !!x && x.kind !== "atomic");
      if (!g) return void vscode.window.showInformationMessage(`${it.id} is not part of a group.`);
      n = { type: "group", group: g };
    }
    if (n.type === "part") {
      const g = n.group;
      const ids = model
        .partMembers(g, n.index)
        .filter(isLiveItem)
        .map((i) => i.id);
      const what = `${partId(g.id, n.index)} “${g.parts?.[n.index]?.title ?? ""}”`;
      return ids.length ? { project: p, ids, what, changeset: false, linked: true } : void vscode.window.showInformationMessage(`Nothing pending in ${what}.`);
    }
    if (n.type === "group") {
      const ids = model
        .members(n.group)
        .filter(isLiveItem)
        .map((i) => i.id);
      return ids.length
        ? { project: p, ids, what: `${n.group.id} “${n.group.title}”`, changeset: false, linked: n.group.kind === "linked" }
        : void vscode.window.showInformationMessage(`Nothing pending in ${n.group.id}.`);
    }
    if (n.type === "file") {
      const ids = model
        .inFile(n.agent.id, n.file)
        .filter((i) => i.status === "pending")
        .map((i) => i.id);
      return ids.length
        ? { project: p, ids, what: n.file, changeset: false, linked: false, file: n.file }
        : void vscode.window.showInformationMessage(`Nothing of ${n.agent.id}'s is waiting for you in ${n.file}.`);
    }
    if (n.type === "changeset") {
      const cs = n.changeset;
      const ids = pendingInRound(p.snapshot.items, cs.id).map((i) => i.id);
      return ids.length
        ? { project: p, ids, what: `round ${roundOf(cs.id)} “${cs.title}”`, changeset: true, linked: false }
        : void vscode.window.showInformationMessage(`Nothing pending in round ${roundOf(cs.id)}.`);
    }
    return undefined;
  }

  async acceptAll(arg: unknown): Promise<void> {
    const s = await this.scope(arg);
    if (!s) return;
    if (s.file) return this.decideScopeOfFile("Accept", { ...s, file: s.file }, fromPanel(arg));
    if (!s.changeset && this.ext.model(s.project).linkedRest(s.ids).length) return this.decideScopeOfGroup("Accept", s, fromPanel(arg));
    let ids = s.ids;
    if (s.changeset)
      ids = [
        ...ids,
        ...this.ext
          .model(s.project)
          .linkedRest(ids)
          .map((i) => i.id),
      ];
    if (!(await this.askAll("Accept", s, ids))) return;
    await this.ext.panel.decide(s.project, s.ids[0]!, fromPanel(arg), () => this.doAccept(s.project, ids));
  }

  /** Ask before deciding all of `ids`, where `bulkQuestion` says so, with what the panel's filter hides of them. */
  private async askAll(verb: "Accept" | "Reject", s: DecisionScope, ids: string[]): Promise<boolean> {
    const hidden = this.hiddenOf(s.project, ids);
    const ask = bulkQuestion(verb, { ...s, count: ids.length, hidden });
    if (!ask) return true;
    const detail = hiddenText(hidden, ids.length);
    const yes = `${verb} all`;
    return (await vscode.window.showWarningMessage(ask, { modal: true, ...(detail ? { detail } : {}) }, yes)) === yes;
  }

  /** How many of `ids` the panel's filter hides. */
  private hiddenOf(p: Project, ids: string[]): number {
    const model = this.ext.model(p);
    return model.hidden(ids.map((id) => model.item(id)).filter((i): i is Item => !!i)).length;
  }

  private async reason(prompt: string): Promise<string | undefined> {
    return vscode.window.showInputBox({
      title: prompt,
      prompt: "Optional, but it helps the agent: why? (Enter to skip)",
      placeHolder: "e.g. keep the original formula",
    });
  }

  async reject(arg: unknown, all?: unknown): Promise<void> {
    const many = this.selectedMany(arg, all);
    if (many) return this.rejectMany(many.project, many.items, fromPanel(arg));
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    const { project: p, item } = t;
    const own = this.ext.model(p).withMove(item);
    const rest = this.ext.model(p).linkedRest(own);
    let mode: "all" | "revise-rest" | "only" | undefined;
    if (rest.length) {
      const picks = [
        { label: `Reject all ${rest.length + own.length} changes of ${this.unitName(p, item)}`, mode: "all" as const },
        { label: `Reject ${own.join(" + ")}, request a revision of the rest`, mode: "revise-rest" as const },
        { label: `Reject only ${own.join(" + ")}`, mode: "only" as const, detail: "Breaks the linked group; the agent is asked to repair the document." },
      ];
      const pick = await vscode.window.showQuickPick(picks, { title: `${item.id} is linked with ${rest.map((r) => r.id).join(", ")}` });
      if (!pick) return;
      mode = pick.mode;
    }
    const restIds = rest.map((r) => r.id);
    const reason = await this.reason(rejectTitle(own, restIds, mode));
    if (reason === undefined) return;
    await this.ext.panel.decide(p, item.id, fromPanel(arg), () =>
      this.ext.run(p, async () => {
        const r = await p.stet.reject(own, { ...(reason ? { reason } : {}), ...(mode ? { mode } : {}) });
        const warnings = await p.stet.partlyDecided(r);
        this.ext.undos.noteDecision(p, r, "rejection", mode === "revise-rest" ? restIds : []);
        this.rejected(p, r, warnings);
      }),
    );
  }

  /** Say what was rejected, with the notes the rejection left (as a warning). */
  private rejected(p: Project, r: Item[], warnings: string[] = []): void {
    const what = `Rejected ${r.map((i) => i.id).join(", ")}${this.ext.replies.inWhich(p)}`;
    if (warnings.length) void vscode.window.showWarningMessage([`${what}.`, ...warnings].join(" "));
    else announce(`$(close) ${what}`, 4000);
  }

  /**
   * *Accept (Reject) all changes in this file*, from the editor: the file's pending changes, of the
   * agent you pick when several have some there.
   */
  async decideFile(verb: "Accept" | "Reject", arg: unknown): Promise<void> {
    const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    const p = uri && this.ext.projectFor(uri);
    const file = p && uri ? p.relPath(uri) : null;
    if (!p || !file) return void vscode.window.showInformationMessage("Open a file of a Stet project first.");
    const pending = p.snapshot.items.filter((i) => i.file === file && i.status === "pending");
    const agents = [...new Set(pending.map((i) => i.agent))].sort();
    if (!agents.length) return void vscode.window.showInformationMessage(`${file} has no changes waiting for you.`);
    let agent = agents[0]!;
    if (agents.length > 1) {
      // Agents' changes can overlap: one agent's at a time.
      const pick = await vscode.window.showQuickPick(
        agents.map((a) => ({ label: a, description: plural(pending.filter((i) => i.agent === a).length, "change") })),
        { title: `${verb} all changes in ${file} of which agent?` },
      );
      if (!pick) return;
      agent = pick.label;
    }
    const ids = pending.filter((i) => i.agent === agent).map((i) => i.id);
    await this.decideScopeOfFile(verb, { project: p, ids, what: file, changeset: false, linked: false, file }, false);
  }

  /**
   * All pending changes of one agent in a file: with the changes in other files they are linked
   * with, or (asked first) only those that stand alone.
   */
  private async decideScopeOfFile(verb: "Accept" | "Reject", s: DecisionScope & { file: string }, panel: boolean): Promise<void> {
    const model = this.ext.model(s.project);
    const rest = model.linkedRest(s.ids);
    const outside = rest.filter((r) => r.file !== s.file);
    const alone = outside.length ? model.standAlone(s.ids, s.file) : s.ids;
    const q = fileQuestion(verb, { file: s.file, count: s.ids.length, alone: alone.length, outside: outside.map((o) => ({ id: o.id, file: o.file })) });
    return this.decideScope(verb, s, panel, q, [...s.ids, ...rest.map((r) => r.id)], alone, `in ${s.file}`);
  }

  /**
   * All pending changes of a group or a part whose changes are linked with changes outside it (a
   * change in a related group and in a linked one): with those, or (asked first) only the ones
   * that stand alone. Deciding the group's own changes alone would be refused, or would break the
   * other group.
   */
  private async decideScopeOfGroup(verb: "Accept" | "Reject", s: DecisionScope, panel: boolean): Promise<void> {
    const model = this.ext.model(s.project);
    const own = new Set(s.ids);
    const rest = model.linkedRest(s.ids);
    const alone = model.standAloneIn(s.ids, (r) => own.has(r.id));
    const where = (it: Item) => {
      const g = model.linkedGroup(it);
      return g ? `${g.id} “${oneLine(g.title, 60)}”` : `round ${roundOf(it.changeset)}`;
    };
    const q = scopeQuestion(verb, {
      what: `of ${s.what}`,
      count: s.ids.length,
      alone: alone.length,
      outside: rest.map((r) => ({ id: r.id, where: where(r) })),
      elsewhere: "other groups",
    });
    return this.decideScope(verb, s, panel, q, [...s.ids, ...rest.map((r) => r.id)], alone, `of ${s.what}`);
  }

  /** Ask `q` (if any), then decide `all`, or `alone` when that is the choice. */
  private async decideScope(
    verb: "Accept" | "Reject",
    s: DecisionScope,
    panel: boolean,
    q: ScopeQuestion | null,
    all: string[],
    alone: string[],
    what: string,
  ): Promise<void> {
    const p = s.project;
    let ids = all;
    if (q) {
      const labels = q.choices.map((c) => c.label);
      const detail = [q.detail, hiddenText(this.hiddenOf(p, all), all.length)].filter(Boolean).join("\n");
      const pick = await vscode.window.showWarningMessage(q.message, { modal: true, ...(detail ? { detail } : {}) }, ...labels);
      const choice = q.choices.find((c) => c.label === pick);
      if (!choice) return;
      if (choice.take === "alone") ids = alone;
    }
    if (verb === "Accept") return this.ext.panel.decide(p, ids[0]!, panel, () => this.doAccept(p, ids));
    const reason = await this.reason(`Reject ${plural(ids.length, "change")} ${what}`);
    if (reason === undefined) return;
    await this.ext.panel.decide(p, ids[0]!, panel, () =>
      this.ext.run(p, async () => {
        const r = await p.stet.reject(ids, { ...(reason ? { reason } : {}), mode: "all" });
        this.ext.undos.noteDecision(p, r, "rejection");
        this.rejected(p, r);
      }),
    );
  }

  async rejectAll(arg: unknown): Promise<void> {
    const s = await this.scope(arg);
    if (!s) return;
    if (s.file) return this.decideScopeOfFile("Reject", { ...s, file: s.file }, fromPanel(arg));
    if (!s.changeset && this.ext.model(s.project).linkedRest(s.ids).length) return this.decideScopeOfGroup("Reject", s, fromPanel(arg));
    const p = s.project;
    // With what they are linked with, which is rejected too: counted as Accept all counts it.
    const ids = [
      ...s.ids,
      ...(s.changeset
        ? this.ext
            .model(p)
            .linkedRest(s.ids)
            .map((i) => i.id)
        : []),
    ];
    if (!(await this.askAll("Reject", s, ids))) return;
    const reason = await this.reason(`Reject ${ids.length === 1 ? ids[0] : `all ${ids.length} changes`} of ${s.what}`);
    if (reason === undefined) return;
    await this.ext.panel.decide(p, s.ids[0]!, fromPanel(arg), () =>
      this.ext.run(p, async () => {
        const r = await p.stet.reject(s.ids, { ...(reason ? { reason } : {}), mode: "all" });
        this.ext.undos.noteDecision(p, r, "rejection");
        this.rejected(p, r);
      }),
    );
  }

  async edit(arg: unknown, all?: unknown): Promise<void> {
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    this.onlyOne("Edit & accept", t.item, arg, all);
    const { project: p, item } = t;
    if (item.kind !== "modify") return void vscode.window.showInformationMessage(`${item.id} changes a whole file; it can only be accepted or rejected.`);
    // Already being edited in its tab, with wording not saved yet: that tab, as it is
    // (maintainer review b5c54ee round 2, 2).
    const uri = EditFiles.uriFor(p, item).toString();
    if (vscode.workspace.textDocuments.some((d) => d.uri.toString() === uri && d.isDirty)) return this.editInTab(p, item);
    // Your wording, if you have one (from a review document).
    let start = item.draft ?? item.newText;
    // The input box shows one line of about 80 characters: anything longer is edited in a tab,
    // and the box can hand over to one (keeping what was typed).
    if (!start.includes("\n") && start.length <= SHORT_EDIT) {
      const boxStart = start;
      const r = await this.editInBox(item, start);
      if (r === undefined) return;
      if (typeof r !== "string" && "save" in r) {
        // Your wording, kept for later; the change stays pending.
        await this.ext.run(p, async () => {
          if (await saveBoxWording(p.stet, item.id, r.save, boxStart, (t) => vscode.env.clipboard.writeText(t)))
            announce(`$(edit) Your wording for ${item.id} is saved; still pending: accept when ready`, 6000);
        });
        return;
      }
      if (typeof r !== "string") start = r.inTab;
      else {
        const text = r;
        // Linked with other changes: ask what to take along, as Accept does.
        const c = await this.acceptWhat(p, item);
        if (!c) return;
        return this.ext.panel.decide(p, item.id, fromPanel(arg), () =>
          this.doAccept(p, c.ids, { overrideLinked: c.overrideLinked, edited: { [item.id]: toLf(text) } }),
        );
      }
    }
    await this.editInTab(p, item, start);
  }

  /** Save the wording in a change's editor (it stays pending). */
  async editSave(uri: string): Promise<void> {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri);
    if (!doc) return;
    if (doc.isDirty) await doc.save();
    else announce("$(edit) Nothing changed since the last save", 3000);
  }

  /** Back to the agent's text in a change's editor (and drop your wording). */
  async editReset(arg: unknown): Promise<void> {
    const uri = typeof arg === "string" ? vscode.Uri.parse(arg) : arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    if (!uri || uri.scheme !== EDIT_SCHEME) return;
    const { project: p, item } = this.ext.edits.target(uri);
    if (!item) return;
    const doc = await vscode.workspace.openTextDocument(uri);
    const e = new vscode.WorkspaceEdit();
    e.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), item.newText);
    await vscode.workspace.applyEdit(e);
    await doc.save();
    await p.refresh();
  }

  /** Accept the change of the active change editor, with its wording (the title bar's ✓). */
  async editAccept(arg: unknown): Promise<void> {
    const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    if (!uri || uri.scheme !== EDIT_SCHEME) return;
    const { project: p, item } = this.ext.edits.target(uri);
    if (!item) return;
    const a = acceptAction(this.ext.model(p), p.mainPath, item);
    await this.reviewRun(uri.toString(), a.command, a.args);
  }

  /**
   * Edit a short change in an input box: the text to accept it with, `{ save }` to keep it as your
   * wording, `{ inTab }` to continue in a tab, or undefined if cancelled. The box holds the change
   * in the words around it on its line, with the change selected: only that part can be edited.
   */
  private editInBox(item: Item, text: string): Promise<string | { inTab: string } | { save: string } | undefined> {
    const frame = editFrame(item);
    const box = vscode.window.createInputBox();
    box.title = `Edit ${item.id} before accepting`;
    box.prompt = `${item.oldText ? `Replaces “${oneLine(item.oldText, 200)}”. ` : ""}The selected part is the change; the words around it stay as they are. Enter accepts.`;
    box.value = frame.pre + text + frame.post;
    box.valueSelection = [frame.pre.length, frame.pre.length + text.length];
    box.placeholder = "Enter accepts with this wording";
    const outside = "Only the change can be edited here, not the words around it: edit your file for those.";
    const save: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("save"), tooltip: "Save wording without accepting (the change stays pending)" };
    const toTab: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("go-to-file"), tooltip: "Edit in a tab (for longer text)" };
    box.buttons = [save, toTab];
    return new Promise((resolve) => {
      let done = false;
      const finish = (r: string | { inTab: string } | { save: string } | undefined) => {
        if (done) return;
        done = true;
        resolve(r);
        box.dispose();
      };
      const part = () => editedPart(frame, box.value);
      box.onDidChangeValue(() => (box.validationMessage = part() === null ? outside : undefined));
      box.onDidAccept(() => {
        const t = part();
        if (t !== null) finish(t);
      });
      box.onDidTriggerButton((b) => {
        const t = part();
        if (t === null) return;
        finish(b === save ? { save: t } : { inTab: t });
      });
      box.onDidHide(() => finish(undefined));
      box.show();
    });
  }

  /**
   * Edit a change's wording in an editor of its own (edits.ts): Ctrl+S keeps it, the change stays
   * pending; Accept above the text or in the title bar accepts it with it. `text`: what to start
   * from, if not the saved wording (typed in the input box first).
   */
  /**
   * The change's tab, starting with `text` (the box's text, or the wording to edit); without
   * `text`, or with unsaved wording in the tab, the tab as it is: what you typed there is never
   * replaced.
   */
  private async editInTab(p: Project, item: Item, text?: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(EditFiles.uriFor(p, item));
    const ed = await vscode.window.showTextDocument(doc, { preview: false, viewColumn: this.ext.navigation.columnFor(doc.uri) });
    if (text !== undefined && !doc.isDirty && toLf(doc.getText()) !== text)
      await ed.edit((e) => e.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text));
  }

  async comment(arg: unknown, all?: unknown): Promise<void> {
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    this.onlyOne("Comment", t.item, arg, all);
    const text = await vscode.window.showInputBox({
      title: `Comment on ${t.item.id}`,
      prompt: "The agent sees this with its feedback and can reply.",
      placeHolder: "Message to the agent…",
    });
    if (!text) return;
    const ok = await this.ext.run(t.project, async () => {
      await t.project.stet.comment(t.item.id, text, "user");
      return true;
    });
    if (ok) announce(`$(comment) Comment on ${t.item.id} sent: the agent gets it with its feedback, and can reply.`);
  }

  async revise(arg: unknown, all?: unknown): Promise<void> {
    const t = await this.ext.targetItem(arg);
    if (!t) return;
    this.onlyOne("Request revision", t.item, arg, all);
    const text = await vscode.window.showInputBox({
      title: `Request a revision of ${t.item.id}`,
      prompt: "What should the agent change?",
      placeHolder: "e.g. shorter, and keep the term “ansatz”",
    });
    if (!text) return;
    await this.ext.panel.decide(t.project, t.item.id, fromPanel(arg), () =>
      this.ext.run(t.project, async () => {
        const it = await t.project.stet.requestRevision(t.item.id, text);
        // Undoable like the other decisions: `u` after `v` undid an older accept.
        this.ext.undos.noteDecision(t.project, [it], "revision request");
        announce(`$(sync) Revision of ${t.item.id}${this.ext.replies.inWhich(t.project)} requested: it waits for the agent's new version.`);
      }),
    );
  }

  async ungroup(arg: unknown): Promise<void> {
    const t = await this.ext.target(arg);
    if (t?.node?.type !== "group") return;
    const g = t.node.group;
    const ask = dissolveQuestion(g);
    if (ask && (await vscode.window.showWarningMessage(ask, { modal: true }, "Dissolve")) !== "Dissolve") return;
    await this.ext.run(t.project, () => t.project.stet.ungroup(g.id));
  }

  /** Commit what was accepted; `arg`: the panel's *Commit accepted changes…* row, whose project it is. */
  async finishReview(arg?: unknown): Promise<void> {
    const row = commandTarget<El>(arg);
    if (row.kind === "row" && row.row.node?.type === "commit") return this.finishProject(row.row.project);
    // Only projects with something to commit: asking "Which project?" for one was a needless step.
    const ps = this.ext.allProjects().filter((x) => x.snapshot.uncommitted.length);
    if (!ps.length) return void vscode.window.showInformationMessage("Nothing to commit: all accepted changes are committed.");
    const p =
      ps.length === 1
        ? ps[0]!
        : (
            await vscode.window.showQuickPick(
              ps.map((x) => ({ label: x.name, description: `${x.snapshot.uncommitted.length} accepted, not committed`, detail: x.mainPath, x })),
              { title: "Finish the review of which project?" },
            )
          )?.x;
    if (!p) return;
    await this.finishProject(p);
  }

  /**
   * Finish review of one project: ask, then commit exactly what the question showed. When another
   * window or the CLI changed the accepted changes or their files meanwhile, nothing is committed
   * and the question comes again with what is there now (decisions review db49f7d, 4).
   */
  private async finishProject(p: Project, changed?: string): Promise<void> {
    const files0 = [...new Set(p.snapshot.uncommitted.flatMap((i) => [i.file, ...(i.oldFile ? [i.oldFile] : [])]))];
    const preview = await this.ext.run(p, () => p.stet.commitPreview({ unsaved: this.ext.unsavedTexts(p, files0) }));
    if (!preview) return;
    const items = preview.items;
    if (!items.length) return void vscode.window.showInformationMessage("Nothing to commit: all accepted changes are committed.");
    const files = [...new Set(items.flatMap((i) => [i.file, ...(i.oldFile ? [i.oldFile] : [])]))];
    // What the commit takes, said before it happens: your own edits in these files, and that undo
    // ends here. Unsaved text is not committed unless you choose to save it.
    const texts = this.ext.unsavedTexts(p, files);
    const unsaved = Object.keys(texts);
    const q = finishQuestion(items.length, files, preview.yourEdits, unsaved, this.ext.replies.inWhich(p).replace(/^ in /, ""));
    const ok = await vscode.window.showWarningMessage(changed ? `${changed}\n\n${q.message}` : q.message, { modal: true, detail: q.detail }, ...q.buttons);
    if (!ok) return;
    const { subject } = await p.stet.commitMessage(items);
    const edited = await vscode.window.showInputBox({
      title: "Commit message",
      value: subject,
      prompt: "Summary line. Stet adds the list of accepted changes below it.",
      validateInput: (v) => (v.trim() ? undefined : "Enter a summary line."),
    });
    if (edited === undefined) return;
    let again: string | undefined;
    await this.ext.run(p, async () => {
      // The files as they were asked about: what the editor holds now, if you save it.
      const save = ok === FINISH_SAVE;
      const scope = save ? preview.scopeSaved : preview.scope;
      if (save) {
        if (JSON.stringify(this.ext.unsavedTexts(p, files)) !== JSON.stringify(texts)) {
          again = "Your unsaved edits changed since you were asked.";
          return;
        }
        await this.ext.saveFiles(p, files);
      }
      try {
        const r = await p.stet.commitAcceptedItems({ subject: edited, scope });
        if (r.commit) this.ext.undos.forgetAccepts(p);
        announce(r.commit ? `$(git-commit) Committed ${r.items.map((i) => i.id).join(", ")}` : "Nothing to commit", 5000);
        for (const w of r.warnings ?? []) void vscode.window.showWarningMessage(w);
      } catch (e) {
        if (!(e instanceof StetError && e.code === "scope_changed")) throw e;
        again = "Nothing was committed: the accepted changes or their files changed since you were asked (in the CLI or another window).";
      }
    });
    if (again) {
      await p.refresh();
      await this.finishProject(p, again);
    }
  }

  /** *Share my edits*: save the project's open files and let agents see them at their next sync. */
  async shareEdits(): Promise<void> {
    const p = await this.ext.setupWizard.pickProject();
    if (!p) return;
    await this.ext.run(p, async () => {
      await this.ext.saveFiles(p);
      const changed = await p.stet.shareEdits();
      announce(
        changed ? "$(cloud-upload) Stet: shared your edits; agents pick them up at their next sync" : "$(check) Stet: agents already see your edits",
        5000,
      );
      await p.refresh();
      p.scheduleChecks(0);
    });
  }
}
