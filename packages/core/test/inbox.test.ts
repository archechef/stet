import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { checkToolUse } from "../src/guard.js";
import { findInbox, followInbox, INBOX_FILE, INBOX_TIMING, InboxWriter, parseInboxLine } from "../src/inbox.js";
import { StetMcpServer, serveStdio } from "../src/mcp.js";
import { NOTIFY_TRIGGERS, notifyMode, triggerOf } from "../src/model.js";
import { edit, git, PAPER, read, setup, write } from "./helpers.js";

const FAKE_CLI = { command: process.execPath, args: ["/opt/stet/cli.js"] };
const keys = (wt: string) =>
  (existsSync(join(wt, INBOX_FILE)) ? readFileSync(join(wt, INBOX_FILE), "utf8") : "")
    .split("\n")
    .map((l) => parseInboxLine(l)?.key)
    .filter(Boolean);

describe("agent inbox", () => {
  it("gets one line per feedback event, waiting note and needed sync, once each", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.setNotify("a", "now");
    expect(read(a.worktree, INBOX_FILE)).toBe(""); // created with the workspace, so watchers can start at once
    const w = new InboxWriter(stet, "a");
    expect(await w.tick()).toEqual([]);

    edit(a.worktree, "main.tex", "the problem", "the task");
    edit(a.worktree, "main.tex", "$a+b=c$", "$a+b=d$");
    const r = await stet.submit("a", { title: "t" });
    expect(await w.tick()).toEqual([]); // the agent's own submission is no news

    await stet.reject([r.items[0]!.id], { reason: "keep it" });
    await stet.comment(r.items[1]!.id, "Why d?");
    await stet.addNote("a", { file: "main.tex", fromLine: 6 }, "Tone this down.");
    const lines = await w.tick();
    expect(lines.map((l) => l.key)).toEqual([expect.stringMatching(/^feedback#\d+$/), expect.stringMatching(/^feedback#\d+$/), "note:N1"]);
    expect(lines[0]!.text).toMatch(/^REJECTED .*reason: keep it.*stet_get_feedback\)$/);
    expect(lines[2]!.text).toMatch(/note N1 .*"Tone this down\."/);
    expect(await w.tick(true)).toEqual([]); // nothing twice

    // The user commits other work: one line until the agent syncs.
    write(repo, "other.tex", "x\n");
    git(repo, "add", "other.tex");
    git(repo, "commit", "-qm", "other");
    expect((await w.tick()).map((l) => l.key)).toEqual([expect.stringMatching(/^sync:/)]);
    expect(await w.tick(true)).toEqual([]);

    // A second writer (another session in the same workspace) does not repeat what is there.
    expect(await new InboxWriter(stet, "a").tick()).toEqual([]);
    expect(keys(a.worktree)).toHaveLength(4);

    await stet.archiveAgent("a");
    expect((await w.tick(true)).map((l) => l.key)).toEqual(["archived"]);
  });

  it("finishes a running check before stop resolves, and writes nothing after it", async () => {
    // On Windows a check still running (git, the inbox file) kept the workspace from being removed.
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "Shorter.");
    const w = new InboxWriter(stet, "a");
    let settled = false;
    const t = w.tick(true).then((l) => {
      settled = true;
      return l;
    });
    await w.stop();
    expect(settled).toBe(true);
    expect(await t).toEqual([]); // stopped before it wrote
    expect(read(a.worktree, INBOX_FILE)).toBe("");
    expect(await w.tick(true)).toEqual([]);
  });

  it("is stopped and done when the MCP server's input ends", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "Shorter.");
    const server = new StetMcpServer({ cwd: a.worktree, version: "test" });
    const input = new PassThrough();
    const done = serveStdio(server, input, new PassThrough());
    input.end();
    await done;
    const before = read(a.worktree, INBOX_FILE);
    rmSync(a.worktree, { recursive: true, force: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(a.worktree)).toBe(false);
    expect(before === "" || /note:N1/.test(before)).toBe(true);
  });

  it("does not write through a link the agent planted", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.setNotify("a", "now");
    const target = join(repo, "victim.txt");
    writeFileSync(target, "original\n");
    try {
      rmSync(join(a.worktree, INBOX_FILE));
      symlinkSync(target, join(a.worktree, INBOX_FILE));
    } catch {
      return; // no symlinks here (Windows without privilege)
    }
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "Shorter.");
    await new InboxWriter(stet, "a").tick();
    expect(readFileSync(target, "utf8")).toBe("original\n");
    expect(keys(a.worktree)).toEqual(["note:N1"]);
  });

  it("stays out of proposals and is protected by the guard, except reading it", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "Shorter.");
    await new InboxWriter(stet, "a").tick();
    edit(a.worktree, "main.tex", "the problem", "the task");
    const r = await stet.submit("a", { title: "t" });
    expect(r.items.map((i) => i.file)).toEqual(["main.tex"]);

    const ctx = { worktree: a.worktree, mainPath: stet.mainPath, commonDir: stet.commonDir, cli: FAKE_CLI };
    const bash = (command: string) => checkToolUse({ cwd: a.worktree, tool_name: "Bash", tool_input: { command } }, ctx);
    expect(bash("tail -n 0 -f .stet/inbox")).toBeNull();
    // Reading .stet with errors thrown away, or in a chain of reading commands (bug report C36).
    expect(bash("grep -rn accepted .stet/ 2>/dev/null")).toBeNull();
    expect(bash("cd .stet && grep -c sync inbox | head -1")).toBeNull();
    expect(bash("echo hi > .stet/inbox")).toMatch(/Stet manages/);
    expect(bash("grep x .stet/inbox > .stet/inbox2")).toMatch(/Stet manages/);
    expect(bash("cat .stet/inbox; rm .stet/inbox")).toMatch(/Stet manages/);
    expect(bash("find .stet -name inbox -delete")).toMatch(/Stet manages/);
    expect(bash("cat .stet/inbox <(python3 -c 1)")).toMatch(/Stet manages/);
    expect(checkToolUse({ cwd: a.worktree, tool_name: "Write", tool_input: { file_path: join(a.worktree, INBOX_FILE) } }, ctx)).toMatch(/managed by Stet/);
  });
});

