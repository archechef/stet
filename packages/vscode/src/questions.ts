/** The questions the extension asks, and their answers: before accepting, finishing, archiving. No `vscode` import. */
import { type Note, plural, StetError } from "@stet/core";

/** The button of Finish review's question that saves unsaved editors into the commit. */
export const FINISH_SAVE = "Save and commit";

/**
 * Finish review's question: which files are committed, which hold edits of yours that go along,
 * which have unsaved text (not committed unless saved), and that undo ends with the commit.
 */
export function finishQuestion(
  count: number,
  files: string[],
  yourEdits: string[],
  unsaved: string[],
  project = "",
): { message: string; detail: string; buttons: string[] } {
  const list = (xs: string[]) => xs.join(", ");
  const detail = [`Files: ${list(files)}.`];
  if (yourEdits.length) detail.push(`Your own edits in ${list(yourEdits)} are committed too (Stet commits whole files).`);
  if (unsaved.length)
    detail.push(
      `${list(unsaved)} ${unsaved.length === 1 ? "has" : "have"} unsaved edits: “Commit” leaves them out, “${FINISH_SAVE}” saves them into the commit.`,
    );
  detail.push("After the commit, Undo no longer takes these changes back (git revert can).");
  return {
    message: `Commit ${plural(count, "accepted change")}${project ? ` in ${project}` : ""}?`,
    detail: detail.join("\n"),
    buttons: unsaved.length ? ["Commit", FINISH_SAVE] : ["Commit"],
  };
}

/**
 * What to ask when several selected changes are linked with others not selected: take those
 * along (recommended), or decide only the selected ones, which breaks their linked groups.
 */
export function manyQuestion(
  verb: "Accept" | "Reject",
  count: number,
  rest: string[],
  /** Pending changes in other parts of their linked groups: asked about too. */
  otherParts: string[] = [],
): { title: string; choices: { label: string; detail: string; withRest: boolean; withGroups?: boolean }[] } {
  const choices: { label: string; detail: string; withRest: boolean; withGroups?: boolean }[] = [];
  if (rest.length)
    choices.push({ label: `${verb} the ${count} selected and the ${rest.length} linked with them`, detail: "Linked changes belong together.", withRest: true });
  if (otherParts.length)
    choices.push({
      label: `${verb} the ${count} selected and all ${otherParts.length + rest.length} other changes of their linked groups`,
      detail: "Every part at once.",
      withRest: true,
      withGroups: true,
    });
  if (rest.length)
    choices.push({
      label: `${verb} only the ${count} selected (breaks their linked groups)`,
      detail: "The agent is asked to repair the document.",
      withRest: false,
    });
  else
    choices.push({
      label: `${verb} only the ${count} selected`,
      detail: `The other parts of their linked groups (${otherParts.join(", ")}) stay pending: the document is inconsistent until they are accepted too.`,
      withRest: true,
    });
  return { title: `The ${count} selected changes are linked with ${[...rest, ...otherParts].join(", ")}`, choices };
}

export function suggestAgentId(kind: "claude-code" | "codex" | "other", existing: string[]): string {
  const prefix = kind === "claude-code" ? "claude" : kind === "codex" ? "codex" : "agent";
  for (let n = 1; ; n++) if (!existing.includes(`${prefix}-${n}`)) return `${prefix}-${n}`;
}

export const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The buttons of the archive dialog, the safe one first (Enter takes it): archiving can't be
 * undone, and deleting the folder came first. `unsubmitted`: files
 * the agent changed and didn't submit, named on the delete button.
 */
/**
 * The choices for archiving an agent, keeping its folder first. `unsubmitted`: what deleting
 * would lose; null when that couldn't be checked, and then the folder can only be kept.
 */
export function archiveChoices(unsubmitted: number | null): { keep: string; del: string | null; order: string[] } {
  const keep = "Archive, keep folder";
  if (unsubmitted === null) return { keep, del: null, order: [keep] };
  const del = unsubmitted ? `Archive and delete folder, with ${plural(unsubmitted, "unsubmitted change")}` : "Archive and delete folder";
  return { keep, del, order: [keep, del] };
}

/**
 * The question to ask before deciding several changes at once, or null to go ahead. A round
 * always asks; a group or part asks unless it is linked (its changes must go together anyway).
 * Shift+A asked for a round only, and Shift+R never did.
 */
export function bulkQuestion(verb: "Accept" | "Reject", s: { count: number; what: string; changeset: boolean; linked: boolean }): string | null {
  if (s.count < 2 || (s.linked && !s.changeset)) return null;
  return `${verb} all ${s.count} changes of ${s.what}?`;
}

export interface ScopeQuestion {
  message: string;
  detail?: string;
  choices: { label: string; take: "all" | "alone" }[];
}

