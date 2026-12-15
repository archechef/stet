/**
 * A corpus of realistic LaTeX changes, for the PDF preview's highlighting (`highlight.test.ts`):
 * each a document, a change in it, and what the page view must mark after and before. Run end to
 * end where TeX is available, and from the recorded page words (`fixtures/highlight/`) everywhere.
 */

/** Sentences that read like a paper and never repeat, so only the change's context places it. */
export function filler(seed: number, sentences: number): string {
  const subjects = [
    "The reviewer",
    "Our scheme",
    "Each agent",
    "The adversary",
    "This bound",
    "The editor",
    "A proposal",
    "The protocol",
    "Every round",
    "The analysis",
  ];
  const verbs = ["checks", "outlines", "bounds", "compares", "records", "rejects", "accepts", "measures", "rewrites", "follows"];
  const objects = [
    "the second hybrid",
    "every pending change",
    "a careful estimate",
    "the honest parties",
    "the final transcript",
    "several earlier drafts",
    "its own statistics",
    "the shared randomness",
    "a fresh commitment",
    "the noise distribution",
  ];
  const tails = [
    "before the deadline",
    "with high probability",
    "in a single pass",
    "for small moduli",
    "without any loss",
    "as claimed above",
    "at every step",
    "under mild assumptions",
  ];
  const out: string[] = [];
  let x = seed * 7919 + 17;
  const pick = <T>(xs: T[]) => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return xs[x % xs.length]!;
  };
  for (let i = 0; i < sentences; i++) out.push(`${pick(subjects)} ${pick(verbs)} ${pick(objects)} ${pick(tails)}.`);
  return out.join(" ");
}

export const PREAMBLE = `\\usepackage{amsmath,amssymb,amsthm}
\\newtheorem{lemma}{Lemma}
\\newcommand{\\Dbox}{\\widehat{\\mathcal U}}
\\newcommand{\\Zq}{\\mathbb{Z}_q}
\\newcommand{\\damp}{\\delta}
\\newcommand{\\sv}[1]{\\vec{#1}}
\\newcommand{\\tool}{\\textsc{Stet}}
`;

export const doc = (body: string, cls = "\\documentclass{article}") => `${cls}\n${PREAMBLE}\\begin{document}\n${body}\n\\end{document}\n`;

/** What one version's page must show. Words are as `pdftotext` reads them, compared without punctuation. */
export interface SideExpect {
  /** Marked words (each must be inside a mark). */
  marked?: string[];
  /** The marked words, all of them in order: where a marked one is elsewhere on the page too. */
  only?: string[];
  /** Words that must not be marked: the context, or the same words elsewhere. */
  unmarked?: string[];
  /** The page the view opens at. */
  page?: number;
  /** The page shows a spot instead of marked words (removed text, or a change that typesets nothing): next to the word before it or the one after it ("" for either). */
  gap?: [string, string];
  /** Every mark and gap is in the right half of the page (a letter page's second column). */
  right?: boolean;
  /** Nothing could be told on the page: the change's lines are shown as approximate. */
  approx?: boolean;
}

export interface HighlightCase {
  name: string;
  language?: "typst";
  /** What it is, in the test's name. */
  what: string;
  text: string;
  /** The change: the text replaced (its first occurrence, after `from` if given; "": inserted right after `from`) and what replaces it. */
  find: string;
  from?: string;
  replace: string;
  after: SideExpect;
  before: SideExpect;
}

const LEMMA_OLD = "$x\\ne0$, $|\\Dbox B(x)|=\\frac{|\\sin(2\\pi Bx/q)|}{2B\\,|\\sin(\\pi x/q)|}$ (a Dirichlet kernel), and therefore ";

/** The lemma of the report that started this corpus (feedback 2026-12-07): maths rewritten, a proof inserted after it. */
const LEMMA = doc(`\\section{Damping}
${filler(1, 3)}
\\[ \\delta(\\sv{c}) := \\prod_i \\delta(c_i) \\quad\\text{(damping)}, \\qquad \\Delta(\\sv{c}) := \\sum_i \\delta(c_i) \\quad\\text{(damping sum)}. \\]
Let $\\delta_{\\max} = \\frac{((q-1)/2)^2}{K^2}$, the largest possible damping of a single coefficient.

\\begin{lemma}\\label{lem:fourier-damping}
  For ${LEMMA_OLD}$|\\Dbox B(x)|^2\\le1/\\damp(x)$, and $|\\Dbox B(\\sv{c})|^2\\le1/\\damp(\\sv{c})$ for
  every vector $\\sv{c}$.
\\end{lemma}

The next paragraph talks about something else entirely, so that the page goes on after the lemma.
${filler(2, 4)}
`);