describe("notification modes", () => {
  it("batched (the default) waits until the reviewer pauses, then writes everything at once", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    expect(notifyMode(a)).toBe("batched");
    const w = new InboxWriter(stet, "a", { ...INBOX_TIMING, quiet: 300 });
    await w.tick();
    edit(a.worktree, "main.tex", "the problem", "the task");
    edit(a.worktree, "main.tex", "$a+b=c$", "$a+b=d$");
    const { items } = await stet.submit("a", { title: "t" });
    await stet.reject([items[0]!.id]);
    expect(await w.tick()).toEqual([]); // the reviewer is still at it
    await stet.reject([items[1]!.id]);
    expect(await w.tick()).toEqual([]);
    await new Promise((r) => setTimeout(r, 350));
    expect((await w.tick()).map((l) => l.key)).toEqual([expect.stringMatching(/^feedback#/), expect.stringMatching(/^feedback#/)]);
  });

  it("off writes nothing; switched on again, what arrived meanwhile is written", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    expect(await stet.setNotify("a", "off")).toBe(true);
    expect(await stet.setNotify("a", "off")).toBe(false);
    const w = new InboxWriter(stet, "a");
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "Shorter.");
    expect(await w.tick(true)).toEqual([]);
    expect(read(a.worktree, INBOX_FILE)).toBe("");
    await stet.setNotify("a", "now");
    expect((await w.tick()).map((l) => l.key)).toEqual(["note:N1"]);
    await expect(stet.setNotify("a", "loud" as any)).rejects.toThrow(/Unknown notification mode/);
  });
});

