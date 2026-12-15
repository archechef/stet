import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { dumpFuzzCase, type FuzzStep, fuzzRng } from "./fuzz-support.js";
import { decisionUnits, git, outsideDir, setup, write } from "./helpers.js";

async function compile(repo: string): Promise<void> {
  const output = join(outsideDir(), "paper.pdf");
  await promisify(execFile)("typst", ["compile", "main.typ", output], { cwd: repo });
  expect(readFileSync(output).subarray(0, 5).toString()).toBe("%PDF-");
}

/**
 * A paper in several files, each edit of which is one decision: a single change, or changes linked
 * across files. Any choice of edits is then a document that compiles.
 */
const EDITS = [
  "string",
  "escaped string",
  "label",
  "definition",
  "import",
  "chapter",
  "prose",
  "math",
  "raw block",
  "code block",
  "citation",
  "figure",
] as const;
type TypstEdit = (typeof EDITS)[number];

// A red pixel with valid PNG checksums, so the real compiler decodes it.
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");

function project(seed: number) {
  const rng = fuzzRng(seed);
  const oldChapter = rng.pick(["results", "analysis", "discussion"]);
  const label = rng.pick(["intro", "overview", "motivation"]);
  const name = rng.pick(["accent", "tint", "ink"]);
  const key = rng.pick(["knuth84", "turing", "lovelace"]);
  const figure = rng.pick(["plot", "curve"]);
  const prose = rng.pick(["rapid", "robust", "simple"]);
  const whitespace = rng.pick(["two  words", "two   words", "two    words"]);
  const word = rng.pick(["stable", "reliable", "precise"]);
  const title = rng.pick(["Appendix", "Methods", "Findings"]);
  const expression = rng.pick(["x + y", "a - b", "p + q"]);
  const selected = new Set(Array.from({ length: 2 + rng.int(4) }, () => rng.pick(EDITS)));
  const version = (edits: ReadonlySet<TypstEdit>) => {
    const one = <T>(key: TypstEdit, before: T, after: T) => (edits.has(key) ? after : before);
    const chapter = `chapters/${one("chapter", oldChapter, `revised-${oldChapter}`)}.typ`;
    const currentLabel = one("label", label, `${label}-revised`);
    const currentName = one("definition", name, `${name}-updated`);
    const boxed = one("import", "boxed", "framed");
    const currentKey = one("citation", key, `${key}-revised`);
    const currentFigure = one("figure", figure, `${figure}-revised`);
    return {
      "lib.typ": [
        `#let ${boxed}(body) = block(stroke: 1pt, inset: 4pt, body)`,
        "",
        `#let slogan() = { return "${one("string", "two words", whitespace)}" }`,
        "",
        `#let quoted = "She said \\"${one("escaped string", "yes", "no")}\\" [once"`,
        "",
      ].join("\n"),
      "refs.bib": `@book{${currentKey},\n  title = {A Book},\n  author = {Someone},\n  year = {1984},\n}\n`,
      "main.typ": [
        `#import "lib.typ": slogan, quoted, ${boxed}`,
        "",
        `#let ${currentName} = red`,
        "",
        `= Overview <${currentLabel}>`,
        "",
        `#text(fill: ${currentName})[#slogan()] and #quoted.`,
        "",
        `See #link(<${currentLabel}>)[the overview].`,
        "",
        `The estimate is ${one("prose", prose, word)}. The classic text agrees.`,
        "",
        `The formula $${one("math", expression, `${expression} + z`)}$ follows.`,
        "",
        "`literal @intro and #let` stays as written.",
        "",
        "```python",
        "def f(x):",
        `    return x + ${one("raw block", "1", "2")}  # @intro $ [`,
        "```",
        "",
        "#{",
        `  let n = ${one("code block", "2", "3")}`,
        "  [The total is #(n * 2).]",
        "}",
        "",
        `#${boxed}[A remark in a frame.]`,
        "",
        `A book says so @${currentKey}.`,
        "",
        `As @${currentFigure} shows, it holds.`,
        "",
        `#include "${chapter}"`,
        "",
        '#bibliography("refs.bib")',
        "",
      ].join("\n"),
      [chapter]: [
        `#import "../lib.typ": ${boxed}`,
        "",
        `= ${title}`,
        "",
        "The chapter text is shared by both versions, as is the text of its figure.",
        "",
        `#${boxed}[Another remark.]`,
        "",
        `#figure(image("../images/plot.png"), caption: [The plot.]) <${currentFigure}>`,
        "",
      ].join("\n"),
    } as Record<string, string>;
  };
  return { version, edits: [...selected], rng };
}

/** The project's text files now, but for Stet's own. */
const texts = (repo: string): Record<string, string> =>
  Object.fromEntries(
    git(repo, "ls-files", "--cached", "--others", "--exclude-standard")
      .split("\n")
      .filter((f) => /\.(typ|bib)$/.test(f) && existsSync(join(repo, f)))
      .sort()
      .map((f) => [f, readFileSync(join(repo, f), "utf8")]),
  );
const sorted = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));

