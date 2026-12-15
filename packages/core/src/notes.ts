/** Reviewer notes (spec §7.8): how a delivered note reads for an agent, in the MCP server and the CLI alike. */
import { StetError } from "./errors.js";
import type { Note } from "./model.js";
import { oneLine } from "./text.js";

/** A note as delivered at a sync: where the passage now is in the agent's workspace (1-based lines). */
export interface DeliveredNote {
  note: Note;
  lines: { from: number; to: number } | null;
}

export function describeNote(d: DeliveredNote, reply: (id: string) => string = (id) => `stet_reply ${id}`): string {
  const n = d.note;
  const where = d.lines ? `${n.file}:${d.lines.from}${d.lines.to !== d.lines.from ? `-${d.lines.to}` : ""}` : n.file;
  const passage = d.lines
    ? `The passage: "${oneLine(n.text, 300)}".`
    : `The passage could not be found in your workspace any more; it read: "${oneLine(n.text, 300)}".`;
  const later = n.thread.map((t) => ` ${t.author === "user" ? "Reviewer" : "You"}: ${oneLine(t.text, 300)}`).join("");
  const body = /[.!?…:]$/.test(n.body) ? n.body : `${n.body}.`;
  return `NOTE ${n.id} from the reviewer on ${where}: ${body} ${passage}${later} Act on it in your next changes; answer with ${reply(n.id)} if something is unclear or when done.`;
}

/**
 * A refused sync. The reviewer's waiting notes don't wait for it: they arrive with the refusal
 * (spec §7.8) and aren't delivered again, so the message says they came. Its message names the MCP
 * tools, for an agent that uses those; the CLI words it with its own commands (`describeRefusal`).
 */
export class SyncRefused extends StetError {
  constructor(
    readonly refused: string,
    readonly notes: readonly DeliveredNote[],
  ) {
    super(describeRefusal(refused, notes));
  }
}

/** A refused sync for an agent; `again`: how it sees the notes delivered with it once more. */
export function describeRefusal(refused: string, notes: readonly DeliveredNote[], reply?: (id: string) => string, again?: string): string {
  if (!notes.length) return refused;
  const one = notes.length === 1;
  return [
    refused,
    `The sync was refused, but ${one ? "a note" : `${notes.length} notes`} from the reviewer arrived with it, and won't be sent again${again ? ` (${again} lists ${one ? "it" : "them"})` : ""}:`,
    ...notes.map((d) => describeNote(d, reply)),
  ].join("\n");
}
