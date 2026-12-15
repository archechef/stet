/** The rendered preview of Markdown changes, as HTML: no marks in tags, images from the project only. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanTags, localImages } from "../src/markdownPreview.js";
import { offers } from "../src/preview.js";
import { previewPage } from "../src/previewPage.js";

describe("the rendered HTML", () => {
  it("has no marks in its tags", () => {
    expect(cleanTags(`<a href="b%EE%80%81.md" title="x">text</a>`)).toBe(`<a href="b.md" title="x">text</a>`);
  });

  it("shows the project's images and nothing from elsewhere", () => {
    const html = `<p><img src="images/my%20plot.png" alt="a"> <img src="https://x.org/t.png" alt="b"> <img src="../../etc/x.png"></p>`;
    const out = localImages(html, (p) => (p.startsWith("..") ? null : `vscode-resource:/${p}`));
    expect(out).toBe(`<p><img src="vscode-resource:/images/my plot.png" alt="a"> <img src="" alt="b"> <img src=""></p>`);
  });
});

/** A parsed node, as much of one as the sanitizer reads: what the browser's parser would give it. */
type N = {
  nodeType: number;
  nodeValue: string | null;
  localName: string;
  namespaceURI: string;
  attributes: { name: string; value: string }[];
  childNodes: N[];
};
const HTML = "http://www.w3.org/1999/xhtml";
const MATH = "http://www.w3.org/1998/Math/MathML";
const node = (nodeType: number, localName: string, namespaceURI: string, nodeValue: string | null = null): N & Record<string, unknown> => {
  const n: N & Record<string, unknown> = { nodeType, nodeValue, localName, namespaceURI, attributes: [], childNodes: [], previousSibling: null };
  n.getAttribute = (k: string) => n.attributes.find((a) => a.name === k)?.value ?? null;
  n.setAttribute = (name: string, value: string) => void n.attributes.push({ name, value });
  n.appendChild = (c: N & Record<string, unknown>) => {
    c.previousSibling = n.childNodes.at(-1) ?? null;
    n.childNodes.push(c);
  };
  return n;
};
const text = (s: string) => node(3, "", "", s);
const el = (name: string, attrs: Record<string, string> = {}, children: (N | string)[] = [], ns = HTML) => {
  const n = node(1, name, ns);
  for (const [k, v] of Object.entries(attrs)) n.attributes.push({ name: k, value: v });
  for (const c of children) (n.appendChild as (c: unknown) => void)(typeof c === "string" ? text(c) : c);
  return n;
};
const write = (n: N): string =>
  n.nodeType === 3
    ? n.nodeValue!
    : `<${n.localName}${n.attributes.map((a) => ` ${a.name}="${a.value}"`).join("")}>${n.childNodes.map(write).join("")}</${n.localName}>`;