export async function checkTypstSeed(seed: number, withCompiler = false): Promise<void> {
  const { version, edits, rng } = project(seed);
  const before = version(new Set());
  const after = version(new Set(edits));
  const operations: FuzzStep[] = [];
  try {
    const { stet, repo } = await setup({ ...before, "images/.gitkeep": "" });
    const done = (what: string, result: unknown = texts(repo)) => operations.push({ what, result });
    writeFileSync(join(repo, "images/plot.png"), PIXEL);
    git(repo, "add", "images/plot.png");
    git(repo, "commit", "-qm", "Add figure");
    const { worktree } = await stet.newAgent("a");
    if (withCompiler) await compile(repo);
    for (const path of Object.keys(before))
      if (!(path in after)) renameSync(join(worktree, path), join(worktree, Object.keys(after).find((p) => !(p in before))!));
    for (const [path, content] of Object.entries(after)) write(worktree, path, content);
    if (withCompiler) await compile(worktree);

    const { items, groups } = await stet.submit("a", { title: "Generated Typst edits" });
    const shown = (ids: string[]) =>
      ids.map((id) => items.find((i) => i.id === id)!).map((i) => `${i.id} ${i.file} ${JSON.stringify(i.oldText)} → ${JSON.stringify(i.newText)}`);
    const ids = items.map((item) => item.id);
    done("submit", { items: shown(ids), groups: groups.map((g) => ({ kind: g.kind, items: g.items })) });
    expect(ids, "the planned edits produced proposals").not.toHaveLength(0);

    // Some of the decisions: the paper with some of the edits, whole ones only. No change belongs to
    // a linked one's other half that stays behind, in whatever file.
    const units = decisionUnits({ items, groups });
    // A renamed chapter is one change with what else is edited in it.
    const together = edits.includes("chapter") ? edits.filter((e) => e === "import" || e === "figure").length : 0;
    expect(units.length, "each edit is one decision").toBe(edits.length - together);
    const some = units.filter(() => rng.chance(0.5)).flat();
    if (some.length) {
      await stet.accept(some, { commit: false });
      done(`accept ${some.join(" ")}`);
      const now = JSON.stringify(sorted(texts(repo)));
      const subsets = Array.from({ length: 2 ** edits.length }, (_, k) => edits.filter((_, n) => k & (1 << n)));
      const made = subsets.find((subset) => JSON.stringify(sorted(version(new Set(subset)))) === now);
      expect(made, `whole edits only: ${shown(some).join("; ")}`).toBeDefined();
      if (withCompiler) await compile(repo);
      await stet.undoMany(some);
      done(`undo ${some.join(" ")}`);
      expect(texts(repo)).toEqual(before);
      expect(git(repo, "status", "--porcelain"), "the undone files are restored").toBe("");
    }

    await stet.accept(ids, { commit: false });
    done(`accept ${ids.join(" ")}`);
    expect(texts(repo)).toEqual(after);
    if (withCompiler) await compile(repo);

    await stet.undoMany(ids);
    done(`undo ${ids.join(" ")}`);
    expect(texts(repo)).toEqual(before);
    expect(git(repo, "status", "--porcelain"), "all accepted files are restored").toBe("");
    expect((await stet.listItems()).map((item) => item.status)).toEqual(ids.map(() => "pending"));
    if (withCompiler) await compile(repo);
  } catch (error) {
    const dump = dumpFuzzCase("typst-edits", seed, { before, after, edits, operations });
    throw new Error(`Typst seed ${seed}, edits ${edits.join(", ")}; ${operations.map((o) => o.what).join(" → ")}${dump ? ` (${dump})` : ""}`, { cause: error });
  }
}

/** A real asset and nested chapter, accepted one linked rename at a time. */
export async function checkTypstAssetRenames(): Promise<void> {
  const root = '#include "chapters/results.typ"\n';
  const chapter = '= Results\n\n#image("../images/plot.png")\n';
  const { stet, repo } = await setup({ "main.typ": root, "chapters/results.typ": chapter, "images/.gitkeep": "" });
  const png = PIXEL;
  writeFileSync(join(repo, "images/plot.png"), png);
  git(repo, "add", "images/plot.png");
  git(repo, "commit", "-qm", "Add figure");
  await compile(repo);
  const { worktree } = await stet.newAgent("a");
  renameSync(join(worktree, "images/plot.png"), join(worktree, "images/figure.png"));
  write(worktree, "chapters/results.typ", chapter.replace("plot.png", "figure.png"));
  const { groups } = await stet.submit("a", { title: "Rename a figure and update its reference" });
  const linked = groups.filter((group) => group.kind === "linked");
  expect(linked).toHaveLength(1);
  expect(linked[0]!.items).toHaveLength(2);
  await compile(worktree);
  await stet.accept(linked[0]!.items, { commit: false });
  expect(existsSync(join(repo, "images/plot.png"))).toBe(false);
  expect(readFileSync(join(repo, "images/figure.png"))).toEqual(png);
  expect(readFileSync(join(repo, "chapters/results.typ"), "utf8")).toBe(chapter.replace("plot.png", "figure.png"));
  await compile(repo);
  await stet.undo(linked[0]!.items[0]!);
  expect(readFileSync(join(repo, "images/plot.png"))).toEqual(png);
  expect(git(repo, "status", "--porcelain")).toBe("");
  await compile(repo);
}
