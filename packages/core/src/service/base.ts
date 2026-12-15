/** The review base (§7.3): what agents start from and see of your accepted changes and edits. */
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anchor, anchorNear } from "../anchor.js";
import { applyItems, type FileView } from "../apply.js";
import { type StetConfig, validateConfig } from "../config.js";
import { StetError } from "../errors.js";
import { jjRewritten } from "../jj.js";
import { type Accepted, type Item, isAccepted, isUncommitted } from "../model.js";
import type { Stet } from "../service.js";
import { isSafeRepoPath } from "../text.js";
import { now } from "./common.js";

export const BASE_REF = "refs/stet/base";

/** When the user (last) accepted an item; "" if unknown. */
export const acceptedAt = (it: Item) => [...it.history].reverse().find((h) => h.status === "accepted")?.at ?? "";

// ---------------------------------------------------------------------------
// Result types

export class ReviewBase {
  constructor(private readonly stet: Stet) {}

  /**
   * Make sure refs/stet/base = main HEAD + accepted-but-uncommitted items. This brings the store
   * up to date with git first (accepted items the user has committed, commits dropped by a reset),
   * so every query about agents, sharing or what to commit runs it, under the lock, and may write.
   */
  async ensureBase(): Promise<string> {
    this.stet.store.assertLocked("updating the base");
    await this.stet.recoverInterrupted();
    const cfg = await this.stet.config();
    const head = await this.stet.mainHead(cfg);
    await this.checkDroppedCommits(cfg, head);
    const pending = (await this.stet.store.items()).filter(isUncommitted);
    const view = this.stet.treeView(head);
    const stillOpen: Accepted[] = [];
    const headBlobs = new Map<string, string | null>();
    for (const it of pending) {
      if (it.kind !== "modify") {
        // Compare content, not just existence: a replaced binary exists before and after.
        let state = await this.stet.wholeFileState(it, view);
        // One end of a rename committed, the other only in the working copy: still to commit,
        // however the reviewer has edited the new file since. Taken back in the working copy (the
        // old file restored, or the new one removed), it is what the reviewer made of it.
        if (state === "partial" && !(await this.renameRestDone(it, view).catch(() => false))) state = "other";
        if (state === "open" || state === "partial") stillOpen.push(it);
        else {
          it.resolution.committed = head;
          if (state !== "done") it.resolution.committedWithEdits = true;
          await this.stet.store.putItem(it);
        }
        continue;
      }
      // Still open while HEAD's file is what it was at the accept: the change went into the working
      // copy only. Once the user commits the file, it holds the change, or what they made of it
      // since (edited, moved, removed). Looking for the old text instead re-applied changes the
      // user had edited: a pure insertion's empty old text is found anywhere.
      const since = await this.committedSinceAccept(it, head, headBlobs);
      if (since.headBlob !== undefined) {
        // Accepted before 0.6.1 and not committed since: HEAD's file from now on, so the next check needn't search the log.
        it.resolution.headBlob = since.headBlob;
        await this.stet.store.putItem(it);
      }
      if (since.committed) {
        const f = await view.read(it.file);
        const inHead = !!f && this.holdsApplied(it, f.text);
        // A commit of other hunks of the file (`git add -p`, a hunk staged before): HEAD still has
        // the passage as before the accept, and the working copy has the change. Still open, with
        // HEAD's file as it is now (maintainer review b5c54ee round 2, 1).
        if (!inHead && f && (await this.onlyInWorkingCopy(it, f.text))) {
          it.resolution.headBlob = headBlobs.get(it.file) ?? null;
          await this.stet.store.putItem(it);
          stillOpen.push(it);
          continue;
        }
        it.resolution.committed = head;
        if (!inHead) it.resolution.committedWithEdits = true;
        await this.stet.store.putItem(it);
      } else stillOpen.push(it);
    }
    // The user's shared edits replace HEAD as the starting point. They already hold every item
    // accepted before they were taken (accepting writes the working copy), or what the user made
    // of it since; only items accepted after a manual share are applied on top.
    const share = await this.sharedTree(cfg, head);
    const shared = share && share.tree !== (await this.stet.repo.run(["rev-parse", `${head}^{tree}`])) ? share.tree : null;
    let toApply = stillOpen;
    // Accepted items the base should hold but can't: agents would never see them, so they are recorded and shown to the reviewer.
    const missing: { id: string; reason: string }[] = [];
    if (share) {
      const sview = this.stet.treeView(share.tree);
      toApply = [];
      for (const it of stillOpen) {
        if (share.at === null || acceptedAt(it) <= share.at) continue;
        if (it.kind !== "modify") {
          if (["open", "partial"].includes(await this.stet.wholeFileState(it, sview))) toApply.push(it);
          continue;
        }
        const f = await sview.read(it.file);
        // With its accepted neighbours: one right next to it changed its surroundings.
        if (f && anchorNear({ ...it, newText: it.resolution.appliedText }, f.text, await this.stet.refText(it), await this.stet.neighbours(it)))
          toApply.push(it);
        else if (!f || !this.holdsApplied(it, f.text)) missing.push({ id: it.id, reason: "it can't be located in your shared edits" });
      }
    }
    const key = head + ":" + (shared ?? "") + ":" + toApply.map((i) => i.id).join(",") + ":" + missing.map((m) => m.id).join(",");
    const state = await this.stet.store.state();
    const current = await this.stet.repo.revParse(BASE_REF);
    if (state.base?.key === key && current === state.base.commit) return current;

    let commit = head;
    if (toApply.length || shared) {
      const from = shared ?? head;
      const res = await applyItems(toApply, this.stet.treeView(from), {
        refText: this.stet.refText,
        neighbours: this.stet.neighbours,
        overrides: new Map(toApply.map((i) => [i.id, i.resolution.appliedText])),
        completeRenames: true,
      });
      for (const f of res.failed) missing.push({ id: f.item.id, reason: f.reason });
      const what = [
        ...(shared ? ["your shared edits"] : []),
        ...(res.applied.length ? [`accepted, not yet committed: ${res.applied.map((a) => a.item.id).join(", ")}`] : []),
      ];
      commit = await this.stet.repo.buildCommit({
        parents: [head],
        baseRev: from,
        changes: await this.stet.changesToCommitMap(res.changes),
        message: `stet: review base (${what.join("; ")})`,
      });
    }
    await this.stet.repo.run(["update-ref", BASE_REF, commit]);
    const s = await this.stet.store.state();
    s.base = { key, commit, ...(missing.length ? { missing } : {}) };
    await this.stet.store.saveState(s);
    return commit;
  }

