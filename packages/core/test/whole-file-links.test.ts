/**
 * A file renamed, added or deleted in the round that renames, adds or removes what it uses
 * (testing audit cdb7007): accepted apart, the document didn't compile, and nothing linked them.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findWords } from "../src/preview/words.js";
import { edit, setup, write } from "./helpers.js";

const LATEX = {
  name: "LaTeX",
  ext: "tex",
  def: (m: string) => `\\newcommand{\\${m}}[1]{\\textbf{#1}}\n`,
  main: (m: string, reads: string) =>
    `\\documentclass{article}\n\\input{defs}\n\\begin{document}\nSome text that stays.\n\nThe \\${m}{word} here.\n\n${reads}\\end{document}\n`,
  read: (f: string) => `\\input{${f}}\n`,
  chapter: (m: string) => `A chapter, with its own text and \\${m}{more} of it.\n`,
};
const TYPST = {
  name: "Typst",
  ext: "typ",
  def: (m: string) => `#let ${m}(body) = strong(body)\n`,
  main: (m: string, reads: string) => `#import "defs.typ": *\n\nSome text that stays.\n\nThe #${m}[word] here.\n\n${reads}`,
  read: (f: string) => `#include "${f}.typ"\n`,
  chapter: (m: string) => `#import "defs.typ": *\n\nA chapter, with its own text and #${m}[more] of it.\n`,
};

/** Text a renamed file keeps, so that it is taken for a rename. */
const KEPT = "\nMore of the chapter, the same in both versions, over some lines.\nIt goes on here for a while.\nAnd it ends here, as it did before.\n";

describe.each([LATEX, TYPST])("$name: whole files and the definitions they use", (l) => {
  const f = (name: string) => `${name}.${l.ext}`;
  const start = async (files: Record<string, string>) => {
    const { stet } = await setup({ "README.md": "Notes.\n", ...files });
    return { stet, wt: (await stet.newAgent("a")).worktree };
  };
  const linked = async (stet: Awaited<ReturnType<typeof setup>>["stet"]) => {
    const r = await stet.submit("a", { title: "t" });
    const groups = r.groups.filter((g) => g.kind === "linked");
    return { r, kinds: groups.map((g) => g.items.map((id) => r.items.find((i) => i.id === id)!).map((i) => `${i.kind} ${i.file}`)) };
  };

  it("links a renamed definition with a renamed file that uses it", async () => {
    const { stet, wt } = await start({ [f("defs")]: l.def("mark"), [f("main")]: l.main("mark", l.read("one")), [f("one")]: l.chapter("mark") + KEPT });
    rmSync(join(wt, f("one")));
    write(wt, f("two"), l.chapter("stress") + KEPT);
    write(wt, f("defs"), l.def("stress"));
    write(wt, f("main"), l.main("stress", l.read("two")));
    const { r, kinds } = await linked(stet);
    expect(kinds).toHaveLength(1);
    expect(kinds[0]).toContain(`rename-file ${f("two")}`);
    expect(kinds[0]).toHaveLength(r.items.length);
  });

  it("links a new definition with a new file that uses it", async () => {
    const { stet, wt } = await start({ [f("defs")]: l.def("mark"), [f("main")]: l.main("mark", "") });
    write(wt, f("defs"), l.def("mark") + l.def("stress"));
    write(wt, f("extra"), l.chapter("stress"));
    const { kinds } = await linked(stet);
    expect(kinds.map((k) => k.sort())).toEqual([[`add-file ${f("extra")}`, `modify ${f("defs")}`]]);
  });

  it("links a removed definition with a deleted file that used it", async () => {
    const { stet, wt } = await start({ [f("defs")]: l.def("mark") + l.def("stress"), [f("main")]: l.main("mark", ""), [f("extra")]: l.chapter("stress") });
    edit(wt, f("defs"), l.def("stress"), "");
    rmSync(join(wt, f("extra")));
    const { kinds } = await linked(stet);
    expect(kinds.map((k) => k.sort())).toEqual([[`delete-file ${f("extra")}`, `modify ${f("defs")}`]]);
  });
});

describe("a change in one of several like phrases on a page", () => {
  const words = (text: string) => text.split(" ").map((t, i) => ({ text: t, page: 1, x0: i * 50, x1: i * 50 + 40, y0: 10, y1: 20 }));
  const context = [["the", "original", "estimate"], ["rapid"], ["agrees", "with", "evidence"]] as const;
  const find = (page: string) => findWords(words(page), [...context[0]], [...context[1]], [...context[2]], 1)?.map((w) => w.x0 / 50);

  it("is found where its own context is, not in an earlier one", () => {
    const page = "section one has the original estimate rapid still holding here the original estimate rapid agrees with evidence";
    expect(find(page)).toEqual([page.split(" ").lastIndexOf("rapid")]);
  });
  it("nor in a later one", () => {
    const page = "here the original estimate rapid agrees with evidence section one has the original estimate rapid still holding";
    expect(find(page)).toEqual([page.split(" ").indexOf("rapid")]);
  });
});
