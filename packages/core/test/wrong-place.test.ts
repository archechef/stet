/**
 * A change of a word whose own sentence is gone or stands elsewhere must not be made to the same
 * word in another sentence (found by fuzz.ts, seeds 40, 5100037 and 9200544).
 */
import { describe, expect, it } from "vitest";
import { anchor, captureContext } from "../src/anchor.js";
import { edit, read, setup, write } from "./helpers.js";

// The paragraph an agent proposed a change in, and the one the reviewer put in its place.
const FIRST =
  "Reader data clear value case reader small section proof result section 8. Model small data second clear second change proof section simple the result 9. Clear clear change argument proof 10. Bound method section figure argument 11.";
const SECOND =
  "Method section change data argument large large 12. Result data argument change change reader first 13. Bound the second result paper simple change simple reader bound 14. Small clear section review method value value first model the 15.";

describe("a word changed in a paragraph the reviewer replaced by another", () => {
  const paper = `\\section{Part}\n${FIRST}\n`;
  const edited = `\\section{Part}\n${SECOND}\n`;

  it("is not found in another sentence", () => {
    const start = paper.indexOf("data");
    const item = { oldText: "data", newText: "proof", range: { start, end: start + 4 }, context: captureContext(paper, start, start + 4) };
    expect(anchor(item, edited, paper)).toBeNull();
  });

  it("is refused, and the paper stays as it is", async () => {
    const { stet, repo } = await setup({ "main.tex": paper });
    const { worktree } = await stet.newAgent("a");
    edit(worktree, "main.tex", "Reader data", "Reader proof");
    const { items } = await stet.submit("a", { title: "Wording" });
    expect(items.map((i) => i.oldText.trim())).toEqual(["data"]);
    write(repo, "main.tex", edited);
    await stet.accept([items[0]!.id], { commit: false }).catch(() => null);
    expect(read(repo, "main.tex")).toBe(edited);
    expect((await stet.getItem(items[0]!.id))!.status).not.toBe("accepted");
  });
});

describe("a word changed in a paragraph another one was moved before", () => {
  const A = "Proof paper reader review method 8. Review change value result simple paper data case 9. First proof reader simple review value 10.";
  const B = "Argument data proof review section 12. Large paper large paper $x+y$ argument first case result result 14. Change the small data 15.";
  const paper = `One starts here.\n\n${A}\n\nTwo stands between.\n\n${B}\n\nThe end.\n`;
  const start = paper.indexOf("case result result");
  const item = { oldText: "case", newText: "change", range: { start, end: start + 4 }, context: captureContext(paper, start, start + 4) };

  for (const [what, b] of [
    ["as it was", B],
    ["with the formula beside it changed", B.replace("$x+y$", "$x^2-y$")],
  ] as const)
    it(`is found in its own sentence, ${what}`, () => {
      const target = `One starts here.\n\nTwo stands between.\n\n${A}\n\n${b}\n\nThe end.\n`;
      expect(anchor(item, target, paper)?.start).toBe(target.indexOf("case result result"));
    });
});
