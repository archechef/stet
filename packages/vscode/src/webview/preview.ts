/**
 * The PDF preview page's script, run in the webview (the page itself is `previewPage.ts`). Built
 * to `dist/preview.js` for the browser and type-checked with the DOM's types
 * (`tsconfig.webview.json`). The page gives it its pages as JSON in `#stet-pages`.
 */
import { barKey, changeKey, documentNote, elsewhereNote, frameKey, markNote, pageAlt, pageTyped, syncedSpot, viewerKey } from "./keys.js";
import { markChanges } from "./marks.js";
import { showRendered } from "./sanitize.js";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): unknown; setState(s: unknown): void };

type Version = "after" | "before";
interface Mark {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** A page picture: its webview URI and size in pixels. */
interface Picture {
  src: string;
  width: number;
  height: number;
}
interface Side extends Picture {
  page: number;
  count: number;
  marks: Mark[];
  /** Where a change marks no word: its spot (`gaps`), or its source's lines (`approx`). */
  gaps?: Mark[];
  approx?: Mark[];
}
interface Pages {
  after: Side;
  before: Side | null;
  what: string;
}
/** Where a change is on a page of the whole document. */
interface Spot {
  page: number;
  marks: Mark[];
  gaps?: Mark[];
  approx?: Mark[];
}
/** The whole document's view: its pages' count, and each change's place in either version. */
interface DocumentPages {
  mode: "document";
  pages: { after: number; before: number };
  /** The same places in both versions: [afterPage, afterY, beforePage, beforeY], y in points. */
  sync: [number, number, number, number][];
  /** The document shown. */
  root: string;
  /** `document`: the other document a change that isn't in this one belongs to. */
  changes: { id: string; label: string; after: Spot | null; before: Spot | null; document?: string }[];
  start: string | null;
}
/** A Markdown change as VS Code's renderer made it: HTML that may be an agent's, shown sanitized. */
interface RenderedPages {
  mode: "rendered";
  after: string;
  before: string;
  /** The images that may load: the project's. */
  images: string[];
}
/** A page the extension rendered on request (`{ type: "page" }`). */
interface PageMessage extends Picture {
  type: "page";
  version: Version;
  n: number;
  error?: string;
}

const vscode = acquireVsCodeApi();
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const setupButton = byId("setup");
if (setupButton) setupButton.onclick = () => vscode.postMessage({ type: "setup" });
const rootButton = byId("root");
if (rootButton) rootButton.onclick = () => vscode.postMessage({ type: "root" });
const retryButton = byId("retry");
if (retryButton) retryButton.onclick = () => vscode.postMessage({ type: "retry" });
const allButton = byId("all-changes");
if (allButton) allButton.onclick = () => vscode.postMessage({ type: "document" });
const extrasButton = byId("extras");
if (extrasButton) extrasButton.onclick = () => vscode.postMessage({ type: "extras" });
const DATA = JSON.parse(byId("stet-pages")?.textContent || "null") as Pages | DocumentPages | RenderedPages | null;
const PAGES = DATA && !("mode" in DATA) ? DATA : null;

// A rendered change: put in once the controls above are bound, and what is allowed of it only
// (`sanitize.ts`); then its marks become highlights.
if (DATA && "mode" in DATA && DATA.mode === "rendered")
  for (const side of ["after", "before"] as const) {
    const to = byId(`rendered-${side}`);
    if (!to) continue;
    showRendered(DATA[side], to, DATA.images);
    markChanges(to);
  }

// Zoom and position like a PDF viewer: each image stays in its frame, zoom enlarges it inside,
// dragging moves it. Before and after share zoom and position, so they show the same spot. Both
// are kept in the webview's state while you move from change to change.
const frames = [...document.querySelectorAll<HTMLElement>(".page")];
const saved = (vscode.getState() || {}) as { zoom?: number; fx?: number; fy?: number };
let zoom = saved.zoom || 1;
let fx = saved.fx || 0; // position as a fraction of how far the image can move
let fy = saved.fy || 0;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const imageOf = (f: HTMLElement) => f.querySelector("img") as HTMLImageElement;
// What zoom enlarges: the page viewer's sheet (image and marks together), else the image.
const zoomed = (f: HTMLElement) => f.querySelector<HTMLElement>(".sheet") || imageOf(f);
const fit = () => {
  for (const f of frames) {
    if (f.classList.contains("tall")) continue; // the page viewer keeps the panel's height
    const im = imageOf(f);
    if (im.naturalWidth) f.style.height = Math.round((f.clientWidth * im.naturalHeight) / im.naturalWidth) + "px";
  }
};
const place = () => {
  for (const f of frames) {
    zoomed(f).style.width = zoom * 100 + "%";
    f.scrollLeft = fx * Math.max(0, f.scrollWidth - f.clientWidth);
    f.scrollTop = fy * Math.max(0, f.scrollHeight - f.clientHeight);
  }
  const l = byId("level");
  if (l) l.textContent = Math.round(zoom * 100) + "%";
  vscode.setState({ zoom, fx, fy });
};
// Take the position from one frame (after it moved), for all of them.
const from = (f: HTMLElement) => {
  const mx = f.scrollWidth - f.clientWidth;
  const my = f.scrollHeight - f.clientHeight;
  fx = mx > 0 ? clamp(f.scrollLeft / mx, 0, 1) : 0;
  fy = my > 0 ? clamp(f.scrollTop / my, 0, 1) : 0;
};
// Zoom by the factor k, keeping the point (px, py) of frame f where it is.
const zoomAt = (f: HTMLElement, k: number, px: number, py: number) => {
  const next = clamp(Math.round(zoom * k * 100) / 100, 1, 6);
  const r = next / zoom;
  const cx = f.scrollLeft + px;
  const cy = f.scrollTop + py;
  zoom = next;
  zoomed(f).style.width = zoom * 100 + "%";
  f.scrollLeft = cx * r - px;
  f.scrollTop = cy * r - py;
  from(f);
  place();
};
const fitWidth = () => {
  zoom = 1;
  fx = fy = 0;
  place();
};
const buttons: Record<string, (f: HTMLElement) => void> = {
  in: (f) => zoomAt(f, 1.25, f.clientWidth / 2, f.clientHeight / 2),
  out: (f) => zoomAt(f, 0.8, f.clientWidth / 2, f.clientHeight / 2),
  fit: fitWidth,
};
for (const [id, act] of Object.entries(buttons)) {
  const e = byId(id);
  const first = frames[0];
  if (e && first) e.onclick = () => act(first);
}
for (const f of frames) {
  f.addEventListener(
    "wheel",
    (e) => {
      const box = f.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(f, e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - box.left, e.clientY - box.top);
      } else if (zoom > 1) {
        // Zoomed in: the wheel moves the page in its frame (like a PDF viewer), not the panel.
        e.preventDefault();
        f.scrollLeft += e.deltaX;
        f.scrollTop += e.deltaY;
        from(f);
        place();
      }
    },
    { passive: false },
  );
  let drag: { x: number; y: number; l: number; t: number } | null = null;
  f.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, l: f.scrollLeft, t: f.scrollTop };
    f.setPointerCapture(e.pointerId);
    f.classList.add("dragging");
  });
  f.addEventListener("pointermove", (e) => {
    if (!drag) return;
    f.scrollLeft = drag.l - (e.clientX - drag.x);
    f.scrollTop = drag.t - (e.clientY - drag.y);
    from(f);
    place();
  });
  const end = (e: PointerEvent) => {
    drag = null;
    f.classList.remove("dragging");
    try {
      f.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
  };
  f.addEventListener("pointerup", end);
  f.addEventListener("pointercancel", end);
  f.addEventListener("dblclick", (e) => {
    const box = f.getBoundingClientRect();
    if (zoom > 1) fitWidth();
    else zoomAt(f, 2.5, e.clientX - box.left, e.clientY - box.top);
  });
  imageOf(f).addEventListener("load", () => {
    fit();
    place();
  });
}
new ResizeObserver(() => {
  fit();
  place();
}).observe(document.body);
// The keyboard moves and zooms a page as the mouse does.
for (const f of frames) {
  f.addEventListener("keydown", (e) => {
    const k = frameKey(e.key);
    if (!k) return;
    if (k.move) {
      fx = clamp(fx + k.move[0], 0, 1);
      fy = clamp(fy + k.move[1], 0, 1);
      place();
    } else zoomAt(f, k.zoom, f.clientWidth / 2, f.clientHeight / 2);
    e.preventDefault();
  });
}

