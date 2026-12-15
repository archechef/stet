/** Reviewer notes (§7.8): a note to one agent on a passage, its replies, and delivering it. */
import { join } from "node:path";
import { extname } from "node:path/posix";
import { anchor, captureContext, type Span } from "../anchor.js";
import { notFound, StetError } from "../errors.js";
import type { Agent, Note } from "../model.js";
import type { DeliveredNote } from "../notes.js";
import { pathExists } from "../paths.js";
import { readInside } from "../safefs.js";
import type { Stet } from "../service.js";
import { isSafeRepoPath, lineOf, lineRange, toLf } from "../text.js";
import { now } from "./common.js";

export class Notes {
  constructor(private readonly stet: Stet) {}

  /**
   * Leave a note for an agent on a passage of `file`: an offset range, or 1-based lines. `text`
   * is the file as the reviewer sees it (e.g. an editor with unsaved edits); default: the file on disk.
   */
  async addNote(
    agentId: string,
    where: { file: string; start?: number; end?: number; fromLine?: number; toLine?: number; text?: string },
    body: string,
  ): Promise<Note> {
    return this.stet.store.withLock(async () => {
      const agent = await this.stet.agentOps.requireAgent(agentId);
      if (agent.state !== "active") throw new StetError(`Agent ${agent.id} is archived.`);
      if (!body.trim()) throw new StetError("The note is empty.");
      const file = where.file.replace(/\\/g, "/");
      if (!isSafeRepoPath(file)) throw new StetError(`'${where.file}' is not a file in the project.`);
      const text = where.text !== undefined ? toLf(where.text) : (await this.stet.workingView().read(file))?.text;
      if (text === undefined) throw new StetError(`${file} does not exist.`);
      let { start, end } = where;
      if (start === undefined || end === undefined) {
        const from = where.fromLine ?? 1;
        // Lines that aren't in the file, or the wrong way round, are refused: a note on lines
        // 990–991 of a three-line file was put at its end (bug hunt v0.22.1). A `toLine` of
        // MAX_SAFE_INTEGER means "to the end".
        const lines = text.length ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 1;
        const toEnd = where.toLine === Number.MAX_SAFE_INTEGER;
        const last = toEnd ? lines : (where.toLine ?? from);
        if (!Number.isInteger(from) || !Number.isInteger(last) || from < 1 || last < from)
          throw new StetError(`Lines ${from}–${where.toLine ?? from} aren't a passage: give the first line, then a later or the same one.`);
        if (last > lines) throw new StetError(`${file} has ${lines} line${lines === 1 ? "" : "s"}: line ${last} isn't in it (it changed since?).`);
        const to = last;
        ({ start, end } = lineRange(text, from, to));
        if (end > start && text[end - 1] === "\n") end--;
      }
      if (start < 0 || end > text.length || start > end) throw new StetError("The passage is outside the file.");
      const [id] = await this.stet.store.allocate("note");
      const note: Note = {
        id: id!,
        agent: agent.id,
        file,
        text: text.slice(start, end),
        range: { start, end },
        context: captureContext(text, start, end),
        body: body.trim(),
        createdAt: now(),
        state: "open",
        deliveredAt: null,
        thread: [],
      };
      await this.stet.store.putNote(note);
      await this.stet.store.appendEvent({ type: "note_added", agent: agent.id, data: { note: note.id, file } });
      return note;
    });
  }

  listNotes = (filter: { agent?: string; state?: Note["state"] } = {}) =>
    this.stet.store.notes().then((ns) => ns.filter((n) => (!filter.agent || n.agent === filter.agent) && (!filter.state || n.state === filter.state)));

  async getNote(id: string): Promise<Note> {
    const n = await this.stet.store.getNote(id.trim().toUpperCase());
    if (!n) throw notFound(`Unknown note '${id}'.`);
    return n;
  }

  /** Where a note's passage is in `text` (LF), e.g. an editor buffer. */
  locateNoteInText(note: Note, text: string): Span | null {
    return anchor({ oldText: note.text, range: note.range, context: note.context }, text);
  }

