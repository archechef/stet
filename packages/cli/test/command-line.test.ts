/** The command table: help from it, options checked per command, and runs in the test's own process. */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { doctor } from "@stet/core";
import { describe, expect, it } from "vitest";
import { edit, git, outsideDir, PAPER, read, renamed, setup, write } from "../../core/test/helpers.js";
import { COMMANDS } from "../src/commands.js";
import { commandHelp, EXIT, help, main } from "../src/main.js";
import { GLOBAL_OPTIONS, OPTIONS } from "../src/options.js";
import { VERSION } from "../src/version.js";

/** Run `stet` in-process, collecting its output. */
async function stet(cwd: string, ...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { cwd, stdout: (s) => out.push(s), stderr: (s) => err.push(s), color: false, self: { command: "node", args: ["stet"] } });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("the command table (code quality report 6a517ae, refactoring 5)", () => {
  it("is where the help comes from: every command, under its section", () => {
    const h = help();
    for (const c of COMMANDS) {
      expect(c.usage[0]).toMatch(new RegExp(`^stet ${c.name}\\b`));
      for (const u of c.usage) expect(h).toContain(`  ${u}`);
    }
    expect(h.indexOf("stet init")).toBeLessThan(h.indexOf("Review:"));
    expect(h.indexOf("stet submit")).toBeGreaterThan(h.indexOf("Agent side"));
  });

  it("lets each command take the options its help names", () => {
    for (const c of COMMANDS) {
      const named = c.usage.join(" ").match(/(?<![\w-])--[a-z][\w-]*/g) ?? [];
      for (const flag of named) expect([...GLOBAL_OPTIONS, ...c.options], `stet ${c.name} ${flag}`).toContain(flag.slice(2));
      for (const o of c.options) expect(OPTIONS).toHaveProperty(o);
    }
  });

  it("refuses an option of another command, an unknown option and an unknown command", async () => {
    const { repo } = await setup({ "main.tex": PAPER });
    const commit = await stet(repo, "review", "--commit");
    expect(commit.code).toBe(EXIT.usage);
    expect(commit.err).toBe("error: `stet review` has no option --commit. Run `stet review --help`.");
    expect((await stet(repo, "status", "-t", "x")).err).toContain("`stet status` has no option --title");
    expect((await stet(repo, "--nope")).code).toBe(EXIT.usage);
    const unknown = await stet(repo, "frobnicate");
    expect(unknown.code).toBe(EXIT.unknown);
    expect(unknown.err).toContain("Unknown command 'frobnicate'");
    expect((await stet(repo, "--json", "frobnicate")).out).toBe(JSON.stringify({ error: "Unknown command 'frobnicate'. Run `stet --help`." }));
  });

  it("runs commands in the caller's process and folder, and refuses the reviewer's commands in an agent's workspace", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    const { worktree } = await s.newAgent("a");
    edit(worktree, "main.tex", "the problem", "the task");
    expect((await stet(worktree, "submit", "-t", "Wording")).code).toBe(0);
    const review = await stet(repo, "review");
    expect(review.err).toBe("");
    expect(review.code).toBe(0);
    expect(review.out).toContain('1.1 pending main.tex:4  "problem" → "task"');
    const json = JSON.parse((await stet(repo, "show", "1.1", "--json")).out);
    expect(json.newText).toBe("task");
    const refused = await stet(worktree, "accept", "1.1");
    expect(refused.code).toBe(EXIT.error);
    expect(refused.err).toContain("is for the reviewer, and this is an agent's workspace");
    expect((await stet(worktree, "agent", "list")).code).toBe(0);
  });
});

describe("help for one command, and its mistakes (usability review v0.25.0)", () => {
  it("`stet accept --help` and `stet help accept` show accept's synopsis and options, not the index", async () => {
    const { repo } = await setup({ "main.tex": PAPER });
    const accept = COMMANDS.find((c) => c.name === "accept")!;
    for (const argv of [
      ["accept", "--help"],
      ["help", "accept"],
      ["accept", "-h"],
    ]) {
      const r = await stet(repo, ...argv);
      expect(r.code).toBe(0);
      expect(r.out).toBe(commandHelp(accept));
    }
    expect(commandHelp(accept)).toMatch(/^stet accept/);
    expect(commandHelp(accept)).toContain("--no-commit");
    expect(commandHelp(accept)).not.toContain("stet profile");
    expect((await stet(repo, "--help")).out).toBe(help());
  });

  it("a mistyped option names the command's help, and the option meant", async () => {
    const { repo } = await setup({ "main.tex": PAPER });
    const r = await stet(repo, "accept", "1.1", "--no-commmit");
    expect(r.code).toBe(EXIT.usage);
    expect(r.err).toContain("Did you mean --no-commit?");
    expect(r.err).toContain("Run `stet accept --help`.");
    expect((await stet(repo, "accept", "1.1", "--zzzzzz")).err).not.toContain("Did you mean");
  });

  it("`stet preview` refuses an option its mode doesn't take, rather than ignoring it", async () => {
    const { repo } = await setup({ "main.tex": PAPER });
    const status = await stet(repo, "preview", "status", "--page", "2");
    expect(status.code).toBe(EXIT.usage);
    expect(status.err).toContain("`stet preview status` takes no --page");
    expect((await stet(repo, "preview", "setup", "--page", "1")).err).toContain("`stet preview setup` takes no --page");
    expect((await stet(repo, "preview", "all", "--extras")).err).toContain("`stet preview all` takes no --extras");
    expect((await stet(repo, "preview", "1.1", "--before")).err).toContain("--before is for a whole page");
  });
});

