import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { dumpFuzzCase, fuzzRng } from "./fuzz-support.js";
import { git, outsideDir, setup, write } from "./helpers.js";

async function compile(repo: string): Promise<void> {
  const output = join(outsideDir(), "paper.pdf");
  await promisify(execFile)("typst", ["compile", "main.typ", output], { cwd: repo });
  expect(readFileSync(output).subarray(0, 5).toString()).toBe("%PDF-");
}

function project(seed: number) {
  const rng = fuzzRng(seed);
  const oldChapter = rng.pick(["results", "analysis", "discussion"]);
  const newChapter = `revised-${oldChapter}`;
  const label = rng.pick(["intro", "overview", "motivation"]);
  const name = rng.pick(["accent", "tint", "ink"]);
  const prose = rng.pick(["The estimate is rapid.", "The result is robust.", "The method is simple."]);
  const whitespace = rng.pick(["two  words", "two   words", "two    words"]);
  const word = rng.pick(["stable", "reliable", "precise"]);
  const title = rng.pick(["Appendix", "Methods", "Results"]);
  const expression = rng.pick(["x + y", "a - b", "p + q"]);
  const edits = ["string", "label", "definition", "chapter", "prose", "math"] as const;
  const selected = new Set([rng.pick(edits), rng.pick(edits), rng.pick(edits)]);
  const version = (revised: boolean) => {
    const changed = (key: (typeof edits)[number]) => revised && selected.has(key);
    const chapter = `chapters/${changed("chapter") ? newChapter : oldChapter}.typ`;
    const currentLabel = changed("label") ? `${label}-revised` : label;
    const currentName = changed("definition") ? `${name}-updated` : name;
    return {
      "main.typ": [
        `#let ${currentName} = red`,
        `#let slogan() = { return "${changed("string") ? whitespace : "two words"}" }`,
        "",
        `= Overview <${currentLabel}>`,
        "",
        `#text(fill: ${currentName})[#slogan()]`,
        "",
        `See #link(<${currentLabel}>)[the overview].`,
        "",
        `${changed("prose") ? `The observation is ${word}.` : prose} The formula $${changed("math") ? `${expression} + z` : expression}$ follows.`,
        "",
        "`literal @intro and #let` stays as written.",
        "",
        `#include "${chapter}"`,
        "",
      ].join("\n"),
      [chapter]: `= ${title}\n\nThe chapter text is shared by both versions.\n`,
    };
  };
  return { before: version(false), after: version(true), edits: [...selected] };
}

export async function checkTypstSeed(seed: number, withCompiler = false): Promise<void> {
  const { before, after, edits } = project(seed);
  const operations: string[] = [];
  try {
    const { stet, repo } = await setup(before);
    const { worktree } = await stet.newAgent("a");
    if (withCompiler) await compile(repo);
    for (const path of Object.keys(before))
      if (!(path in after)) renameSync(join(worktree, path), join(worktree, Object.keys(after).find((p) => !(p in before))!));
    for (const [path, content] of Object.entries(after)) write(worktree, path, content);
    if (withCompiler) await compile(worktree);

    operations.push("submit");
    const { items } = await stet.submit("a", { title: "Generated Typst edits" });
    const ids = items.map((item) => item.id);
    expect(ids, "the planned edits produced proposals").not.toHaveLength(0);
    operations.push(`accept ${ids.join(" ")}`);
    await stet.accept(ids, { commit: false });
    for (const [path, text] of Object.entries(after)) expect(readFileSync(join(repo, path), "utf8"), path).toBe(text);
    for (const path of Object.keys(before)) if (!(path in after)) expect(existsSync(join(repo, path)), path).toBe(false);
    if (withCompiler) await compile(repo);

    operations.push(`undo ${ids.join(" ")}`);
    await stet.undoMany(ids);
    for (const [path, text] of Object.entries(before)) expect(readFileSync(join(repo, path), "utf8"), path).toBe(text);
    expect(git(repo, "status", "--porcelain"), "all accepted files are restored").toBe("");
    expect((await stet.listItems()).map((item) => item.status)).toEqual(ids.map(() => "pending"));
    if (withCompiler) await compile(repo);
  } catch (error) {
    const dump = dumpFuzzCase("typst-edits", seed, { before, after, edits, operations });
    throw new Error(`Typst seed ${seed}, edits ${edits.join(", ")}; ${operations.join(" → ")}${dump ? ` (${dump})` : ""}`, { cause: error });
  }
}

/** A real asset and nested chapter, accepted one linked rename at a time. */
export async function checkTypstAssetRenames(): Promise<void> {
  const root = '#include "chapters/results.typ"\n';
  const chapter = '= Results\n\n#image("../images/plot.png")\n';
  const { stet, repo } = await setup({ "main.typ": root, "chapters/results.typ": chapter, "images/.gitkeep": "" });
  // A red pixel with valid PNG checksums, so the real compiler decodes it.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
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
