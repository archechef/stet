import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig, validateConfig } from "../src/config.js";
import { LATEX } from "../src/lang/index.js";
import {
  detectEngine,
  detectRoot,
  documents,
  errorsOf,
  excerpt,
  LATEX_TYPESETTER,
  missingFiles,
  parseSynctex,
  plainWords,
  previewExtrasContainerfile,
  rootAdvice,
} from "../src/lang/latex-preview.js";
import {
  applyChanges,
  changeSpans,
  cropRegion,
  type DocumentPreviewResult,
  insideDir,
  MARKS_VERSION,
  PreviewBuilder,
  type PreviewRequest,
  readJson,
} from "../src/preview/builder.js";
import { containerArgs, DEFAULT_PREVIEW, detectPreviewEnv, runProgram } from "../src/preview/env.js";
import { changeMarks, findWords, findWordsIn, markRuns, normWord, parseWords, sameFormulaOrder, syncPoints, wordDiff } from "../src/preview/words.js";
import { sha256 } from "../src/text.js";
import { edit, git, PAPER, read, setup, write } from "./helpers.js";

/** The preview settings with LaTeX's own (`tex`, `texImage`, …), as a project has them. */
const PV = defaultConfig("main").preview;

describe("preview: the document", () => {
  it("finds the document to compile", () => {
    const doc = "\\documentclass{article}\n\\begin{document}\nx\n\\end{document}\n";
    expect(
      detectRoot(
        new Map([
          ["main.tex", doc],
          ["intro.tex", "Intro."],
        ]),
        null,
      ),
    ).toBe("main.tex");
    expect(
      detectRoot(
        new Map([
          ["paper.tex", doc],
          ["sections/a.tex", doc],
        ]),
        null,
      ),
    ).toBe("paper.tex");
    expect(
      detectRoot(
        new Map([
          ["a.tex", doc],
          ["b.tex", doc],
        ]),
        null,
      ),
    ).toBeNull(); // two candidates: ask
    expect(
      detectRoot(
        new Map([
          ["a.tex", doc],
          ["b.tex", doc],
        ]),
        "b.tex",
      ),
    ).toBe("b.tex");
    expect(detectRoot(new Map([["a.tex", doc]]), "missing.tex")).toBeNull();
  });

  it("picks the engine from a magic comment or the packages", () => {
    expect(detectEngine("% !TEX program = xelatex\n\\documentclass{article}")).toBe("xelatex");
    expect(detectEngine("%!TEX TS-program = LuaLaTeX\n")).toBe("lualatex");
    expect(detectEngine("\\usepackage[no-math]{fontspec}")).toBe("lualatex");
    expect(detectEngine("\\usepackage{amsmath}")).toBe("pdflatex");
  });
});

describe("preview: the region", () => {
  const out = `This is SyncTeX command line utility, version 1.5
SyncTeX result begin
Output:out.pdf
Page:2
x:150.0
y:300.0
h:133.7
v:300.0
W:343.7
H:6.9
before:
offset:0
middle:
after:
Output:out.pdf
Page:2
x:150.0
y:312.0
h:133.7
v:312.0
W:343.7
H:6.9
SyncTeX result end
`;

  it("reads SyncTeX's boxes", () => {
    expect(parseSynctex(out)).toEqual([
      { page: 2, h: 133.7, v: 300, W: 343.7, H: 6.9 },
      { page: 2, h: 133.7, v: 312, W: 343.7, H: 6.9 },
    ]);
    expect(parseSynctex("SyncTeX result begin\nSyncTeX result end\n")).toEqual([]);
  });

  it("shows the lines of the change across the page width, with context, inside the page", () => {
    const r = cropRegion(parseSynctex(out), { width: 612, height: 792 })!;
    expect(r.page).toBe(2);
    expect([r.x, r.w]).toEqual([0, 612]);
    expect(r.y).toBeLessThan(300 - 8);
    expect(r.y + r.h).toBeGreaterThan(312);
    const top = cropRegion([{ page: 1, h: 0, v: 10, W: 10, H: 7 }], { width: 612, height: 792 })!;
    expect(top.y).toBe(0);
    expect(top.h).toBeGreaterThanOrEqual(110);
    expect(cropRegion([], { width: 1, height: 1 })).toBeNull();
    // Boxes on another page than the first are left out.
    expect(
      cropRegion(
        [
          { page: 3, h: 0, v: 100, W: 1, H: 7 },
          { page: 4, h: 0, v: 700, W: 1, H: 7 },
        ],
        { width: 612, height: 792 },
      )!.h,
    ).toBeLessThan(300);
  });

  it("picks the error out of a LaTeX log", () => {
    const log = "This is pdfTeX\n(./main.tex\n./main.tex:5: Undefined control sequence.\nl.5 \\foo\n\nmore";
    expect(excerpt(log)).toMatch(/^\.\/main\.tex:5: Undefined control sequence\./);
  });
});

describe("preview: isolation", () => {
  it("runs builds in a container with no network, no privileges and a read-only TeX", () => {
    const env = {
      status: "ready" as const,
      isolation: "container" as const,
      message: "",
      bin: "/tl/2026/bin/x86_64-linux",
      mounts: [["/tl", "/tl"]] as [string, string][],
    };
    const tex = (e: typeof env | { status: "ready"; isolation: "container"; message: string; bin: string }) => LATEX_TYPESETTER.buildEnv(e, "/tmp", true);
    const a = containerArgs(env, "localhost/stet-preview:1", "/cache/abc/base/src", "stet-preview-1", ["latexmk", "main.tex"], tex(env));
    for (const flag of ["--rm", "--network=none", "--read-only", "--userns=keep-id", "--cap-drop=ALL", "--security-opt=no-new-privileges"])
      expect(a).toContain(flag);
    // Exactly two mounts: TeX read-only, the build folder.
    const vols = a.flatMap((x, i) => (x === "--volume" ? [a[i + 1]] : []));
    expect(vols).toEqual(["/tl:/tl:ro", "/cache/abc/base/src:/work"]);
    // With the image's own TeX (macOS): only the build folder is mounted.
    const ownEnv = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/usr/bin" };
    const own = containerArgs(ownEnv, "localhost/stet-preview-tex:1", "/w", "n", ["latexmk"], tex(ownEnv));
    expect(own.flatMap((x, i) => (x === "--volume" ? [own[i + 1]] : []))).toEqual(["/w:/work"]);
    // TeX may read and write only the build folder, and no shell escape.
    for (const v of ["openin_any=p", "openout_any=p", "shell_escape=f", "HOME=/tmp"]) expect(a).toContain(v);
    expect(a.slice(-3)).toEqual(["localhost/stet-preview:1", "latexmk", "main.tex"]);
  });

  it("says what is missing instead of installing anything", async () => {
    const path = process.env.PATH;
    process.env.PATH = "/nonexistent";
    try {
      // A container needs Podman first: the image can bring its own TeX. (No Podman here even if
      // the machine has one: CI runners often do.)
      const env = await detectPreviewEnv(PV, LATEX_TYPESETTER, { podman: null });
      expect(env.status).toBe("unavailable");
      // Each platform says what it needs: Podman, or (Windows, not supported yet) WSL2.
      expect(env.message).toMatch(process.platform === "win32" ? /Windows/ : /Podman/);
      expect(env.fix).toMatch(process.platform === "win32" ? /WSL2/ : /Install Podman/);
      // Without a container (the user's choice), their own TeX is needed.
      const proc = await detectPreviewEnv({ ...PV, isolation: "process" }, LATEX_TYPESETTER);
      expect(proc.message).toMatch(/latexmk/);
      expect(proc.fix).toMatch(/TeX Live/);
    } finally {
      process.env.PATH = path;
    }
    expect((await detectPreviewEnv({ ...PV, enabled: false }, LATEX_TYPESETTER)).message).toMatch(/switched off/);
  });

  it("accepts only safe settings", () => {
    const cfg = (pv: object) => validateConfig({ ...defaultConfig("main"), preview: { ...PV, ...pv } });
    expect(cfg({ rootFile: "paper/main.tex" }).preview.rootFile).toBe("paper/main.tex");
    for (const rootFile of ["../outside.tex", "/etc/main.tex", "-shell-escape.tex", "main.pdf", "a;b.tex"])
      expect(() => cfg({ rootFile })).toThrow(/preview.rootFile/);
    expect(() => cfg({ engine: "pdflatex -shell-escape" })).toThrow(/preview.engine/);
    expect(cfg({ engine: "lualatex" }).preview.engine).toBe("lualatex");
    // The engines are the language's (code quality report 6a517ae, language leaks): Typst has none of LaTeX's.
    const typst = (pv: object) => validateConfig({ ...defaultConfig("main"), language: "typst", preview: { ...PV, ...pv } });
    expect(typst({ engine: "auto" }).preview.engine).toBe("auto");
    expect(() => typst({ engine: "lualatex" })).toThrow(/preview.engine 'lualatex' \(auto\)/);
    expect(() => cfg({ isolation: "none" })).toThrow(/preview.isolation/);
    expect(() => cfg({ image: "x; rm -rf /" })).toThrow(/preview.image/);
    expect(() => cfg({ timeout: 0 })).toThrow(/preview.timeout/);
    expect(() => cfg({ tex: "mine" })).toThrow(/preview.tex/);
    expect(() => cfg({ texImage: "a b" })).toThrow(/preview.texImage/);
    expect(() => cfg({ texExtras: "yes" })).toThrow(/preview.texExtras/);
    expect(() => cfg({ texExtrasImage: "x;y" })).toThrow(/preview.texExtrasImage/);
    // Those four are LaTeX's own: its typesetter gives their defaults and checks them.
    expect(DEFAULT_PREVIEW).not.toHaveProperty("tex");
    expect(LATEX_TYPESETTER.settings?.defaults).toEqual({
      tex: "auto",
      texImage: "localhost/stet-preview-tex:1",
      texExtras: false,
      texExtrasImage: "localhost/stet-preview-tex-extra:1",
    });
  });
});

