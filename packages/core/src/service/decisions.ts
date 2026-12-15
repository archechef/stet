/** Deciding changes (§7.3, §7.4): accept, reject, undo, revise, comment, withdraw, and committing accepts. */
import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { captureContext } from "../anchor.js";
import { type AcceptFailure, applyItems, conflicts, type FileView, locate, sameInsertion } from "../apply.js";
import type { StetConfig } from "../config.js";
import { itemEffect } from "../effects.js";
import { notFound, StetError, usageError } from "../errors.js";
import { jjCommit, jjTracked } from "../jj.js";
import {
  type Accepted,
  canUndo,
  compareItemIds,
  DROPPED_STATUSES,
  type Group,
  type GroupPart,
  type Item,
  type ItemStatus,
  isAccepted,
  isLive,
  isUncommitted,
  type Lookup,
  linkedRest,
  linkedUnit,
  moveFrom,
  moveOthers,
  moveTo,
  parsePartId,
} from "../model.js";
import { pathExists } from "../paths.js";
import type { AcceptResult, Stet, UndoResult } from "../service.js";
import { detectEol, isSafeRepoPath, oneLine, sha256, toLf } from "../text.js";
import { now, requirePending } from "./common.js";
import type { Records } from "./pending.js";

/** Changes with the linked group each is in, for messages: "1.2 (G1 “Terms”), 1.5". */
export function linkedNames(items: Item[], look: Lookup): string {
  const byGroup = new Map<string, string[]>();
  for (const it of items) {
    const g = it.groups.map((x) => look.group(x)).find((x) => x?.kind === "linked");
    const key = g ? `${g.id} “${oneLine(g.title, 60)}”` : "";
    byGroup.set(key, [...(byGroup.get(key) ?? []), it.id]);
  }
  return [...byGroup].map(([g, ids]) => (g ? `${ids.join(", ")} (${g})` : ids.join(", "))).join(", ");
}

export class Decisions {
  constructor(private readonly stet: Stet) {}

  /** Refuse to write the user's files or commit while the project folder is off the main branch. */
  private async requireMainBranch(cfg: StetConfig, then: string): Promise<void> {
    if (await this.stet.onMainBranch(cfg)) return;
    const where = await this.stet.whereProjectIs(cfg);
    const back = (await this.stet.jj()) ? `(\`jj new ${cfg.mainBranch}\`, or \`jj edit\` a change on top of it)` : `(\`git switch ${cfg.mainBranch}\`)`;
    throw new StetError(`Your project folder is ${where}, not on '${cfg.mainBranch}'. Switch back ${then} ${back}.`);
  }

  /** Accepted items whose changes are in the working copy but not yet committed. */
  async uncommittedAccepted(): Promise<Accepted[]> {
    return (await this.stet.store.items()).filter(isUncommitted);
  }

  /**
   * What Finish review would commit, without committing: the accepted items, and the files that
   * also hold edits of the user's (committed along, whole files). For its question. Updates the
   * review base first (`ensureBase`), which records items the user has committed by hand.
   */
  async commitPreview(opts: { unsaved?: Record<string, string> } = {}): Promise<{ items: Item[]; yourEdits: string[]; scope: string; scopeSaved: string }> {
    return this.stet.store.withLock(async () => {
      const cfg = await this.stet.config();
      await this.stet.baseOps.ensureBase();
      const items = (await this.uncommittedAccepted()).sort((a, b) => compareItemIds(a.id, b.id));
      const paths = [...new Set(items.flatMap((i) => [i.file, ...(i.oldFile ? [i.oldFile] : [])]))];
      const [scope, scopeSaved] = [await this.commitScope(items, paths), await this.commitScope(items, paths, opts.unsaved)];
      if (!items.length) return { items, yourEdits: [], scope, scopeSaved };
      return { items, yourEdits: await this.filesWithOtherEdits(items, paths, await this.stet.mainHead(cfg)), scope, scopeSaved };
    });
  }

  /**
   * What a commit of `items` takes: the changes, their wording, and the content of each of their
   * files (`unsaved`: text that will be saved into a file first). Finish review asks, then commits
   * only what it asked about (decisions review db49f7d, 4).
   */
  private async commitScope(items: Item[], paths: string[], unsaved: Record<string, string> = {}): Promise<string> {
    const view = this.stet.workingView();
    const files: string[] = [];
    for (const p of [...paths].sort()) {
      if (unsaved[p] !== undefined) files.push(`${p}\0t${sha256(toLf(unsaved[p]))}`);
      else {
        const f = await view.read(p).catch(() => undefined);
        files.push(`${p}\0${f === null ? "-" : f ? `t${sha256(f.text)}` : `b${await view.blobId(p)}`}`);
      }
    }
    return sha256(JSON.stringify([items.map((i) => [i.id, i.resolution?.appliedText ?? ""]), files]));
  }

  /**
   * Commit accepted-but-uncommitted items ("Finish review"). Commits their whole files,
   * so the user's own edits in those files are included. `scope`: what the reviewer was shown
   * (`commitPreview`); when the accepted changes or their files differ from it now (decided or
   * edited elsewhere meanwhile), nothing is committed (code `scope_changed`).
   */
  async commitAcceptedItems(
    opts: { subject?: string; scope?: string } = {},
  ): Promise<{ commit: string | null; items: Item[]; yourEdits: string[]; warnings?: string[] }> {
    return this.stet.store.withLock(async () => {
      const cfg = await this.stet.config();
      await this.requireMainBranch(cfg, "first");
      await this.stet.baseOps.ensureBase(); // marks items the user already committed
      const items = (await this.uncommittedAccepted()).sort((a, b) => compareItemIds(a.id, b.id));
      const paths = [...new Set(items.flatMap((i) => [i.file, ...(i.oldFile ? [i.oldFile] : [])]))];
      if (opts.scope !== undefined && (await this.commitScope(items, paths)) !== opts.scope)
        throw new StetError(
          `The accepted changes or their files changed since you were asked (now: ${items.map((i) => i.id).join(", ") || "none"}). Nothing was committed.`,
          { code: "scope_changed" },
        );
      if (!items.length) return { commit: null, items, yourEdits: [] };
      const yourEdits = await this.filesWithOtherEdits(items, paths, await this.stet.mainHead(cfg));
      const warnings: string[] = [];
      const commit = await this.commitAccepted(items, paths, opts.subject, yourEdits, warnings);
      await this.stet.baseOps.ensureBase();
      return { commit, items: commit ? items : [], yourEdits: commit ? yourEdits : [], ...(warnings.length ? { warnings } : {}) };
    });
  }