  /** A reply in a note's thread: the reviewer's reaches the agent as feedback once the note was delivered. */
  async replyNote(id: string, text: string, author: "user" | "agent"): Promise<Note> {
    return this.stet.store.withLock(async () => {
      const n = await this.getNote(id);
      if (!text.trim()) throw new StetError("The reply is empty.");
      n.thread.push({ at: now(), author, text: text.trim() });
      await this.stet.store.putNote(n);
      await this.stet.store.appendEvent({
        type: author === "user" ? "note_comment" : "note_reply",
        agent: n.agent,
        data: { note: n.id, file: n.file, text: text.trim() },
      });
      return n;
    });
  }

  /**
   * The project's files a note could be on now that its own is gone (renamed, say), those that
   * hold its passage first. Only the files of the same kind are read for it; the reviewer picks.
   */
  async notePlaces(id: string): Promise<{ file: string; holds: boolean }[]> {
    const n = await this.getNote(id);
    const list = (await this.stet.repo.tryRun(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])) ?? "";
    const view = this.stet.workingView();
    const kind = extname(n.file).toLowerCase();
    const out: { file: string; holds: boolean }[] = [];
    for (const file of [...new Set(list.split("\0").filter(Boolean))].sort()) {
      if (file === n.file || !isSafeRepoPath(file) || !(await pathExists(join(this.stet.mainPath, file)))) continue;
      const text = extname(file).toLowerCase() === kind ? (await view.read(file).catch(() => null))?.text : undefined;
      out.push({ file, holds: text !== undefined && this.locateNoteInText(n, text) !== null });
    }
    return out.sort((a, b) => Number(b.holds) - Number(a.holds));
  }

  /** Put a note on another passage: `start`–`end` of `file`, whose text as the reviewer sees it is `text`. Its thread stays. */
  async moveNote(id: string, to: { file: string; start: number; end: number; text: string }): Promise<Note> {
    return this.stet.store.withLock(async () => {
      const n = await this.getNote(id);
      const file = to.file.replace(/\\/g, "/");
      if (!isSafeRepoPath(file)) throw new StetError(`'${to.file}' is not a file in the project.`);
      const text = toLf(to.text);
      if (to.start < 0 || to.end > text.length || to.start >= to.end) throw new StetError("Select the passage the note is about first.");
      n.file = file;
      n.text = text.slice(to.start, to.end);
      n.range = { start: to.start, end: to.end };
      n.context = captureContext(text, to.start, to.end);
      await this.stet.store.putNote(n);
      return n;
    });
  }

  async resolveNote(id: string): Promise<Note> {
    return this.stet.store.withLock(async () => {
      const n = await this.getNote(id);
      if (n.state === "resolved") return n;
      n.state = "resolved";
      await this.stet.store.putNote(n);
      await this.stet.store.appendEvent({ type: "note_resolved", agent: n.agent, data: { note: n.id, file: n.file } });
      return n;
    });
  }

  /** Open a resolved note again (from History): the agent is told, if it had it already. */
  async reopenNote(id: string): Promise<Note> {
    return this.stet.store.withLock(async () => {
      const n = await this.getNote(id);
      if (n.state === "open") return n;
      n.state = "open";
      n.reopenedAt = now();
      await this.stet.store.putNote(n);
      await this.stet.store.appendEvent({ type: "note_reopened", agent: n.agent, data: { note: n.id, file: n.file } });
      return n;
    });
  }

  /** Hand the agent its open, undelivered notes, located in its workspace as it is now. */
  async deliverNotes(agent: Agent): Promise<DeliveredNote[]> {
    this.stet.store.assertLocked("delivering notes");
    const waiting = (await this.stet.store.notes()).filter((n) => n.agent === agent.id && n.state === "open" && !n.deliveredAt);
    const out: DeliveredNote[] = [];
    for (const n of waiting) {
      const buf = isSafeRepoPath(n.file) ? await readInside(agent.worktree, n.file).catch(() => null) : null;
      const text = buf ? toLf(buf.toString("utf8")) : null;
      const span = text !== null ? this.locateNoteInText(n, text) : null;
      const lines = span && text !== null ? { from: lineOf(text, span.start), to: lineOf(text, Math.max(span.start, span.end - 1)) } : null;
      n.deliveredAt = now();
      out.push({ note: n, lines });
    }
    // All or none, the last write: a note marked delivered is one the agent gets (bug hunt v0.22.2).
    await this.stet.store.markDelivered(out.map((d) => d.note));
    return out;
  }
}