describe("preview: changes without a place on the page", () => {
  it("has no preview for changes outside .tex text, and says why when previews are unavailable", async () => {
    const { stet } = await setup({ "main.tex": PAPER, "refs.bib": "@misc{a, title={A}}\n" });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "refs.bib", "title={A}", "title={B}");
    write(wt, "notes.txt", "x\n");
    const { items } = await stet.submit("a", { title: "t" });
    for (const it of items) expect((await stet.preview(it.id)).status).toBe("no-spot");
    await expect(stet.preview("99.1")).rejects.toThrow(/Unknown item/);
  });
});

describe("preview: several changes at once", () => {
  const base = "\\begin{proof}\nA.\n\\end{proof}\nB.\n";
  const at = (s: string) => base.indexOf(s);
  const ch = (from: string, to: string, file = "main.tex") => ({
    file,
    baseText: base,
    eol: "lf" as const,
    range: { start: at(from), end: at(from) + from.length },
    newText: to,
  });

  it("applies the changes of a file together and finds the shown one in the result", () => {
    const r = applyChanges([ch("A.", "Proof text."), ch("\\begin{proof}\n", ""), ch("\\end{proof}\n", "")], 0)!;
    expect(r.files.get("main.tex")).toBe("Proof text.\nB.\n");
    expect(r.start).toBe(0);
    const s = applyChanges([ch("\\begin{proof}", "\\begin{proof}[Sketch]"), ch("B.", "C.")], 1)!;
    expect(s.files.get("main.tex")!.slice(s.start, s.start + 2)).toBe("C.");
    expect(applyChanges([ch("A.", "x"), ch("A.\n", "y")], 0)).toBeNull(); // overlapping
  });

  it("compares errors without their line numbers", () => {
    expect(
      errorsOf(
        "./main.tex:3344: LaTeX Error: \\begin{proof} on input line 3274 ended by \\end{document}.\n! Undefined control sequence.\nl.17 We conclude that the method is \\newword",
      ),
    ).toEqual([
      "LaTeX Error: \\begin{proof} on input line # ended by \\end{document}.",
      "Undefined control sequence. @ We conclude that the method is \\newword",
    ]);
    // The same message at two places is two errors.
    expect(new Set(errorsOf("! Undefined control sequence.\nl.3 a \\x\n! Undefined control sequence.\nl.9 b \\y")).size).toBe(2);
  });
});

describe("preview: missing packages", () => {
  it("names the files LaTeX couldn't find", () => {
    const log =
      "! LaTeX Error: File `dsfont.sty' not found.\nType X to quit or <RETURN> to proceed,\n! I can't find file `bbm.sty'.\n! LaTeX Error: File `dsfont.sty' not found.";
    expect(missingFiles(log)).toEqual(["dsfont.sty", "bbm.sty"]);
    expect(missingFiles("! Undefined control sequence.")).toEqual([]);
  });

  it("builds the extra fonts as a layer on the image with its own TeX", () => {
    const f = previewExtrasContainerfile("localhost/stet-preview-tex:1");
    expect(f).toMatch(/^FROM localhost\/stet-preview-tex:1$/m);
    expect(f).toMatch(/texlive-fonts-extra/);
    expect(PV.texExtras).toBe(false); // the small image unless the user agrees
  });
});

describe("preview: finding a change's words on the page", () => {
  const xhtml = (lines: string[][]) =>
    `<doc><page width="612" height="792"><flow><block>` +
    lines
      .map(
        (ws, k) =>
          `<line>` +
          ws.map((w, i) => `<word xMin="${100 + i * 40}" yMin="${100 + k * 12}" xMax="${130 + i * 40}" yMax="${110 + k * 12}">${w}</word>`).join("") +
          `</line>`,
      )
      .join("") +
    `</block></flow></page></doc>`;

  it("rebuilds lines around maths: a superscript, or a line's halves out of order", () => {
    const word = (t: string, x: number, y0: number, y1: number) => `<word xMin="${x}" yMin="${y0}" xMax="${x + 8}" yMax="${y1}">${t}</word>`;
    const xml =
      `<doc><page width="612" height="792"><flow><block>` +
      `<line>${word("first", 100, 100, 109)}${word("line", 140, 100, 109)}</line>` +
      `<line>${word("t", 190, 111, 117)}</line>` +
      `<line>${word("and", 160, 112, 121)}${word("more", 200, 112, 121)}</line>` +
      `<line>${word("X", 100, 112, 121)}${word("then", 120, 112, 121)}</line>` +
      `</block></flow></page></doc>`;
    expect(parseWords(xml, 1).map((x) => x.text)).toEqual(["first", "line", "X", "then", "and", "t", "more"]);
  });

  it("reads the words in order and joins a word hyphenated at a line end", () => {
    const w = parseWords(
      xhtml([
        ["Sentence", "one", "repre-"],
        ["sentation", "ends."],
      ]),
      3,
    );
    expect(w.map((x) => x.text)).toEqual(["Sentence", "one", "representation", "ends."]);
    expect(w[0]!.page).toBe(3);
  });

  it("turns LaTeX into the words it typesets", () => {
    expect(plainWords("We \\emph{study} the $x^2$ case~\\cite{knuth} of reviewing % a comment\nchanges.")).toEqual([
      "we",
      "study",
      "the",
      "case",
      "of",
      "reviewing",
      "changes",
    ]);
  });

  // The same sentence twice: only the context tells which one changed.
  const page = parseWords(
    xhtml([
      ["Sentence", "12", "says", "something", "about", "reviewing"],
      ["changes.", "Sentence", "13", "now", "SAYS", "SOMETHING"],
      ["NEW", "about", "reviewing", "changes.", "Sentence", "14"],
      ["says", "something", "about", "reviewing", "changes."],
    ]),
    1,
  );

  it("finds the changed words by their context, across lines", () => {
    const f = findWords(page, ["changes", "sentence", "13"], ["now", "says", "something", "new"], ["about", "reviewing"], 1)!;
    expect(f.map((w) => w.text)).toEqual(["now", "SAYS", "SOMETHING", "NEW"]);
    expect(new Set(f.map((w) => w.y0)).size).toBe(2); // two lines
  });

  it("finds a deletion by the words around it", () => {
    const f = findWords(page, ["sentence", "14"], [], ["says", "something"], 1)!;
    expect(f.map((w) => w.text)).toEqual(["14", "says"]);
  });

  it("finds a long change from its first word, not just its end", () => {
    // A paragraph of 150 words rewritten: matched by its first and last 20 words, in a stretch of the page as long as it.
    const target = Array.from({ length: 150 }, (_, k) => `word${k}`);
    const lines = [["before", "one", "two"], ...Array.from({ length: 15 }, (_, l) => target.slice(l * 10, l * 10 + 10)), ["after", "three", "four"]];
    const f = findWordsIn(parseWords(xhtml(lines), 1), ["before", "one", "two"], target, ["after", "three", "four"], 1)!;
    expect([f.words[0]!.text, f.before?.text, f.after?.text]).toEqual(["word0", "two", "after"]);
  });

  it("reads accents as the page has them (feedback 2026-12-07)", () => {
    expect(plainWords("Schr\\\"odinger, Erd\\H{o}s, G\\\"{o}del, Poincar\\'e, \\c{C}esar, Ces\\`aro, Ram\\'on, Stra\\ss e, H\\aa land")).toEqual(
      ["Schrödinger", "Erdős", "Gödel", "Poincaré", "Çesar", "Cesàro", "Ramón", "Straße", "Håland"].map(normWord),
    );
    expect(normWord("Erdős")).toBe("erdos");
    expect(normWord("ﬁnal")).toBe("final");
  });

  it("finds a change next to maths, which typesets as a word per symbol (feedback 2026-12-07)", () => {
    // "For x ∈ Z q , |U B(x)| 2 ≤ 1/δ(x), and ...": the change is "x ∈ Z q ,", all maths.
    const page = parseWords(
      xhtml([
        ["the", "largest", "possible", "damping", "of", "a", "single", "coefficient.", "Lemma", "1."],
        ["For", "x", "∈", "Z", "q", ",", "|", "UB(x)|", "b", "2", "≤", "1/δ(x),", "and"],
        ["|", "UB(⃗", "b", "c", ")|", "2", "≤", "1/δ(⃗c", ")", "for", "every", "vector", "⃗c", ".", "The", "next"],
      ]),
      1,
    );
    const f = findWordsIn(page, ["possible", "damping", "of", "single", "coefficient", "for"], [], ["and", "for", "every", "vector", "the", "next"], 1)!;
    expect([f.before?.text, f.after?.text]).toEqual(["For", "and"]);
  });

  it("reads a change's context from a paragraph's start, never from inside maths (feedback 2026-12-07)", () => {
    // 300 characters before the change fall inside `$…$`: read from there, the maths would be
    // taken for words and the words after it for maths.
    const formula = `$${"a_{1} + ".repeat(60)}b$`;
    const text = `Intro.\n\nWe bound ${formula} so the sum $s$ stays small for every input $i$ we tried here. The END.\n`;
    const start = text.indexOf("The END");
    expect(text.slice(0, start - 300).split("$").length).toBe(2); // the cut is inside the formula
    const req = { target: 0, changes: [{ file: "main.tex", baseText: text, eol: "lf" as const, range: { start, end: start + 7 }, newText: "Done" }] };
    const { before } = changeSpans(req, applyChanges(req.changes, 0)!);
    expect(plainWords(before[0]!.before).slice(-6)).toEqual(["small", "for", "every", "input", "we", "tried", "here"].slice(-6));
  });

  it("gives up when the words aren't there", () => {
    expect(findWords(page, ["lorem"], ["ipsum", "dolor"], ["amet"], 1)).toBeNull();
  });
});

