/**
 * Changes the reviewer's text has already, proposed again by an agent whose workspace was behind
 * (bug report 2026-11-30): syncing made them a second time.
 */
import { describe, expect, it } from "vitest";
import { alreadyMade } from "../src/anchor.js";
import { ALREADY_MADE } from "../src/service/submit.js";
import { git, PAPER, read, setup, write } from "./helpers.js";

const PROOF = "\\begin{proof}\n  Suppose two different pairs give the same value. Then their difference is short.\n\\end{proof}\n\n";
const count = (text: string, part: string) => text.split(part).length - 1;

describe("a change the reviewer's text has already", () => {
  it("is stale at the sync, not made again, when the agent put it somewhere else", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    const at = (text: string, before: string) => text.replace(before, PROOF + before);
    write(wt, "main.tex", at(PAPER, "We show that"));
    const first = (await stet.submit("a", { title: "proof" })).items[0]!;
    await stet.accept([first.id], { commit: false });

    // Not synced since: the agent moves the proof down, which its own base doesn't have at all.
    write(wt, "main.tex", at(PAPER, "As shown in"));
    const r = await stet.submit("a", { title: "move the proof" });
    const again = r.items.find((i) => i.newText.includes("Suppose two"))!;
    expect(again).toBeDefined();
    expect(r.sync?.stale.map((s) => s.id)).toContain(again.id);
    const now = (await stet.getItem(again.id))!;
    expect(now.status).toBe("stale");
    expect(now.history.at(-1)!.note).toBe(ALREADY_MADE);
    expect(count(read(wt, "main.tex"), "Suppose two")).toBe(1);
    expect(count(read(repo, "main.tex"), "Suppose two")).toBe(1);
  });

  it("names the accepted change it rewrote, when it can't be located", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "main.tex", PAPER.replace("effective in practice", "effective in real use"));
    const [first] = (await stet.submit("a", { title: "t" })).items;
    await stet.accept([first!.id], { commit: false });
    // Not synced: the agent rewrites the same words again, against its old base.
    write(wt, "main.tex", PAPER.replace("effective in practice", "effective in everyday use"));
    const r = await stet.submit("a", { title: "u" });
    const [again] = r.items;
    expect((await stet.getItem(again!.id))!.status).toBe("stale");
    expect((await stet.getItem(again!.id))!.history.at(-1)!.note).toMatch(
      new RegExp(`changes text that ${first!.id.replace(".", "\\.")} changed, accepted after`),
    );
  });

  it("is kept when the reviewer wrote the same sentence in another section (release readiness v1, P1)", async () => {
    const TWO = `${PAPER.replace("\\end{document}", "")}\\section{Two}\nOther things happen here.\n\\end{document}\n`;
    const NEW = "This approach works well on long documents with many changes.";
    const { stet, repo } = await setup({ "main.tex": TWO });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "main.tex", TWO.replace("We show that this approach is effective in practice.", NEW));
    const [item] = (await stet.submit("a", { title: "t" })).items;
    write(repo, "main.tex", TWO.replace("Other things happen here.", `Other things happen here. ${NEW}`));
    git(repo, "commit", "-qam", "mine");
    const s = await stet.sync("a");
    expect(s.stale).toEqual([]);
    expect((await stet.getItem(item!.id))!.status).toBe("pending");
    expect(count(read(wt, "main.tex"), NEW)).toBe(2);
  });

  it("is kept when the reviewer made the same word change in a like section (release readiness follow-up, P1)", async () => {
    const section = (word: string) =>
      `## Check\n\nA request carries a token. The check fails when the token is ${word}. Then the server answers with an error.\n\n`;
    const DOC = `# Doc\n\n${section("invalid")}${section("valid")}${section("expired")}End.\n`;
    const { stet, repo } = await setup({ "main.md": DOC });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "main.md", DOC.replace("is invalid.", "is unexpected."));
    const [item] = (await stet.submit("a", { title: "t" })).items;
    write(repo, "main.md", DOC.replace("is valid.", "is unexpected."));
    git(repo, "commit", "-qam", "mine");
    const s = await stet.sync("a");
    expect(s.stale).toEqual([]);
    expect(s.kept).toBe(1);
    expect((await stet.getItem(item!.id))!.status).toBe("pending");
    expect(count(read(wt, "main.md"), "is unexpected.")).toBe(2);
  });

  it("is made when the reviewer's text gained it nowhere (an ordinary sync)", async () => {
    const { stet } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await stet.newAgent("a");
    write(wt, "main.tex", PAPER.replace("We show that", PROOF + "We show that"));
    const [p] = (await stet.submit("a", { title: "proof" })).items;
    write(wt, "other.tex", "x\n");
    const [o] = (await stet.submit("a", { title: "other" })).items;
    await stet.accept([o!.id], { commit: false });
    const s = await stet.sync("a");
    expect(s.stale).toEqual([]);
    expect((await stet.getItem(p!.id))!.status).toBe("pending");
    expect(count(read(wt, "main.tex"), "Suppose two")).toBe(1);
  });
});

describe("alreadyMade", () => {
  const ref = "The attack runs in time $T$.\n\nThe encoding is compact. It has few edges.\n";
  const insert = (at: string, text: string) => {
    const start = ref.indexOf(at);
    return {
      oldText: "",
      newText: text,
      range: { start, end: start },
      context: { before: ref.slice(Math.max(0, start - 80), start), after: ref.slice(start, start + 80) },
    };
  };

  it("finds a clause the target has at the change's place, also with the sentence after it reworded", () => {
    const item = insert(" is compact", " for elliptic curves");
    const target = ref.replace(
      "The encoding is compact. It has few edges.",
      "The encoding for elliptic curves is compact. It has very few edges, and low degree.",
    );
    expect(alreadyMade(item, target, ref)).toBe(true);
    expect(alreadyMade(item, ref.replace("few edges", "many edges"), ref)).toBe(false);
  });

  it("finds a passage the target gained anywhere, but not one it had already", () => {
    const passage = "Each vertex checks one block of bits, so the degree stays small.";
    const item = insert("\n\nThe encoding", `\n\n${passage}`);
    expect(alreadyMade(item, `${passage}\n\n${ref}`, ref, [`${passage}\n`])).toBe(true);
    // Not tied to an accepted change: the reviewer wrote it themselves.
    expect(alreadyMade(item, `${passage}\n\n${ref}`, ref)).toBe(false);
    expect(alreadyMade(item, `${passage}\n\n${ref}`, `${passage}\n\n${ref}`)).toBe(false);
  });

  it("never for a deletion", () => {
    const start = ref.indexOf(" It has few edges.");
    const item = { oldText: " It has few edges.", newText: "", range: { start, end: start + 18 }, context: { before: "", after: "" } };
    expect(alreadyMade(item, ref.replace(" It has few edges.", ""), ref)).toBe(false);
  });
});