const PROOF = `\\begin{proof}
  For $x=0$ both sides are $1$. For $x\\ne0$, $\\Dbox B$ is uniform on the $2B$ values, so summing the geometric series gives
  \\[ |\\Dbox B(x)| = \\frac{1}{2B}\\Bigl|\\sum_{u=-B+1}^{B}\\omega^{xu}\\Bigr| = \\frac{|\\sin(2\\pi Bx/q)|}{2B\\,|\\sin(\\pi x/q)|}. \\]
  The numerator is at most $1$, which bounds the kernel.
\\end{proof}
`;

export const CASES: HighlightCase[] = [
  {
    name: "lemma-maths-rewritten",
    what: "a sentence in a lemma whose new text is all maths",
    text: LEMMA,
    find: LEMMA_OLD,
    replace: "$x\\in\\Zq$, ",
    after: { marked: ["∈", "Z"], unmarked: ["Lemma", "every", "vector", "largest"] },
    before: { marked: ["Dirichlet", "kernel", "therefore"], unmarked: ["Lemma", "every", "vector", "largest"] },
  },
  {
    name: "proof-inserted",
    what: "a proof inserted after a lemma, ending in a display",
    text: LEMMA,
    find: "\\end{lemma}\n",
    replace: `\\end{lemma}\n${PROOF}`,
    after: { marked: ["Proof", "geometric", "series", "ω", "numerator", "kernel"], unmarked: ["Lemma", "Dirichlet", "next", "paragraph"] },
    before: { gap: ["vector", "The"], unmarked: ["Lemma", "next"] },
  },
  {
    name: "short-proof-inserted",
    what: "a short proof inserted after a lemma, most of it a display",
    text: LEMMA,
    find: "\\end{lemma}\n",
    replace:
      "\\end{lemma}\n\\begin{proof}\n  For $x=0$ both sides are $1$. Otherwise the sum is geometric:\n" +
      "  \\[ |\\Dbox B(x)| = \\frac{1}{2B}\\Bigl|\\sum_{u=-B+1}^{B}\\omega^{xu}\\Bigr| = \\frac{|\\sin(2\\pi Bx/q)|}{2B\\,|\\sin(\\pi x/q)|}. \\]\n\\end{proof}\n",
    after: { marked: ["Proof", "Otherwise", "geometric", "ω", "xu"], unmarked: ["Lemma", "Dirichlet", "next", "paragraph"] },
    before: { gap: ["vector", "The"], unmarked: ["Lemma", "next"] },
  },
  {
    name: "accented-name-deleted",
    what: "a name deleted from a list of accented names",
    text: doc(`\\section{Acknowledgements}
${filler(26, 5)}
We thank Schr\\"odinger, Erd\\H{o}s, G\\"odel, Poincar\\'e, Ces\\\`aro and Ram\\'on y Cajal for comments.
${filler(27, 5)}
`),
    find: 'G\\"odel, ',
    replace: "",
    after: { gap: ["Erdős", "Poincaré"], unmarked: ["thank", "comments"] },
    before: { marked: ["Gödel"], unmarked: ["thank", "comments", "Poincaré"] },
  },
  {
    name: "deleted-after-inline-maths",
    what: "a sentence deleted after many short formulas",
    text: doc(`\\section{Rounds}
${filler(28, 5)}
In round $r_1$ the parties send $m_1$ and $m_2$, in round $r_2$ they answer with $a_1$, $a_2$ and $a_3$, and in round $r_3$ the values $v_1$, $v_2$ and $v_3$ are opened by the dealer $D$ and checked against $c_1$ and $c_2$. Nobody else learns them at all. The transcript ends here.
${filler(29, 5)}
`),
    find: "Nobody else learns them at all. ",
    replace: "",
    after: { gap: ["", "The"], unmarked: ["transcript", "dealer"] },
    before: { marked: ["Nobody", "learns"], unmarked: ["transcript", "dealer"] },
  },
  {
    name: "inline-maths-reworded",
    what: "a reworded sentence with inline maths",
    text: doc(`\\section{Convexity}
${filler(3, 5)}
We show that $f(x) = x^2$ is convex for all real inputs, which the next section needs.
${filler(4, 5)}
`),
    find: "We show that $f(x) = x^2$ is convex for all",
    replace: "We prove that $f(x) = x^2 + 1$ is strictly convex for all",
    after: { marked: ["prove", "strictly"], unmarked: ["real", "inputs", "section"] },
    before: { marked: ["show"], unmarked: ["real", "inputs", "section"] },
  },
  {
    name: "display-equation-changed",
    what: "a changed display equation",
    text: doc(`\\section{Energy}
${filler(5, 5)}
The energy of the system is
\\begin{equation}\\label{eq:energy}
  E = m c^2 + \\frac{p^2}{2m},
\\end{equation}
where the second term is the kinetic part.
${filler(6, 5)}
`),
    find: "E = m c^2 + \\frac{p^2}{2m},",
    replace: "E = m c^2 + \\frac{p^2}{2m} + V(x),",
    after: { marked: ["V"], unmarked: ["energy", "kinetic", "where"] },
    before: { gap: ["", "where"], unmarked: ["energy", "kinetic", "where"] },
  },
  {
    name: "paragraph-deleted",
    what: "a deleted paragraph",
    text: doc(`\\section{Results}
${filler(7, 4)}

Unfortunately the first experiment failed because the cluster ran out of memory twice.

${filler(8, 4)}
`),
    find: "Unfortunately the first experiment failed because the cluster ran out of memory twice.\n\n",
    replace: "",
    // Right before the next paragraph's first word that counts ("A" is too short to tell on a page).
    after: { gap: ["", "proposal"] },
    before: { marked: ["Unfortunately", "experiment", "cluster", "memory", "twice"] },
  },
  {
    name: "reference-changed",
    what: "a changed \\ref",
    text: doc(`\\section{Introduction}\\label{sec:intro}
${filler(9, 4)}
\\section{Model}\\label{sec:model}
${filler(10, 3)} The details are as in Section~\\ref{sec:intro} and nowhere else.
${filler(11, 3)}
`),
    find: "Section~\\ref{sec:intro}",
    replace: "Section~\\ref{sec:model}",
    after: { marked: ["2"], unmarked: ["details", "nowhere", "Model"] },
    before: { marked: ["1"], unmarked: ["details", "nowhere", "Introduction"] },
  },
  {
    name: "label-renamed",
    what: "a renamed \\label, which typesets nothing",
    text: doc(`\\section{Introduction}\\label{sec:intro}
${filler(12, 4)}
\\section{Model}\\label{sec:model}
${filler(13, 4)}
`),
    find: "\\label{sec:model}",
    replace: "\\label{sec:the-model}",
    after: { gap: ["Model", "The"], unmarked: ["Model"] },
    before: { gap: ["Model", "The"], unmarked: ["Model"] },
  },
  {
    name: "macros-rendered-differently",
    what: "a change next to accents and macros the PDF renders differently",
    text: doc(`\\section{Related work}
${filler(14, 4)}
The \\tool{} tool, after Schr\\"odinger, Erd\\H{o}s and G\\"odel, reviews \\LaTeX{} papers with care.
${filler(15, 4)}
`),
    find: "reviews \\LaTeX{} papers with care",
    replace: "checks \\LaTeX{} papers with great care",
    after: { marked: ["checks", "great"], unmarked: ["papers", "Gödel"] },
    before: { marked: ["reviews"], unmarked: ["papers", "Gödel"] },
  },
  {
    name: "page-break",
    what: "a change in a paragraph that goes on over a page break",
    text: doc(`\\section{Long}
${filler(16, 46)}

${filler(17, 18)} The meticulously checked claim finally holds for every parameter set we tried.
${filler(18, 3)}
`),
    find: "The meticulously checked claim finally holds",
    replace: "The carefully verified claim finally holds",
    after: { marked: ["carefully", "verified"], unmarked: ["claim", "finally"], page: 2 },
    before: { marked: ["meticulously", "checked"], unmarked: ["claim", "finally"], page: 2 },
  },
  {
    name: "two-columns",
    what: "a change in the second column, the same words in the first",
    text: doc(
      `\\section{Left}
The shared sentence about review rounds appears in both columns here. ${filler(19, 34)}
\\section{Right}
${filler(20, 4)} The shared sentence about review rounds appears in both columns here. ${filler(21, 8)}
`,
      "\\documentclass[twocolumn]{article}",
    ),
    // Inserted (an item is the smallest edit): right after this.
    from: `${filler(20, 4)} The shared sentence about `,
    find: "",
    replace: "pending ",
    after: { marked: ["pending"], unmarked: ["Left"], right: true },
    before: { gap: ["about", "review"], right: true },
  },
  {
    name: "after-long-formula",
    what: "a change right after a long inline formula",
    text: doc(`\\section{Bounds}
${filler(22, 3)}
By the union bound, $\\Pr[\\mathsf{Bad}] \\le \\sum_{i=1}^{n} \\Pr[\\mathsf{Bad}_i] \\le n \\cdot \\max_{i} \\Pr[\\mathsf{Bad}_i] \\le n \\cdot 2^{-\\lambda} + \\mathsf{negl}(\\lambda) + \\frac{q_H^2}{2^{\\lambda}} + \\frac{q_S \\cdot q_H}{2^{\\lambda/2}} + \\epsilon_{\\mathsf{prf}} + \\epsilon_{\\mathsf{sig}}$, which is negligible for every efficient adversary.
${filler(23, 4)}
`),
    find: "which is negligible for every efficient adversary",
    replace: "which stays negligible for every efficient adversary",
    after: { marked: ["stays"], unmarked: ["negligible", "adversary"] },
    before: { marked: ["is"], unmarked: ["negligible", "adversary"] },
  },
  {
    name: "after-align",
    what: "a change in the sentence after an align environment",
    text: doc(`\\section{Encryption}
${filler(24, 4)}
The scheme computes
\\begin{align}
  \\mathsf{ct}_0 &= \\mathsf{Enc}(\\mathsf{pk}, m_0) + \\mathsf{noise}, \\\\
  \\mathsf{ct}_1 &= \\mathsf{Enc}(\\mathsf{pk}, m_1) + \\mathsf{noise}.
\\end{align}
Hence both ciphertexts look alike to the adversary.
${filler(25, 4)}
`),
    find: "Hence both ciphertexts look alike",
    replace: "Therefore both ciphertexts look alike",
    after: { marked: ["Therefore"], unmarked: ["ciphertexts", "alike"] },
    before: { marked: ["Hence"], unmarked: ["ciphertexts", "alike"] },
  },
];