  /**
   * Of `paths`, those whose working copy holds more than the accepted `items` applied to `head`:
   * the user's own edits, which a commit of the whole file takes along. A file
   * where that can't be told (an item no longer found in `head`) counts as one.
   */
  private async filesWithOtherEdits(items: Item[], paths: string[], head: string): Promise<string[]> {
    const overrides = new Map(items.map((i) => [i.id, i.resolution?.appliedText ?? i.newText]));
    // A rename with one end committed: the other end, so the new file's edits since count as the reviewer's.
    const sim = await applyItems(items, this.stet.treeView(head), {
      refText: this.stet.refText,
      overrides,
      neighbours: this.stet.neighbours,
      completeRenames: true,
    }).catch(() => null);
    const unsure = new Set(sim ? sim.failed.flatMap((f) => [f.item.file, ...(f.item.oldFile ? [f.item.oldFile] : [])]) : paths);
    const out: string[] = [];
    for (const p of paths) {
      if (unsure.has(p)) {
        out.push(p);
        continue;
      }
      const want = sim!.changes.has(p) ? sim!.changes.get(p)! : await this.stet.treeView(head).read(p);
      const blob = await this.stet.workingView().blobId(p);
      if (want === null || blob === null) {
        if ((want === null) !== (blob === null)) out.push(p);
        continue;
      }
      if ("blob" in want) {
        if (want.blob !== blob) out.push(p);
        continue;
      }
      const cur = await this.stet
        .workingView()
        .read(p)
        .catch(() => null);
      if (!cur || cur.text !== want.text) out.push(p);
    }
    return out;
  }

  /**
   * Dissolve the moves (§6.4.7) of items that no longer stand (superseded, withdrawn): the other
   * items become ordinary deletions and insertions, and the move's own group goes. `known`:
   * in-memory items to update, so callers holding them don't write old versions back.
   */
  async dissolveMoves(gone: Item[], known: Map<string, Item>, rec: Records = this.stet.store): Promise<void> {
    for (const g of gone) {
      if (!g.move) continue;
      const ids = [...moveFrom(g.move), ...moveTo(g.move)];
      const members: Item[] = [];
      for (const id of ids) {
        const it = known.get(id) ?? (await rec.getItem(id));
        if (it) members.push(it);
      }
      const all = new Set(ids);
      for (const gid of new Set(members.flatMap((m) => m.groups))) {
        const grp = await rec.getGroup(gid);
        // Only the group that is just this move; an agent's larger linked group stays.
        if (grp?.kind !== "linked" || grp.source !== "auto" || grp.items.length !== all.size || !grp.items.every((i) => all.has(i))) continue;
        await rec.deleteGroup(gid);
        for (const m of members) m.groups = m.groups.filter((x) => x !== gid);
      }
      for (const m of members) {
        delete m.move;
        await rec.putItem(m);
      }
    }
  }

  /**
   * Items with the rest of their moves (§6.4.7): part of a move is never decided alone, it would
   * drop or duplicate the passage.
   */
  private async withMovePartners(items: Item[]): Promise<Item[]> {
    const out = [...items];
    for (const it of items) {
      for (const p of moveOthers(it)) {
        if (out.some((o) => o.id === p)) continue;
        const pi = await this.stet.store.getItem(p);
        if (pi && isLive(pi.status)) out.push(pi);
      }
    }
    return out;
  }

  /**
   * Warnings for the linked groups of these items that are now decided differently: some members
   * accepted, others rejected, withdrawn, stale or still pending (parts decided one at a time, or `--only`). The
   * agent was told (group_partial, group_broken); the reviewer heard nothing, and a \ref could be
   * committed without its \label.
   */
  async partlyDecided(items: Item[]): Promise<string[]> {
    const out: string[] = [];
    const cfg = await this.stet.config();
    // Typst stops at a reference to a missing label; LaTeX prints "??".
    const breaks = (ms: Item[]) => ms.some((m) => !!this.stet.profile(cfg, m.file).references?.strict);
    for (const gid of new Set(items.flatMap((i) => i.groups))) {
      const g = await this.stet.store.getGroup(gid);
      if (g?.kind !== "linked") continue;
      const members = (await Promise.all(g.items.map((i) => this.stet.store.getItem(i)))).filter((x): x is Item => !!x && x.status !== "superseded");
      const yes = members.filter((m) => m.status === "accepted");
      const no = members.filter((m) => DROPPED_STATUSES.includes(m.status));
      const open = members.filter((m) => isLive(m.status));
      if (!yes.length) continue;
      if (!no.length) {
        // Accepted a part, the rest still to decide: say so, or a \label is committed and its
        // \refs left dangling without a word.
        if (open.length)
          out.push(
            `${g.id} (${oneLine(g.title, 80)}) is a linked group, now partly accepted: ${yes.map((m) => m.id).join(", ")} accepted, ` +
              `${open.map((m) => m.id).join(", ")} still to decide. ${breaks(members) ? "The document may not compile" : "The document is inconsistent"} until they are accepted too.`,
          );
        continue;
      }
      out.push(
        `${g.id} (${oneLine(g.title, 80)}) is a linked group, now partly accepted: ${yes.map((m) => m.id).join(", ")} accepted, ` +
          `${no.map((m) => m.id).join(", ")} ${no.every((m) => m.status === "rejected") ? "rejected" : "not"}. ` +
          `Check that the document ${breaks(members) ? "still compiles" : "is still consistent"} (a reference to a label that no longer exists, say). Undo takes a decision back.`,
      );
    }
    return out;
  }

  /** A group (G3) or one of its parts (G3.2), with its pending items. */
  async groupTarget(id: string): Promise<{ group: Group; part: GroupPart | null; pending: string[] }> {
    const pid = parsePartId(id);
    const g = await this.stet.store.getGroup(pid ? pid.group : id.trim().toUpperCase());
    if (!g) throw notFound(`Unknown group '${id}'.`);
    const part = pid ? (g.parts?.[pid.index] ?? null) : null;
    if (pid && !part) throw new StetError(`${g.id} has ${g.parts?.length ? `only ${g.parts.length} parts` : "no parts"}.`);
    const pending: string[] = [];
    for (const i of part ? part.items : g.items) {
      const it = await this.stet.store.getItem(i);
      if (it && isLive(it.status)) pending.push(i);
    }
    return { group: g, part, pending };
  }