/**
 * What to ask before deciding all changes of a file or a group (`what`: "in main.tex", "of G2
 * “Polish”") whose changes are linked with changes outside it (`outside`, with where each is: a
 * file, a group): whether to take those along, or to decide only the changes that stand alone
 * (`alone`: how many). `elsewhere` names the places when there are several ("other files").
 */
export function scopeQuestion(
  verb: "Accept" | "Reject",
  s: { what: string; count: number; alone: number; outside: { id: string; where: string }[]; elsewhere: string },
): ScopeQuestion {
  const done = `${verb.toLowerCase()}ed`;
  const linked = s.count - s.alone;
  const places = [...new Set(s.outside.map((o) => o.where))];
  return {
    message: `${verb} all changes ${s.what}?`,
    detail:
      `${linked === s.count ? (s.count === 1 ? "Its change is" : `All ${s.count} of its changes are`) : `${linked} of its ${s.count} changes ${linked === 1 ? "is" : "are"}`} ` +
      `linked with ${plural(s.outside.length, "change")} in ${places.join(", ")} (${s.outside.map((o) => o.id).join(", ")}), which must be ${done} with ${linked === 1 ? "it" : "them"}.` +
      (s.alone ? ` The other ${s.alone} can be ${done} on ${s.alone === 1 ? "its" : "their"} own.` : ""),
    choices: [
      { label: `${verb} all ${s.count + s.outside.length}, with those in ${places.length === 1 ? places[0] : s.elsewhere}`, take: "all" },
      ...(s.alone ? [{ label: `${verb} only the ${s.alone} without links elsewhere`, take: "alone" as const }] : []),
    ],
  };
}

/**
 * What to ask before deciding all of a file's changes: nothing for one change alone; with changes
 * linked with others in other files, whether to take those along or to decide only the file's
 * changes that stand alone (`alone`: how many). Null: just do it.
 */
export function fileQuestion(
  verb: "Accept" | "Reject",
  s: { file: string; count: number; alone: number; outside: { id: string; file: string }[] },
): ScopeQuestion | null {
  if (!s.outside.length)
    return s.count < 2 ? null : { message: `${verb} all ${s.count} changes in ${s.file}?`, choices: [{ label: `${verb} all`, take: "all" }] };
  return scopeQuestion(verb, {
    what: `in ${s.file}`,
    count: s.count,
    alone: s.alone,
    outside: s.outside.map((o) => ({ id: o.id, where: o.file })),
    elsewhere: "other files",
  });
}

/** The question before dissolving a group, or null: a linked group's changes can then be decided apart, which can break the document. */
export function dissolveQuestion(g: { id: string; kind: string; title: string }): string | null {
  if (g.kind === "linked")
    return `Dissolve linked group ${g.id} “${g.title}”? Its changes can then be accepted one by one, which can break the document. This can't be undone.`;
  // A related group too: dissolving it can't be undone either.
  if (g.kind === "related") return `Dissolve group ${g.id} “${g.title}”? Its changes are then listed one by one in their round. This can't be undone.`;
  return null;
}

/**
 * Whether to offer the highlighted style: once, in a High Contrast theme, for a file of a Stet
 * project whose proposed text wraps with the line (an inlay hint, which gets no border there).
 */
export function offerContrastStyle(s: { highContrast: boolean; inProject: boolean; wrapsWithLine: boolean; askedBefore: boolean }): boolean {
  return s.highContrast && s.inProject && s.wrapsWithLine && !s.askedBefore;
}

/**
 * What a failed accept offers instead: Reject… and Revise… when the one change accepted can't be
 * found in your file any more, as its More… list does; nothing for other failures.
 */
export function failedAcceptActions(ids: readonly string[], e: unknown): string[] {
  return ids.length === 1 && e instanceof StetError && e.lost.includes(ids[0]!) ? ["Reject…", "Revise…"] : [];
}

/** *Resolve all notes*: how many, and for which agents; they can be reopened from History. */
export function resolveNotesQuestion(notes: readonly Pick<Note, "id" | "agent">[]): { message: string; detail: string } {
  const agents = [...new Set(notes.map((n) => n.agent))];
  return {
    message: `Resolve ${notes.length === 1 ? `note ${notes[0]!.id}` : `all ${plural(notes.length, "open note")}`}?`,
    detail: `Your ${notes.length === 1 ? "note" : "notes"} for ${agents.join(", ")}. Resolved notes move to History, where you can reopen them.`,
  };
}

/**
 * What a file's review shows, for its title: "3 proposed changes", or how many of them and why not
 * the rest, which the title counted too (follow-up testing cdb7007).
 */
export function reviewCount(all: number, overlapping: number, notFound: number): string {
  const left = [...(overlapping ? [`${overlapping} overlapping`] : []), ...(notFound ? [`${notFound} not found`] : [])];
  return left.length ? `${all - overlapping - notFound} of ${all} proposed changes shown · ${left.join(" · ")}` : plural(all, "proposed change");
}