// The page viewer: one page of one version, the changed words marked, flip and turn pages.
const frame = frames[0];
if (PAGES && frame) viewer(PAGES, frame);
if (DATA && "mode" in DATA && DATA.mode === "document" && frame) documentViewer(DATA, frame);

/**
 * The whole document: one page of one version, every change on it marked, the current one more
 * strongly; the list of changes goes to one (its page, its first mark in the middle), a click on
 * a mark makes its change the current one and shows it in the editor.
 */
function documentViewer(doc: DocumentPages, frame: HTMLElement): void {
  const sheet = frame.querySelector(".sheet") as HTMLElement;
  const im = imageOf(sheet);
  const pageNo = byId("pageno") as HTMLElement;
  const pageIn = byId<HTMLInputElement>("pagein") as HTMLInputElement;
  const prev = byId<HTMLButtonElement>("prev") as HTMLButtonElement;
  const next = byId<HTMLButtonElement>("next") as HTMLButtonElement;
  const list = byId<HTMLSelectElement>("change") as HTMLSelectElement;
  const noteEl = byId("marknote");
  let side: Version = "after";
  const shown = { after: 1, before: 1 };
  let current = Math.max(
    0,
    doc.changes.findIndex((c) => c.id === doc.start),
  );
  const cache: Record<string, Picture> = {};
  /** The picture shown, for where on it the view is (`here`). */
  let picture: Picture | null = null;
  /** Where to put the page once its picture is there: the mark to centre. */
  let centre: Mark | null = null;
  const drawn: { box: HTMLElement; id: string }[] = [];
  const count = (s: Version) => doc.pages[s];

  /** The change of another document the view was last asked to go to. */
  let elsewhere: string | null = null;
  const switchLine = byId("switch");
  const switchButton = byId("switch-document");
  const setNote = (text: string, other?: { id: string; document?: string | undefined }) => {
    elsewhere = other?.id ?? null;
    if (noteEl) {
      noteEl.textContent = text;
      noteEl.hidden = !text;
    }
    if (switchLine) switchLine.hidden = !other?.document;
    if (switchButton && other?.document) switchButton.textContent = `Show ${other.document}`;
    size();
  };
  if (switchButton)
    switchButton.onclick = () => {
      if (elsewhere) vscode.postMessage({ type: "document", id: elsewhere });
    };
  const show = (s: Version, n: number, data: Picture) => {
    side = s;
    shown[s] = n;
    for (const m of sheet.querySelectorAll(".mark")) m.remove();
    drawn.length = 0;
    if (im.getAttribute("src") !== data.src) {
      sheet.classList.add("loading");
      im.addEventListener("load", () => sheet.classList.remove("loading"), { once: true });
      im.src = data.src;
    }
    const draw = (boxes: Mark[], kind: string, id: string) => {
      for (const b of boxes) {
        const d = document.createElement("div");
        d.className = "mark " + kind;
        d.title = id;
        d.style.left = (100 * b.x0) / data.width + "%";
        d.style.top = (100 * b.y0) / data.height + "%";
        d.style.width = (100 * (b.x1 - b.x0)) / data.width + "%";
        d.style.height = (100 * (b.y1 - b.y0)) / data.height + "%";
        sheet.appendChild(d);
        drawn.push({ box: d, id });
      }
    };
    let marked = 0;
    doc.changes.forEach((c, k) => {
      const spot = c[s];
      if (!spot || spot.page !== n) return;
      const now = k === current ? " current" : "";
      if (spot.marks.length) draw(spot.marks, s + now, c.id);
      else if (spot.gaps?.length) draw(spot.gaps, "gap " + s + now, c.id);
      else if (spot.approx) draw(spot.approx, "approx" + now, c.id);
      marked++;
    });
    showPageNumber(n);
    pageNo.textContent = "of " + count(s);
    picture = data;
    prev.disabled = n <= 1;
    next.disabled = n >= count(s);
    for (const v of ["after", "before"] as const) {
      const btn = byId("show-" + v);
      btn?.classList.toggle("on", v === s);
      btn?.setAttribute("aria-pressed", String(v === s));
    }
    const c = doc.changes[current];
    const here = c?.[s]?.page === n;
    if (c?.document) setNote(elsewhereNote(c.id, doc.root, c.document), c);
    // A change on no page keeps its note, whichever page is shown.
    else setNote(c && (here || (!c.after && !c.before)) ? documentNote(c.id, s, c[s], false) : "");
    im.alt =
      `Page ${n} ${s === "after" ? "with" : "without"} the changes` + (marked ? `, ${marked} change${marked > 1 ? "s" : ""} marked` : ", no change marked");
    const m = centre;
    centre = null;
    if (m) {
      const go = () => {
        const h = sheet.clientHeight;
        const max = frame.scrollHeight - frame.clientHeight;
        if (max > 0) fy = clamp(((m.y0 / data.height) * h - frame.clientHeight / 2) / max, 0, 1);
        place();
      };
      if (im.complete && im.naturalWidth) go();
      else im.addEventListener("load", go, { once: true });
    }
  };
  const goto = (s: Version, n: number) => {
    const known = cache[s + n];
    if (known) return show(s, n, known);
    showPageNumber(n);
    pageNo.textContent = "of " + count(s) + " …";
    side = s;
    shown[s] = n;
    vscode.postMessage({ type: "page", version: s, n });
  };
  /** Go to change `k`: its page in the version shown (else the other one), its first mark in the middle. */
  const goChange = (k: number, reveal: boolean) => {
    if (!doc.changes.length) return;
    current = (k + doc.changes.length) % doc.changes.length;
    const c = doc.changes[current]!;
    list.value = c.id;
    const s: Version = c[side] ? side : c[side === "after" ? "before" : "after"] ? (side === "after" ? "before" : "after") : side;
    const spot = c[s];
    if (reveal) vscode.postMessage({ type: "reveal", id: c.id });
    if (!spot) {
      if (c.document) setNote(elsewhereNote(c.id, doc.root, c.document), c);
      else setNote(documentNote(c.id, side, null, false));
      // Nothing shown yet (it opened at such a change): the first page, under the note.
      if (!picture) goto(side, shown[side]);
      return;
    }
    centre = spot.marks[0] ?? spot.gaps?.[0] ?? spot.approx?.[0] ?? null;
    goto(s, spot.page);
    if (s !== side) setNote(documentNote(c.id, side === "after" ? "before" : "after", null, true));
  };
  window.addEventListener("message", (e: MessageEvent<PageMessage | { type: "goto"; id: string } | null>) => {
    const m = e.data;
    if (m?.type === "goto") {
      const k = doc.changes.findIndex((c) => c.id === m.id);
      // One the preview doesn't have (proposed against another version, a whole file): said, and
      // the page stays. Back to the current one, its own note returns.
      if (k < 0) setNote(elsewhereNote(m.id, doc.root), { id: m.id });
      else if (k !== current || (elsewhere && elsewhere !== m.id)) goChange(k, false);
      return;
    }
    if (m?.type !== "page") return;
    if (m.error) {
      pageNo.textContent = "of " + count(m.version) + ": page " + m.n + " couldn't be rendered";
      return;
    }
    cache[m.version + m.n] = m;
    if (m.version === side && m.n === shown[side]) show(m.version, m.n, m);
  });
  list.onchange = () =>
    goChange(
      Math.max(
        0,
        doc.changes.findIndex((c) => c.id === list.value),
      ),
      true,
    );
  const nav: Record<string, () => void> = {
    "prev-change": () => goChange(current - 1, true),
    "next-change": () => goChange(current + 1, true),
    "open-change": () => {
      const c = doc.changes[current];
      if (c) vscode.postMessage({ type: "reveal", id: c.id });
    },
    "single-change": () => {
      const c = doc.changes[current];
      if (c) vscode.postMessage({ type: "single", id: c.id });
    },
  };
  for (const [id, act] of Object.entries(nav)) {
    const b = byId(id);
    if (b) b.onclick = act;
  }
  /** Where the view is on the page shown: the middle of the frame, in the page's points. */
  const here = (): number | null => {
    if (!picture || !sheet.clientHeight) return null;
    return ((frame.scrollTop + frame.clientHeight / 2) / sheet.clientHeight) * picture.height;
  };
  /** The other version at the same place: the same words in the middle (`syncedSpot`), else the same page number. */
  const flip = (s: Version) => {
    if (s === side) return;
    const y = here();
    const to = y === null ? null : syncedSpot(doc.sync, side, shown[side], y);
    if (to) centre = { x0: 0, y0: to.y, x1: 0, y1: to.y };
    goto(s, clamp(to ? to.page : shown[side], 1, count(s)));
  };
  const after = byId("show-after");
  if (after) after.onclick = () => flip("after");
  const before = byId("show-before");
  if (before) before.onclick = () => flip("before");
  /** Another page of the same version, from its top (it opened where the last one was scrolled to, often its blank bottom). */
  const turn = (n: number) => {
    centre = { x0: 0, y0: 0, x1: 0, y1: 0 };
    goto(side, n);
  };
  prev.onclick = () => turn(shown[side] - 1);
  next.onclick = () => turn(shown[side] + 1);
  // A page by its number: typed, then Enter (or leaving the box). A wrong entry stays, selected,
  // with what is wrong, until it is corrected or Escape puts the page back.
  function pageError(msg: string): void {
    const pageErr = byId("pageerr");
    if (pageErr) {
      pageErr.textContent = msg;
      pageErr.hidden = !msg;
    }
    if (msg) pageIn.setAttribute("aria-invalid", "true");
    else pageIn.removeAttribute("aria-invalid");
  }
  /** The page now shown, in the box: in place of a wrong entry, whose error goes with it (it stayed beside a valid page; follow-up testing cdb7007). */
  function showPageNumber(n: number): void {
    pageIn.value = String(n);
    pageError("");
  }
  /** Go to the typed page; false if the entry is no page (it is then selected, with the error shown). */
  const goTyped = (): boolean => {
    const r = pageTyped(pageIn.value, count(side));
    if ("error" in r) {
      pageError(r.error);
      pageIn.select();
      return false;
    }
    pageError("");
    if (r.page === shown[side]) pageIn.value = String(shown[side]);
    else turn(r.page);
    return true;
  };
  pageIn.addEventListener("change", () => void goTyped());
  pageIn.addEventListener("input", () => pageError(""));
  pageIn.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      if (goTyped()) frame.focus();
      e.preventDefault();
    } else if (e.key === "Escape") {
      pageIn.value = String(shown[side]);
      pageError("");
      frame.focus();
      e.preventDefault();
    }
  });
  pageIn.addEventListener("focus", () => pageIn.select());
  // The page fills the panel below what is above it.
  function size(): void {
    frame.style.height = Math.max(240, window.innerHeight - frame.offsetTop - 10) + "px";
  }
  size();
  window.addEventListener("resize", size);
  for (const d of document.querySelectorAll("details")) d.addEventListener("toggle", size);
  const help = byId("keys-help");
  const keys = byId("keys");
  if (help && keys)
    help.onclick = () => {
      keys.hidden = !keys.hidden;
      help.setAttribute("aria-expanded", String(!keys.hidden));
      size();
    };
  // G from the bar's buttons too (the page handles its own keys).
  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement | null;
    if (!t || frame.contains(t) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (barKey(e.key, t.tagName)) {
      pageIn.focus();
      e.preventDefault();
    }
  });
  frame.addEventListener("keydown", (e) => {
    const c = changeKey(e.key);
    if (c) {
      if (c === "open") nav["open-change"]!();
      else goChange(current + (c === "next" ? 1 : -1), true);
      e.preventDefault();
      return;
    }
    if (barKey(e.key, "DIV")) {
      pageIn.focus();
      e.preventDefault();
      return;
    }
    const to = viewerKey(e.key, { side, shown, count: count(side), hasBefore: true });
    if (!to) return;
    if (to.side !== side) flip(to.side);
    else turn(to.page);
    e.preventDefault();
  });
  // A click (not a drag) on a mark: its change.
  let down: { x: number; y: number } | null = null;
  frame.addEventListener("pointerdown", (e) => {
    down = { x: e.clientX, y: e.clientY };
  });
  frame.addEventListener("pointerup", (e) => {
    if (!down || Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > 4) return;
    const hit = drawn.find(({ box }) => {
      const r = box.getBoundingClientRect();
      return e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2;
    });
    if (!hit) return;
    const k = doc.changes.findIndex((c) => c.id === hit.id);
    if (k < 0) return;
    current = k;
    list.value = hit.id;
    vscode.postMessage({ type: "reveal", id: hit.id });
    const pic = cache[side + shown[side]];
    if (pic) show(side, shown[side], pic);
  });
  frame.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey || zoom > 1) return;
      e.preventDefault();
      frame.scrollTop += e.deltaY;
      from(frame);
      place();
    },
    { passive: false },
  );
  if (doc.changes.length) goChange(current, false);
  else goto("after", 1);
}