  /** Accept the pending items of a group (G3) or of one part (G3.2). */
  async acceptGroup(groupId: string, opts: { commit?: boolean; confirmEffects?: boolean } = {}): Promise<AcceptResult> {
    const { group, part, pending } = await this.groupTarget(groupId);
    if (!pending.length) throw new StetError(`${groupId.toUpperCase()} has no pending items.`);
    // Accept all of a linked group is off while a part of it is stale (spec §6.4.6): it accepted
    // the rest, a reference to a label that never comes among it (bug hunt v0.22.1, P1).
    if (group.kind === "linked" && !part) {
      const stale: string[] = [];
      for (const i of group.items) if ((await this.stet.store.getItem(i))?.status === "stale") stale.push(i);
      if (stale.length)
        throw new StetError(
          `${group.id} is a linked group with ${stale.join(", ")} gone stale, so it can't be accepted as a whole. ` +
            (group.parts?.length
              ? `Accept the parts that stand on their own one by one (${group.id}.1…), or reject the group.`
              : "Reject it, or ask the agent to propose it again (sync)."),
        );
    }
    return this.accept(pending, opts);
  }

  /**
   * The checks of an accept and its edits, in `view`, without writing anything: what `accept`
   * applies, or the error it gives. Call under lock.
   */
  private async planAccept(ids: string[], opts: { edited?: Record<string, string>; overrideLinked?: boolean; confirmEffects?: boolean }, view: FileView) {
    const cfg = await this.stet.config();
    const items = await this.withMovePartners(await this.stet.requireItems(ids));
    for (const it of items) requirePending(it);
    const bad = items.flatMap((i) => [i.file, ...(i.oldFile !== undefined ? [i.oldFile] : [])]).filter((f) => !isSafeRepoPath(f));
    if (bad.length) throw new StetError(`Refusing to write outside the project or into its git directory: ${bad.join(", ")}`);
    await this.requireMainBranch(cfg, "before accepting");

    // Files that take effect (a latexmkrc, .gitattributes, AGENTS.md…): only when asked for
    // explicitly.
    const effects = items.flatMap((item) => {
      const reason = itemEffect(item, cfg);
      return reason ? [{ item, reason }] : [];
    });
    if (effects.length && !opts.confirmEffects) {
      throw new StetError(
        `${effects.map(({ item, reason }) => `${item.id} changes ${item.file}: ${reason}`).join("; ")}. ` +
          `Look at ${effects.length > 1 ? "them" : "it"} first (stet show ${effects[0]!.item.id}), then accept with --confirm.`,
      );
    }
    const warnings: string[] = [];
    const look = await this.stet.lookupAround(items);
    const missing = linkedRest(
      items.map((i) => i.id),
      look,
    );
    if (missing.length) {
      if (!opts.overrideLinked) {
        throw new StetError(
          `${items.map((i) => i.id).join(", ")} ${items.length > 1 ? "are" : "is"} linked with ${linkedNames(missing, look)}: ` +
            `accepting only part of a linked group can break the document. Accept them together (${[...items, ...missing].map((i) => i.id).join(" ")}), or override explicitly.`,
        );
      }
      // Typst stops at a reference to a missing label; say so.
      const strict = [...items, ...missing].some((m) => !!this.stet.profile(cfg, m.file).references?.strict);
      warnings.push(
        `Accepted without linked items ${missing.map((m) => m.id).join(", ")}; the group is now broken${strict ? ", and the document may not compile until they are accepted too" : ""}.`,
      );
    }
    // A linked unit with a part gone stale (another accept changed its text): accepting the rest
    // writes a reference to a label that will never come, and the warning came after the write
    // (bug hunt v0.22.1, P1). Refused like an incomplete unit, unless overridden explicitly.
    const staleParts = new Map<string, Item>();
    for (const it of items)
      for (const gid of it.groups) {
        const g = look.group(gid);
        if (g?.kind !== "linked") continue;
        for (const m of linkedUnit(g, it.id)) {
          const mi = look.item(m);
          if (mi?.status === "stale" && !items.includes(mi)) staleParts.set(mi.id, mi);
        }
      }
    if (staleParts.size) {
      const stale = [...staleParts.values()].sort((a, b) => compareItemIds(a.id, b.id));
      if (!opts.overrideLinked)
        throw new StetError(
          `${items.map((i) => i.id).join(", ")} ${items.length > 1 ? "are" : "is"} linked with ${stale.map((m) => m.id).join(", ")}, which went stale: ` +
            `accepting ${items.length > 1 ? "them" : "it"} without ${stale.length > 1 ? "them" : "it"} can break the document. ` +
            `Reject the linked changes, or ask the agent to propose them again (sync); or override explicitly.`,
        );
      const strict = [...items, ...stale].some((m) => !!this.stet.profile(cfg, m.file).references?.strict);
      warnings.push(
        `Accepted without linked items ${stale.map((m) => m.id).join(", ")}, which went stale; the group is broken${strict ? ", and the document may not compile" : ""}.`,
      );
    }
    // The reviewer's drafts (from a file's review document), unless this accept gives other text.
    const overrides = new Map(items.filter((i) => i.draft !== undefined).map((i) => [i.id, i.draft!]));
    for (const [k, v] of Object.entries(opts.edited ?? {})) {
      // Wording is for one change: keyed by a round or group, it would be dropped silently.
      if (!items.some((i) => i.id === k.trim().toUpperCase()))
        throw usageError(`Your own wording is for one change: '${k}' is not one of the changes accepted.`);
      overrides.set(k.trim().toUpperCase(), toLf(v));
    }
    const res = await applyItems(items, view, { refText: this.stet.refText, overrides, neighbours: this.stet.neighbours, dropDuplicates: true });
    return { cfg, items, warnings, missing, overrides, res };
  }

  /** The error of an accept that applied nothing, with the changes that can't be located any more. */
  private static notApplied(failed: AcceptFailure[]): StetError {
    const lost = failed.filter((f) => f.lost).map((f) => f.item.id);
    const message =
      `Nothing was applied, because ${failed.length === 1 ? "a change" : "some changes"} could not be applied:\n` +
      failed.map((f) => `  ${f.item.id}: ${f.reason}`).join("\n") +
      // What to do next, for a change whose words were edited meanwhile.
      (lost.length
        ? `\nYou edited ${lost.length > 1 ? "their" : "its"} text or the text around ${lost.length > 1 ? "them" : "it"} since (${lost.join(", ")}): reject ${lost.length > 1 ? "them" : "it"}, or ask the agent for a revision against your current text.`
        : "");
    return new StetError(message, { code: "not_applied", lost });
  }

