/** Saving the reviewer's wording for a pending change from the short Edit & accept box. */
import { StetError } from "@stet/core";

/**
 * Save `text` as the wording of change `id`, against `started`: the wording the box opened with.
 * Wording saved in another view since then is not overwritten (bug hunt v0.22.2); the save is
 * refused, and what was typed goes to `keep` (the clipboard), as the box is closed by then.
 */
export async function saveBoxWording(
  stet: { setDraft(id: string, text: string, expected?: string): Promise<boolean> },
  id: string,
  text: string,
  started: string,
  keep: (text: string) => PromiseLike<void>,
): Promise<boolean> {
  try {
    return await stet.setDraft(id, text, started);
  } catch (e) {
    if (!(e instanceof StetError && e.code === "scope_changed")) throw e;
    await keep(text);
    throw new StetError(
      `Your wording for ${id} changed in another view since this box opened; nothing was saved. ` +
        "What you typed is on the clipboard: open the change again and paste it.",
      { code: "scope_changed" },
    );
  }
}
