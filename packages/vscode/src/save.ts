/** Saving the reviewer's open documents before Stet works on the files on disk. */
import { StetError } from "@stet/core";

/** What of a `vscode.TextDocument` saving needs. */
export interface SavableDocument {
  readonly isDirty: boolean;
  save(): Thenable<boolean>;
}

/**
 * Save the modified documents of `docs` whose file (`rel`) is one of `files` (without `files`: all
 * of the project's). Throws when one isn't saved (a save participant refused it, the disk is
 * full…): what depends on the saved file must not go ahead on the old one (maintainer review
 * b5c54ee, 7).
 */
export async function saveDocuments<D extends SavableDocument>(
  docs: readonly D[],
  rel: (d: D) => string | null | undefined,
  files?: readonly string[],
): Promise<void> {
  for (const d of docs) {
    const f = rel(d);
    if (f && (!files || files.includes(f)) && d.isDirty && !(await d.save()))
      throw new StetError(`${f} could not be saved, so Stet did nothing. Save it, then try again.`);
  }
}
