import { describe, expect, it } from "vitest";
import { mapReviewEdits, reviewDocument } from "../src/review.js";
import { PAPER, read, setup, write } from "./helpers.js";

const TEXT = "We study the problem of reviewing changes. It scales to large documents.";
const at = (s: string) => TEXT.indexOf(s);
const change = (id: string, old: string, text: string) => ({ id, start: at(old), end: at(old) + old.length, text });

describe("review document of a file", () => {
  const doc = reviewDocument(TEXT, [change("1.2", "large", "long"), change("1.1", "problem", "task")]);

  it("applies every change, in order, and knows where each one is", () => {
    expect(doc.content).toBe("We study the task of reviewing changes. It scales to long documents.");
    expect(doc.regions.map((r) => [r.id, doc.content.slice(r.start, r.end)])).toEqual([
      ["1.1", "task"],
      ["1.2", "long"],
    ]);
    expect(reviewDocument(TEXT, [change("a", "problem of", "x"), change("b", "of reviewing", "y")]).skipped).toEqual(["b"]);
  });

  it("maps the reviewer's edits back to their changes", () => {
    const r = mapReviewEdits(doc, "We study the hard task of reviewing changes. It scales to very long documents.") as { texts: Map<string, string> };
    expect(Object.fromEntries(r.texts)).toEqual({ "1.1": "hard task", "1.2": "very long" });
    const same = mapReviewEdits(doc, doc.content) as { texts: Map<string, string> };
    expect(Object.fromEntries(same.texts)).toEqual({ "1.1": "task", "1.2": "long" });
    // Typed right after a change: part of it. Emptied: an empty text.
    const after = mapReviewEdits(doc, "We study the tasks of reviewing changes. It scales to  documents.") as { texts: Map<string, string> };
    expect(Object.fromEntries(after.texts)).toEqual({ "1.1": "tasks", "1.2": "" });
  });

  it("refuses edits outside every change", () => {
    const r = mapReviewEdits(doc, "We analyse the task of reviewing changes. It scales to long documents.");
    expect("error" in r && r.error).toMatch(/outside the proposed changes \(near “/);
  });

  it("grows a change over words reworded right next to it (test report v0.16.0, B9)", () => {
    // "the task" retyped as "a hard task": by letters, "the" is outside the change "task".
    const r = mapReviewEdits(doc, "We study a hard task of reviewing changes. It scales to long documents.") as {
      texts: Map<string, string>;
      grown: Map<string, unknown>;
    };
    expect(r.texts.get("1.1")).toBe("a hard task");
    expect(r.grown.get("1.1")).toEqual({ before: "the ".length, after: 0 });
    expect(r.texts.get("1.2")).toBe("long");
    expect(r.grown.has("1.2")).toBe(false);
    // Across punctuation and spaces too, never across a word, a paragraph, or into another change.
    const d = reviewDocument("Fast, cheap and good.\n\nNext.", [{ id: "a", start: 6, end: 11, text: "cheap" }]);
    expect((mapReviewEdits(d, "Quick, cheap and good.\n\nNext.") as { texts: Map<string, string> }).texts.get("a")).toBe("Quick, cheap");
    expect(mapReviewEdits(d, "Fast, cheap and great.\n\nNext.")).toHaveProperty("error");
    expect(mapReviewEdits(d, "Fast, cheap and good.\n\nLast.")).toHaveProperty("error");
    expect(mapReviewEdits(doc, "We study the task of reviewing changes. It grows to long documents.")).toHaveProperty("error");
  });

  it("gives text typed where two changes meet to the later one", () => {
    const d = reviewDocument("ab", [
      { id: "x", start: 0, end: 1, text: "A" },
      { id: "y", start: 1, end: 2, text: "B" },
    ]);
    const r = mapReviewEdits(d, "A-B") as { texts: Map<string, string> };
    expect(Object.fromEntries(r.texts)).toEqual({ x: "A", y: "-B" });
  });

  it("handles a pure insertion", () => {
    const d = reviewDocument(TEXT, [{ id: "i", start: at(" It"), end: at(" It"), text: " Indeed." }]);
    expect(d.content).toContain("changes. Indeed. It scales");
    const r = mapReviewEdits(d, d.content.replace("Indeed.", "Indeed, it works.")) as { texts: Map<string, string> };
    expect(r.texts.get("i")).toBe(" Indeed, it works.");
  });
});

describe("reviewing a whole file", () => {
  it("keeps edited changes pending with the reviewer's wording, until they accept them", async () => {
    const { setup, edit, read, PAPER } = await import("./helpers.js");
    const { describeFeedback } = await import("../src/mcp.js");
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "the problem", "the task");
    edit(wt, "main.tex", "$a+b=c$", "$a+b=d$");
    const { items } = await stet.submit("a", { title: "t" });
    const [task, formula] = [...items].sort((x, y) => x.range.start - y.range.start);

    const doc = await stet.reviewOf("main.tex", read(repo, "main.tex"));
    expect(doc.content).toContain("the task of reviewing");
    expect(doc.content).toContain("$a+b=d$");

    // The reviewer rewords the first change and saves: nothing is accepted.
    const saved = await stet.saveReview(doc, doc.content.replace("the task of", "the hard task of"));
    expect(saved).toEqual({ changed: [task!.id] });
    expect((await stet.getItem(task!.id))!.status).toBe("pending");
    expect((await stet.getItem(task!.id))!.draft).toBe("hard task");
    expect(read(repo, "main.tex")).toBe(PAPER);
    // The review shows their wording now.
    expect((await stet.reviewOf("main.tex", read(repo, "main.tex"))).content).toContain("the hard task of");

    // Edits outside the changes are refused, and change nothing.
    expect(await stet.saveReview(doc, doc.content.replace("We show", "We prove"))).toEqual({ error: expect.stringMatching(/outside the proposed changes/) });

    // Accepting uses their wording; the agent is told.
    await stet.accept([task!.id]);
    expect(read(repo, "main.tex")).toContain("the hard task of reviewing");
    expect((await stet.getItem(task!.id))!.draft).toBeUndefined();
    const fb = (await stet.feedback("a")).find((e) => e.type === "accepted")!;
    expect(describeFeedback(fb)).toMatch(/the reviewer edited it to: "hard task"/);

    // "Agent's wording" drops a draft.
    const doc2 = await stet.reviewOf("main.tex", read(repo, "main.tex"));
    await stet.saveReview(doc2, doc2.content.replace("$a+b=d$", "$a+b=e$"));
    expect((await stet.getItem(formula!.id))!.draft).toBe("$a+b=e$"); // formulas are one change, whole
    await stet.clearDraft(formula!.id);
    expect((await stet.getItem(formula!.id))!.draft).toBeUndefined();
  });

  it("keeps the reviewer's wording for a change without accepting it", async () => {
    const { setup, edit, read, PAPER } = await import("./helpers.js");
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "the problem", "the task");
    const [item] = (await stet.submit("a", { title: "t" })).items;
    expect(await stet.setDraft(item!.id, "hard task")).toBe(true);
    expect(await stet.setDraft(item!.id, "hard task")).toBe(false);
    expect((await stet.getItem(item!.id))!).toMatchObject({ status: "pending", draft: "hard task" });
    expect(read(repo, "main.tex")).toBe(PAPER);
    // The agent's text again: no wording of the reviewer's.
    await stet.setDraft(item!.id, item!.newText);
    expect((await stet.getItem(item!.id))!.draft).toBeUndefined();
    await stet.setDraft(item!.id, "hard task");
    await stet.accept([item!.id]);
    expect(read(repo, "main.tex")).toContain("the hard task of");
    await expect(stet.setDraft(item!.id, "x")).rejects.toThrow(/accepted already/);
  });

  it("reviews one change on its own: only it is applied, and only it can be edited", async () => {
    const { setup, edit, read, PAPER } = await import("./helpers.js");
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    edit(wt, "main.tex", "the problem", "the task");
    edit(wt, "main.tex", "$a+b=c$", "$a+b=d$");
    const { items } = await stet.submit("a", { title: "t" });
    const [task, formula] = [...items].sort((x, y) => x.range.start - y.range.start);

    const doc = await stet.reviewOf("main.tex", read(repo, "main.tex"), [formula!.id]);
    expect(doc.regions.map((r) => r.id)).toEqual([formula!.id]);
    expect(doc.content).toContain("the problem of reviewing");
    expect(doc.content).toContain("$a+b=d$");
    expect(await stet.saveReview(doc, doc.content.replace("the problem", "the task"))).toEqual({
      error: expect.stringMatching(/outside the proposed changes/),
    });
    expect(await stet.saveReview(doc, doc.content.replace("$a+b=d$", "$a+b=e$"))).toEqual({ changed: [formula!.id] });
    expect((await stet.getItem(task!.id))!.draft).toBeUndefined();
  });
});