  /** For a rename with one end committed in `view`: is the other end done in the working copy? */
  private async renameRestDone(it: Accepted, view: FileView): Promise<boolean> {
    const working = this.stet.workingView();
    return (await view.blobId(it.oldFile!)) === null ? (await working.blobId(it.file)) !== null : (await working.blobId(it.oldFile!)) === null;
  }

  /**
   * Accepted items whose commit is no longer on the main branch (a `git reset --hard`, a rebase
   * that dropped it). Stet kept saying "accepted and committed" while the text was gone, and
   * refused to undo them. An item whose change is still in the
   * working copy is uncommitted again: it can be undone, and the next commit takes it. One whose
   * change is gone is pending again, and the agent is told. Checked only when main moved other
   * than forward.
   */
  /**
   * After Stet committed: the new head is the one observed, once what happened before it is
   * checked. A reset or `jj abandon` right after an accept's commit brought the head back to the
   * one last observed, before any refresh, and the change stayed "committed" (release readiness
   * 0d3e305, P1). `before`: the head the commit was made on.
   */
  async observeCommit(before: string): Promise<void> {
    const cfg = await this.stet.config();
    await this.checkDroppedCommits(cfg, before);
    const s = await this.stet.store.state();
    s.mainHead = await this.stet.mainHead(cfg);
    await this.stet.store.saveState(s);
  }

