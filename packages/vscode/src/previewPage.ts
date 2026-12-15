/**
 * The PDF preview's page (its HTML) for one change. No `vscode` import, so it is tested on its own;
 * the panel (preview.ts) gives it the result and the webview's URIs. Its script is
 * `webview/preview.ts` (built to `dist/preview.js`), its style `media/preview.css`.
 */
import { changeSummary, type DocumentPreviewResult, type Item, type Missing, type PageSide, type PreviewResult } from "@stet/core";
import { markNote } from "./webview/keys.js";

export const html = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The zoom buttons, named for screen readers (not just − and +). */
const ZOOM_BUTTONS = `<button id="out" title="Zoom out" aria-label="Zoom out">−</button><button id="fit" title="Whole width" aria-label="Fit to the width">Fit</button><button id="in" title="Zoom in" aria-label="Zoom in">+</button>`;

/** The offer of the typesetter's setup action (LaTeX: the extra fonts), where it may bring a missing file. */
const extrasButton = (m: Missing | undefined) =>
  m?.action
    ? `<p><button id="extras">Install ${html(m.action.label)} for previews (${html(m.action.download)})</button> <span class="muted">may bring ${html(m.files.join(", "))}</span></p>`
    : "";

/** Build again what failed or reported errors: after installing what was missing (interop review v0.24.0). */
const RETRY = `<p><button id="retry" title="Build this preview again, with what is installed now">Try again</button></p>`;

/**
 * A change shown rendered by VS Code itself (Markdown): the block around it, before and after, as
 * HTML with the changed text between marks (`markdownPreview.ts`), its images already local
 * (`images`: the sources that may load). HTML in the Markdown comes through the renderer, so it
 * may be an agent's: the page gets it as data, and its script shows what is allowed of it.
 */
export interface RenderedResult {
  status: "rendered";
  before: string;
  after: string;
  images?: string[];
}

/** What the preview panel shows: a PDF preview, or a rendered one. */
export type PanelResult = PreviewResult | RenderedResult;

export interface PageInput {
  item: Pick<Item, "id" | "file" | "oldText" | "newText">;
  /** The preview, or undefined while it builds. Only files in the preview cache are shown. */
  result: PanelResult | undefined;
  /** It is a rendered preview (Markdown), not a PDF one. */
  rendered?: boolean;
  /** A picture's URI in the webview. */
  img: (file: string) => string;
  inCache: (file: string | undefined) => boolean;
  /** The webview's source for the content security policy. */
  cspSource: string;
  /** A fresh random value for each page: only the page's own script runs. */
  nonce: string;
  /** The webview URIs of the page's script (`dist/preview.js`) and style (`media/preview.css`). */
  script: string;
  style: string;
}