export const TYPST_CASES: HighlightCase[] = [
  {
    name: "typst-repeated-passage",
    language: "typst",
    what: "the edited occurrence of a repeated phrase in Typst",
    text: `= Introduction

The system has a reliable estimate in this early account.

#pagebreak()
= Results

In the first experiment, the system has a reliable estimate for small samples.

In the second experiment, the system has a reliable estimate for large samples.
`,
    from: "In the second experiment",
    find: "reliable estimate",
    replace: "precise estimate",
    before: { page: 2, marked: ["reliable"], unmarked: ["second", "estimate", "large"] },
    after: { page: 2, marked: ["precise"], unmarked: ["second", "estimate", "large", "reliable"] },
  },
  {
    name: "typst-operand-order",
    language: "typst",
    what: "a Typst operand swap without marking adjacent prose",
    text: `= From the measurements

The equation $x - y$ describes the model. The remainder is unchanged.
`,
    find: "$x - y$",
    replace: "$y - x$",
    before: { marked: ["x", "y"], unmarked: ["equation", "describes", "remainder"] },
    after: { marked: ["x", "y"], unmarked: ["equation", "describes", "remainder"] },
  },
  {
    name: "typst-formula-reworked",
    language: "typst",
    what: "a displayed Typst formula changed, next to an unchanged paragraph with the same symbols",
    text: `= Estimates

Here $w$ is the weight, and the total follows from it.

$ T = sum_(i=1)^n w_i + c $

Below, the constant $c$ is small, and the weight $w$ stays fixed.
`,
    find: "w_i + c $",
    replace: "w_i dot z $",
    before: { only: ["+", "𝑐"], unmarked: ["weight", "total", "Below", "constant", "small", "fixed"] },
    after: { only: ["⋅", "𝑧"], unmarked: ["weight", "total", "Below", "constant", "small", "fixed"] },
  },
];

/** Where a case's change starts in its document. */
export function startOf(c: HighlightCase): number {
  const from = c.from === undefined ? 0 : c.text.indexOf(c.from);
  const at = c.find === "" && c.from !== undefined ? from + c.from.length : c.text.indexOf(c.find, from);
  if (at < 0 || (c.from !== undefined && !c.text.includes(c.from))) throw new Error(`${c.name}: '${c.find}' isn't in the document`);
  return at;
}