describe("preview: marking the changed words", () => {
  const w = (text: string, x: number, y: number, page = 1) => ({ text, page, x0: x, y0: y, x1: x + 30, y1: y + 10 });
  const before = [w("we", 0, 0), w("study", 35, 0), w("the", 70, 0), w("problem.", 105, 0), w("It", 0, 12), w("scales.", 35, 12)];
  const after = [w("we", 0, 0), w("study", 35, 0), w("the", 70, 0), w("hard", 105, 0), w("TASK.", 140, 0), w("It", 0, 12), w("scales.", 35, 12)];

  it("marks inserted words in the new version and removed ones in the old", () => {
    const d = wordDiff(before, after);
    expect(d.inserted.map((x) => x.text)).toEqual(["hard", "TASK."]);
    expect(d.removed.map((x) => x.text)).toEqual(["problem."]);
    // A change of case is a change between two versions.
    expect(wordDiff([w("task", 0, 0)], [w("Task", 0, 0)]).inserted).toHaveLength(1);
  });

  it("compares words as typeset: punctuation counts, hyphens from reflowing don't", () => {
    // `k` → `k^2` before the equation number (2): the exponent is the change, not the number.
    const d = wordDiff([w("k.", 0, 0), w("(2)", 300, 0)], [w("k", 0, 0), w("2", 8, -3), w(".", 14, 0), w("(2)", 300, 0)]);
    expect(d.inserted.map((x) => x.text)).toEqual(["2"]);
    expect(wordDiff([w("However", 0, 0)], [w("However,", 0, 0)]).inserted).toHaveLength(1);
    expect(wordDiff([w("change-by-change", 0, 0)], [w("changeby-change", 0, 0)]).inserted).toHaveLength(0);
  });

  it("reads maths alike however the line is spaced or broken", () => {
    // pdftotext splits "p+i" by the spacing of the line.
    const spaced = wordDiff(
      [w("so", 0, 0), w("p+i", 20, 0), w("holds", 60, 0)],
      [w("so", 0, 0), w("p", 20, 0), w("+", 30, 0), w("i", 40, 0), w("holds", 60, 0)],
    );
    expect([spaced.inserted, spaced.removed]).toEqual([[], []]);
    // A formula that stays while the words around it change is not a change.
    const moved = wordDiff(
      [w("in", 0, 0), w("R", 10, 0), w("for", 20, 0), w("a", 40, 0), w("≥", 50, 0), w("0.", 60, 0), w("Let", 80, 0)],
      [w("for", 0, 0), w("every", 20, 0), w("a", 40, 0), w("≥", 50, 0), w("0.", 60, 0), w("Then", 80, 0)],
    );
    expect(moved.inserted.map((x) => x.text)).toEqual(["every", "Then"]);
    expect(moved.removed.map((x) => x.text)).toEqual(["in", "R", "Let"]);
  });

  it("marks operands swapped in a formula, as one word or in pieces (interop review v0.24.0)", () => {
    // `$x-y$` → `$y-x$`: the same symbols, so they compared equal and nothing was marked.
    const whole = wordDiff([w("so", 0, 0), w("x−y", 20, 0), w("holds", 60, 0)], [w("so", 0, 0), w("y−x", 20, 0), w("holds", 60, 0)]);
    expect(whole.inserted.map((x) => x.text)).toEqual(["y−x"]);
    expect(whole.removed.map((x) => x.text)).toEqual(["x−y"]);
    const pieces = wordDiff(
      [w("so", 0, 0), w("x", 20, 0), w("−", 30, 0), w("y", 40, 0), w("holds", 60, 0)],
      [w("so", 0, 0), w("y", 20, 0), w("−", 30, 0), w("x", 40, 0), w("holds", 60, 0)],
    );
    expect(pieces.inserted.map((x) => x.text)).toEqual(["y", "−", "x"]);
    expect(pieces.removed.map((x) => x.text)).toEqual(["x", "−", "y"]);
    // `a = b` → `b = a`, and a swap with the prose around it changed too.
    expect(wordDiff([w("a=b", 0, 0)], [w("b=a", 0, 0)]).inserted).toHaveLength(1);
    const reworded = wordDiff([w("so", 0, 0), w("x−y", 20, 0), w("holds", 60, 0)], [w("thus", 0, 0), w("y−x", 20, 0), w("holds", 60, 0)]);
    expect(reworded.inserted.map((x) => x.text)).toEqual(["thus", "y−x"]);
  });

  it("doesn't mark scripts only read in another order (interop review v0.24.0)", () => {
    // `x_i^2` read "x 2 i" in one version and "x i 2" in the other; `Σ_(i=1)^n` with its limits swapped.
    const scripts = wordDiff(
      [w("so", 0, 0), w("x", 20, 0), w("2", 26, -4), w("i", 26, 4), w("holds", 60, 0)],
      [w("so", 0, 0), w("x", 20, 0), w("i", 26, 4), w("2", 26, -4), w("holds", 60, 0)],
    );
    expect([scripts.inserted, scripts.removed]).toEqual([[], []]);
    const sum = wordDiff(
      [w("so", 0, 0), w("∑", 20, 0), w("n", 22, -8), w("i=1", 22, 8), w("holds", 60, 0)],
      [w("so", 0, 0), w("∑", 20, 0), w("i=1", 22, 8), w("n", 22, -8), w("holds", 60, 0)],
    );
    expect([sum.inserted, sum.removed]).toEqual([[], []]);
    expect(sameFormulaOrder(["x", "2", "i"], ["x", "i", "2"])).toBe(true);
    expect(sameFormulaOrder(["x", "−", "y"], ["y", "−", "x"])).toBe(false);
  });

  describe("only where the changes are", () => {
    // "By (2) the bound holds. We add a NEW sentence here. See (3)." with (2)→(3) renumbered far off.
    const words = ["By", "(3)", "the", "bound", "holds.", "We", "add", "a", "NEW", "sentence", "here.", "See", "(4)."].map((t, i) => w(t, i * 40, 0));
    const differ = [words[1]!, words[8]!, words[12]!];
    const at = (...i: number[]) => i.map((k) => words[k]!);

    it("marks the differences between the context around a change, not consequences elsewhere", () => {
      const m = changeMarks(words, differ, [{ words: at(5, 6, 7, 8, 9, 10), around: false, before: words[4]!, after: words[11]! }]);
      expect(m.map((x) => x.text)).toEqual(["NEW"]);
    });

    it("marks a change the editor shows whole, but nothing next to it that didn't change", () => {
      const m = changeMarks(words, differ, [{ words: at(6, 7, 8), around: false, before: words[4]!, after: words[11]!, whole: true }]);
      expect(m.map((x) => x.text)).toEqual(["add", "a", "NEW"]);
    });

    it("marks a context word that differs (punctuation added to it)", () => {
      const m = changeMarks(words, [words[4]!], [{ words: at(4, 5), around: true, before: words[4]!, after: words[5]! }]);
      expect(m.map((x) => x.text)).toEqual(["holds."]);
    });

    it("marks every difference when no change could be found on the page", () => {
      expect(changeMarks(words, differ, [])).toEqual(differ);
    });
  });

  it("joins neighbouring marked words on a line, not across lines", () => {
    expect(markRuns([w("hard", 105, 0), w("TASK.", 140, 0)])).toEqual([{ x0: 105, y0: 0, x1: 170, y1: 10 }]);
    expect(markRuns([w("end", 140, 0), w("start", 0, 12)])).toHaveLength(2);
  });
});