describe("stet profile import", () => {
  it("installs a profile, makes it the project's language with --use, and ignores its build files on request", async () => {
    const dir = outsideDir();
    write(
      dir,
      "proofs.mjs",
      `export const apiVersion = 1;
export default {
  id: "proofs", name: "Proofs", files: "proofs", defaultFiles: ["*.prf"], extensions: /\\.prf$/, fence: "prf", document: true,
  buildFiles: ["_out/"],
  agentTerms: { location: 'main.prf:1 "step"', linked: "x", compiles: "x", reference: "x", dependencies: "x" },
};
`,
    );
    const { repo } = await setup({ "main.prf": "a\n" });
    const other = (await setup({ "notes.prf": "b\n" })).repo; // set up before the import: not Proofs yet
    const first = await stet(repo, "profile", "import", join(dir, "proofs.mjs"));
    expect(first.err).toBe("");
    expect(first.out).toContain("Installed the language profile 'proofs' (Proofs).");
    expect(first.out).toContain("--use");
    expect(first.out).toContain("Its build files git doesn't ignore yet: _out/ (add them with --ignore-build-files)");
    const used = await stet(repo, "profile", "import", join(dir, "proofs.mjs"), "--use", "--ignore-build-files");
    expect(used.out).toContain("It is the project's language");
    expect(used.out).toContain("Added to .gitignore: _out/");
    expect(read(repo, ".gitignore")).toContain("_out/\n");
    expect(JSON.parse((await stet(repo, "profile", "import", join(dir, "proofs.mjs"), "--json")).out)).toMatchObject({
      id: "proofs",
      language: "proofs",
      buildFiles: [],
    });
    // Your profile library: another project uses it without the file.
    expect((await stet(other, "profile", "list")).out).toMatch(/proofs Proofs \(\*\.prf\)$/m);
    const use = await stet(other, "profile", "use", "proofs");
    expect(use.out).toContain("Installed the language profile 'proofs' (Proofs) from your profile library.");
    expect(use.out).toContain("It is the project's language");
    expect((await stet(other, "profile", "list")).out).toContain("proofs Proofs (*.prf) — in this project");
    expect((await stet(other, "profile", "forget", "proofs")).out).toContain("Projects that use it keep their copy.");
    expect((await stet(other, "profile", "list")).out).toContain("Your profile library is empty");
    expect((await stet(repo, "profile", "nope")).code).toBe(EXIT.usage);
  });
});

describe("the version (code quality report 6a517ae)", () => {
  it("is the package's, in the file the release script sets", () => {
    const root = join(__dirname, "..", "..", "..");
    const pkg = JSON.parse(readFileSync(join(root, "packages", "cli", "package.json"), "utf8"));
    expect(VERSION).toBe(pkg.version);
    // scripts/release.mjs finds the version by these two lines; they must still point at VERSION.
    const release = readFileSync(join(root, "scripts", "release.mjs"), "utf8");
    const file = /const CLI_SRC = "([^"]+)";/.exec(release)?.[1];
    expect(file).toBeDefined();
    expect(/const VERSION = "([^"]+)";/.exec(readFileSync(join(root, file!), "utf8"))?.[1]).toBe(pkg.version);
  });
});

describe("deciding a group that has nothing pending (decisions review db49f7d, 6)", () => {
  it("is an error for reject, as for accept", async () => {
    const { repo, g } = await renamed();
    expect((await stet(repo, "accept", g.id)).code).toBe(0);
    const r = await stet(repo, "reject", g.id);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(`${g.id} has no pending items.`);
    expect((await stet(repo, "accept", g.id)).err).toContain(`${g.id} has no pending items.`);
  });
});

describe("stet preview setup --extras (core profile review db49f7d, 9)", () => {
  it("says a typesetter without extras has none, and downloads nothing", async () => {
    const { stet: s, repo } = await setup({ "main.typ": "= Intro\nHello.\n" });
    await s.setLanguage("typst");
    const r = await stet(repo, "preview", "setup", "--extras");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("have no extras to add");
  });
});

describe("agent refresh after an update moved the CLI (release readiness v1)", () => {
  it("records the running command when the recorded script is gone, and writes that one", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER }, { cli: { command: "/usr/bin/node", args: ["/gone/stet-0.20.0.mjs"] } });
    const { worktree: wt } = await s.newAgent("a");
    const r = await stet(repo, "agent", "refresh", "a");
    expect(r.code).toBe(0);
    expect((await s.config()).cli).toEqual({ command: "node", args: ["stet"] });
    const mcp = JSON.parse(readFileSync(join(wt, ".mcp.json"), "utf8"));
    expect(mcp.mcpServers.stet).toMatchObject({ command: "node", args: ["stet", "mcp"] });
  });
});

