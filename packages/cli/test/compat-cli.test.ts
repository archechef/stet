/**
 * What 1.x keeps of the command line (README, *Compatibility*): the commands and subcommands,
 * the options each takes and their types, the exit codes, and the shape of `--json` output.
 * Additions pass; anything removed, renamed or retyped fails (see `core/test/compat.ts`).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectBaseline, shape } from "../../core/test/compat.js";
import { PAPER, read, setup, write } from "../../core/test/helpers.js";
import { COMMANDS } from "../src/commands.js";
import { EXIT, main } from "../src/main.js";
import { GLOBAL_OPTIONS, OPTIONS } from "../src/options.js";

const BASELINE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "cli-1x.json");

async function stet(cwd: string, ...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { cwd, stdout: (s) => out.push(s), stderr: (s) => err.push(s), color: false, self: { command: "node", args: ["stet"] } });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** `stet --json …`, which must succeed and print one JSON value. */
async function json(cwd: string, ...argv: string[]): Promise<unknown> {
  const r = await stet(cwd, "--json", ...argv);
  if (r.code !== 0) throw new Error(`stet ${argv.join(" ")}: exit ${r.code}\n${r.out}\n${r.err}`);
  return JSON.parse(r.out);
}

/** Each usage line's command path: `stet agent new <name>` → "agent new". */
const paths = () =>
  COMMANDS.flatMap((c) =>
    c.usage
      .filter((u) => u.startsWith("stet "))
      .map((u) => {
        const words: string[] = [];
        for (const w of u.split(/\s+/).slice(1)) {
          if (!/^[a-z][a-z-]*$/.test(w)) break;
          words.push(w);
        }
        return words.join(" ");
      }),
  );

describe("the command line, pinned for 1.x", () => {
  it("keeps every command, subcommand and option, and each option's type", async () => {
    const options = Object.entries(OPTIONS).map(([k, v]) => `--${k}: ${v.type}${"short" in v ? ` -${v.short}` : ""}`);
    const taken = COMMANDS.flatMap((c) => [...GLOBAL_OPTIONS, ...c.options].map((o) => `${c.name} --${o}`));
    expectBaseline(BASELINE.replace(".json", "-commands.json"), { commands: paths(), options, taken });
  });

  it("keeps its exit codes: 0, 1 for an error, 2 for a wrong command line, 3 for an unknown id, name or command", async () => {
    expect(EXIT).toEqual({ error: 1, usage: 2, unknown: 3 });
    const { repo } = await setup({ "main.tex": PAPER });
    expect((await stet(repo, "review")).code).toBe(0);
    expect((await stet(repo, "no-such-command")).code).toBe(EXIT.unknown);
    expect((await stet(repo, "review", "--no-such-option")).code).toBe(EXIT.usage);
    expect((await stet(repo, "show", "99.9")).code).toBe(EXIT.unknown);
    expect((await stet(repo, "agent", "new", "a")).code).toBe(0);
    expect((await stet(repo, "agent", "new", "a")).code).toBe(EXIT.error);
  });

  it("keeps the shape of its --json output", async () => {
    const { repo } = await setup({ "main.tex": PAPER });
    const out: Record<string, unknown> = {};
    out["agent new"] = await json(repo, "agent", "new", "a");
    out["agent list"] = await json(repo, "agent", "list");
    const wt = (out["agent list"] as { id: string; worktree: string }[]).find((a) => a.id === "a")!.worktree;
    write(wt, "main.tex", read(wt, "main.tex").replace("effective in practice", "effective in real use"));
    out.submit = await json(wt, "submit", "-t", "Wording", "-m", "clearer");
    const id = (out.submit as { items: { id: string }[] }).items[0]!.id;
    out.status = await json(wt, "status");
    out.list = await json(wt, "list");
    out.review = await json(repo, "review");
    out.show = await json(repo, "show", id);
    out.comment = await json(repo, "comment", id, "-m", "Why?");
    out.revise = await json(repo, "revise", id, "-m", "Shorter");
    out.reply = await json(wt, "reply", id, "-m", "Because.");
    out.note = await json(repo, "note", "a", "main.tex:3", "-m", "Say more.");
    out.notes = await json(repo, "notes");
    out["feedback --peek"] = await json(wt, "feedback", "--peek");
    out.feedback = await json(wt, "feedback");
    out.reject = await json(repo, "reject", id, "-m", "No.");
    out.undo = await json(repo, "undo", id);
    out.accept = await json(repo, "accept", id, "--no-commit");
    out.sync = await json(wt, "sync");
    out.commit = await json(repo, "commit", "-m", "Wording");
    out.doctor = await json(repo, "doctor");
    out["hooks status"] = await json(repo, "hooks", "status");
    out["agent notify"] = await json(repo, "agent", "notify", "a", "batched");
    out["agent archive"] = await json(repo, "agent", "archive", "a");
    expectBaseline(BASELINE.replace(".json", "-json.json"), Object.fromEntries(Object.entries(out).map(([k, v]) => [k, shape(v, "$")])));
  });
});