describe("isolation and the image cache (security review 2026-11-19)", () => {
  it("runs previews only in the user's image, with limits, and never downloads one", () => {
    const env = {
      status: "ready" as const,
      isolation: "container" as const,
      message: "",
      bin: "/tl/bin",
      mounts: [["/tl", "/tl"]] as [string, string][],
      memoryLimit: true,
    };
    const args = containerArgs(env, "localhost/stet-preview:1", "/w", "n", ["latexmk"]);
    expect(args).toContain("--pull=never");
    expect(args.join(" ")).toMatch(/--ulimit fsize=\d+:\d+/);
    expect(args.join(" ")).toMatch(/--ulimit nofile=\d+:\d+/);
    expect(args).toContain("--memory=2g");
    expect(containerArgs({ ...env, memoryLimit: false }, "i", "/w", "n", ["x"])).not.toContain("--memory=2g");
  });

  it("trusts preview images only in the change's own cache folder, and only real commit names", async () => {
    expect(insideDir("/c/abc/items/1.1-x/after.png", "/c/abc/items/1.1-x")).toBe(true);
    expect(insideDir("/home/me/.ssh/id_ed25519", "/c/abc/items/1.1-x")).toBe(false);
    expect(insideDir("/c/abc/items/1.1-x/../../x.png", "/c/abc/items/1.1-x")).toBe(false);
    const { stet } = await setup({ "main.tex": PAPER });
    const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, LATEX);
    const req = {
      base: "../../../../tmp",
      key: "1.1-abc",
      target: 0,
      changes: [{ file: "main.tex", baseText: PAPER, eol: "lf" as const, range: { start: 0, end: 1 }, newText: "x" }],
    };
    expect((await b.preview(req)).status).toBe("unavailable");
    expect((await b.preview({ ...req, base: "a".repeat(40), key: "../x" })).status).toBe("unavailable");
  });
});

describe("the document to compile", () => {
  it("a file named with a leading '-' is never taken as the document to compile (security report 5e4c6af, S18)", () => {
    const doc = "\\documentclass{article}\n\\begin{document}x\\end{document}\n";
    expect(detectRoot(new Map([["-pvc.tex", doc]]), null)).toBeNull();
    expect(detectRoot(new Map([["paper.tex", doc]]), null)).toBe("paper.tex");
  });
});

describe("preview: the document a change is in, in a project with several (feedback 2026-12-04)", () => {
  const DOC = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
  /** A research repository: a paper in a subfolder, notes at the top, reports with their own sections. */
  const project = () =>
    new Map([
      ["paper/paper.tex", DOC("\\input{sections/introduction}\n\\input{appendices/appendix}")],
      ["paper/paper-preamble.tex", "% !TEX root = paper.tex\n\\usepackage{amsmath}\n"],
      ["paper/sections/introduction.tex", "% !TEX root = ../paper.tex\nWe study assumptions.\n"],
      ["paper/appendices/appendix.tex", "% !TEX root = ../paper.tex\nMore.\n"],
      ["notes.tex", DOC("Notes.")],
      ["literature.tex", DOC("Literature.")],
      ["reports/circular/main.tex", DOC("\\input{sections/01-intro}")],
      ["reports/circular/sections/01-intro.tex", "Circular intro, no comment.\n"],
      ["reports/other/main.tex", DOC("\\subfile{parts/x}")],
      ["reports/other/parts/x.tex", "Another.\n"],
      ["preamble/macros.tex", "\\newcommand{\\R}{\\mathbb{R}}\n"],
      ["shared/defs.tex", "Shared.\n"],
      ["a.tex", DOC("\\input{shared/defs}")],
      ["b.tex", DOC("\\input{shared/defs}")],
    ]);

  it("takes the document a `% !TEX root` comment names, relative to the file", () => {
    expect(detectRoot(project(), null, "paper/sections/introduction.tex")).toBe("paper/paper.tex");
    expect(detectRoot(project(), null, "paper/paper-preamble.tex")).toBe("paper/paper.tex");
    // Followed when the file it names names another; spelled without .tex, or in another case.
    const f = project();
    f.set("paper/sections/sub.tex", "%!tex root=introduction\nSub.\n");
    expect(detectRoot(f, null, "paper/sections/sub.tex")).toBe("paper/paper.tex");
    // Even over the project's configured document.
    expect(detectRoot(project(), "notes.tex", "paper/appendices/appendix.tex")).toBe("paper/paper.tex");
  });

  it("takes the file itself when it is a document, and the one document that reads it", () => {
    expect(detectRoot(project(), null, "notes.tex")).toBe("notes.tex");
    expect(detectRoot(project(), "notes.tex", "literature.tex")).toBe("literature.tex");
    expect(detectRoot(project(), null, "reports/circular/sections/01-intro.tex")).toBe("reports/circular/main.tex");
    expect(detectRoot(project(), null, "reports/other/parts/x.tex")).toBe("reports/other/main.tex");
  });

  it("asks when several documents read the file, unless the configured one is among them", () => {
    expect(detectRoot(project(), null, "shared/defs.tex")).toBeNull();
    expect(documents(project(), "shared/defs.tex")).toEqual(["a.tex", "b.tex"]);
    expect(detectRoot(project(), "b.tex", "shared/defs.tex")).toBe("b.tex");
  });

  it("falls back to the configured document, then main.tex or the one top-level document, for a file no document reads", () => {
    expect(detectRoot(project(), "notes.tex", "preamble/macros.tex")).toBe("notes.tex");
    expect(detectRoot(project(), null, "preamble/macros.tex")).toBeNull();
    expect(documents(project(), "preamble/macros.tex")).toEqual([]); // nothing includes it
    expect(documents(project())).toHaveLength(7); // every document, to choose from
  });

  it("ignores a comment naming a file outside the project or missing, and never takes a name starting with '-'", () => {
    const f = project();
    f.set("reports/circular/sections/01-intro.tex", "% !TEX root = ../../../../etc/passwd\nText.\n");
    expect(detectRoot(f, null, "reports/circular/sections/01-intro.tex")).toBe("reports/circular/main.tex");
    f.set("reports/circular/sections/01-intro.tex", "% !TEX root = missing.tex\nText.\n");
    expect(detectRoot(f, null, "reports/circular/sections/01-intro.tex")).toBe("reports/circular/main.tex");
    f.set("x/-evil.tex", DOC("x"));
    f.set("x/part.tex", "% !TEX root = -evil.tex\n");
    expect(detectRoot(f, null, "x/part.tex")).toBeNull();
    expect(detectRoot(f, null, "x/-evil.tex")).toBeNull();
    expect(documents(f)).not.toContain("x/-evil.tex");
  });

  it("doesn't count a commented-out \\input", () => {
    const f = new Map([
      ["main.tex", DOC("% \\input{old}")],
      ["thesis.tex", DOC("\\input{old}")],
      ["old.tex", "Old.\n"],
    ]);
    expect(detectRoot(f, null, "old.tex")).toBe("thesis.tex");
  });

  it("says how to name the document in the file, with the path from it to the nearest candidate", () => {
    expect(rootAdvice("paper/sections/x.tex", ["paper/paper.tex", "notes.tex"])).toMatch(/top of paper\/sections\/x\.tex.*% !TEX root = \.\.\/paper\.tex$/);
    expect(rootAdvice("x.tex", [])).toMatch(/% !TEX root = main\.tex$/);
  });

  it("compiles in the document's folder, its PDF there", () => {
    expect(LATEX_TYPESETTER.outputs("main.tex")).toEqual(["stet-build/main.pdf", "stet-build/main.synctex.gz"]);
    expect(LATEX_TYPESETTER.outputs("paper/paper.tex")).toEqual(["paper/stet-build/paper.pdf", "paper/stet-build/paper.synctex.gz"]);
  });

  it("refuses a configured document whose name starts with '-', in a folder too", () => {
    const cfg = defaultConfig("main");
    expect(() => validateConfig({ ...cfg, preview: { ...cfg.preview, rootFile: "paper/-x.tex" } })).toThrow(/rootFile/);
    expect(validateConfig({ ...cfg, preview: { ...cfg.preview, rootFile: "paper/paper.tex" } }).preview.rootFile).toBe("paper/paper.tex");
  });
});