describe("agent commands after an update (release readiness follow-up)", () => {
  const OLD = { command: "/usr/bin/node", args: ["/gone/stet-0.20.0.mjs"] };

  it("refuse a missing name before changing anything", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER }, { cli: OLD });
    const { worktree: wt } = await s.newAgent("a");
    const mcp = readFileSync(join(wt, ".mcp.json"), "utf8");
    for (const sub of ["refresh", "new"]) {
      const r = await stet(repo, "agent", sub, "--json");
      expect(r.code).toBe(EXIT.usage);
      expect((await s.config()).cli).toEqual(OLD);
      expect(readFileSync(join(wt, ".mcp.json"), "utf8")).toBe(mcp);
    }
    expect((await stet(repo, "agent", "refresh", "nobody")).code).not.toBe(0);
    expect((await s.config()).cli).toEqual(OLD);
  });

  it("rewrite, when run again, the workspace the first refresh couldn't", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER }, { cli: OLD });
    const a = await s.newAgent("a");
    await s.newAgent("b");
    rmSync(join(a.worktree, ".claude"), { recursive: true, force: true });
    write(a.worktree, ".claude", "in the way\n");
    expect((await stet(repo, "agent", "refresh", "b")).code).toBe(0);
    expect((await s.config()).cli).toEqual({ command: "node", args: ["stet"] });
    rmSync(join(a.worktree, ".claude"), { force: true });
    expect((await stet(repo, "agent", "refresh", "b")).code).toBe(0);
    expect(readFileSync(join(a.worktree, ".claude", "settings.json"), "utf8")).toContain("'node' 'stet' guard");
  });

  it("record the running command when the recorded program is gone, and doctor says so", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER }, { cli: { command: "/gone/node", args: [join(process.cwd(), "package.json")] } });
    await s.newAgent("a");
    const checks = await doctor(repo);
    expect(checks.find((c) => c.name === "stet command")).toMatchObject({ status: "error", message: expect.stringContaining("/gone/node") });
    expect((await stet(repo, "agent", "refresh", "a")).code).toBe(0);
    expect((await s.config()).cli).toEqual({ command: "node", args: ["stet"] });
  });
});

describe("agent archive --remove (release readiness 0d3e305, P1)", () => {
  it("refuses while the agent has commits it did not submit, and keeps everything", async () => {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt, branch } = await s.newAgent("a");
    edit(wt, "main.tex", "effective in practice", "effective in real use");
    git(wt, "commit", "-qam", "mine, not submitted");
    const tip = git(repo, "rev-parse", `refs/heads/${branch}`);
    const r = await stet(repo, "agent", "archive", "a", "--remove", "--json");
    expect(r.code).not.toBe(0);
    expect(`${r.out}${r.err}`).toMatch(/1 commit not submitted/);
    expect(existsSync(wt)).toBe(true);
    expect(git(repo, "rev-parse", `refs/heads/${branch}`)).toBe(tip);
    expect((await s.store.getAgent("a"))!.state).toBe("active");
    // Asked for explicitly, it goes.
    expect((await stet(repo, "agent", "archive", "a", "--remove", "--force")).code).toBe(0);
    expect(existsSync(wt)).toBe(false);
  });
});

describe("contradicting options and stray operands (release readiness v1)", () => {
  async function linked() {
    const { stet: s, repo } = await setup({ "main.tex": PAPER });
    const { worktree: wt } = await s.newAgent("a");
    edit(wt, "main.tex", "the problem", "the task");
    edit(wt, "main.tex", "$a+b=c$", "$a+b=d$");
    const { items } = await s.submit("a", { title: "t" });
    await s.group(
      "a",
      items.map((i) => i.id),
      "linked",
      "pair",
      { reason: "both in one claim" },
    );
    return { s, repo, ids: items.map((i) => i.id) };
  }

  it("are usage errors (exit 2), and change nothing", async () => {
    const { s, repo, ids } = await linked();
    const head = (await s.repo.revParse("HEAD"))!;
    for (const argv of [
      ["accept", ...ids, "--commit", "--no-commit", "--json"],
      ["accept", ids[0]!, "--text", "x", "--text-file", "f.txt"],
      ["reject", ids[0]!, "--all", "--only", "--json"],
      ["commit", "unexpected-id", "--json"],
      ["setup", "codex", "extra", "--print"],
    ]) {
      const r = await stet(repo, ...argv);
      expect(r.code, argv.join(" ")).toBe(EXIT.usage);
    }
    expect(read(repo, "main.tex")).toBe(PAPER);
    expect((await s.listItems()).map((i) => i.status)).toEqual(["pending", "pending"]);
    expect(await s.repo.revParse("HEAD")).toBe(head);
  });

  it("stet setup --print --json prints JSON", async () => {
    const { repo } = await setup({ "main.tex": PAPER });
    const r = await stet(repo, "setup", "codex", "--print", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).command.slice(0, 3)).toEqual(["codex", "mcp", "add"]);
  });
});
