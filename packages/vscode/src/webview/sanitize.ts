/**
 * A rendered Markdown change, made safe to show beside Stet's own controls: the renderer lets
 * HTML written in the Markdown through, which is an agent's (security audit 0d80bf7, P3). It is
 * parsed in a document of its own, where nothing loads or runs, and only elements and attributes
 * listed here are made again in the page: no ids, classes, styles or handlers, no links that lead
 * anywhere, and no images but the project's.
 */
const XHTML = "http://www.w3.org/1999/xhtml";
const MATHML = "http://www.w3.org/1998/Math/MathML";
const words = (s: string) => new Set(s.split(" "));

const HTML_ELEMENTS = words(
  "a abbr b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre q rp rt ruby s samp small span strong sub summary sup table tbody td tfoot th thead tr u ul var wbr",
);
/** KaTeX's MathML, which the browser draws. `annotation` (the TeX source) isn't shown. */
const MATH_ELEMENTS = words(
  "math menclose merror mfrac mi mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mspace msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics",
);
/** Left out with all they hold; any other element that isn't listed leaves its content. */
const DROPPED = words(
  "annotation annotation-xml applet audio base canvas embed frame frameset head iframe link math meta noembed noframes noscript object script style svg template textarea title video xmp",
);

const EVERYWHERE = words("title lang dir");
const HTML_ATTRIBUTES: Record<string, Set<string>> = {
  col: words("span"),
  colgroup: words("span"),
  details: words("open"),
  img: words("alt width height"),
  li: words("value"),
  ol: words("start reversed type"),
  td: words("align colspan rowspan"),
  th: words("align colspan rowspan scope"),
};
const MATH_ATTRIBUTES = words(
  "accent accentunder columnalign columnlines columnspacing columnspan depth display displaystyle fence height largeop linethickness lspace mathbackground mathcolor mathsize mathvariant maxsize minsize movablelimits notation rowlines rowspacing rowspan rspace scriptlevel separator stretchy symmetric voffset width",
);

const className = (n: Node | null) => (n && "getAttribute" in n ? ((n as Element).getAttribute("class") ?? "") : "");

/** Make `from`'s content again under `to`, what is allowed of it. `images`: the sources that may load. */
export function copyAllowed(from: Node, to: Node, images: ReadonlySet<string>): void {
  for (const n of from.childNodes) {
    if (n.nodeType === 3) to.appendChild(document.createTextNode(n.nodeValue ?? ""));
    if (n.nodeType !== 1) continue;
    const e = n as Element;
    const name = e.localName;
    const math = e.namespaceURI === MATHML;
    if (!(math ? MATH_ELEMENTS : HTML_ELEMENTS).has(name) || (!math && e.namespaceURI !== XHTML)) {
      if (!DROPPED.has(name) && (math || e.namespaceURI === XHTML)) copyAllowed(e, to, images);
      continue;
    }
    // KaTeX writes a formula twice: its HTML needs KaTeX's style sheet, its MathML is shown.
    if (className(e) === "katex-html" && className(e.previousSibling) === "katex-mathml") continue;
    const copy = document.createElementNS(math ? MATHML : XHTML, name);
    for (const { name: attr, value } of e.attributes)
      if (EVERYWHERE.has(attr) || (math ? MATH_ATTRIBUTES : HTML_ATTRIBUTES[name])?.has(attr)) copy.setAttribute(attr, value);
    if (name === "img") {
      const src = e.getAttribute("src");
      if (src && images.has(src)) copy.setAttribute("src", src);
    }
    // A link doesn't open here: where it leads, on hover.
    if (name === "a" && !e.getAttribute("title") && e.getAttribute("href")) copy.setAttribute("title", e.getAttribute("href")!);
    if (name === "input") {
      // A task list's box; no other field.
      if (e.getAttribute("type")?.toLowerCase() !== "checkbox") continue;
      copy.setAttribute("type", "checkbox");
      copy.setAttribute("disabled", "");
      if (e.getAttribute("checked") !== null) copy.setAttribute("checked", "");
    }
    copyAllowed(e, copy, images);
    to.appendChild(copy);
  }
}

/** Show the renderer's `html` in `to`. */
export function showRendered(html: string, to: Element, images: readonly string[]): void {
  const doc = new DOMParser().parseFromString(html, "text/html");
  copyAllowed(doc.body, to, new Set(images));
}