describe("the preview builder and the typesetter it is given (core profile review db49f7d, 1–4)", () => {
  const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
  /** A typesetter that compiles in JavaScript: its PDF in `out/`, and every change without a place on the page. */
  const demo = (seen: Map<string, string>[] = [], root: string | null = "src/main.demo") => ({
    ...LATEX,
    typesetter: {
      ...LATEX.typesetter!,
      source: /^src\/[^/]*\.demo$/,
      detectRoot: (files: Map<string, string>) => {
        seen.push(files);
        return root;
      },
      compile: async (_run: unknown, work: string) => {
        const { mkdir, writeFile } = await import("node:fs/promises");
        await mkdir(join(work, "out"), { recursive: true });
        await writeFile(join(work, "out", "main.pdf"), "%PDF-1.4\n");
        return { pdf: join(work, "out", "main.pdf"), log: "" };
      },
      noSpot: () => true,
    },
  });
  const request = (base: string) => ({
    base,
    key: "1.1-abc",
    target: 0,
    changes: [{ file: "src/main.demo", baseText: "Hello.\n", eol: "lf" as const, range: { start: 0, end: 5 }, newText: "Hi" }],
  });

  it("matches the source pattern against the path from the top, and keeps the PDF where the typesetter put it", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, "src/main.demo": "Hello.\n", "notes/x.demo": "No.\n" });
    const base = git(repo, "rev-parse", "HEAD");
    const seen: Map<string, string>[] = [];
    const root = join(stet.store.root, "previews");
    const b = new PreviewBuilder(stet.repo, root, PV, ready, demo(seen), "ab12");
    expect((await b.preview(request(base))).status).toBe("no-spot");
    expect([...seen[0]!.keys()]).toEqual(["src/main.demo"]);
    const { readFileSync, existsSync } = await import("node:fs");
    const doc = `base-${sha256("src/main.demo").slice(0, 12)}`;
    const build = JSON.parse(readFileSync(join(root, `${base}-ab12`, doc, "build.json"), "utf8"));
    expect(build.pdf).toBe("out/main.pdf");
    expect(existsSync(join(root, `${base}-ab12`, doc, "src", build.pdf))).toBe(true);
  });

  it("never takes another identity's build for its own", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, "src/main.demo": "Hello.\n" });
    const base = git(repo, "rev-parse", "HEAD");
    const root = join(stet.store.root, "previews");
    expect((await new PreviewBuilder(stet.repo, root, PV, ready, demo(), "ab12").preview(request(base))).status).toBe("no-spot");
    // Another profile (or root, or engine): its own build, which here finds no document.
    const seen: Map<string, string>[] = [];
    const other = await new PreviewBuilder(stet.repo, root, PV, ready, demo(seen, null), "cd34").preview(request(base));
    expect(other.status).toBe("unavailable");
    expect(seen).toHaveLength(1);
  });

  it("builds a preview cached with older marks again, not showing its unmarked page (feedback 2026-12-07)", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, "src/main.demo": "Hello.\n" });
    const base = git(repo, "rev-parse", "HEAD");
    const root = join(stet.store.root, "previews");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const itemDir = join(root, `${base}-ab12`, "items", `1.1-abc-${sha256("src/main.demo").slice(0, 12)}`);
    mkdirSync(itemDir, { recursive: true });
    const cache = (extra: object) =>
      writeFileSync(
        join(itemDir, "result.json"),
        JSON.stringify({ status: "ready", before: null, after: { file: join(itemDir, "after.png"), page: 1 }, ...extra }),
      );
    // The demo typesetter places no change: built again, the preview says so.
    cache({});
    expect((await new PreviewBuilder(stet.repo, root, PV, ready, demo(), "ab12").preview(request(base))).status).toBe("no-spot");
    cache({ marksVersion: MARKS_VERSION });
    expect((await new PreviewBuilder(stet.repo, root, PV, ready, demo(), "ab12").preview(request(base))).status).toBe("ready");
  });

  it("follows a change of the project's language on the same service", async () => {
    const { stet, repo } = await setup({ "main.typ": "= Intro\nHello world.\n", "README.md": "# Read me\n" });
    await stet.setLanguage("markdown");
    expect((await stet.previewStatus()).status).toBe("unavailable");
    await stet.setLanguage("typst");
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.typ", "Hello world.", "Hello there.");
    const { items } = await stet.submit("a", { title: "t" });
    // Typst's own answer (no Typst here), not Markdown's builder.
    const r = await stet.preview(items[0]!.id);
    expect(r.status).not.toBe("no-spot");
    expect(r.status === "unavailable" || r.status === "failed" || r.status === "ready").toBe(true);
    void repo;
  });
});