describe("rewording a change as a whole in the Review file (test report v0.16, B9)", () => {
  it("saves the wording, wider, and accepts it", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "main.tex", read(wt, "main.tex").replace("the problem of", "the task of"));
    const { items } = await stet.submit("a", { title: "t" });
    expect(items).toHaveLength(1);
    const doc = await stet.reviewOf("main.tex", read(repo, "main.tex"));
    expect(doc.content).toContain("we study the task of reviewing");
    const r = await stet.saveReview(doc, doc.content.replace("study the task of", "study a hard task of"));
    expect(r).toEqual({ changed: [items[0]!.id] });
    const it = (await stet.getItem(items[0]!.id))!;
    expect(it.draft).toBe("a hard task");
    expect(it.oldText.endsWith("problem")).toBe(true);
    expect(it.newText.endsWith("task")).toBe(true);
    // The review document still shows it, wider, and an accept writes it.
    const again = await stet.reviewOf("main.tex", read(repo, "main.tex"));
    expect(again.content).toContain("we study a hard task of reviewing");
    await stet.accept([it.id]);
    expect(read(repo, "main.tex")).toContain("we study a hard task of reviewing changes.");
    // Undo takes the whole wider change back.
    await stet.undo(it.id);
    expect(read(repo, "main.tex")).toBe(PAPER);
  });

  it("refuses words next to a change that the user changed in the file since", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "main.tex", read(wt, "main.tex").replace("the problem of", "the task of"));
    const { items } = await stet.submit("a", { title: "t" });
    write(repo, "main.tex", PAPER.replace("study the problem", "study this problem"));
    const doc = await stet.reviewOf("main.tex", read(repo, "main.tex"));
    expect(doc.content).toContain("study this task of");
    const r = await stet.saveReview(doc, doc.content.replace("study this task", "study a hard task"));
    expect(r).toHaveProperty("error");
    expect((await stet.getItem(items[0]!.id))!.draft).toBeUndefined();
  });
});