describe("HTML an agent put in the Markdown (security audit 0d80bf7, P3)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const shown = async (children: (N | string)[], images: string[] = []) => {
    vi.stubGlobal("document", { createTextNode: text, createElementNS: (ns: string, name: string) => node(1, name, ns) });
    // Not a literal: type-checked with the DOM's types (tsconfig.webview.json), the tests without them.
    const script: string = "../src/webview/sanitize.js";
    const { copyAllowed } = await import(/* @vite-ignore */ script);
    const to = el("div");
    copyAllowed(el("body", {}, children), to, new Set(images));
    return to.childNodes.map(write).join("");
  };

  it("can't pass for Stet's controls, or change how the page looks: no ids, classes, styles, handlers or form fields", async () => {
    expect(
      await shown([
        el("p", { id: "stet-pages", class: "page warn", style: "position:fixed", onclick: "x()", title: "t" }, ["a"]),
        el("button", { id: "retry" }, ["Try again"]),
        el("form", { action: "https://x.org" }, [el("input", { name: "q" }), el("textarea", {}, ["w"]), el("b", {}, ["kept"])]),
      ]),
    ).toBe(`<p title="t">a</p>Try again<b>kept</b>`);
  });

  it("brings nothing that runs, loads or leads elsewhere", async () => {
    expect(
      await shown([
        ...["script", "style", "iframe", "object", "link", "meta", "base", "template", "video"].map((n) => el(n, { src: "x", href: "x" }, ["no"])),
        el("svg", {}, [el("script", {}, ["no"], "http://www.w3.org/2000/svg")], "http://www.w3.org/2000/svg"),
        el("a", { href: "https://x.org", target: "_top" }, ["link"]),
      ]),
    ).toBe(`<a title="https://x.org">link</a>`);
  });

  it("shows only the images Stet found in the project", async () => {
    const own = "https://file+.vscode-resource.vscode-cdn.net/p/a.png";
    expect(await shown([el("img", { src: own, alt: "a", srcset: "x" }), el("img", { src: "https://x.org/t.png", alt: "b" })], [own])).toBe(
      `<img alt="a" src="${own}"></img><img alt="b"></img>`,
    );
  });

  it("keeps the formatting, the change's marks, task lists and maths", async () => {
    expect(
      await shown([
        el("h2", {}, ["New ", el("code", { class: "hljs" }, ["x"])]),
        el("ol", { start: "3" }, [el("li", {}, [el("input", { type: "checkbox", checked: "" }), el("em", {}, ["e"]), el("del", {}, ["d"])])]),
        el("table", {}, [el("tr", {}, [el("td", { colspan: "2", align: "right" }, ["1"])])]),
        el("span", { class: "katex" }, [
          el("span", { class: "katex-mathml" }, [
            el(
              "math",
              {},
              [el("semantics", {}, [el("mi", { mathvariant: "bold", onclick: "x" }, ["G"], MATH), el("annotation", {}, ["\\G"], MATH)], MATH)],
              MATH,
            ),
          ]),
          el("span", { class: "katex-html" }, ["G"]),
        ]),
        // Not the second copy of a formula: shown, so a change can't hide itself.
        el("span", { class: "katex-html" }, ["seen"]),
      ]),
    ).toBe(
      `<h2>New <code>x</code></h2>` +
        `<ol start="3"><li><input type="checkbox" disabled="" checked=""></input><em>e</em><del>d</del></li></ol>` +
        `<table><tr><td colspan="2" align="right">1</td></tr></table>` +
        `<span><span><math><semantics><mi mathvariant="bold">G</mi></semantics></math></span></span><span>seen</span>`,
    );
  });

  const rendered = (after: string) =>
    previewPage({
      item: { id: "1.1", file: "a.md", oldText: "a", newText: "b" },
      result: { status: "rendered", before: "", after, images: ["webview:/a.png"] },
      rendered: true,
      img: (f) => f,
      inCache: () => true,
      cspSource: "webview:",
      nonce: "n0nce",
      script: "webview:/preview.js",
      style: "webview:/preview.css",
    });

  it("is data in the page, never its markup", () => {
    const evil = `</div></script><button id="retry">x</button><script type="application/json" id="stet-pages">null</script>`;
    const h = rendered(evil);
    expect(h).not.toContain("<button");
    expect(h.match(/id="stet-pages"/g)).toHaveLength(1);
    expect(h.match(/<\/script>/g)).toHaveLength(2);
    expect(JSON.parse(/id="stet-pages">(.*?)<\/script>/s.exec(h)![1]!)).toEqual({ mode: "rendered", after: evil, before: "", images: ["webview:/a.png"] });
  });

  it("gives the page no action: the panel takes only what the page shown has a control for", () => {
    const all = ["setup", "extras", "root", "retry", "document", "reveal", "single", "page", "constructor", undefined];
    const h = rendered(`<button id="retry">x</button> id="setup" <i id='root'>`);
    expect(all.filter((t) => offers(h, t))).toEqual([]);
    expect(all.filter((t) => offers(undefined, t))).toEqual([]);
    const failed = previewPage({
      item: { id: "1.1", file: "a.tex", oldText: "a", newText: "b" },
      result: { status: "failed", message: ` id="setup"`, log: ` id="root"` },
      img: (f) => f,
      inCache: () => true,
      cspSource: "webview:",
      nonce: "n0nce",
      script: "s",
      style: "s",
    });
    expect(all.filter((t) => offers(failed, t))).toEqual(["retry", "document"]);
  });
});