  private async checkDroppedCommits(cfg: StetConfig, head: string): Promise<void> {
    const state = await this.stet.store.state();
    const last = state.mainHead;
    if (last === head) return;
    const forward = !!last && (await this.stet.repo.tryRun(["merge-base", "--is-ancestor", last, head])) !== null;
    let unsure = false;
    if (!forward) {
      const reach = new Map<string, boolean>();
      const changed: Item[] = [];
      const working = this.stet.workingView();
      await this.stet.store.together(async () => {
        for (const it of await this.stet.store.items()) {
          if (!isAccepted(it) || !it.resolution.committed) continue;
          const c = it.resolution.committed;
          // With Jujutsu, a commit the working copy only moved away from (to another stack, or back
          // to the bookmark) is still there: switching back finds it. Only an abandoned or rewritten
          // one is gone (release readiness follow-up).
          // A failed jj query keeps the decision as it is, and the check runs again next time.
          if (!reach.has(c))
            reach.set(
              c,
              (await this.stet.repo.tryRun(["merge-base", "--is-ancestor", c, head])) !== null ||
                (await this.stet.jjKeeps(c).catch(() => {
                  unsure = true;
                  return true;
                })),
            );
          if (reach.get(c)) continue;
          // Rewritten by jj (a reworded description, a rebase): the new commit is recorded where
          // it still holds the change; clearing it let Undo take the change out of a committed,
          // clean file (bug hunt v0.22.1, P1).
          const successor = await this.rewrittenHolding(it, c, head);
          if (successor) {
            it.resolution.committed = successor;
            await this.stet.store.putItem(it);
            changed.push(it);
            continue;
          }
          const f = it.kind === "modify" ? await working.read(it.file).catch(() => null) : null;
          const kept =
            it.kind === "modify" ? !!f && this.holdsApplied(it, f.text) : (await this.stet.wholeFileState(it, working).catch(() => "other")) === "done";
          if (kept) {
            it.resolution.committed = null;
            delete it.resolution.committedWithEdits;
            it.resolution.headBlob = await this.stet.repo.blobId(head, it.file);
            await this.stet.store.putItem(it);
          } else {
            await this.stet.decisionOps.reopen(
              it,
              `its commit ${c.slice(0, 8)} is no longer on ${cfg.mainBranch} (git reset?), and your file doesn't have it`,
              "accepted",
            );
          }
          changed.push(it);
        }
        if (changed.length) await this.stet.groupOps.updateGroups(changed);
      });
    }
    if (unsure) return;
    const s = await this.stet.store.state();
    s.mainHead = head;
    await this.stet.store.saveState(s);
  }

  /**
   * With Jujutsu, the commit jj rewrote `commit` into, if it is on the main line (HEAD or before)
   * and still holds `it` as accepted; else null (also when jj can't say).
   */
  private async rewrittenHolding(it: Accepted, commit: string, head: string): Promise<string | null> {
    if (!(await this.stet.jj())) return null;
    const next = await jjRewritten(this.stet.mainPath, commit).catch(() => null);
    if (!next || next === commit || (await this.stet.repo.tryRun(["merge-base", "--is-ancestor", next, head])) === null) return null;
    const view = this.stet.treeView(next);
    if (it.kind !== "modify") return (await this.stet.wholeFileState(it, view).catch(() => "other")) === "done" ? next : null;
    const f = await view.read(it.file).catch(() => null);
    return f && this.holdsApplied(it, f.text) ? next : null;
  }

  /**
   * Whether an accepted item is in the working copy but not in `headText`: HEAD still holds the
   * passage as the agent found it, and the saved file holds the change as accepted.
   */
  private async onlyInWorkingCopy(it: Accepted, headText: string): Promise<boolean> {
    if (!anchor(it, headText, await this.stet.refText(it))) return false;
    const w = await this.stet
      .workingView()
      .read(it.file)
      .catch(() => null);
    return !!w && this.holdsApplied(it, w.text);
  }

  /** Whether `text` already holds an accepted item's applied text where the item was. */
  private holdsApplied(it: Accepted, text: string): boolean {
    const applied = it.resolution.appliedText;
    return !!anchor({ ...it, oldText: applied, newText: applied, range: { start: it.range.start, end: it.range.start + applied.length } }, text);
  }

  /**
   * Accepted changes agents don't get: the review base could not apply them on top of your
   * last commit or shared edits. Empty when everything works. Committing them (*Finish review*)
   * or sharing your edits again passes them on. Updates the review base first (`ensureBase`).
   */
  async missingFromBase(): Promise<{ item: Item; reason: string }[]> {
    return this.stet.store.withLock(async () => {
      await this.ensureBase();
      return this.missingNow();
    });
  }

  /** `missingFromBase` for a base just ensured. Call under lock. */
  async missingNow(): Promise<{ item: Item; reason: string }[]> {
    const out: { item: Item; reason: string }[] = [];
    for (const m of (await this.stet.store.state()).base?.missing ?? []) {
      const it = await this.stet.store.getItem(m.id);
      if (it && isUncommitted(it)) out.push({ item: it, reason: m.reason });
    }
    return out;
  }

  /**
   * The tree of the user's edits that agents see instead of HEAD (per `shareEdits`; null for
   * "HEAD only"), and when they were taken: `at` null = now (they
   * hold every accepted item), "" = a share from before 0.6.1 (time unknown).
   */
  private async sharedTree(cfg: StetConfig, head: string): Promise<{ tree: string; at: string | null } | null> {
    if (cfg.shareEdits === "saved") {
      const tree = await this.workingTree(cfg, head);
      return tree ? { tree, at: null } : null;
    }
    if (cfg.shareEdits === "manual") {
      const s = (await this.stet.store.state()).shared;
      // A share is based on a commit; once main moves on, agents see the new commit instead.
      if (s && s.head === head) return { tree: s.tree, at: s.at ?? "" };
    }
    return null;
  }