describe("a review saved from text without its changes (bug report 2026-11-30)", () => {
  // Round 96: a heading rewritten, and the `\smallskip` after a statement deleted next to its
  // line break turned into `\end{informal}`.
  const SRC = "\\smallskip\n\\noindent\\textbf{Theorem (informal).}\nIn a group, it holds.\\smallskip\n\nSince addition is cheap.";
  const where = (s: string) => SRC.indexOf(s);
  const doc = reviewDocument(SRC, [
    { id: "96.2", start: 0, end: where("\nIn a group"), text: "\\begin{informal}{Theorem}" },
    { id: "96.3", start: where("\\smallskip\n\nSince"), end: where("\\smallskip\n\nSince") + 10, text: "" },
    { id: "96.4", start: where("\\smallskip\n\nSince") + 10, end: where("\\smallskip\n\nSince") + 11, text: "\\end{informal}\n" },
  ]);

  it("is refused: it would make each change your own text again", () => {
    expect(doc.content).toBe("\\begin{informal}{Theorem}\nIn a group, it holds.\\end{informal}\n\nSince addition is cheap.");
    const r = mapReviewEdits(doc, SRC);
    expect(r).toEqual({ error: expect.stringMatching(/put back your own text for 96\.2, 96\.3, 96\.4.*nothing was saved/s) });
  });

  it("also when only one of them, or two next to each other, are put back", () => {
    expect(mapReviewEdits(doc, doc.content.replace("\\begin{informal}{Theorem}", "\\smallskip\n\\noindent\\textbf{Theorem (informal).}"))).toHaveProperty(
      "error",
    );
    expect(mapReviewEdits(doc, doc.content.replace("\\end{informal}\n", "\\smallskip\n"))).toEqual({ error: expect.stringMatching(/96\.3, 96\.4/) });
  });

  it("keeps your own wording of them", () => {
    const r = mapReviewEdits(doc, doc.content.replace("{Theorem}", "{Theorem 2}")) as { texts: Map<string, string> };
    expect(r.texts.get("96.2")).toBe("\\begin{informal}{Theorem 2}");
  });
});