  /**
   * Throws what `accept` would, with `unsaved` (an editor's unsaved texts, by file) in place of
   * those files; writes nothing. An editor saves its buffers only for an accept that will work:
   * a failed accept had already saved them.
   */
  async checkAccept(
    ids: string[],
    opts: { edited?: Record<string, string>; overrideLinked?: boolean; confirmEffects?: boolean; unsaved?: Record<string, string> } = {},
  ): Promise<void> {
    return this.stet.store.withLock(async () => {
      await this.stet.recoverInterrupted();
      const disk = this.stet.workingView();
      const unsaved = new Map(Object.entries(opts.unsaved ?? {}));
      const view: FileView = {
        read: async (p) => {
          const t = unsaved.get(p);
          if (t === undefined) return disk.read(p);
          return { text: toLf(t), eol: (await disk.read(p).catch(() => null))?.eol ?? detectEol(t) };
        },
        blobId: (p) => disk.blobId(p),
      };
      const { res } = await this.planAccept(ids, opts, view);
      if (res.failed.length) throw Decisions.notApplied(res.failed);
    });
  }

  async accept(
    ids: string[],
    opts: { edited?: Record<string, string>; overrideLinked?: boolean; commit?: boolean; confirmEffects?: boolean } = {},
  ): Promise<AcceptResult> {
    return this.stet.store.withLock(async () => {
      await this.stet.recoverInterrupted();
      const view = this.stet.workingView();
      const { cfg, items, warnings, missing, overrides, res } = await this.planAccept(ids, opts, view);
      const files = new Set(items.flatMap((i) => [i.file, ...(i.oldFile ? [i.oldFile] : [])]));
      const wantCommit = opts.commit ?? cfg.autoCommit === "when-clean";
      const dirtyBefore = wantCommit ? await this.stet.repo.dirtyPaths([...files]) : new Set<string>();

      if (res.failed.length) {
        // Remembered, so rejecting such an item afterwards doesn't block the change for good.
        for (const f of res.failed) {
          f.item.acceptFailed = { at: now(), reason: f.reason };
          await this.stet.store.putItem(f.item);
        }
        throw Decisions.notApplied(res.failed);
      }

      // Other live items overlapping what we accept become stale.
      // `staleBy`: every accepted item it overlaps, so undoing one of them reopens it only once
      // none is left (maintainer review b5c54ee round 2, 3). A rename or other whole-file change
      // overlaps everything in its old file too (round 2, 4).
      const stale: Item[] = [];
      const staleBy = new Map<string, string[]>();
      const sameAs = new Set<string>(); // made stale as the same insertion as one accepted
      const acceptedIds = new Set(items.map((i) => i.id));
      // Read only (not copied): copying 1,200 records took longer than deciding. Those made stale are copied below.
      // A rename's old name counts too: two agents renaming one file to different names left the
      // second rename pending after the first took the file away (bug hunt v0.22.1).
      const others = (await this.stet.store.itemsReadOnly()).filter(
        (i) => isLive(i.status) && !acceptedIds.has(i.id) && (files.has(i.file) || (i.oldFile !== undefined && files.has(i.oldFile))),
      );
      const spans = new Map(
        (await locate(others as Item[], view, { refText: this.stet.refText, neighbours: this.stet.neighbours })).located.map((l) => [l.item.id, l.span]),
      );
      for (const o of others) {
        const span = spans.get(o.id);
        const ends = (i: { file: string; oldFile?: string }) => [i.file, ...(i.oldFile !== undefined ? [i.oldFile] : [])];
        const hits = res.applied.filter(
          (a) =>
            ends(a.item).some((f) => ends(o).includes(f)) &&
            (o.kind !== "modify" ||
              a.item.kind !== "modify" ||
              a.item.file !== o.file ||
              (span && (conflicts(span, a.span) || sameInsertion({ item: o as Item, span }, a)))),
        );
        if (hits.length) {
          stale.push(structuredClone(o));
          staleBy.set(o.id, hits.map((a) => a.item.id).sort(compareItemIds));
          if (span && hits.every((a) => sameInsertion({ item: o as Item, span }, a))) sameAs.add(o.id);
        }
      }
      // The same paragraph proposed twice and accepted together: inserted once, the other stale.
      for (const d of res.duplicates) {
        stale.push(d.item);
        staleBy.set(d.item.id, [d.of.id]);
        sameAs.add(d.item.id);
      }

      const appliedText = (a: (typeof res.applied)[number]) => (a.item.kind === "binary" || a.item.kind === "delete-file" ? a.item.newText : a.text);
      const editedOf = (a: (typeof res.applied)[number]) => overrides.has(a.item.id) && overrides.get(a.item.id) !== a.item.newText;
      // What HEAD holds now, to tell later when the user has committed these files (ensureBase).
      const head = await this.stet.mainHead(cfg);
      const headBlobs = await this.stet.repo.blobIds(head, [...new Set(res.applied.map((a) => a.item.file))]);
      const decision = randomUUID();
      const done = res.applied.map((a) => ({
        id: a.item.id,
        appliedText: appliedText(a),
        edited: editedOf(a),
        decision,
        headBlob: headBlobs.get(a.item.file) ?? null,
      }));
      const madeStale = stale.map((s) => {
        const by = staleBy.get(s.id)!;
        const reason = `${sameAs.has(s.id) ? "inserts the same text as" : "overlaps"} accepted ${by.join(", ")}`;
        return { id: s.id, reason, staleBy: by.join(",") };
      });
      await this.stet.writeWorking(res.changes, done, { modes: await this.stet.renameModes(res.applied.map((a) => a.item)), stale: madeStale });
      // Recorded from the journal, as an interrupted accept is finished: once, wherever it stops.
      const recorded = await this.stet.recordAccept({ items: done, stale: madeStale });
      await rm(this.stet.journalPath, { force: true });

      let committed: string | null = null;
      if (wantCommit) {
        if (dirtyBefore.size) warnings.push(`Not committed: ${[...dirtyBefore].join(", ")} had uncommitted edits of yours.`);
        else
          committed = await this.commitAccepted(
            recorded.accepted.filter(isAccepted), // all of them, accepted just now
            [...res.changes.keys()],
            undefined,
            [],
            warnings,
          ).catch((e: unknown) => {
            // Accepted, in the working copy, just not committed: Finish review can retry.
            if (!(e instanceof StetError)) throw e;
            warnings.push(e.message);
            return null;
          });
      }
      if (!missing.length) warnings.push(...(await this.partlyDecided(items)));
      // The review base is rebuilt lazily, when an agent next needs it (status, sync, submit):
      // rebuilding it here made every accept several git calls slower.
      const accepted = recorded.accepted.sort((a, b) => compareItemIds(a.id, b.id));
      return { accepted, stale: recorded.stale, committed, warnings };
    });
  }