export function previewPage({ item, result: r, rendered, img, inCache, cspSource, nonce, script, style }: PageInput): string {
  let body: string;
  let pageData: unknown = null;
  // What changed, for the pictures' alt text: where the changes are said nothing of what they are.
  const [was, now] = changeSummary(item.oldText, item.newText, 60);
  const what = !item.oldText ? `“${now}” inserted` : !item.newText ? `“${was}” deleted` : `“${was}” replaced with “${now}”`;
  if (!r)
    body = rendered
      ? `<p class="muted">Rendering the change…</p>`
      : `<p class="muted">Building the preview… The change is already in the editor; its page appears here when it's compiled.</p>`;
  else if (r.status === "rendered") {
    pageData = { mode: "rendered", after: r.after, before: r.before, images: r.images ?? [] };
    body =
      `<p class="muted">As VS Code's Markdown preview shows it, the change marked.</p>` +
      `<h3>After</h3><div id="rendered-after" class="rendered after" role="region" aria-label="After the change: ${html(what)}"></div>` +
      `<h3>Before</h3><div id="rendered-before" class="rendered before" role="region" aria-label="Before the change"></div>`;
  } else if (r.status === "ready" && r.pages && inCache(r.pages.after.file) && (!r.pages.before || inCache(r.pages.before.file))) {
    const side = (s: PageSide) => ({
      page: s.page,
      count: s.count,
      width: s.width,
      height: s.height,
      src: img(s.file),
      marks: s.marks,
      ...(s.gaps ? { gaps: s.gaps } : {}),
      ...(s.approx ? { approx: s.approx } : {}),
    });
    // The page view's own words when the change's page marks no word (the script keeps them current as you turn pages).
    const note = markNote("after", r.pages.after, true);
    pageData = { after: side(r.pages.after), before: r.pages.before ? side(r.pages.before) : null, what };
    body =
      (r.note ? `<p class="muted">${html(r.note)}</p>` : "") +
      (r.warning
        ? `<p class="warn">${html(r.warning.message)}</p>${extrasButton(r.warning.missing)}${RETRY}<details><summary>${html(r.typesetter ?? "Build")} log</summary><pre>${html(r.warning.log)}</pre></details>`
        : "") +
      `<div class="zoom">` +
      `<span class="seg" role="group" aria-label="Version"><button id="show-after" class="on" aria-pressed="true" title="With the change">After</button><button id="show-before" aria-pressed="false" title="Without it"${r.pages.before ? "" : " disabled"}>Before</button></span>` +
      `<button id="prev" title="Previous page" aria-label="Previous page">◀</button><span id="pageno" class="muted" aria-live="polite"></span><button id="next" title="Next page" aria-label="Next page">▶</button>` +
      ZOOM_BUTTONS +
      `<span id="level" class="muted" aria-live="polite"></span>` +
      `<span class="muted hint">changes marked · Ctrl/Cmd + wheel zooms, drag or arrow keys move · Page Up/Down turn pages, A/B after and before</span></div>` +
      `<p id="marknote" class="warn" role="status"${note ? "" : " hidden"}>${html(note)}</p>` +
      `<div class="page tall" tabindex="0" role="region" aria-label="The page; arrow keys move it, + and − zoom, Page Up and Page Down turn pages, A and B show it after and before the change"><div class="sheet"><img alt="The page with the change" draggable="false"></div></div>`;
  } else if (r.status === "ready") {
    body =
      (r.note ? `<p class="muted">${html(r.note)}</p>` : "") +
      (r.warning
        ? `<p class="warn">${html(r.warning.message)}</p>${extrasButton(r.warning.missing)}${RETRY}<details><summary>${html(r.typesetter ?? "Build")} log</summary><pre>${html(r.warning.log)}</pre></details>`
        : "") +
      `<div class="zoom">` +
      ZOOM_BUTTONS +
      `<span id="level" class="muted" aria-live="polite"></span><span class="muted hint">Ctrl/Cmd + wheel zooms, drag or arrow keys move, double-click zooms in</span></div>` +
      `<h3>After <span class="muted">(page ${r.after.page})</span></h3><div class="page" tabindex="0" role="region" aria-label="After; arrow keys move it, + and − zoom"><img src="${img(r.after.file)}" alt="Page ${r.after.page} with the change: ${html(what)}" draggable="false"></div>` +
      (r.before
        ? `<h3>Before <span class="muted">(page ${r.before.page})</span></h3><div class="page" tabindex="0" role="region" aria-label="Before; arrow keys move it, + and − zoom"><img src="${img(r.before.file)}" alt="Page ${r.before.page} without the change" draggable="false"></div>`
        : "");
  } else if (r.status === "no-spot") body = `<p class="muted">${html(r.message)}</p>`;
  else if (r.status === "failed") body = `<p class="warn">${html(r.message)}</p>${extrasButton(r.missing)}${RETRY}<pre>${html(r.log)}</pre>`;
  else {
    const setup = /\bsetup\b/i.test(r.fix ?? "");
    body =
      `<p>${html(r.message)}</p>` +
      (r.fix ? `<p class="muted">${html(r.fix)}</p>` : "") +
      (setup ? `<button id="setup">Set up PDF previews</button>` : "") +
      // Stet can't tell which document the change is in: the reviewer chooses (preview.rootFile).
      ("documents" in r && r.documents?.length ? `<button id="root">Choose document…</button>` : "");
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource}; style-src ${cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${html(style)}"></head><body>
<h2>${html(item.id)} <span class="muted">${html(item.file)}</span>${rendered ? "" : ` <button id="all-changes" title="The whole document with every change to decide">All changes</button>`}</h2>
${body}
<script type="application/json" id="stet-pages">${JSON.stringify(pageData).replace(/</g, "\\u003c")}</script>
<script nonce="${nonce}" src="${html(script)}"></script>
</body></html>`;
}

export interface DocumentPageInput {
  /** The project's name, when the window has several. */
  project?: string;
  /** The whole document's preview, or undefined while it builds. */
  result: DocumentPreviewResult | undefined;
  /** What each change is, for the list: its id's summary ("“a” replaced with “b”"). */
  describe: (id: string) => string;
  /** The change to open at (the one under the cursor or selected), if any. */
  start?: string;
  cspSource: string;
  nonce: string;
  script: string;
  style: string;
}

/**
 * The whole document with every change applied: its pages one at a time, every change marked on
 * its page, a list of the changes to go to one (and the next and previous), after and before, and
 * what the single change's page offers besides (zoom, warnings, the log, Try again).
 */
export function documentPage({ project, result: r, describe, start, cspSource, nonce, script, style }: DocumentPageInput): string {
  let body: string;
  let data: unknown = null;
  if (!r) body = `<p class="muted">Compiling the document with all the changes… The page appears here when it's ready.</p>`;
  else if (r.status === "ready") {
    const label = (c: (typeof r.changes)[number]) =>
      `${c.id} · ${c.after ? `p. ${c.after.page}` : c.before ? `p. ${c.before.page} before` : c.document ? `in ${c.document}` : "not on a page"} · ${describe(c.id)}`;
    data = {
      mode: "document",
      pages: r.pages,
      sync: r.sync ?? [],
      root: r.root,
      changes: r.changes.map((c) => ({ id: c.id, label: label(c), after: c.after, before: c.before, ...(c.document ? { document: c.document } : {}) })),
      start: start && r.changes.some((c) => c.id === start) ? start : (r.changes.find((c) => c.after)?.id ?? null),
    };
    const left = r.left?.length
      ? `<details><summary>${r.left.length === 1 ? "1 change isn't" : `${r.left.length} changes aren't`} in this preview</summary><ul>${r.left
          .map((l) => `<li>${html(l.id)}: ${html(l.reason)}</li>`)
          .join("")}</ul></details>`
      : "";
    const others = r.changes.filter((c) => c.document).length;
    const here = r.changes.length - others;
    body =
      `<p class="muted">Document: <strong>${html(r.root)}</strong>, with ${here === 1 ? "the change" : `all ${here} changes`} to decide, as accepting them would make it (your saved wording where you have one).${others ? ` ${others === 1 ? "1 change is" : `${others} changes are`} in another document.` : ""}</p>` +
      left +
      (r.warning
        ? `<p class="warn">${html(r.warning.message)}</p>${extrasButton(r.warning.missing)}${RETRY}<details><summary>${html(r.typesetter)} log</summary><pre>${html(r.warning.log)}</pre></details>`
        : "") +
      // Two rows: the changes (which one, and what to do with it), then the page (version, page, zoom).
      `<div class="zoom bar">` +
      `<div class="row">` +
      `<span class="group grow" role="group" aria-label="Changes"><label for="change" class="muted">Change</label>` +
      `<button id="prev-change" title="Previous change (P)" aria-label="Previous change">↑</button>` +
      `<select id="change" title="Go to a change (N and P: the next and previous)">${r.changes
        .map((c) => `<option value="${html(c.id)}">${html(label(c))}</option>`)
        .join("")}</select>` +
      `<button id="next-change" title="Next change (N)" aria-label="Next change">↓</button></span>` +
      `<span class="group"><button id="open-change" title="Show this change in the editor (Enter)">Show in editor</button>` +
      `<button id="single-change" title="This change's own preview, with only what is accepted with it">This change alone</button></span>` +
      `</div><div class="row">` +
      `<span class="seg" role="group" aria-label="Version"><button id="show-after" class="on" aria-pressed="true" title="With the changes (A)">After</button><button id="show-before" aria-pressed="false" title="Without them, at the same place (B)">Before</button></span>` +
      `<span class="group" role="group" aria-label="Pages"><button id="prev" title="Previous page (Page Up)" aria-label="Previous page">◀</button>` +
      `<label for="pagein" class="muted">Page</label><input id="pagein" type="text" inputmode="numeric" size="4" value="1" title="Go to a page: type its number and press Enter (G from the page or the bar)" aria-describedby="pageno">` +
      `<span id="pageno" class="muted" aria-live="polite">of ${r.pages.after}</span>` +
      `<button id="next" title="Next page (Page Down)" aria-label="Next page">▶</button>` +
      `<span id="pageerr" class="warn" role="alert" hidden></span></span>` +
      `<span class="group" role="group" aria-label="Zoom">${ZOOM_BUTTONS}<span id="level" class="muted" aria-live="polite"></span></span>` +
      `<button id="keys-help" class="help" aria-expanded="false" aria-controls="keys" title="Keys">?</button>` +
      `</div>` +
      `<p id="keys" class="muted keys" hidden>With the page selected (click it): N and P: next and previous change · Enter: show it in the editor · click a mark: its change · A and B: after and before, at the same place · Page Up/Down: turn pages · Home/End: first and last page · G (also from the bar): type a page number · Ctrl/Cmd + wheel or + and −: zoom · drag or arrow keys: move</p>` +
      `</div>` +
      `<p id="marknote" class="warn" role="status" hidden></p>` +
      `<p id="switch" hidden><button id="switch-document">Show its document</button></p>` +
      `<div class="page tall doc" tabindex="0" role="region" aria-label="A page of the document; arrow keys move it, + and − zoom, Page Up and Page Down turn pages, Home and End go to the first and last, G to a page by its number, A and B show the same place with and without the changes, N and P go to the next and previous change"><div class="sheet"><img alt="A page of the document with the changes" draggable="false"></div></div>`;
  } else if (r.status === "no-spot") body = `<p class="muted">${html(r.message)}</p>`;
  else if (r.status === "failed") body = `<p class="warn">${html(r.message)}</p>${extrasButton(r.missing)}${RETRY}<pre>${html(r.log)}</pre>`;
  else {
    const setup = /\bsetup\b/i.test(r.fix ?? "");
    body =
      `<p>${html(r.message)}</p>` +
      (r.fix ? `<p class="muted">${html(r.fix)}</p>` : "") +
      (setup ? `<button id="setup">Set up PDF previews</button>` : "") +
      ("documents" in r && r.documents?.length ? `<button id="root">Choose document…</button>` : "");
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource}; style-src ${cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${html(style)}"></head><body>
<h2>All changes${project ? ` <span class="muted">${html(project)}</span>` : ""}</h2>
${body}
<script type="application/json" id="stet-pages">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>
<script nonce="${nonce}" src="${html(script)}"></script>
</body></html>`;
}