function viewer(pages: Pages, frame: HTMLElement): void {
  const sheet = frame.querySelector(".sheet") as HTMLElement;
  const im = imageOf(sheet);
  const pageNo = byId("pageno") as HTMLElement;
  const prev = byId<HTMLButtonElement>("prev") as HTMLButtonElement;
  const next = byId<HTMLButtonElement>("next") as HTMLButtonElement;
  const markNoteEl = byId("marknote");
  const sideOf = (s: Version) => (s === "after" ? pages.after : (pages.before ?? pages.after));
  let side: Version = "after";
  const shown = { after: pages.after.page, before: pages.before ? pages.before.page : 0 };
  const cache: Record<string, Picture> = {};
  const show = (s: Version, n: number, data: Picture, first: boolean) => {
    side = s;
    shown[s] = n;
    for (const m of sheet.querySelectorAll(".mark")) m.remove();
    // The marks wait for their page: shown over the old image, they'd mark the wrong words.
    if (im.getAttribute("src") !== data.src) {
      sheet.classList.add("loading");
      im.addEventListener("load", () => sheet.classList.remove("loading"), { once: true });
      im.src = data.src;
    }
    const here = n === sideOf(s).page;
    const marks = here ? sideOf(s).marks : [];
    // Where no word is marked: the spot of the change (a thin bar), else its source's lines (dashed).
    const gaps = here && !marks.length ? (sideOf(s).gaps ?? []) : [];
    const approx = here && !marks.length && !gaps.length ? (sideOf(s).approx ?? []) : [];
    const draw = (boxes: Mark[], kind: string) => {
      for (const b of boxes) {
        const d = document.createElement("div");
        d.className = "mark " + kind;
        d.style.left = (100 * b.x0) / data.width + "%";
        d.style.top = (100 * b.y0) / data.height + "%";
        d.style.width = (100 * (b.x1 - b.x0)) / data.width + "%";
        d.style.height = (100 * (b.y1 - b.y0)) / data.height + "%";
        sheet.appendChild(d);
      }
    };
    draw(marks, s);
    draw(gaps, "gap " + s);
    draw(approx, "approx");
    const note = markNote(s, sideOf(s), here);
    if (markNoteEl) {
      markNoteEl.textContent = note;
      markNoteEl.hidden = !note;
    }
    pageNo.textContent = "page " + n + " of " + sideOf(s).count;
    prev.disabled = n <= 1;
    next.disabled = n >= sideOf(s).count;
    for (const v of ["after", "before"] as const) {
      const btn = byId("show-" + v);
      btn?.classList.toggle("on", v === s);
      btn?.setAttribute("aria-pressed", String(v === s));
    }
    im.alt = pageAlt(n, s, pages.what, marks.length, note);
    const m = marks[0] ?? gaps[0] ?? approx[0];
    if (first && m) {
      // Open at the change: its first mark in the middle of the frame.
      const go = () => {
        const h = sheet.clientHeight;
        const max = frame.scrollHeight - frame.clientHeight;
        if (max > 0) fy = clamp(((m.y0 / data.height) * h - frame.clientHeight / 2) / max, 0, 1);
        place();
      };
      if (im.complete) go();
      else im.onload = go;
    }
  };
  const goto = (s: Version, n: number) => {
    if (n === sideOf(s).page) return show(s, n, sideOf(s), false);
    const k = s + n;
    const known = cache[k];
    if (known) return show(s, n, known, false);
    pageNo.textContent = "page " + n + " …";
    vscode.postMessage({ type: "page", version: s, n });
  };
  window.addEventListener("message", (e: MessageEvent<PageMessage | null>) => {
    const m = e.data;
    if (m?.type !== "page") return;
    if (m.error) {
      pageNo.textContent = "page " + m.n + " couldn't be rendered";
      return;
    }
    cache[m.version + m.n] = m;
    if (m.version === side) show(m.version, m.n, m, false);
  });
  const after = byId("show-after");
  if (after) after.onclick = () => goto("after", shown.after);
  const before = byId("show-before");
  if (pages.before && before) before.onclick = () => goto("before", shown.before);
  prev.onclick = () => goto(side, shown[side] - 1);
  next.onclick = () => goto(side, shown[side] + 1);
  // Pages and versions from the keyboard too, not only with Tab and Enter.
  frame.addEventListener("keydown", (e) => {
    const to = viewerKey(e.key, { side, shown, count: sideOf(side).count, hasBefore: !!pages.before });
    if (!to) return;
    goto(to.side, to.page);
    e.preventDefault();
  });
  // A full page is taller than the frame: the wheel moves it at any zoom.
  frame.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey || zoom > 1) return;
      e.preventDefault();
      frame.scrollTop += e.deltaY;
      from(frame);
      place();
    },
    { passive: false },
  );
  show("after", pages.after.page, pages.after, true);
}
fit();
place();