  /**
   * Commit message for accepted items: a summary line (the changeset titles, or the user's own
   * `subject`), then the accepted changes per changeset and a `Stet-Applied` trailer.
   */
  async commitMessage(items: Item[], subject?: string): Promise<{ subject: string; body: string }> {
    const byCs = new Map<string, Item[]>();
    for (const it of items) byCs.set(it.changeset, [...(byCs.get(it.changeset) ?? []), it]);
    const lines: string[] = [];
    const titles: string[] = [];
    for (const [csId, its] of byCs) {
      const cs = await this.stet.store.getChangeset(csId);
      // Agent-written titles on one line, without control characters: tools that print `git log`
      // raw would run escape sequences.
      const title = cs ? oneLine(cs.title, 200) : "";
      if (cs && !titles.includes(title)) titles.push(title);
      lines.push(`- ${cs ? `${title} (${cs.agent}, ${csId})` : csId}: ${its.map((i) => i.id).join(", ")}`);
    }
    const agents = [...new Set(items.map((i) => i.agent))].join(", ");
    let auto = titles.length === 1 ? titles[0]! : `Accept ${items.length} changes from ${agents}`;
    if (titles.length > 1 && titles.join("; ").length <= 60) auto = titles.join("; ");
    const ids = items.map((i) => i.id).join(",");
    return {
      subject: (subject && oneLine(subject, 200)) || auto,
      body: `Accepted in Stet review (${agents}):\n${lines.join("\n")}\n\nStet-Applied: ${ids}`,
    };
  }

  /** `warnings`: what went wrong after the commit was made (it is made all the same). */
  private async commitAccepted(
    items: Accepted[],
    paths: string[],
    subject?: string,
    yourEdits: string[] = [],
    warnings: string[] = [],
  ): Promise<string | null> {
    const msg = await this.commitMessage(items, subject);
    const body = yourEdits.length
      ? msg.body.replace(/\n\nStet-Applied:/, `\n\nAlso the reviewer's own edits in ${yourEdits.join(", ")}.\n\nStet-Applied:`)
      : msg.body;
    const repo = this.stet.repo;
    // No paths would mean every path to git (`add -A --` stages the whole working copy).
    if (!paths.length) return null;
    const cfg = await this.stet.config();
    const startedOn = await this.stet.mainHead(cfg);
    if (await this.stet.jj()) {
      // With Jujutsu, through jj: a git commit left jj's working-copy change behind as a second
      // head, its description with it.
      if (!(await repo.run(["status", "--porcelain", "--untracked-files=all", "--", ...paths]))) return null;
      // A new file jj doesn't track (its `snapshot.auto-track` setting) isn't in a jj commit: the
      // commit was made without it, and the change recorded as committed.
      const tracked = await jjTracked(this.stet.mainPath, paths);
      const untracked: string[] = [];
      for (const p of paths) if (!tracked.has(p) && (await stat(join(this.stet.mainPath, p)).catch(() => null))) untracked.push(p);
      if (untracked.length)
        throw new StetError(
          `Nothing was committed: jj doesn't track ${untracked.join(", ")} (its snapshot.auto-track setting). ` +
            `Track ${untracked.length > 1 ? "them" : "it"} (\`jj file track ${untracked.join(" ")}\`), then finish the review again; the changes stay accepted.`,
        );
      const before = await repo.revParse("HEAD");
      const r = await jjCommit(this.stet.mainPath, paths, `${msg.subject}\n\n${body}`);
      if (r.warning) warnings.push(r.warning);
      // What jj committed, checked before anything is recorded as committed.
      const head = await repo.revParse("HEAD");
      // jj commits a file's bytes as they are, without git's filters (`text eol=lf`): compared
      // with the file's bytes, not git's hash of it after filters (release readiness 0d3e305).
      const raw = async (p: string) =>
        (await stat(join(this.stet.mainPath, p)).catch(() => null)) ? (await repo.run(["hash-object", "--no-filters", "--", p])).trim() : null;
      const differ: string[] = [];
      for (const p of paths) if (head === before || (await repo.blobId(head!, p)) !== (await raw(p))) differ.push(p);
      if (differ.length)
        throw new StetError(
          `jj's commit doesn't hold ${differ.join(", ")} as in your folder, so the changes stay accepted, not committed. Check \`jj log\`, then finish the review again.`,
        );
      return this.markCommitted(items, startedOn);
    }
    // A version the reviewer staged (git add) that is neither HEAD's nor the file's: committing the
    // file as it is would replace it in the index, and lose it (bug hunt v0.22.2, P1).
    const stagedOnly = await this.stagedOnlyInMain(paths);
    if (stagedOnly.length)
      throw new StetError(
        `Nothing was committed: ${stagedOnly.join(", ")} ${stagedOnly.length > 1 ? "have" : "has"} a staged version (git add) or removal (git rm --cached) that differs from the file, ` +
          `and Finish review commits files as they are, which would lose that version. Keep the one you want: stage the file as it is (git add), ` +
          `or unstage it (git restore --staged); to keep both versions, save the staged one first (git show :${stagedOnly[0]} > ${stagedOnly[0]}.staged). ` +
          "The changes stay accepted.",
      );
    // The index entries of `paths` before staging them, put back when nothing is committed: a
    // refused commit (a hook, a signing failure) leaves the index as the reviewer had it.
    const before = (await repo.run(["ls-files", "-s", "-z", "--", ...paths])).split("\0").filter(Boolean);
    const restoreIndex = async () => {
      const zero = "0".repeat((await repo.revParse("HEAD"))?.length ?? 40); // sha1 or sha256
      const lines = [...paths.map((p) => `0 ${zero}\t${p}`), ...before];
      await repo.run(["update-index", "-z", "--index-info"], { input: lines.join("\0") + "\0" });
    };
    // A path in neither the folder, the index nor HEAD (a rename whose old name's removal was
    // committed already) is left out: git refuses a path that matches nothing (bug hunt v0.22.1).
    const known = new Set(before.map((l) => l.slice(l.indexOf("\t") + 1)));
    const headHas = new Set((await repo.tryRun(["ls-tree", "-z", "--name-only", "HEAD", "--", ...paths]))?.split("\0").filter(Boolean) ?? []);
    const staged: string[] = [];
    for (const p of paths) if (known.has(p) || headHas.has(p) || (await pathExists(join(this.stet.mainPath, p)))) staged.push(p);
    if (staged.length) await repo.run(["add", "-A", "--", ...staged]);
    if (!staged.length || (await repo.runRaw(["diff", "--cached", "--quiet", "HEAD", "--", ...staged])).code === 0) {
      await restoreIndex();
      return null; // nothing to commit: the files are as in HEAD
    }
    const r = await repo.runRaw(["commit", "-q", "--only", "-m", `${msg.subject}\n\n${body}`, "--", ...staged]);
    if (r.code !== 0) {
      await restoreIndex();
      const why = (r.stderr.trim() || r.stdout.toString("utf8").trim()).split("\n").slice(-5).join("\n");
      throw new StetError(`Git refused the commit, so nothing was committed${why ? `:\n${why}` : "."}`);
    }
    return this.markCommitted(items, startedOn);
  }

