/** Agent workspaces (§7.1): create, refresh, archive, find and notify agents, and their status. */
import { mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { AgentFiles } from "../agentfiles.js";
import { captureContext } from "../anchor.js";
import { applyItems } from "../apply.js";
import { notFound, StetError } from "../errors.js";
import { Repo } from "../git.js";
import { pingInbox } from "../inbox.js";
import { archivedMessage, STET_MARKER } from "../instructions.js";
import { jjConflicted, jjRewritten, usesJj } from "../jj.js";
import { documentProfile } from "../lang/index.js";
import {
  type Agent,
  type AgentKind,
  beforeNoteDelivery,
  FEEDBACK_TYPES,
  type Item,
  type ItemStatus,
  isLive,
  NOTIFY_MODES,
  NOTIFY_TRIGGERS,
  type NotifyMode,
  type NotifyTrigger,
  notifyMode,
  notifyTriggers,
} from "../model.js";
import { isInside, isWithin, pathExists, samePath } from "../paths.js";
import { writeInside } from "../safefs.js";
import type { AgentStatus, Stet } from "../service.js";
import { changedToolConfigs, type WorkspaceResult, writeWorkspaceFiles } from "../workspace.js";
import { verifyAgentWorktree, worktreeHead } from "../worktree.js";
import { now } from "./common.js";

export class Agents {
  constructor(private readonly stet: Stet) {}

  async listAgents(): Promise<Agent[]> {
    return this.stet.store.agents();
  }

  async newAgent(id: string, opts: { kind?: AgentKind; path?: string } = {}): Promise<Agent> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new StetError(`Invalid agent id '${id}' (use letters, digits, '.', '_', '-').`);
    return this.stet.store.withLock(async () => {
      const cfg = await this.stet.config();
      const branch = cfg.agentBranchPrefix + id;
      // An archived agent's name can be used again once its folder and branch are gone (the
      // manual's way to recreate a workspace). Its decided changes keep its name.
      const old = await this.stet.store.getAgent(id);
      if (old?.state === "active") throw new StetError(`Agent '${id}' already exists.`);
      if (old && ((await pathExists(old.worktree)) || (await this.stet.repo.revParse(`refs/heads/${old.branch}`))))
        throw new StetError(
          `Agent '${id}' is archived, but its folder or branch is still there. Delete them with \`stet agent archive ${id} --remove\`, or choose another name.`,
        );
      if (await this.stet.repo.revParse(`refs/heads/${branch}`)) throw new StetError(`Branch '${branch}' already exists.`);
      const base = await this.stet.baseOps.ensureBase();
      const root = resolve(this.stet.mainPath, cfg.worktreeRoot.replace("{repo}", basename(this.stet.mainPath)));
      const path = opts.path ? resolve(opts.path) : join(root, id);
      // Inside the project, the workspace would be both "the project" and "the workspace" to the guard.
      if (isInside(path, this.stet.mainPath))
        throw new StetError(`The agent workspace (${path}) must be outside your project folder; check worktreeRoot in .git/stet/config.json.`);
      await mkdir(dirname(path), { recursive: true });
      await this.stet.repo.run(["worktree", "add", "-b", branch, path, base]);
      const agent: Agent = {
        id,
        kind: opts.kind ?? "other",
        branch,
        worktree: path.replace(/\\/g, "/"),
        baseCommit: base,
        lastTip: base,
        replayedAt: now(),
        feedbackCursor: (await this.stet.store.state()).nextEvent - 1,
        createdAt: now(),
        state: "active",
      };
      await this.stet.store.putAgent(agent);
      await this.refreshWorkspace(agent);
      return agent;
    });
  }

  /** (Re)write the agent's instructions, MCP config and guardrail files. */
  async refreshWorkspace(agentOrId: Agent | string): Promise<WorkspaceResult | null> {
    // Under the lock, which refuses a store of a newer format before anything is written: the
    // agent's files were rewritten first, and then the refusal came (release readiness v1).
    return this.stet.store.withLock(() => this.refreshWorkspaceLocked(agentOrId));
  }

  private async refreshWorkspaceLocked(agentOrId: Agent | string): Promise<WorkspaceResult | null> {
    const agent = typeof agentOrId === "string" ? await this.requireAgent(agentOrId) : agentOrId;
    const cfg = await this.stet.config();
    if (!cfg.cli) return null;
    const gitDir = await this.checkWorktree(agent.worktree);
    const r = await writeWorkspaceFiles({
      agent,
      mainPath: this.stet.mainPath,
      commonDir: this.stet.commonDir,
      gitDir,
      cli: cfg.cli,
      profile: documentProfile(cfg),
    });
    // What was written, kept where the agent can't write: the MCP server checks it at each start.
    agent.toolConfigs = r.toolConfigs;
    const stored = await this.stet.store.getAgent(agent.id);
    if (stored) await this.stet.store.putAgent({ ...stored, toolConfigs: r.toolConfigs });
    return r;
  }

  /**
   * Tool settings in the agent's workspace that differ from what Stet last wrote (see
   * `changedToolConfigs`). Workspaces written before Stet kept a record have nothing to compare.
   */
  async changedToolConfigs(agent: Agent): Promise<string[]> {
    if (!agent.toolConfigs) return [];
    await this.checkWorktree(agent.worktree);
    return changedToolConfigs(agent.worktree, agent.toolConfigs);
  }

  /**
   * Rewrite every active agent's workspace files (after an update brings new instructions).
   * One agent's failure (e.g. its folder was deleted) doesn't stop the others.
   */
  async refreshWorkspaces(): Promise<{ agent: string; result?: WorkspaceResult | null; error?: string }[]> {
    return this.stet.store.withLock(async () => {
      const out: { agent: string; result?: WorkspaceResult | null; error?: string }[] = [];
      for (const a of await this.stet.store.agents()) {
        if (a.state !== "active") continue;
        try {
          out.push({ agent: a.id, result: await this.refreshWorkspace(a) });
        } catch (e) {
          out.push({ agent: a.id, error: e instanceof Error ? e.message : String(e) });
        }
      }
      return out;
    });
  }

  /**
   * The agent `cwd` is in the workspace of, if any: an archived one only where no other has that
   * folder now. Only looks at the paths.
   */
  async agentAt(cwd: string): Promise<Agent | undefined> {
    let archived: Agent | undefined;
    for (const a of await this.stet.store.agents()) {
      if (!(await isWithin(cwd, a.worktree))) continue;
      if (a.state !== "archived") return a;
      archived ??= a;
    }
    return archived;
  }

  /** The agent whose worktree contains `cwd`; adopts matching worktrees made by other tools. */
  async agentForCwd(cwd: string): Promise<Agent> {
    // A known workspace's git link is checked before git runs there: a link to a repository the
    // agent made would make git read that repository's config.
    const at = await this.agentAt(cwd);
    const registered = at?.state === "archived" ? undefined : at;
    if (registered) await this.checkWorktree(registered.worktree);
    const wt = new Repo(cwd, this.stet.untrustedConfig);
    const top = await wt.tryRun(["rev-parse", "--show-toplevel"]);
    let branch = await wt.tryRun(["symbolic-ref", "--short", "HEAD"]);
    const cfg = await this.stet.config();
    // A known workspace git left detached (Jujutsu does, when it rewrites the agent's commits) is
    // still that agent's: its branch is put back by the operation (see followJjRewrite).
    if (!branch && top && registered && samePath(top, registered.worktree)) branch = registered.branch;
    if (!top || !branch?.startsWith(cfg.agentBranchPrefix)) {
      throw new StetError(
        `This folder is not a Stet agent workspace (branch '${branch ?? "?"}'). ` +
          `Create one with \`stet agent new <name>\` in the project and work inside the folder it prints.`,
      );
    }
    const id = branch.slice(cfg.agentBranchPrefix.length);
    const existing = await this.stet.store.getAgent(id);
    if (existing?.state === "archived") throw new StetError(archivedMessage(existing));
    await this.checkWorktree(top);
    if (existing) return existing;
    return this.stet.store.withLock(async () => {
      const base = await this.stet.baseOps.ensureBase();
      const mb = (await this.stet.repo.tryRun(["merge-base", branch, base])) ?? base;
      const agent: Agent = {
        id,
        kind: "other",
        branch,
        worktree: top,
        baseCommit: mb,
        lastTip: mb,
        replayedAt: now(),
        feedbackCursor: (await this.stet.store.state()).nextEvent - 1,
        createdAt: now(),
        state: "active",
      };
      await this.stet.store.putAgent(agent);
      await this.refreshWorkspace(agent);
      return agent;
    });
  }

  /**
   * Retire an agent: withdraw its pending items and, optionally, delete its folder and branch.
   * The agent learns why on its next tool call (see `archivedMessage`); a kept folder gets the
   * same notice in place of its instructions.
   */
  async archiveAgent(
    id: string,
    opts: { removeWorktree?: boolean; discardUnsubmitted?: boolean | string } = {},
  ): Promise<{ agent: Agent; withdrawn: string[]; worktreeRemoved: boolean }> {
    return this.stet.store.withLock(async () => {
      const agent = await this.requireAgent(id);
      // Deleting the folder loses what the agent didn't submit: only when asked for.
      // Commits made since its last submit count too, and a workspace that can't be read is never
      // taken for a clean one: both deleted unsubmitted work (release readiness 0d3e305, P1).
      // A token (`unsubmittedSnapshot`): only the work it was taken of is discarded, not what
      // changed while the reviewer was asked (bug hunt v0.22.2, P1).
      if (opts.removeWorktree && typeof opts.discardUnsubmitted === "string" && (await this.snapshotToken(agent)) !== opts.discardUnsubmitted)
        throw new StetError(`${id}'s workspace changed since you were asked; nothing was archived or deleted. Look at its work again.`, {
          code: "scope_changed",
        });
      if (opts.removeWorktree && !opts.discardUnsubmitted) {
        const lost = await this.unsubmittedWork(agent).catch((e: unknown) => {
          throw new StetError(
            `Stet couldn't check ${id}'s workspace for work it did not submit (${e instanceof Error ? e.message.split("\n")[0] : String(e)}); nothing was deleted. ` +
              "Archive it without deleting the folder, or delete it with everything in it explicitly (--force).",
          );
        });
        if (lost.length) {
          throw new StetError(
            `${id} has work it did not submit (${lost.slice(0, 5).join(", ")}${lost.length > 5 ? `, and ${lost.length - 5} more` : ""}); ` +
              `deleting its folder would lose it. Archive it without deleting the folder, or delete it with it explicitly (--force).`,
          );
        }
      }
      const withdrawn: string[] = [];
      let worktreeRemoved = false;
      // The folder first, then every record in one step: stopped between the two, archiving again finishes it.
      if (opts.removeWorktree) {
        await this.stet.repo.tryRun(["worktree", "remove", "--force", agent.worktree]);
        await this.stet.repo.tryRun(["branch", "-D", agent.branch]);
        worktreeRemoved = !(await pathExists(agent.worktree));
      }
      await this.stet.store.together(async () => {
        for (const it of (await this.stet.store.items()).filter((i) => i.agent === id && isLive(i.status))) {
          this.stet.setStatus(it, "withdrawn", "user", "agent archived");
          await this.stet.store.putItem(it);
          withdrawn.push(it.id);
        }
        // Its open notes are closed too: nobody will act on them any more.
        for (const n of (await this.stet.store.notes()).filter((n) => n.agent === id && n.state === "open")) {
          n.state = "resolved";
          await this.stet.store.putNote(n);
        }
        agent.state = "archived";
        agent.archived = { at: now(), withdrawn, worktreeRemoved };
        await this.stet.store.putAgent(agent);
        await this.stet.store.appendEvent({ type: "archived", agent: id, items: withdrawn, data: { worktreeRemoved } });
        await this.stet.groupOps.updateGroups((await this.stet.store.items()).filter((i) => withdrawn.includes(i.id)));
      });
      if (!worktreeRemoved) {
        const notice = `${STET_MARKER}\n# This workspace is archived\n\n${archivedMessage(agent)}\n`;
        for (const f of ["CLAUDE.local.md", "AGENTS.override.md"]) await writeInside(agent.worktree, f, notice).catch(() => undefined);
      }
      return { agent, withdrawn, worktreeRemoved };
    });
  }

  /** The agent whose workspace is (or was) at `path`, found in the store even if the folder is gone. */
  async agentByWorktree(path: string): Promise<Agent | null> {
    return (await this.stet.store.agents()).find((a) => samePath(a.worktree, path)) ?? null;
  }

  /**
   * Git access to an agent's files that does not rely on the worktree's own git metadata
   * (spec §9; see `AgentFiles`).
   */
  async agentFiles(agent: Agent): Promise<AgentFiles> {
    await this.followJjRewrite(agent);
    return AgentFiles.open(this.stet.repo, this.stet.commonDir, agent);
  }

  /**
   * Jujutsu rewrites an agent's commits along with the reviewer's (a change below them reworded,
   * squashed into or rebased), moves the agent's branch to the new ones and leaves its workspace
   * detached at the old ones: submit, sync and archive then refused the workspace. Followed here:
   * Stet's records of the agent's commits move to their rewritten versions (`agent` too), and the
   * workspace onto its branch, its uncommitted edits kept. Only when jj alone moved the branch
   * since the workspace was on it, each recorded commit has one rewritten version, and the branch
   * has no jj conflict; anything else is left as it is, for the workspace check to explain.
   */
  async followJjRewrite(agent: Agent): Promise<void> {
    if (agent.state !== "active" || !(await usesJj(this.stet.mainPath))) return;
    const gitDir = await this.checkWorktree(agent.worktree).catch(() => null);
    if (!gitDir) return;
    const head = await worktreeHead(agent.worktree, gitDir).catch(() => ""); // unsafe or unreadable: the workspace check says so
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head)) return;
    const ref = `refs/heads/${agent.branch}`;
    const tip = await this.stet.repo.revParse(ref);
    if (!tip || tip === head) return;
    // The branch's own log, newest first: every move since it was at `head` is jj's.
    const log = ((await this.stet.repo.tryRun(["reflog", "show", "--format=%H %gs", ref])) ?? "").split("\n").filter(Boolean);
    const at = log.findIndex((l) => l.split(" ")[0] === head);
    if (at < 1 || !log.slice(0, at).every((l) => l.slice(l.indexOf(" ") + 1) === "export from jj")) return;
    const cwd = this.stet.mainPath;
    let moved: Pick<Agent, "baseCommit" | "lastTip" | "syncing">;
    try {
      if ((await jjRewritten(cwd, head)) !== tip || (await jjConflicted(cwd, tip))) return;
      const [baseCommit, lastTip, syncTip, syncBase] = await Promise.all(
        [agent.baseCommit, agent.lastTip, agent.syncing?.tip, agent.syncing?.base].map((c) => (c ? jjRewritten(cwd, c) : null)),
      );
      if (!baseCommit || !lastTip || (agent.syncing && (!syncTip || !syncBase))) return;
      moved = { baseCommit, lastTip, syncing: agent.syncing ? { ...agent.syncing, tip: syncTip!, base: syncBase! } : undefined };
    } catch {
      return; // jj couldn't say: nothing is moved on a guess
    }
    // Nothing is recorded for a move git would refuse: a refused move left the records moved and
    // the workspace not, and committing the agent's edit then didn't help (bug hunt v0.22.1).
    if (!(await AgentFiles.canMoveDetached(this.stet.repo, this.stet.commonDir, agent, head, tip))) return;
    // The records first: a move that stops halfway is finished at the next call, from them.
    await this.stet.store.withLock(async () => {
      const fresh = await this.requireAgent(agent.id);
      // The agent's changes made from the old base are made from the new one too, so the next
      // submit sees them as its own, not as new: as they are in files the rewrite left alone, and
      // found again, as a sync finds them, where it changed the file (bug hunt v0.22.1). One that
      // isn't found keeps its base, as after a reviewer's commit.
      const from = fresh.baseCommit;
      const to = moved.baseCommit;
      if (from !== to) {
        const same = async (f: string) => (await this.stet.repo.blobId(from, f)) === (await this.stet.repo.blobId(to, f));
        const relocate: Item[] = [];
        for (const it of await this.stet.store.items()) {
          if (it.agent !== agent.id || it.baseCommit !== from) continue;
          if ((await same(it.file)) && (it.oldFile === undefined || (await same(it.oldFile)))) {
            it.baseCommit = to;
            await this.stet.store.putItem(it);
          } else if (it.kind === "modify" && isLive(it.status)) relocate.push(it);
        }
        if (relocate.length) {
          const res = await applyItems(relocate, this.stet.treeView(to), { refText: this.stet.refText, neighbours: this.stet.neighbours });
          for (const { item, span } of res.applied) {
            const text = (await this.stet.textAt(to, item.file))!.text;
            item.range = { ...span };
            item.context = captureContext(text, span.start, span.end);
            item.baseCommit = to;
            await this.stet.store.putItem(item);
          }
        }
      }
      Object.assign(fresh, moved);
      if (!moved.syncing) delete fresh.syncing;
      await this.stet.store.putAgent(fresh);
    });
    Object.assign(agent, moved);
    if (!moved.syncing) delete agent.syncing;
    await AgentFiles.moveDetached(this.stet.repo, this.stet.commonDir, agent, head, tip);
  }

  /**
   * What deleting an agent's folder and branch would lose: commits on its branch since its last
   * submit or sync ("2 commits not submitted"), and files changed in its workspace. Throws when
   * that can't be read.
   */
  async unsubmittedWork(agent: Agent): Promise<string[]> {
    const out: string[] = [];
    // Commits jj rewrote are not new work of the agent's.
    await this.followJjRewrite(agent);
    const tip = await this.stet.repo.revParse(`refs/heads/${agent.branch}`);
    const known = [agent.lastTip, agent.syncing?.tip].filter((t): t is string => !!t);
    if (tip && !known.includes(tip)) {
      const n = Number((await this.stet.repo.tryRun(["rev-list", "--count", tip, ...known.map((k) => `^${k}`)])) ?? "1") || 1;
      out.push(`${n} commit${n > 1 ? "s" : ""} not submitted`);
    }
    if (await pathExists(agent.worktree)) out.push(...(await this.unsubmittedFiles(agent)));
    return out;
  }

  /**
   * `unsubmittedWork`, with a token of the workspace taken before it is listed: pass the token to
   * `archiveAgent` as `discardUnsubmitted` to delete only that work. Anything changed since (an
   * edit made while the reviewer is asked) makes the archive refuse.
   */
  async unsubmittedSnapshot(agent: Agent): Promise<{ work: string[]; token: string }> {
    const token = await this.snapshotToken(agent);
    return { work: await this.unsubmittedWork(agent), token };
  }

  private async snapshotToken(agent: Agent): Promise<string> {
    await this.followJjRewrite(agent);
    const tip = (await this.stet.repo.revParse(`refs/heads/${agent.branch}`)) ?? "none";
    return (await pathExists(agent.worktree)) ? (await this.agentFiles(agent)).fingerprint() : `gone:${tip}`;
  }

  /** Paths an agent changed in its workspace but did not submit yet (Stet's own files excluded). */
  async unsubmittedFiles(agent: Agent): Promise<string[]> {
    return (await this.agentFiles(agent)).uncommitted();
  }

  private checkWorktree(path: string): Promise<string> {
    return verifyAgentWorktree(path, this.stet.commonDir);
  }

  async requireAgent(id: string): Promise<Agent> {
    const a = await this.stet.store.getAgent(id);
    if (!a) throw notFound(`Unknown agent '${id}'.`);
    return a;
  }

  /** Where an agent stands: what it has submitted, what waits for it, whether it should sync. Updates the review base first (`ensureBase`). */
  async agentStatus(agentId: string): Promise<AgentStatus> {
    return this.stet.store.withLock(async () => {
      const agent = await this.requireAgent(agentId);
      return (await this.statusesOf([agent]))[0]!;
    });
  }

  /** Status of every active agent, computed from one read of the store (for UIs refreshing all agents). */
  async agentStatuses(): Promise<AgentStatus[]> {
    return this.stet.store.withLock(async () => this.statusesOf((await this.stet.store.agents()).filter((a) => a.state === "active")));
  }

  private async statusesOf(agents: Agent[]): Promise<AgentStatus[]> {
    if (!agents.length) return [];
    const base = await this.stet.baseOps.ensureBase();
    const cfg = await this.stet.config();
    const items = await this.stet.store.items();
    const notes = await this.stet.store.notes();
    const noteById = new Map(notes.map((n) => [n.id, n]));
    const events = await this.stet.store.events(Math.min(...agents.map((a) => a.feedbackCursor)));
    // Same content under a different commit (e.g. the user committed accepted changes) needs no sync.
    const trees = new Map<string, Promise<string | null>>();
    const tree = (rev: string) => {
      if (!trees.has(rev)) trees.set(rev, this.stet.repo.tryRun(["rev-parse", `${rev}^{tree}`]));
      return trees.get(rev)!;
    };
    const missing = await this.stet.baseOps.missingNow();
    const out: AgentStatus[] = [];
    for (const agent of agents) {
      const counts: Partial<Record<ItemStatus, number>> = {};
      for (const it of items) if (it.agent === agent.id) counts[it.status] = (counts[it.status] ?? 0) + 1;
      // What `feedback` gives, no more: a comment on a note not delivered yet arrives with the note (bug hunt v0.22.2).
      const unread = events.filter(
        (e) => e.seq > agent.feedbackCursor && e.agent === agent.id && FEEDBACK_TYPES.includes(e.type) && !beforeNoteDelivery(e, noteById),
      ).length;
      const syncNeeded = agent.baseCommit !== base && (await tree(agent.baseCommit)) !== (await tree(base));
      const notesWaiting = notes.filter((n) => n.agent === agent.id && n.state === "open" && !n.deliveredAt).length;
      const notesOpen = notes.filter((n) => n.agent === agent.id && n.state === "open" && n.deliveredAt).map((n) => n.id);
      const missingAccepted = missing.filter((m) => m.item.agent === agent.id).map((m) => m.item.id);
      out.push({ agent, mainBranch: cfg.mainBranch, base, syncNeeded, counts, unreadFeedback: unread, notesWaiting, notesOpen, missingAccepted });
    }
    return out;
  }

  /** Choose which kinds of news wake an agent (see `NotifyTrigger`). Returns false if unchanged. */
  async setNotifyOn(agentId: string, triggers: NotifyTrigger[]): Promise<boolean> {
    return this.setNotifySettings(agentId, { on: triggers });
  }

  /** *Notify now*: wake an agent waiting with `stet watch`, whatever its notification settings. */
  async pingAgent(agentId: string, message?: string): Promise<void> {
    const agent = await this.requireAgent(agentId);
    if (agent.state !== "active") throw new StetError(`Agent ${agentId} is archived.`);
    if (!(await pathExists(agent.worktree))) throw new StetError(`The workspace of ${agentId} no longer exists.`);
    await pingInbox(agent.worktree, message);
  }

  /** Set how an agent hears about the reviewer's activity (see `NotifyMode`). Returns false if unchanged. */
  async setNotify(agentId: string, mode: NotifyMode): Promise<boolean> {
    return this.setNotifySettings(agentId, { mode });
  }

  /**
   * Set an agent's notification mode and what wakes it (`on`), both checked first and saved in
   * one write: a typo in one leaves both as they were (maintainer review b5c54ee round 2, 8).
   * Returns false if nothing changed.
   */
  async setNotifySettings(agentId: string, s: { mode?: NotifyMode; on?: NotifyTrigger[] }): Promise<boolean> {
    if (s.mode !== undefined && !NOTIFY_MODES.includes(s.mode)) throw new StetError(`Unknown notification mode '${s.mode}' (use ${NOTIFY_MODES.join(", ")}).`);
    const bad = (s.on ?? []).filter((t) => !NOTIFY_TRIGGERS.includes(t));
    if (bad.length) throw new StetError(`Unknown kind of news: ${bad.join(", ")} (use ${NOTIFY_TRIGGERS.join(", ")}).`);
    return this.stet.store.withLock(async () => {
      const agent = await this.requireAgent(agentId);
      let changed = false;
      if (s.mode !== undefined && notifyMode(agent) !== s.mode) {
        agent.notify = s.mode;
        changed = true;
      }
      if (s.on !== undefined) {
        const next = NOTIFY_TRIGGERS.filter((t) => s.on!.includes(t));
        if (next.join() !== notifyTriggers(agent).join()) {
          if (next.length === NOTIFY_TRIGGERS.length) delete agent.notifyOn;
          else agent.notifyOn = next;
          changed = true;
        }
      }
      if (changed) await this.stet.store.putAgent(agent);
      return changed;
    });
  }
}