describe("what wakes an agent", () => {
  it("writes only the kinds of news chosen; the others arrive once switched on", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.setNotify("a", "now");
    expect(await stet.setNotifyOn("a", ["note"])).toBe(true);
    const w = new InboxWriter(stet, "a");
    edit(a.worktree, "main.tex", "the problem", "the task");
    const { items } = await stet.submit("a", { title: "t" });
    await stet.reject([items[0]!.id]);
    expect(await w.tick(true)).toEqual([]);
    await stet.addNote("a", { file: "main.tex", fromLine: 6 }, "Shorter.");
    expect((await w.tick(true)).map((l) => l.key)).toEqual(["note:N1"]);
    await stet.setNotifyOn("a", [...NOTIFY_TRIGGERS]);
    expect((await w.tick(true)).map((l) => l.text)).toEqual([expect.stringMatching(/^REJECTED/)]);
    await expect(stet.setNotifyOn("a", ["everything" as any])).rejects.toThrow(/Unknown kind/);
  });

  it("tells saves from commits", async () => {
    const { stet, repo } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    await stet.newAgent("a");
    await stet.setNotify("a", "now");
    await stet.setShareEdits("saved");
    await stet.setNotifyOn("a", ["document"]);
    const w = new InboxWriter(stet, "a");
    edit(repo, "main.tex", "It scales", "It also scales"); // a save, seen by agents
    expect(await w.tick(true)).toEqual([]);
    await stet.setNotifyOn("a", ["save"]);
    expect((await w.tick(true)).map((l) => l.key)).toEqual([expect.stringMatching(/^sync:/)]);

    await stet.sync("a");
    await stet.setNotifyOn("a", ["document"]);
    git(repo, "commit", "-qam", "edit"); // the same text, committed: no news
    write(repo, "other.tex", "x\n");
    git(repo, "add", "other.tex");
    git(repo, "commit", "-qm", "other"); // main moved on: a document change
    expect((await w.tick(true)).map((l) => l.key)).toEqual([expect.stringMatching(/^sync:/)]);
  });

  it("Notify now wakes the agent whatever its settings", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.setNotify("a", "off");
    const got = (async () => {
      for await (const l of followInbox(join(a.worktree, INBOX_FILE), { once: true, poll: 20, settle: 30 })) return l;
      return undefined;
    })();
    await new Promise((r) => setTimeout(r, 50));
    await stet.pingAgent("a", "Round 3 is reviewed.");
    const line = await got;
    expect(line!.key).toMatch(/^ping:/);
    expect(line!.text).toMatch(/check in now: "Round 3 is reviewed\."/);
    await stet.archiveAgent("a");
    await expect(stet.pingAgent("a")).rejects.toThrow(/archived/);
  });

  it("sorts events into kinds", () => {
    expect(triggerOf({ type: "accepted" })).toBe("accepted");
    expect(triggerOf({ type: "repeat_rejected" })).toBe("rejected");
    expect(triggerOf({ type: "revision_requested" })).toBe("revision");
    expect(triggerOf({ type: "note_comment" })).toBe("comment");
    expect(triggerOf({ type: "stale" })).toBe("document");
    expect(triggerOf({ type: "reopened", data: { was: "rejected" } })).toBe("rejected");
  });
});

describe("stet watch", () => {
  it("is allowed by the guard exactly as the instructions give it", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    // As installed by the VS Code extension: in the project's git dir, on VS Code's runtime.
    const cli = { command: process.execPath, args: [join(stet.commonDir, "stet", "bin", "stet.mjs")], env: { ELECTRON_RUN_AS_NODE: "1" } };
    const ctx = { worktree: a.worktree, mainPath: stet.mainPath, commonDir: stet.commonDir, cli };
    const bash = (command: string) => checkToolUse({ cwd: a.worktree, tool_name: "Bash", tool_input: { command } }, ctx);
    const q = (s: string) => `'${s}'`;
    const cmd = `ELECTRON_RUN_AS_NODE='1' ${q(process.execPath)} ${q(cli.args[0]!)}`;
    expect(bash(`${cmd} watch`)).toBeNull();
    expect(bash(`${cmd} watch --once`)).toBeNull();
    // Help only reads too, so agents can find the CLI's commands (bug report C36).
    expect(bash(`${cmd} help`)).toBeNull();
    expect(bash(`${cmd} --help`)).toBeNull();
    expect(bash(`${cmd} submit --help`)).toBeNull();
    expect(bash(`${cmd} help; touch x`)).not.toBeNull();
    expect(bash(`stet watch --once`)).toBeNull();
    // Anything more still refers to the project's git dir.
    expect(bash(`${cmd} watch; rm -rf x`)).not.toBeNull();
    expect(bash(`${cmd} sync`)).not.toBeNull();
    expect(bash(`${cmd} watch --out ${q(join(stet.commonDir, "x"))}`)).not.toBeNull();
    expect(bash(`ELECTRON_RUN_AS_NODE=0 ${q(process.execPath)} ${q(cli.args[0]!)} watch`)).not.toBeNull();
    expect(checkToolUse({ cwd: a.worktree, tool_name: "Bash", tool_input: { command: `${cmd} watch` } }, { ...ctx, cli: undefined as any })).not.toBeNull();
  });

  it("follows the inbox from now on; --once ends after the first batch", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.setNotify("a", "now");
    const w = new InboxWriter(stet, "a");
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "Old news.");
    await w.tick();
    const inbox = await findInbox(join(a.worktree));
    expect(inbox).toBe(join(a.worktree, INBOX_FILE));

    const got: string[] = [];
    const done = (async () => {
      for await (const l of followInbox(inbox!, { once: true, poll: 20, settle: 50 })) got.push(l.key);
    })();
    await new Promise((r) => setTimeout(r, 60));
    await stet.addNote("a", { file: "main.tex", fromLine: 6 }, "One.");
    await stet.addNote("a", { file: "main.tex", fromLine: 8 }, "Two.");
    await w.tick();
    await done;
    expect(got).toEqual(["note:N2", "note:N3"]);
  });
});