describe("what a preview builds with: the changes accepted with it, in any file (core profile review db49f7d, 6)", () => {
  /** The requests a preview makes; `compiles`: which build without errors (all, unless said). */
  const capture = async (run: () => Promise<unknown>, compiles = (_: PreviewRequest) => true) => {
    const { vi } = await import("vitest");
    const seen: PreviewRequest[] = [];
    const spy = vi.spyOn(PreviewBuilder.prototype, "preview").mockImplementation(async (req) => {
      seen.push(req);
      return compiles(req)
        ? { status: "ready", before: null, after: { file: "/x/after.png", page: 1 } }
        : { status: "failed", cause: "change", message: "Undefined citation.", log: "" };
    });
    try {
      return { result: await run(), seen };
    } finally {
      spy.mockRestore();
    }
  };

  it("takes along an added chapter, and an added figure's bytes (feedback 2026-12-07)", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "chapters/discussion.tex", "\\section{Discussion}\nIt works.\n");
    write(wt, "figs/plot.pdf", "%PDF-1.4\n\u0000binary\n");
    edit(wt, "main.tex", "\\end{document}", "\\input{chapters/discussion}\n\\includegraphics[width=3cm]{figs/plot}\n\\end{document}");
    const r = await stet.submit("a", { title: "t" });
    const main = r.items.find((i) => i.file === "main.tex")!;
    const { result, seen } = await capture(() => stet.preview(main.id));
    // The figure was left out ("a preview can't include changes to binary files"), and a
    // document showing it didn't compile: it goes in as its blob, written byte for byte.
    const fig = r.items.find((i) => i.file === "figs/plot.pdf")!;
    const files = seen.at(-1)!.files!;
    expect(files).toContainEqual({ file: "chapters/discussion.tex", text: "\\section{Discussion}\nIt works.\n", eol: "lf" });
    expect(files).toContainEqual({ file: "figs/plot.pdf", text: null, eol: "lf", blob: fig.newBlob });
    expect((result as { note?: string }).note ?? "").not.toMatch(/binary/);
  });

  it("writes a binary file's bytes into the build, and replaces a renamed one (feedback 2026-12-07)", async () => {
    const DOC = "\\documentclass{article}\n\\begin{document}\nText.\n\\end{document}\n";
    const { stet, repo } = await setup({ "main.tex": DOC });
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10, 0x0a]);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(repo, "old.png"), bytes);
    git(repo, "add", "old.png");
    git(repo, "commit", "-qm", "figure");
    const base = git(repo, "rev-parse", "HEAD");
    const blob = git(repo, "rev-parse", "HEAD:old.png");
    const seenFiles: Record<string, Buffer | null>[] = [];
    const { readFile } = await import("node:fs/promises");
    const ts = {
      ...LATEX.typesetter!,
      compile: async (_run: unknown, work: string) => {
        const at = async (f: string) => readFile(join(work, f)).catch(() => null);
        seenFiles.push({ "old.png": await at("old.png"), "figs/new.png": await at("figs/new.png") });
        // The base compiles; the changed document is what's looked at.
        if (seenFiles.length > 1) return { pdf: null, log: "" };
        const { mkdir, writeFile } = await import("node:fs/promises");
        await mkdir(join(work, "out"), { recursive: true });
        await writeFile(join(work, "out", "x.pdf"), "%PDF-1.4\n");
        return { pdf: join(work, "out", "x.pdf"), log: "" };
      },
    };
    const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, { ...LATEX, typesetter: ts }, "ab");
    await b.preview({
      base,
      key: "1.1-a",
      target: 0,
      changes: [{ file: "main.tex", baseText: DOC, eol: "lf", range: { start: 41, end: 46 }, newText: "Words." }],
      files: [
        { file: "old.png", text: null, eol: "lf" },
        { file: "figs/new.png", text: null, eol: "lf", blob },
      ],
    });
    expect(seenFiles).toEqual([
      { "old.png": bytes, "figs/new.png": null },
      { "old.png": null, "figs/new.png": bytes },
    ]);
    // Only a blob id is taken.
    const bad = await b
      .preview({
        base,
        key: "1.2-a",
        target: 0,
        changes: [{ file: "main.tex", baseText: DOC, eol: "lf", range: { start: 41, end: 46 }, newText: "Other." }],
        files: [{ file: "x.png", text: null, eol: "lf", blob: "HEAD:old.png" }],
      })
      .catch((e: Error) => e);
    expect(String(bad)).toMatch(/Not a blob id/);
  });

  it("builds a failed preview again on a retry, not before, and only what failed (interop review v0.24.0)", async () => {
    const DOC = "\\documentclass{article}\n\\begin{document}\nText.\n\\end{document}\n";
    const { stet, repo } = await setup({ "main.tex": DOC });
    const base = git(repo, "rev-parse", "HEAD");
    // What is installed: the base needs `pkg`, the changed document `more`.
    const installed = new Set<string>();
    const built: string[] = [];
    const { readFile, mkdir, writeFile } = await import("node:fs/promises");
    const ts = {
      ...LATEX.typesetter!,
      compile: async (_run: unknown, work: string) => {
        const which = (await readFile(join(work, "main.tex"), "utf8")).includes("Words.") ? "doc" : "base";
        built.push(which);
        const needs = which === "base" ? "pkg" : "more";
        if (!installed.has(needs)) return { pdf: null, log: `! LaTeX Error: File \`${needs}.sty' not found.\n` };
        await mkdir(join(work, "out"), { recursive: true });
        await writeFile(join(work, "out", "x.pdf"), "%PDF-1.4\n");
        return { pdf: join(work, "out", "x.pdf"), log: "" };
      },
    };
    const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
    // A new builder each time: as a new window, or the next CLI run, would make.
    const builder = () => new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, { ...LATEX, typesetter: ts }, "ab");
    const req = {
      base,
      key: "1.1-a",
      target: 0,
      changes: [{ file: "main.tex", baseText: DOC, eol: "lf" as const, range: { start: 41, end: 46 }, newText: "Words." }],
    };
    // A retry after everything built so far (the service allows a second for file times).
    const later = () => Date.now() + 1000;
    const first = await builder().preview(req);
    expect(first).toMatchObject({ status: "failed", cause: "base" });
    expect(built).toEqual(["base"]);
    // Installed since: opened again, the failure is kept; tried again, the base is built again.
    installed.add("pkg");
    expect(await builder().preview(req)).toMatchObject({ status: "failed", cause: "base" });
    expect(built).toEqual(["base"]);
    const second = await builder().preview(req, { retry: later() });
    expect(second).toMatchObject({ status: "failed", cause: "change" });
    expect(built).toEqual(["base", "base", "doc"]);
    // The base built now is kept on the next retry; the changed document that failed is built again.
    installed.add("more");
    await builder().preview(req, { retry: later() });
    expect(built).toEqual(["base", "base", "doc", "doc"]);
    // Nothing failed any more: a retry builds nothing.
    const after = await builder().preview(req);
    expect(after.status === "failed").toBe(false);
    await builder().preview(req, { retry: later() });
    expect(built).toEqual(["base", "base", "doc", "doc"]);
  });

  it("takes along a bibliography entry a citation needs", async () => {
    const bib = "@article{old,\n  title = {Old},\n  year = {2020},\n}\n";
    const { stet } = await setup({ "main.tex": PAPER.replace("holds.", "holds~\\cite{old}."), "refs.bib": bib });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "refs.bib", "@article{old,", "@article{fresh,");
    edit(wt, "main.tex", "\\cite{old}", "\\cite{fresh}");
    const r = await stet.submit("a", { title: "t" });
    const cite = r.items.find((i) => i.file === "main.tex")!;
    expect(r.groups.some((g) => g.kind === "linked" && g.items.includes(cite.id))).toBe(true);
    // Its own part may be accepted alone, so it is tried alone first; the entry comes with its round.
    const { result, seen } = await capture(
      () => stet.preview(cite.id),
      (req) => req.changes.some((c) => c.file === "refs.bib"),
    );
    expect(result).toMatchObject({ status: "ready" });
    expect(
      seen
        .at(-1)!
        .changes.map((c) => c.file)
        .sort(),
    ).toEqual(["main.tex", "refs.bib"]);
  });

  it("builds each change in its own document: one build per document, the file's folder and comment followed", async () => {
    const DOC = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const files = {
      "paper/paper.tex": DOC("\\input{sections/intro}"),
      "paper/sections/intro.tex": "% !TEX root = ../paper.tex\nIntro.\n",
      "notes.tex": DOC("Notes."),
      "shared.tex": "Shared.\n",
      "a.tex": DOC("\\input{shared}"),
    };
    const { stet, repo } = await setup(files);
    const base = git(repo, "rev-parse", "HEAD");
    const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
    const compiled: string[] = [];
    const { mkdir, writeFile } = await import("node:fs/promises");
    const ts = {
      ...LATEX.typesetter!,
      compile: async (_run: unknown, work: string, root: string) => {
        compiled.push(root);
        await mkdir(join(work, "out"), { recursive: true });
        await writeFile(join(work, "out", "x.pdf"), "%PDF-1.4\n");
        return { pdf: join(work, "out", "x.pdf"), log: "" };
      },
      noSpot: () => true,
    };
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, { ...LATEX, typesetter: ts }, "ab");
    const req = (file: string, key: string) => ({
      base,
      key,
      target: 0,
      changes: [{ file, baseText: (files as Record<string, string>)[file]!, eol: "lf" as const, range: { start: 0, end: 0 }, newText: "%" }],
    });
    expect((await b.preview(req("paper/sections/intro.tex", "1.1-a"))).status).toBe("no-spot");
    expect((await b.preview(req("notes.tex", "1.2-a"))).status).toBe("no-spot");
    expect((await b.preview(req("paper/paper.tex", "1.3-a"))).status).toBe("no-spot"); // the paper's build again
    expect(compiled).toEqual(["paper/paper.tex", "notes.tex"]);
    // Read by a.tex only: that one.
    expect((await b.preview(req("shared.tex", "1.4-a"))).status).toBe("no-spot");
    expect(compiled.at(-1)).toBe("a.tex");
  });

  it("says which file it can't place, with the documents to choose from; and follows a root comment the reviewer just added", async () => {
    const DOC = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const { stet, repo } = await setup({ "x/paper.tex": DOC("\\input{y}"), "x/report.tex": DOC("\\input{y}"), "x/y.tex": "Text.\n" });
    const base = git(repo, "rev-parse", "HEAD");
    const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
    const compiled: string[] = [];
    const ts = {
      ...LATEX.typesetter!,
      compile: async (_run: unknown, _work: string, root: string) => {
        compiled.push(root);
        return { pdf: null, log: "" };
      },
    };
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, { ...LATEX, typesetter: ts }, "ab");
    const req = {
      base,
      key: "1.1-a",
      target: 0,
      changes: [{ file: "x/y.tex", baseText: "Text.\n", eol: "lf" as const, range: { start: 0, end: 4 }, newText: "Words" }],
    };
    const r = await b.preview(req);
    expect(r).toMatchObject({ status: "unavailable", file: "x/y.tex", documents: ["x/paper.tex", "x/report.tex"] });
    expect(r.status === "unavailable" && r.message).toMatch(
      /can't tell which document x\/y\.tex belongs to.*2 documents include it \(x\/paper\.tex, x\/report\.tex\)/,
    );
    expect(r.status === "unavailable" && r.fix).toMatch(/top of x\/y\.tex.*% !TEX root = paper\.tex.*Choose document…/s);
    expect(compiled).toEqual([]);
    // Not kept: the line added in the reviewer's copy counts at once.
    const again = await b.preview({ ...req, current: "% !TEX root = report.tex\nText.\n" });
    expect(again.status).toBe("failed");
    expect(compiled).toEqual(["x/report.tex"]);
  });

  it("says when no document includes the file, offering every document", async () => {
    const DOC = `\\documentclass{article}\n\\begin{document}\nText.\n\\end{document}\n`;
    const { stet, repo } = await setup({ "paper.tex": DOC, "report.tex": DOC, "loose.tex": "Loose.\n" });
    const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, LATEX, "ab");
    const r = await b.preview({
      base: git(repo, "rev-parse", "HEAD"),
      key: "1.1-a",
      target: 0,
      changes: [{ file: "loose.tex", baseText: "Loose.\n", eol: "lf" as const, range: { start: 0, end: 5 }, newText: "Free" }],
    });
    expect(r).toMatchObject({ status: "unavailable", file: "loose.tex", documents: ["paper.tex", "report.tex"] });
    expect(r.status === "unavailable" && r.message).toMatch(/None of the project's 2 documents includes it \(paper\.tex, report\.tex\)/);
  });

  it("keeps the document the reviewer chooses for the project, only a source file that is there", async () => {
    const { stet } = await setup({ "main.tex": PAPER, "notes.tex": PAPER, "refs.bib": "@misc{a}\n" });
    await expect(stet.setPreviewRoot("refs.bib")).rejects.toThrow(/isn't one of the document's \.tex files/);
    await expect(stet.setPreviewRoot("missing.tex")).rejects.toThrow(/isn't in the project/);
    await stet.setPreviewRoot("notes.tex");
    expect((await stet.config()).preview.rootFile).toBe("notes.tex");
    await stet.setPreviewRoot(null);
    expect((await stet.config()).preview.rootFile).toBeNull();
  });

  it("applies whole files in the build: added, deleted", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, "old.tex": "Old.\n" });
    const base = git(repo, "rev-parse", "HEAD");
    const ready = { status: "ready" as const, isolation: "container" as const, message: "", bin: "/tl/bin", mounts: [["/tl", "/tl"]] as [string, string][] };
    const { existsSync, readFileSync } = await import("node:fs");
    const { mkdir, writeFile } = await import("node:fs/promises");
    const trees: { added: string | null; old: boolean }[] = [];
    const ts = {
      ...LATEX.typesetter!,
      detectRoot: () => "main.tex",
      compile: async (_run: unknown, work: string) => {
        trees.push({
          added: existsSync(join(work, "ch/new.tex")) ? readFileSync(join(work, "ch/new.tex"), "utf8") : null,
          old: existsSync(join(work, "old.tex")),
        });
        await mkdir(join(work, "stet-build"), { recursive: true });
        await writeFile(join(work, "stet-build", "main.pdf"), "%PDF-1.4\n");
        return { pdf: join(work, "stet-build", "main.pdf"), log: "" };
      },
      noSpot: () => false,
      locate: async () => null,
    };
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, { ...LATEX, typesetter: ts }, "ab");
    const r = await b.preview({
      base,
      key: "1.1-x",
      target: 0,
      changes: [{ file: "main.tex", baseText: PAPER, eol: "lf", range: { start: 0, end: 0 }, newText: "%" }],
      files: [
        { file: "ch/new.tex", text: "New.\n", eol: "crlf" },
        { file: "old.tex", text: null, eol: "lf" },
      ],
    });
    expect(r.status).toBe("no-spot");
    expect(trees).toEqual([
      { added: null, old: true },
      { added: "New.\r\n", old: false },
    ]);
  });
});