  /**
   * Of `paths`, those whose staged version in the reviewer's index differs from both HEAD and the
   * file (a removal staged with the file kept counts too).
   */
  private async stagedOnlyInMain(paths: string[]): Promise<string[]> {
    const repo = this.stet.repo;
    const raw = (await repo.run(["diff-index", "--cached", "--no-renames", "--name-status", "-z", "HEAD", "--", ...paths])).split("\0");
    const staged = new Map<string, string>();
    for (let k = 0; k + 1 < raw.length; k += 2) staged.set(raw[k + 1]!, raw[k]!);
    if (!staged.size) return [];
    await repo.tryRun(["update-index", "-q", "--refresh"]);
    const differ = new Set((await repo.run(["diff-files", "--name-only", "-z", "--", ...paths])).split("\0").filter(Boolean));
    const out: string[] = [];
    for (const [p, status] of staged) if (status === "D" ? await pathExists(join(this.stet.mainPath, p)) : differ.has(p)) out.push(p);
    return out;
  }

  /** Record HEAD, the commit just made on `startedOn`, as where `items` were committed, and as the head Stet saw last. */
  private async markCommitted(items: Accepted[], startedOn: string): Promise<string> {
    const head = (await this.stet.repo.revParse("HEAD"))!;
    for (const it of items) {
      it.resolution.committed = head;
      await this.stet.store.putItem(it);
    }
    await this.stet.baseOps.observeCommit(startedOn);
    return head;
  }

  /**
   * Reject items. For linked members, `mode` decides what happens to the rest of the group:
   * "all" rejects them too, "revise-rest" asks for revision, "only" breaks the group.
   */
  async reject(ids: string[], opts: { reason?: string; mode?: "all" | "revise-rest" | "only" } = {}): Promise<Item[]> {
    return this.stet.store.withLock(async () => {
      const items = opts.mode === "only" ? await this.stet.requireItems(ids) : await this.withMovePartners(await this.stet.requireItems(ids));
      for (const it of items) requirePending(it);
      const look = await this.stet.lookupAround(items);
      const rest = linkedRest(
        items.map((i) => i.id),
        look,
      );
      if (rest.length && !opts.mode) {
        throw new StetError(
          `${items.map((i) => i.id).join(", ")} ${items.length > 1 ? "are" : "is"} linked with ${linkedNames(rest, look)}. ` +
            `Choose: reject all of them, reject this one and request revision of the rest, or reject only this one.`,
          { code: "linked" },
        );
      }
      const toReject = opts.mode === "all" ? [...items, ...rest] : items;
      const decision = randomUUID();
      return this.stet.store.together(async () => {
        for (const it of toReject) {
          this.stet.setStatus(it, "rejected", "user", opts.reason, { decision, draft: it.draft });
          delete it.draft;
          if (opts.reason) it.thread.push({ at: now(), author: "user", text: `Rejected: ${opts.reason}` });
          await this.stet.store.putItem(it);
          await this.stet.store.appendEvent({
            type: "rejected",
            agent: it.agent,
            items: [it.id],
            data: {
              item: await this.stet.describe(it),
              ...(opts.reason ? { reason: opts.reason } : {}),
              ...(it.acceptFailed ? { acceptFailed: it.acceptFailed.reason } : {}),
            },
          });
        }
        if (opts.mode === "revise-rest") {
          for (const r of rest) {
            const text = `Linked item ${items.map((i) => i.id).join(", ")} was rejected${opts.reason ? `: ${opts.reason}` : ""}. Please revise.`;
            await this.requestRevisionLocked(r, text, decision);
          }
        }
        await this.stet.groupOps.updateGroups([...toReject, ...rest]);
        return toReject;
      });
    });
  }

  /**
   * Undo the reviewer's decision on an item, together with the items decided with it (the rest of
   * its linked group or move): a revision request, a rejection, or an accept not committed yet, whose change is taken
   * out of the working copy again. The items are pending again, and so are items the accept made
   * stale. The agent is told. A committed accept is in git's history: revert it with git.
   */
  async undo(id: string): Promise<UndoResult> {
    return this.undoMany([id]);
  }

  /**
   * Undo the decisions of several changes at once, in one lock and one write: undoing an accept
   * of 400 changes one by one took 16 s. Accepted changes are taken out
   * together; all of them, or none when one can't be.
   *
   * `decisions`: for each id, the decision (`HistoryEntry.decision`) that is to be undone. A change
   * whose latest decision is another one was decided again since, in another window or the CLI, and
   * is left alone: checked here, in the lock (decisions review db49f7d, 5).
   */
  async undoMany(ids: string[], opts: { decisions?: Record<string, string> } = {}): Promise<UndoResult> {
    return this.stet.store.withLock(async () => {
      await this.stet.recoverInterrupted();
      // Commits made outside Stet since are noticed first: an accept you committed yourself was
      // undone in the working copy, the commit keeping the change (bug hunt v0.22.1, P1).
      if ((await this.stet.requireItems([...new Set(ids)])).some((i) => i.status === "accepted")) await this.stet.baseOps.ensureBase();
      const want = opts.decisions;
      const items = (await this.stet.requireItems([...new Set(ids)])).filter((it) => !want?.[it.id] || it.history.at(-1)?.decision === want[it.id]);
      if (!items.length) return { reopened: [], restored: [] };
      for (const it of items) {
        // A committed accept is refused below, with its commit.
        if (!canUndo(it) && it.status !== "accepted")
          throw new StetError(`${it.id} is ${it.status}: only accepted and rejected changes, and revision requests, can be undone.`);
      }
      const reopened = new Map<string, Item>();
      const rejected: { unit: Item[]; revised: Item[] }[] = [];
      for (const item of items.filter((i) => i.status === "rejected")) {
        // The revision requests this rejection sent to the rest of its linked group (reject
        // --revise-rest) are taken back too, unless the agent has answered them meanwhile.
        const unit = (await this.decidedWith(item)).filter((i) => i.status === "rejected");
        const revised = (await this.sameDecision(item)).filter((i) => i.status === "needs_revision");
        rejected.push({ unit, revised });
      }
      // A rejected change comes back only if it can still be applied: checked for all of them
      // first, so nothing is undone when one can't.
      await this.requireReopenable(rejected.flatMap((r) => r.unit));
      // The accepts next: undoing them can still refuse (you edited their text since), and then
      // no rejection may have been undone either (decisions review db49f7d, 3).
      const accepted = items.filter((i) => i.status === "accepted");
      const units = new Map<string, Accepted>();
      for (const item of accepted) if (!units.has(item.id)) for (const it of (await this.decidedWith(item)).filter(isAccepted)) units.set(it.id, it);
      if (units.size) await this.takeOut([...units.values()]);
      const done = await this.stet.store.together(async () => {
        const result = await this.recordUndo([...units.keys()], "accept undone");
        for (const item of items.filter((i) => i.status === "needs_revision")) {
          // A revision request the agent hasn't answered yet (an answer supersedes the change):
          // taken back, the change is pending again, and the agent is told.
          await this.reopen(item, "revision request taken back", "needs_revision");
          reopened.set(item.id, item);
        }
        for (const { unit, revised } of rejected) {
          for (const it of unit) if (it.status === "rejected") await this.reopen(it, "rejection undone", "rejected");
          for (const it of revised) if (it.status === "needs_revision") await this.reopen(it, "rejection of a linked change undone", "needs_revision");
          for (const it of [...unit, ...revised]) reopened.set(it.id, it);
        }
        if (reopened.size) await this.stet.groupOps.updateGroups([...reopened.values()]);
        return { reopened: [...reopened.values(), ...result.reopened], restored: result.restored };
      });
      if (units.size) await rm(this.stet.journalPath, { force: true });
      return done;
    });
  }