  /**
   * Whether the user has committed an accepted item's file since the accept (HEAD's file differs
   * from then). Items accepted before 0.6.1 don't record HEAD's file: for them, any commit since
   * the accept that touched the file counts; if there is none, `headBlob` is HEAD's file, for the
   * caller to record. Reads only.
   */
  private async committedSinceAccept(it: Accepted, head: string, blobs: Map<string, string | null>): Promise<{ committed: boolean; headBlob?: string | null }> {
    if (!blobs.has(it.file)) blobs.set(it.file, await this.stet.repo.blobId(head, it.file));
    const blob = blobs.get(it.file) ?? null;
    const r = it.resolution;
    if (r.headBlob !== undefined) return { committed: blob !== r.headBlob };
    // Commit times have whole seconds: only a later second counts, or a commit made just before
    // the accept (in the same second) would count as committing it.
    const last = Number(await this.stet.repo.tryRun(["log", "-1", "--format=%ct", head, "--", it.file]));
    if (last > Math.floor(Date.parse(acceptedAt(it)) / 1000)) return { committed: true };
    return { committed: false, headBlob: blob };
  }

  /**
   * A tree of the project folder as saved on disk, on top of main at `head`: tracked files (and
   * files staged with `git add`) as they are now, plus new TeX/BibTeX files git doesn't ignore.
   * Other new files (build output, PDFs) stay out. Uses its own index; the user's is untouched.
   * Null if the project folder has another branch checked out.
   */
  private async workingTree(cfg: StetConfig, head: string): Promise<string | null> {
    if (!(await this.stet.onMainBranch(cfg))) return null;
    if ((await this.stet.repo.revParse("HEAD")) !== head) return null;
    const dir = await mkdtemp(join(tmpdir(), "stet-share-"));
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    try {
      // Starting from a copy of the user's index makes git re-read only files whose stat changed.
      const copied = await copyFile(join(this.stet.commonDir, "index"), env.GIT_INDEX_FILE).then(
        () => true,
        () => false,
      );
      if (!copied || (await this.stet.repo.tryRun(["add", "-u"], { env })) === null) {
        await this.stet.repo.run(["read-tree", head], { env });
        await this.stet.repo.run(["add", "-u"], { env });
      }
      const untracked = (await this.stet.repo.run(["ls-files", "-z", "--others", "--exclude-standard"], { env }))
        .split("\0")
        .filter((p) => p && isSafeRepoPath(p) && this.stet.profile(cfg, p).document);
      for (let i = 0; i < untracked.length; i += 100) await this.stet.repo.run(["add", "--", ...untracked.slice(i, i + 100)], { env });
      return await this.stet.repo.run(["write-tree"], { env });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * *Share my edits*: agents see the saved project files from now on (until main moves on).
   * Returns false when there was nothing new to share.
   */
  async shareEdits(): Promise<boolean> {
    return this.stet.store.withLock(async () => {
      const cfg = await this.stet.config();
      const head = await this.stet.mainHead(cfg);
      const tree = await this.workingTree(cfg, head);
      if (!tree) throw new StetError(`Your project folder isn't on '${cfg.mainBranch}'. Switch back to it to share your edits with agents.`);
      const s = await this.stet.store.state();
      if (s.shared?.head === head && s.shared.tree === tree) return false;
      s.shared = { head, tree, at: now() };
      await this.stet.store.saveState(s);
      const before = await this.stet.repo.revParse(BASE_REF);
      return (await this.ensureBase()) !== before;
    });
  }

  /** Which edits agents see, and whether saved edits exist that they don't. Updates the review base first (`ensureBase`). */
  async shareStatus(): Promise<{ mode: StetConfig["shareEdits"]; unshared: boolean }> {
    return this.stet.store.withLock(async () => {
      const cfg = await this.stet.config();
      const base = await this.ensureBase();
      const tree = await this.workingTree(cfg, await this.stet.mainHead(cfg));
      return { mode: cfg.shareEdits, unshared: !!tree && tree !== (await this.stet.repo.run(["rev-parse", `${base}^{tree}`])) };
    });
  }

  /** Set `shareEdits`; returns false when it already had that value. */
  async setShareEdits(mode: StetConfig["shareEdits"]): Promise<boolean> {
    return this.stet.store.withLock(async () => {
      const cfg = await this.stet.config();
      if (cfg.shareEdits === mode) return false;
      await this.stet.store.saveConfig(validateConfig({ ...cfg, shareEdits: mode }));
      return true;
    });
  }
}
