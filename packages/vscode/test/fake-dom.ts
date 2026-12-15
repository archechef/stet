/**
 * As much of a page as the preview's script (`src/webview/preview.ts`) needs to run in a test:
 * elements by id, their events, classes and attributes. No layout: what fits where is not tested here.
 */
type Listener = (e: any) => void;

export class FakeElement {
  id = "";
  tagName = "DIV";
  textContent = "";
  value = "";
  title = "";
  alt = "";
  className = "";
  hidden = false;
  disabled = false;
  complete = true;
  naturalWidth = 100;
  clientWidth = 100;
  clientHeight = 100;
  scrollWidth = 100;
  scrollHeight = 100;
  scrollTop = 0;
  scrollLeft = 0;
  offsetTop = 0;
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  onclick: (() => void) | null = null;
  onchange: (() => void) | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();
  readonly classes = new Set<string>();
  readonly classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on: boolean) => void (on ? this.classes.add(c) : this.classes.delete(c)),
  };
  get src() {
    return this.attrs.get("src") ?? "";
  }
  set src(v: string) {
    this.attrs.set("src", v);
  }
  getAttribute = (k: string) => this.attrs.get(k) ?? null;
  setAttribute = (k: string, v: string) => void this.attrs.set(k, v);
  removeAttribute = (k: string) => void this.attrs.delete(k);
  addEventListener = (type: string, f: Listener) => void this.listeners.set(type, [...(this.listeners.get(type) ?? []), f]);
  fire(type: string, e: object = {}) {
    for (const f of this.listeners.get(type) ?? []) f({ target: this, preventDefault() {}, ...e });
  }
  appendChild = (c: FakeElement) => void this.children.push(c);
  remove() {}
  focus() {}
  select() {}
  contains = (e: FakeElement) => e === this || this.children.includes(e);
  querySelectorAll = (_: string): FakeElement[] => [];
  querySelector = (sel: string): FakeElement | null => {
    const is = (c: FakeElement) => (sel === "img" ? c.tagName === "IMG" : c.classes.has(sel.slice(1)));
    for (const c of this.children) {
      const hit = is(c) ? c : c.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  };
}

/** A page with the elements `html` has an id for, the document frame in it; globals the script uses. Returns its elements and messages. */
export function fakePage(html: string) {
  const els = new Map<string, FakeElement>();
  for (const m of html.matchAll(/<(\w+)((?:\s[^>]*?)?)\sid="([\w-]+)"([^>]*)>/g)) {
    const e = new FakeElement();
    e.id = m[3]!;
    e.tagName = m[1]!.toUpperCase();
    e.hidden = /\shidden\b/.test(`${m[2]} ${m[4]}`);
    els.set(e.id, e);
  }
  els.get("stet-pages")!.textContent = /id="stet-pages">(.*?)<\/script>/s.exec(html)![1]!;
  const [frame, sheet, img] = [new FakeElement(), new FakeElement(), new FakeElement()];
  img.tagName = "IMG";
  sheet.classes.add("sheet");
  sheet.children.push(img);
  frame.children.push(sheet);
  for (const c of ["page", "tall", "doc"]) frame.classes.add(c);
  const window = Object.assign(new FakeElement(), { innerHeight: 600 });
  const document = Object.assign(new FakeElement(), {
    body: new FakeElement(),
    getElementById: (id: string) => els.get(id) ?? null,
    createElement: () => new FakeElement(),
    querySelectorAll: (sel: string) => (sel === ".page" ? [frame] : []),
  });
  const posted: any[] = [];
  const globals = {
    window,
    document,
    Element: FakeElement,
    ResizeObserver: class {
      observe() {}
    },
    acquireVsCodeApi: () => ({ postMessage: (m: unknown) => void posted.push(m), getState: () => null, setState() {} }),
  };
  return {
    globals,
    frame,
    posted,
    el: (id: string) => els.get(id)!,
    click: (id: string) => els.get(id)!.onclick!(),
    /** A message from the extension. */
    send: (data: object) => window.fire("message", { data }),
  };
}