describe("what the profiles tell the front ends (core profile review db49f7d, 9)", () => {
  it("prepares Markdown for rendering, and names the setup actions with their texts", async () => {
    const { MARKDOWN, TYPST } = await import("../src/lang/index.js");
    expect(MARKDOWN.renderSource?.("A.\n\nB.\n", 0, 1, "C").after).toBe("C.\n");
    expect(LATEX.typesetter!.setupActions?.map((a) => a.id)).toEqual(["extras"]);
    expect(TYPST.typesetter!.setupActions ?? []).toEqual([]);
  });

  it("refuses an action the project's typesetter doesn't have, without building anything", async () => {
    const { stet } = await setup({ "main.typ": "= Intro\nHello.\n" });
    await stet.setLanguage("typst");
    expect(await stet.previewSetupActions()).toEqual([]);
    const r = await stet.setupPreview({ extras: true });
    expect(r.ok).toBe(false);
    expect(r.log).toBe("Typst previews have nothing to set up as 'extras'.");
  });
});

describe("preview: what a broken run or cache leaves (release readiness 0d3e305)", () => {
  it("stops a program that writes more output than Stet keeps", async () => {
    const r = await runProgram(process.execPath, ["-e", "process.stdout.write('x'.repeat(1 << 20))"], { maxOutput: 64 * 1024 });
    expect(r.code).toBe(-1);
    expect(r.stdout.length).toBeLessThanOrEqual(64 * 1024);
    expect(r.stderr).toMatch(/more than .* of output and was stopped/);
    const ok = await runProgram(process.execPath, ["-e", "process.stdout.write('done')"], { maxOutput: 64 * 1024 });
    expect(ok).toMatchObject({ code: 0, stdout: "done" });
  });

  it("takes a cache record cut short for a missing one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stet-cache-"));
    try {
      writeFileSync(join(dir, "result.json"), '{"status":"ready","after":{"fi');
      expect(await readJson(join(dir, "result.json"))).toBeNull();
      writeFileSync(join(dir, "result.json"), '{"status":"failed"}');
      expect(await readJson(join(dir, "result.json"))).toEqual({ status: "failed" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("preview: the wording it shows (release readiness 0d3e305)", () => {
  it("is the reviewer's saved wording, under a key of its own", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    const asked: PreviewRequest[] = [];
    const spy = vi.spyOn(PreviewBuilder.prototype, "preview").mockImplementation(async (req) => {
      asked.push(req);
      return { status: "failed", message: "recorded", log: "" };
    });
    try {
      await stet.preview(item!.id);
      await stet.setDraft(item!.id, "effective in daily use");
      await stet.preview(item!.id);
    } finally {
      spy.mockRestore();
    }
    const wording = (r: PreviewRequest) => r.changes[r.target]!.newText;
    expect(wording(asked[0]!)).toBe(item!.newText);
    expect(wording(asked.at(-1)!)).toBe("effective in daily use");
    expect(asked.at(-1)!.key).not.toBe(asked[0]!.key);
  });
});

describe("changes of another document in the whole document's preview (follow-up testing cdb7007)", () => {
  it("names the document of a change that is on none of the pages, built and from the cache", async () => {
    const article = (t: string) => `\\documentclass{article}\n\\begin{document}\n${t}\n\\end{document}\n`;
    const { stet, repo } = await setup({
      "main.tex": article("Main text.\n\\input{both}"),
      "supplement.tex": article("\\input{ch}\n\\input{both}"),
      "ch.tex": "Chapter.\n",
      "both.tex": "Both.\n",
      "orphan.tex": "Alone.\n",
    });
    const ready = { status: "ready" as const, isolation: "container" as const, message: "" };
    const b = new PreviewBuilder(stet.repo, join(stet.store.root, "previews"), PV, ready, LATEX);
    const files = ["main.tex", "supplement.tex", "ch.tex", "both.tex", "orphan.tex"];
    const changes = files.map((file) => ({ file, baseText: read(repo, file), eol: "lf" as const, range: { start: 0, end: 0 }, newText: "% x\n" }));
    const req = { base: git(repo, "rev-parse", "HEAD"), key: "all-1", changes, ids: files, target: 0 };
    vi.spyOn(b as any, "buildBase").mockResolvedValue({ root: "main.tex" });
    const built = vi.spyOn(b as any, "buildDocument").mockImplementation(async (_r, _b, _d, itemDir) => ({
      status: "ready",
      base: req.base,
      key: basename(itemDir as string),
      root: "main.tex",
      typesetter: "LaTeX",
      pages: { after: 1, before: 1 },
      changes: files.map((file) => ({ id: file, file, after: file === "main.tex" ? { page: 1, marks: [] } : null, before: null })),
      sync: [],
    }));
    for (const _ of ["built", "cached"]) {
      const r = await b.documentPreview(req);
      if (r.status !== "ready") throw new Error(r.message);
      expect(Object.fromEntries(r.changes.map((c) => [c.id, c.document]))).toEqual({
        "main.tex": undefined,
        "supplement.tex": "supplement.tex",
        "ch.tex": "supplement.tex",
        "both.tex": undefined, // in this one too
        "orphan.tex": undefined, // in none
      });
    }
    expect(built).toHaveBeenCalledTimes(1);
  });
});

describe("the whole document with every change (stet preview all)", () => {
  const capture = async (run: () => Promise<unknown>) => {
    const seen: (PreviewRequest & { ids: string[] })[] = [];
    const spy = vi.spyOn(PreviewBuilder.prototype, "documentPreview").mockImplementation(async (req) => {
      seen.push(req);
      return {
        status: "ready",
        base: req.base,
        key: `${req.key}-0123456789ab`,
        root: "main.tex",
        sync: [],
        typesetter: "LaTeX",
        pages: { after: 1, before: 1 },
        changes: req.ids.map((id, k) => ({ id, file: req.changes[k]!.file, after: { page: 1, marks: [] }, before: null })),
      };
    });
    try {
      return { result: await run(), seen };
    } finally {
      spy.mockRestore();
    }
  };

  it("applies every change to decide against the base most share, with saved wording; lists the rest", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER, "refs.bib": "@misc{a, title = {A}}\n" });
    // b proposed against the version before the reviewer's own commit; a and c against the one after it.
    const { worktree: wb } = await stet.newAgent("b");
    edit(wb, "main.tex", "the approach works", "the method works");
    const rb = await stet.submit("b", { title: "b" });
    edit(repo, "main.tex", "It scales", "It also scales");
    git(repo, "commit", "-qam", "mine");
    const { worktree: wa } = await stet.newAgent("a");
    const { worktree: wc } = await stet.newAgent("c");
    edit(wa, "main.tex", "reviewing changes", "reviewing proposed changes");
    edit(wa, "main.tex", "$a+b=c$ holds", "$a+b=c$ remains");
    edit(wa, "refs.bib", "{A}", "{An entry}");
    const ra = await stet.submit("a", { title: "a" });
    // The same word as a's second change: they can't both be applied.
    edit(wc, "main.tex", "$a+b=c$ holds", "$a+b=c$ is true");
    const rc = await stet.submit("c", { title: "c" });
    const [a1, a2] = ra.items.filter((i) => i.file === "main.tex").sort((x, y) => x.range.start - y.range.start);
    const bib = ra.items.find((i) => i.file === "refs.bib")!;
    await stet.setDraft(a2!.id, "remains true");
    const { result, seen } = await capture(() => stet.previewDocument());
    const req = seen[0]!;
    expect(req.base).toBe(a1!.baseCommit);
    // a's changes and its bibliography edit (a source of the build, not shown); c's overlaps a1.
    expect(req.ids).toEqual([a1!.id, a2!.id, bib.id]);
    expect(req.changes[1]!.newText).toBe("remains true");
    const r = result as Extract<DocumentPreviewResult, { status: "ready" }>;
    expect(r.changes.map((c) => c.id)).toEqual([a1!.id, a2!.id]);
    expect(r.left).toEqual([
      { id: rb.items[0]!.id, reason: expect.stringMatching(/another version/) },
      { id: rc.items[0]!.id, reason: `overlaps ${a2!.id}, which is in the preview` },
    ]);
    // At b's change: b's base, and the others left out.
    const at = await capture(() => stet.previewDocument({ around: rb.items[0]!.id }));
    expect(at.seen[0]!.base).toBe(rb.items[0]!.baseCommit);
    expect(at.seen[0]!.ids).toEqual([rb.items[0]!.id]);
    // The same changes and wording: the same key, so the same build.
    const again = await capture(() => stet.previewDocument());
    expect(again.seen[0]!.key).toBe(req.key);
    await stet.setDraft(a2!.id, "stays");
    const changed = await capture(() => stet.previewDocument());
    expect(changed.seen[0]!.key).not.toBe(req.key);
  });

  it("says so when there is nothing to preview", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    expect(await stet.previewDocument()).toMatchObject({ status: "no-spot" });
    await expect(stet.previewDocument({ around: "9.9" })).rejects.toThrow(/No change 9\.9/);
  });
});