describe("MCP tool results", () => {
  it("mention what arrived while the agent worked", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    const server = new StetMcpServer({ cwd: a.worktree, version: "test" });
    edit(a.worktree, "main.tex", "the problem", "the task");
    const r = await stet.submit("a", { title: "t" });
    const quiet = await server.callTool("stet_list", {});
    expect(quiet.content).toHaveLength(1);

    await stet.reject([r.items[0]!.id]);
    await stet.addNote("a", { file: "main.tex", fromLine: 6 }, "Tone this down.");
    const loud = await server.callTool("stet_list", {});
    expect(loud.content.at(-1)!.text).toBe("Stet: 1 unread feedback event(s) (call stet_get_feedback); 1 note(s) from the reviewer waiting (call stet_sync).");
    // The tools that report this anyway don't repeat it.
    expect((await server.callTool("stet_status", {})).content).toHaveLength(1);
  });
});

describe("inbox: release readiness 0d3e305", () => {
  it("watch --once resumes where the last one stopped, and ends when the workspace is deleted", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.setNotify("a", "now");
    const w = new InboxWriter(stet, "a");
    const inbox = join(a.worktree, INBOX_FILE);
    const once = async () => {
      const got: string[] = [];
      for await (const l of followInbox(inbox, { once: true, resume: true, poll: 20, settle: 50 })) got.push(l.key);
      return got;
    };
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "One.");
    await w.tick();
    const first = once();
    await new Promise((r) => setTimeout(r, 40));
    await stet.addNote("a", { file: "main.tex", fromLine: 6 }, "Two.");
    await w.tick();
    expect(await first).toEqual(["note:N2"]);
    // Written while no watcher ran: the next one gets it at once.
    await stet.addNote("a", { file: "main.tex", fromLine: 8 }, "Three.");
    await w.tick();
    expect(await once()).toEqual(["note:N3"]);
    rmSync(a.worktree, { recursive: true, force: true });
    expect(await once()).toEqual(["removed"]);
  });

  it("two servers for one workspace write a note's line once", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    const a = await stet.newAgent("a");
    await stet.setNotify("a", "now");
    const [w1, w2] = [new InboxWriter(stet, "a"), new InboxWriter(stet, "a")];
    await w1.tick();
    await w2.tick();
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "One.");
    await w1.tick(true);
    await w2.tick(true);
    expect(read(a.worktree, INBOX_FILE).match(/ note:N1 /g)).toHaveLength(1);
  });

  it("batched news is written after maxWait, however busy the store stays", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    await stet.newAgent("a");
    const w = new InboxWriter(stet, "a", { ...INBOX_TIMING, poll: 20, quiet: 300, maxWait: 400 });
    await w.tick();
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "One.");
    const b = await stet.newAgent("b");
    let written: string[] = [];
    for (let k = 0; k < 12 && !written.length; k++) {
      // Another agent keeps the store busy.
      edit(b.worktree, "main.tex", k ? `round ${k - 1}` : "the problem", `round ${k}`);
      await stet.submit("b", { title: `r${k}` });
      written = (await w.tick()).map((l) => l.key);
      await new Promise((r) => setTimeout(r, 60));
    }
    expect(written).toEqual(["note:N1"]);
  });

  it("alerts a note opened again before the agent had it, and not a comment on one it hasn't had", async () => {
    const { stet } = await setup({ "main.tex": PAPER }, { cli: FAKE_CLI });
    await stet.newAgent("a");
    await stet.setNotify("a", "now");
    const w = new InboxWriter(stet, "a");
    await w.tick();
    await stet.addNote("a", { file: "main.tex", fromLine: 4 }, "One.");
    expect((await w.tick()).map((l) => l.key)).toEqual(["note:N1"]);
    await stet.replyNote("N1", "And more.", "user");
    expect(await w.tick(true)).toEqual([]);
    await stet.resolveNote("N1");
    await stet.reopenNote("N1");
    expect((await w.tick(true)).map((l) => l.key)).toEqual([expect.stringMatching(/^note:N1@/)]);
  });
});