  /**
   * The files undoing `ids` writes: those of each accepted change among them and of the rest of
   * its unit (`decidedWith`), which is undone with it. An editor saves its buffers of them first
   * (maintainer review b5c54ee round 2, 5). Reads only.
   */
  async undoFiles(ids: string[]): Promise<string[]> {
    const files = new Set<string>();
    for (const it of await this.stet.requireItems(ids)) {
      if (it.status !== "accepted") continue;
      for (const u of await this.decidedWith(it)) for (const f of [u.file, ...(u.oldFile ? [u.oldFile] : [])]) files.add(f);
    }
    return [...files];
  }

  /**
   * Take accepted changes (whole units, see `decidedWith`) out of the working copy, leaving the
   * journal: `recordUndo` next, then it goes.
   */
  private async takeOut(unit: Accepted[]): Promise<void> {
    this.stet.store.assertLocked("undoing an accept");
    const committed = unit.find((i) => i.resolution.committed);
    if (committed?.resolution.committed) {
      throw new StetError(
        `${committed.id} is committed already (${committed.resolution.committed.slice(0, 8)}): Stet can't undo it any more. Revert it with git if you need to.`,
      );
    }
    const cfg = await this.stet.config();
    await this.requireMainBranch(cfg, "before undoing");

    // The inverse changes: from the applied text back to the old one. Each is found against its
    // base with what is accepted there made (this change, and the other accepted ones not
    // committed yet), as the working copy has it: text where nothing changed since is then
    // known for what it is, and another accepted change's same words are never taken for this
    // one's.
    const unitIds = new Set(unit.map((i) => i.id));
    const acceptedOthers = (await this.stet.store.items()).filter((o): o is Accepted => o.kind === "modify" && isUncommitted(o) && !unitIds.has(o.id));
    const refs = new Map<string, string>();
    const inverse: Item[] = [];
    for (const it of unit) {
      const applied = it.resolution.appliedText;
      if (it.kind === "modify") {
        const ref = (await this.stet.refText(it)) ?? "";
        const sameText = (o: Item) => o.kind === "modify" && o.id !== it.id && o.file === it.file && o.baseCommit === it.baseCommit;
        const made = [it, ...unit.filter(sameText), ...acceptedOthers.filter(sameText)]
          .map((o) => ({ id: o.id, range: o.range, oldText: o.oldText, text: o.resolution.appliedText }))
          // In the order accepting put them in (applyItems): two insertions at one place by their
          // ids, so the text rebuilt here is the working copy's (it had the one undone first).
          .sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end || compareItemIds(a.id, b.id));
        let after = "";
        let pos = 0;
        let start = it.range.start;
        for (const m of made) {
          // Changes that overlap another or no longer match their base are left out (this one never is).
          if (m.id !== it.id && (m.range.start < pos || ref.slice(m.range.start, m.range.end) !== m.oldText)) continue;
          if (m.id === it.id) start = after.length + (m.range.start - pos);
          after += ref.slice(pos, m.range.start) + m.text;
          pos = m.range.end;
        }
        after += ref.slice(pos);
        const range = { start, end: start + applied.length };
        refs.set(it.id, after);
        inverse.push({ ...it, oldText: applied, newText: it.oldText, range, context: captureContext(after, range.start, range.end) });
      } else if (it.kind === "add-file") inverse.push({ ...it, kind: "delete-file", oldText: applied, newText: "" });
      else if (it.kind === "delete-file") inverse.push({ ...it, kind: "add-file", oldText: "", newText: it.oldText });
      else if (it.kind === "rename-file") inverse.push({ ...it, file: it.oldFile!, oldFile: it.file, oldText: applied, newText: it.oldText });
      else {
        const { oldFile, ...rest } = it;
        inverse.push({ ...rest, ...(oldFile ? { file: oldFile, oldFile: it.file } : {}), oldBlob: it.newBlob ?? null, newBlob: it.oldBlob ?? null });
      }
    }
    const res = await applyItems(inverse, this.stet.workingView(), {
      refText: async (i) => refs.get(i.id) ?? (await this.stet.refText(i)),
    });
    if (res.failed.length) {
      throw new StetError(
        "Nothing was undone, because some changes are no longer as accepted (you edited them since?):\n" +
          res.failed.map((f) => `  ${f.item.id}: ${f.reason}`).join("\n"),
      );
    }
    await this.stet.writeWorking(
      res.changes,
      unit.map((i) => ({ id: i.id, appliedText: "", edited: false })),
      { undo: true, modes: await this.stet.renameModes(inverse) },
    );
  }

  /**
   * The records of an undone accept whose files are written (`takeOut`), also one that was cut off
   * there: its changes pending again, those it had made stale too, and their groups. Nothing for
   * changes it was recorded for already.
   */
  async recordUndo(undone: string[], note: string): Promise<UndoResult> {
    return this.stet.store.together(async () => {
      const unit = (await Promise.all(undone.map((id) => this.stet.store.getItem(id)))).filter((i): i is Item => i?.status === "accepted");
      if (!unit.length) return { reopened: [], restored: [] };
      for (const it of unit) await this.reopen(it, note, "accepted");

      // Items the accept made stale are pending again, unless another accepted item they
      // overlapped still stands.
      const ids = new Set(unit.map((i) => i.id));
      const all = await this.stet.store.items();
      const status = new Map(all.map((i) => [i.id, i.status]));
      const restored: Item[] = [];
      for (const it of all) {
        const last = it.history[it.history.length - 1];
        const by = last?.staleBy?.split(",") ?? [];
        if (it.status !== "stale" || !by.some((b) => ids.has(b))) continue;
        if (by.some((b) => !ids.has(b) && status.get(b) === "accepted")) continue;
        await this.reopen(it, `the accept of ${by.filter((b) => ids.has(b)).join(", ")} was undone`, "stale");
        restored.push(it);
      }
      await this.stet.groupOps.updateGroups([...unit, ...restored]);
      return { reopened: unit, restored };
    });
  }

  /**
   * An item and those decided together with it, in the same state: its move partners, its linked
   * unit, and the rest of its linked group decided in the same accept or reject. Accepting G1
   * whole and undoing one of its parts left a \label renamed without its \refs.
   */
  private async decidedWith(item: Item): Promise<Item[]> {
    const out = new Map<string, Item>([[item.id, item]]);
    const add = async (id: string) => {
      const it = await this.stet.store.getItem(id);
      if (it && it.status === item.status && !out.has(it.id)) out.set(it.id, it);
    };
    for (const p of moveOthers(item)) await add(p);
    for (const gid of item.groups) {
      const g = await this.stet.store.getGroup(gid);
      if (g?.kind === "linked") for (const m of linkedUnit(g, item.id)) await add(m);
    }
    for (const it of await this.sameDecision(item)) if (it.status === item.status) await add(it.id);
    return [...out.values()];
  }

  /** The other members of an item's linked groups whose last change of status came from the same decision. */
  private async sameDecision(item: Item): Promise<Item[]> {
    const decision = item.history[item.history.length - 1]?.decision;
    if (!decision) return [];
    const out = new Map<string, Item>();
    for (const gid of item.groups) {
      const g = await this.stet.store.getGroup(gid);
      if (g?.kind !== "linked") continue;
      for (const id of g.items) {
        if (id === item.id || out.has(id)) continue;
        const it = await this.stet.store.getItem(id);
        if (it && it.history[it.history.length - 1]?.decision === decision) out.set(id, it);
      }
    }
    return [...out.values()];
  }

  /**
   * Rejected changes made pending again must still apply to your files as they are now, and must
   * not compete with a pending change of their agent for the same text (its revision, made after
   * the rejection): the agent's workspace holds one text. Throws, saying why, when one doesn't.
   */
  private async requireReopenable(items: Item[]): Promise<void> {
    if (!items.length) return;
    const ids = new Set(items.map((i) => i.id));
    const agents = new Set(items.map((i) => i.agent));
    const live = (await this.stet.store.items()).filter((o) => agents.has(o.agent) && isLive(o.status) && !ids.has(o.id));
    const opts = { refText: this.stet.refText, neighbours: this.stet.neighbours };
    const { located, failed } = await locate([...items, ...live], this.stet.workingView(), opts);
    const why: string[] = [];
    for (const f of failed) if (ids.has(f.item.id)) why.push(`${f.item.id}: ${f.reason}`);
    const spans = new Map(located.map((l) => [l.item.id, l]));
    for (const it of items) {
      const mine = spans.get(it.id);
      if (!mine) continue;
      if (it.kind !== "modify") {
        // A whole file: it must still be as the change expects.
        const res = await applyItems([it], this.stet.workingView(), opts);
        for (const f of res.failed) why.push(`${it.id}: ${f.reason}`);
        continue;
      }
      const clash = located.find((l) => !ids.has(l.item.id) && l.item.kind === "modify" && l.item.file === it.file && conflicts(l.span, mine.span));
      if (clash) why.push(`${it.id}: ${it.agent} proposes ${clash.item.id} for the same text now; reject or withdraw it first`);
    }
    if (why.length) throw new StetError(`Can't undo the rejection, because the change can no longer be applied (${why.join("; ")}). Nothing was undone.`);
  }

  async reopen(it: Item, note: string, was: ItemStatus): Promise<void> {
    // The wording the reviewer had saved when they accepted or rejected it: it was lost, and
    // accepting again took the agent's text (follow-up testing cdb7007).
    const draft = it.history.findLast((h) => h.status === was)?.draft;
    if (draft !== undefined && it.draft === undefined) it.draft = draft;
    this.stet.setStatus(it, "pending", "user", note);
    it.resolution = null;
    delete it.acceptFailed;
    await this.stet.store.putItem(it);
    await this.stet.store.appendEvent({ type: "reopened", agent: it.agent, items: [it.id], data: { item: await this.stet.describe(it), was } });
  }

  private async requestRevisionLocked(it: Item, text: string, decision?: string) {
    this.stet.setStatus(it, "needs_revision", "user", undefined, { decision });
    it.thread.push({ at: now(), author: "user", text });
    await this.stet.store.putItem(it);
    await this.stet.store.appendEvent({
      type: "revision_requested",
      agent: it.agent,
      items: [it.id],
      data: { item: await this.stet.describe(it), comment: text },
    });
  }

  async requestRevision(id: string, text: string): Promise<Item> {
    return this.stet.store.step(async () => {
      const [it] = await this.stet.requireItems([id]);
      requirePending(it!);
      // A decision of its own, so that Undo can tell it from a later one.
      await this.requestRevisionLocked(it!, text, randomUUID());
      return it!;
    });
  }

  async comment(id: string, text: string, author: "user" | "agent" = "user"): Promise<Item> {
    return this.stet.store.step(async () => {
      const [it] = await this.stet.requireItems([id]);
      it!.thread.push({ at: now(), author, text });
      await this.stet.store.putItem(it!);
      await this.stet.store.appendEvent({
        type: author === "user" ? "comment" : "reply",
        agent: it!.agent,
        items: [it!.id],
        data: { item: await this.stet.describe(it!), text },
      });
      return it!;
    });
  }

  async withdraw(agentId: string, ids: string[], reason?: string): Promise<Item[]> {
    return this.stet.store.step(async () => {
      const items = await this.stet.requireItems(ids);
      for (const it of items) {
        if (it.agent !== agentId) throw new StetError(`${it.id} belongs to ${it.agent}.`);
        requirePending(it);
        this.stet.setStatus(it, "withdrawn", "agent", reason);
        await this.stet.store.putItem(it);
        await this.stet.store.appendEvent({ type: "withdrawn", agent: agentId, items: [it.id], data: reason ? { reason } : {} });
      }
      await this.dissolveMoves(items, new Map(items.map((i) => [i.id, i])));
      await this.stet.groupOps.updateGroups(items);
      return items;
    });
  }
}