describe("a Review file saved after another view changed a wording (release readiness v1, P1)", () => {
  async function two() {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "main.tex", PAPER.replace("the problem", "the task").replace("$a+b=c$", "$a+b=d$"));
    const items = (await stet.submit("a", { title: "t" })).items.sort((x, y) => x.range.start - y.range.start);
    const whole = await stet.reviewOf("main.tex", read(repo, "main.tex"));
    // The first change reworded in its own Diff.
    const one = await stet.reviewOf("main.tex", read(repo, "main.tex"), [items[0]!.id]);
    await stet.saveReview(one, one.content.replace("the task of", "the hard task of"));
    return { stet, items, whole };
  }

  it("saves only what was edited in it, and keeps the other wording", async () => {
    const { stet, items, whole } = await two();
    expect(await stet.saveReview(whole, whole.content.replace("$a+b=d$", "$a+b=e$"))).toEqual({ changed: [items[1]!.id] });
    expect((await stet.getItem(items[0]!.id))!.draft).toBe("hard task");
    expect((await stet.getItem(items[1]!.id))!.draft).toBe("$a+b=e$");
  });

  it("refuses to save over the newer wording, and saves nothing", async () => {
    const { stet, items, whole } = await two();
    const r = await stet.saveReview(whole, whole.content.replace("the task of", "the big task of").replace("$a+b=d$", "$a+b=e$"));
    expect(r).toEqual({ error: expect.stringMatching(new RegExp(`${items[0]!.id.replace(".", "\\.")} changed in another view.*nothing was saved`)) });
    expect((await stet.getItem(items[0]!.id))!.draft).toBe("hard task");
    expect((await stet.getItem(items[1]!.id))!.draft).toBeUndefined();
  });

  it("refuses edits to a change decided since, and saves nothing (release readiness follow-up)", async () => {
    const { stet, items, whole } = await two();
    await stet.accept([items[0]!.id], { commit: false });
    const r = await stet.saveReview(whole, whole.content.replace("the task of", "the big task of").replace("$a+b=d$", "$a+b=e$"));
    expect(r).toEqual({ error: expect.stringMatching(new RegExp(`${items[0]!.id.replace(".", "\\.")} was decided since.*nothing was saved`)) });
    expect((await stet.getItem(items[1]!.id))!.draft).toBeUndefined();
    // Not edited here, a decided change is no reason to refuse the rest.
    expect(await stet.saveReview(whole, whole.content.replace("$a+b=d$", "$a+b=e$"))).toEqual({ changed: [items[1]!.id] });
  });
});