describe("the same place in both versions of the whole document (feedback on stet preview all)", () => {
  // Lines of one word each, 20 points apart, 10 lines to a page.
  const doc = (words: string[]) =>
    words.map((text, k) => ({ text, page: 1 + Math.floor(k / 10), x0: 72, y0: 100 + 20 * (k % 10), x1: 100, y1: 110 + 20 * (k % 10) }));
  const base = Array.from({ length: 30 }, (_, k) => `w${k}`);

  it("pairs the words both versions have, across a page a change pushed them onto", () => {
    // Three lines added after w4: w5 onwards is three lines further down, w7 onwards on the next page.
    const after = doc([...base.slice(0, 5), "new1", "new2", "new3", ...base.slice(5)]);
    const sync = syncPoints(doc(base), after);
    const of = (afterPage: number, afterY: number) => sync.find((s) => s[0] === afterPage && s[1] === afterY);
    expect(of(1, 100)).toEqual([1, 100, 1, 100]); // w0: where it was
    expect(of(1, 260)).toEqual([1, 260, 1, 200]); // w5: three lines further down
    expect(of(2, 100)).toEqual([2, 100, 1, 240]); // w7: now on page 2, was on page 1
    expect(of(4, 140)).toEqual([4, 140, 3, 280]); // w29: the last
    // The added lines have no pair.
    expect(sync.some((s) => s[0] === 1 && [200, 220, 240].includes(s[1]))).toBe(false);
  });

  it("keeps one pair per line and a few per page", () => {
    const many = Array.from({ length: 10 }, (_, k) => ({ text: `a${k}`, page: 1, x0: 72 + 30 * k, y0: 100, x1: 95 + 30 * k, y1: 110 }));
    expect(syncPoints(many, many)).toEqual([[1, 100, 1, 100]]);
    const lines = doc(Array.from({ length: 10 }, (_, k) => `l${k}`));
    expect(syncPoints(lines, lines, 4)).toEqual([
      [1, 100, 1, 100],
      [1, 160, 1, 160],
      [1, 220, 1, 220],
      [1, 280, 1, 280],
    ]);
  });

  it("gives up rather than take long where the versions have little in common", () => {
    const a = doc(Array.from({ length: 40 }, (_, k) => `a${k}`));
    const b = doc(Array.from({ length: 40 }, (_, k) => `b${k}`));
    expect(syncPoints(a, b, 24, 10)).toEqual([]);
  });
});
