// Runs inside VS Code (--extensionTestsPath) in a window with two projects, Alpha and Beta, that have
// the same file, agent, change ids and texts (fixture.mjs: two-projects). Every step acts on Beta
// and checks that Alpha stays as it was: a mix-up of the two would otherwise look like a success.
// The steps also cross the CLI and the editor: wording saved here and decided there, notes left,
// answered, resolved and reopened on both sides (testing audit cdb7007).
const { execFileSync } = require("node:child_process");
const { existsSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}
const run = (id, ...args) => vscode.commands.executeCommand(id, ...args);

exports.run = async () => {
  const fx = JSON.parse(process.env.STET_IT_FIXTURE);
  const results = [];
  const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });

  /** A project as it is on disk. */
  const onDisk = ({ name, repo, worktree, items }) => {
    const store = join(repo, ".git", "stet");
    const json = (...p) => JSON.parse(readFileSync(join(store, ...p), "utf8"));
    const main = join(repo, fx.file);
    return {
      name,
      repo,
      items,
      uri: vscode.Uri.file(main),
      ready: () => existsSync(join(store, "bin", "stet.mjs")),
      text: () => readFileSync(main, "utf8"),
      item: (id) => json("items", `${id}.json`),
      note: (id) => json("notes", `${id}.json`),
      /** Its file and every change and note. */
      state: () =>
        JSON.stringify([
          readFileSync(main, "utf8"),
          ...["items", "notes"].flatMap((d) =>
            existsSync(join(store, d))
              ? readdirSync(join(store, d))
                  .sort()
                  .map((f) => [f, readFileSync(join(store, d, f), "utf8")])
              : [],
          ),
        ]),
      /** The project's own `stet`, as a terminal runs it; `agent`: in the agent's workspace. */
      cli: (args, { agent = false, cwd = agent ? worktree : repo } = {}) => {
        const { cli } = json("config.json");
        try {
          const out = execFileSync(cli.command, [...cli.args, "--json", ...args], {
            cwd,
            env: { ...process.env, ...(cli.env || {}) },
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          });
          return JSON.parse(out);
        } catch (e) {
          throw new Error(`stet ${args.join(" ")}: ${e.stderr || e.stdout || e.message}`);
        }
      },
    };
  };
  const [alpha, beta] = fx.projects.map(onDisk);
  const [first, second] = beta.items;

  let api;
  /** The extension's project, and a row of its History. */
  const inWindow = (p) => api.tree.ext.allProjects().find((x) => x.name === p.name);
  const historyRow = (p, want) => {
    const walk = (el) => {
      for (const c of api.tree.childrenOf(el, "history")) {
        if (c.project.name === p.name && c.node && want(c.node)) return c;
        if (c.project.name !== p.name) continue;
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    };
    return walk(undefined);
  };
  const noteThread = (p, id) => [...api.threads.notes.values()].find((t) => t.project.name === p.name && t.note.id === id)?.thread;
  const said = (thread) => thread.comments.map((c) => (typeof c.body === "string" ? c.body : c.body.value).replace(/&nbsp;/g, " ").replace(/\\(.)/g, "$1"));

  const steps = [
    [
      "both projects open",
      async () => {
        const ext = vscode.extensions.getExtension("archechef.stet-vscode");
        api = await ext.activate();
        await until("both projects", () => [alpha, beta].every((p) => p.ready() && inWindow(p)?.snapshot.items.length === 2), 30000).catch(() => null);
        const names = api.tree.childrenOf(undefined, "review").map((e) => e.project.name);
        check("the panel lists both projects by name", names.join() === "Alpha,Beta", names.join());
        check("both have the same change ids", alpha.items.join() === beta.items.join() && beta.items.length === 2, JSON.stringify(fx.projects));
      },
    ],
    [
      "accept in a diff, and undo",
      async () => {
        const before = { alpha: alpha.state(), text: beta.text() };
        // Alpha's 1.1 selected in the panel, Beta's in the active diff.
        await run("stet.review.focus");
        const alphaRow = () => api.tree.ext.panel.itemsInOrder().find((e) => e.project.name === "Alpha" && e.node.item.id === first);
        const selected = () => {
          const el = api.tree.ext.tree.selection[0];
          return el?.project.name === "Alpha" && el.node?.item?.id === first;
        };
        // Selecting it shows it in its file, in a preview tab, which the diff then takes over. A
        // refresh while the window starts can empty the selection first: then again.
        let picked = false;
        const inFile = () => {
          const ed = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
          return ed?.document.uri.fsPath === alpha.uri.fsPath && ed.document.getText(ed.selection).length > 0;
        };
        for (let n = 0; n < 4 && !(picked && inFile()); n++) {
          await api.tree.ext.tree.reveal(alphaRow(), { select: true, focus: true });
          picked = await until("the panel's selection", selected, 2000).catch(() => false);
          await until("Alpha's file", inFile, 2000).catch(() => null);
        }
        await sleep(300);
        await run("stet.showDiff", { path: beta.repo, id: first });
        const doc = await until("Beta's diff", () =>
          vscode.workspace.textDocuments.find((d) => d.uri.scheme === "stet-review" && d.uri.query.includes(`ids=${first}`)),
        );
        const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
        const diffTab = () => tabs().find((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.scheme === "stet-review");
        const tab = await until("the diff's tab", diffTab).catch(() => null);
        check("the diff's tab names its project", tab?.label.includes("· Beta:"), tab?.label ?? JSON.stringify(tabs().map((t) => [t.label, t.input])));
        const ed = await vscode.window.showTextDocument(doc);
        const at = doc.positionAt(doc.getText().indexOf("task") + 1);
        ed.selection = new vscode.Selection(at, at);
        await sleep(300);
        await run("stet.accept");
        const accepted = await until("the accept", () => beta.item(first).status === "accepted").catch(() => false);
        check(
          "Accept in Beta's diff accepts Beta's change, with the same one of Alpha selected in the panel",
          picked && accepted && beta.text().includes("the task of"),
          JSON.stringify({ picked, accepted }),
        );
        check("Alpha is as it was after the accept", alpha.state() === before.alpha, alpha.item(first).status);
        const { tooltip, accessibilityInformation: spoken } = api.tree.ext.undos.undoButton;
        check(
          "Undo names the change and its project",
          tooltip.startsWith(`Undo the accept of ${first} in Beta`) && spoken?.label === `Undo the accept of ${first} in Beta`,
          JSON.stringify({ tooltip, spoken }),
        );
        await run("stet.undoLast");
        const undone = await until("the undo", () => beta.item(first).status === "pending").catch(() => false);
        check("Undo takes it out of Beta's file", undone && beta.text() === before.text, beta.item(first).status);
        check("Alpha is as it was after the undo", alpha.state() === before.alpha, alpha.item(first).status);
        // From the diff itself, as its Accept button does it.
        await run("workbench.action.closeAllEditors");
        // The editor's text is the file's again: a change not found in it gets a plain diff.
        await until("Beta's file as it was", async () => (await vscode.workspace.openTextDocument(beta.uri)).getText() === before.text);
        await run("stet.showDiff", { path: beta.repo, id: first });
        await until("Beta's diff again", diffTab);
        await run("stet.accept", { path: beta.repo, id: first });
        // The next change of the same file, as a diff too; selecting its row doesn't open the file over it.
        const inFront = () => {
          const t = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
          return t instanceof vscode.TabInputTextDiff ? new URLSearchParams(t.modified.query).get("ids") : undefined;
        };
        const next = await until("the next change's diff", () => inFront() === second).catch(() => false);
        await sleep(2500);
        check("after Accept in a diff, the next change of the file opens as a diff, and stays", next && inFront() === second, String(inFront()));
        await run("stet.undoLast");
        await until("the second undo", () => beta.item(first).status === "pending" && beta.text() === before.text);
        await run("workbench.action.closeAllEditors");
      },
    ],
    [
      "wording saved here, decided with the CLI, undone from History",
      async () => {
        const before = { alpha: alpha.state(), text: beta.text() };
        await run("stet.edit", { path: beta.repo, id: second });
        const doc = await until("the change's editor", () =>
          vscode.workspace.textDocuments.find(
            (d) => d.uri.scheme === "stet-edit" && new URLSearchParams(d.uri.query).get("id") === second && d.uri.query.includes("beta"),
          ),
        );
        const e = new vscode.WorkspaceEdit();
        e.insert(doc.uri, doc.positionAt(doc.getText().trimEnd().length), " Reworded by me.");
        await vscode.workspace.applyEdit(e);
        await doc.save();
        const draft = beta.item(second).draft;
        check("saving keeps the wording in Beta only", draft?.includes("Reworded by me.") && alpha.state() === before.alpha, draft);
        await run("workbench.action.closeAllEditors");

        beta.cli(["accept", second, "--no-commit"]);
        check("the CLI accepts the change with that wording", beta.text().includes("Reworded by me."), beta.text());
        // The window sees the decision made outside it.
        const row = await until("the change in Beta's History", () =>
          historyRow(beta, (n) => n.type === "item" && n.item.id === second && n.item.status === "accepted"),
        );
        check("Alpha's History has no such change", !historyRow(alpha, (n) => n.type === "item"), "");
        await run("stet.undo", row);
        await until("the undo", () => beta.item(second).status === "pending").catch(() => null);
        const back = beta.item(second);
        check(
          "Undo from History brings the change back with the saved wording, and the file as it was",
          back.status === "pending" && back.draft === draft && beta.text() === before.text,
          JSON.stringify({ status: back.status, draft: back.draft }),
        );
        check("Alpha is as it was all along", alpha.state() === before.alpha, alpha.item(second).status);
      },
    ],
    [
      "notes across the editor and the CLI",
      async () => {
        // Alpha's N1 comes from the CLI, Beta's from a comment thread in the editor.
        alpha.cli(["note", "claude-1", `${fx.file}:7`, "-m", "Alpha's note"]);
        const doc = await vscode.workspace.openTextDocument(beta.uri);
        await vscode.window.showTextDocument(doc);
        const line = doc.positionAt(doc.getText().indexOf("A closing remark")).line;
        const started = vscode.comments.createCommentController("two-projects-test", "Test");
        try {
          const thread = started.createCommentThread(beta.uri, new vscode.Range(line, 0, line, 0), []);
          await run("stet.replyThread", { thread, text: "Beta's note" });
        } finally {
          started.dispose();
        }
        await until("both threads", () => noteThread(alpha, "N1") && noteThread(beta, "N1")).catch(() => null);
        const [a, b] = [noteThread(alpha, "N1"), noteThread(beta, "N1")];
        check(
          "each project's N1 has a thread of its own, named after its project",
          a?.label.includes("· Alpha") && b?.label.includes("· Beta") && said(a)[0] === "Alpha's note" && said(b)[0] === "Beta's note",
          JSON.stringify([a, b].map((t) => t && { label: t.label, said: said(t) })),
        );

        // The agent gets it, and answers; the editor's thread shows that.
        beta.cli(["sync"], { agent: true });
        beta.cli(["reply", "N1", "-m", "Which remark?"], { agent: true });
        const answered = await until("the agent's reply", () => said(noteThread(beta, "N1")).includes("Which remark?")).catch(() => false);
        check("the agent's reply from the CLI shows in Beta's thread", answered, JSON.stringify(said(noteThread(beta, "N1"))));
        check(
          "Alpha's N1 has neither the delivery nor the reply",
          !alpha.note("N1").deliveredAt && !alpha.note("N1").thread.length,
          JSON.stringify(alpha.note("N1")),
        );

        const alphaBefore = alpha.state();
        await run("stet.replyThread", { thread: noteThread(beta, "N1"), text: "The closing one." });
        const told = beta.cli(["notes"]).find((n) => n.id === "N1");
        check(
          "a reply in the editor is in the CLI's notes",
          told?.thread.map((t) => `${t.author}: ${t.text}`).join("|") === "agent: Which remark?|user: The closing one.",
          JSON.stringify(told),
        );
        await run("stet.resolveNote", noteThread(beta, "N1"));
        check(
          "a note resolved in the editor is closed for the CLI",
          beta.note("N1").state === "resolved" && !beta.cli(["notes"]).length && beta.cli(["notes", "--all"]).length === 1,
          beta.note("N1").state,
        );
        const gone = await until("the thread to go", () => !noteThread(beta, "N1")).catch(() => false);
        check("its thread leaves the editor; Alpha's N1 stays open", gone && !!noteThread(alpha, "N1") && alpha.state() === alphaBefore, "");

        const row = await until("N1 in Beta's History", () => historyRow(beta, (n) => n.type === "note" && n.note.id === "N1"));
        await run("stet.reopenNote", row);
        const open = await until("the thread again", () => noteThread(beta, "N1")).catch(() => null);
        check(
          "reopened from History, it is open for the CLI and has its thread and conversation back",
          beta.cli(["notes"]).length === 1 && !!open && said(open).length === 3,
          JSON.stringify({ state: beta.note("N1").state, said: open && said(open) }),
        );
        beta.cli(["note", "resolve", "N1"]);
        const closed = await until("the thread to go", () => !noteThread(beta, "N1")).catch(() => false);
        check("resolved with the CLI, its thread leaves the editor", closed, "");
        check("Alpha is as it was through Beta's whole conversation", alpha.state() === alphaBefore, JSON.stringify(alpha.note("N1")));
      },
    ],
    [
      "the commit row, an agent's first round, and a reply on a decided change",
      async () => {
        const rowsOf = (p) =>
          api.tree
            .childrenOf(undefined, "review")
            .filter((e) => e.project.name === p.name)
            .flatMap((e) => api.tree.childrenOf(e, "review"));
        const commitRow = (p) => rowsOf(p).find((e) => e.node.type === "commit");
        beta.cli(["accept", first, "--no-commit"]);
        await until("the first accept", () => inWindow(beta).snapshot.uncommitted.length === 1);
        const early = !!commitRow(beta);
        beta.cli(["accept", second, "--no-commit"]);
        for (const id of alpha.items) alpha.cli(["reject", id]);
        const row = await until("the commit row", () => commitRow(beta)).catch(() => null);
        const item = row && (await api.tree.treeItemOf(row, "review"));
        check(
          "once nothing is pending, the Review list offers to commit what was accepted",
          !early && item?.label === "2 accepted · Commit accepted changes…" && item.command.command === "stet.finishReview" && !commitRow(alpha),
          JSON.stringify({ early, label: item?.label, alpha: !!commitRow(alpha) }),
        );

        // A new agent's first round, with the list in view and Alpha's file in front.
        await run("stet.review.focus");
        const doc = await vscode.workspace.openTextDocument(alpha.uri);
        await vscode.window.showTextDocument(doc, { preview: false });
        const agent = beta.cli(["agent", "new", "codex-1", "--kind", "codex"]);
        const worktree = agent.worktree ?? agent.agent?.worktree ?? join(beta.repo, "..", "beta-codex-1");
        await until("the agent", () => inWindow(beta).snapshot.agents.length === 2);
        const file = join(worktree, fx.file);
        writeFileSync(file, readFileSync(file, "utf8").replace("A closing remark", "A final remark"));
        beta.cli(["submit", "-t", "Remark"], { cwd: worktree });
        const chosen = () => api.tree.ext.tree.selection[0]?.node?.item;
        const shown = await until("the first proposal's row", () => chosen()?.agent === "codex-1", 10000).catch(() => false);
        await sleep(1000);
        const front = vscode.window.tabGroups.activeTabGroup.activeTab?.input?.uri?.fsPath;
        check(
          "an agent's first proposal is selected in the list, and the file in front stays",
          shown && front === alpha.uri.fsPath,
          JSON.stringify({ chosen: chosen()?.id, front }),
        );

        // A reply on a change already decided: the status bar has a way to it.
        const { button } = api.tree.ext.replies;
        for (const t of api.tree.ext.replies.threads()) api.tree.ext.replies.markRead(t.project, t.item ?? t.note);
        beta.cli(["reply", first, "-m", "It is shorter."], { agent: true });
        const said1 = await until(
          "the button",
          () => api.tree.ext.replies.threads().length === 1 && button.text === "$(comment-unresolved) 1 new reply",
          8000,
        ).catch(() => false);
        void run("stet.showReplies"); // it ends with a message that waits for an answer
        const label = await until(
          "the change's diff",
          () => {
            const t = vscode.window.tabGroups.activeTabGroup.activeTab;
            return t?.label.startsWith(`${first} `) && t.label.includes("before ↔ accepted") && t.label;
          },
          8000,
        ).catch(() => null);
        const inHistory = await until("the row in History", () => api.tree.ext.history.selection[0]?.node?.item?.id === first, 8000).catch(() => false);
        check(
          "New replies goes to a reply on a decided change, in History",
          said1 && label && inHistory,
          JSON.stringify({
            said1,
            front: vscode.window.tabGroups.activeTabGroup.activeTab?.label,
            text: button.text,
            label,
            inHistory,
            history: api.tree.ext.history.visible,
            selected: api.tree.ext.history.selection.map((e) => e.node?.item?.id ?? e.node?.type ?? e.project.name),
          }),
        );
        check("and the button goes once it is read", !api.tree.ext.replies.threads().length, "");
        await run("notifications.clearAll");
        await run("workbench.action.closeAllEditors");
      },
    ],
    [
      "Share my edits, for one project",
      async () => {
        // What View options sets: the setting of Beta's folder, which Beta's agents' `stet` follows.
        const shared = (p) => JSON.parse(readFileSync(join(p.repo, ".git", "stet", "config.json"), "utf8")).shareEdits ?? "manual";
        const before = [alpha, beta].map(shared);
        const folder = vscode.ConfigurationTarget.WorkspaceFolder;
        await vscode.workspace.getConfiguration("stet", vscode.Uri.file(beta.repo)).update("shareEdits", "saved", folder);
        const set = await until("the setting in Beta's config", () => shared(beta) === "saved", 10000).catch(() => false);
        await sleep(1000);
        check(
          "Share my edits set for Beta's folder changes Beta's project only",
          before.join() === "manual,manual" && set && shared(alpha) === "manual",
          JSON.stringify({ before, after: [alpha, beta].map(shared) }),
        );
      },
    ],
  ];
  for (const [name, step] of steps) {
    try {
      // A question no one answers here would wait for good, and nothing would be reported.
      let timer;
      const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error(`still waiting after 40 s; done: ${results.at(-1)?.name}`)), 40000)));
      await Promise.race([step(), late]).finally(() => clearTimeout(timer));
    } catch (e) {
      check(`${name}: ran to the end`, false, e?.stack);
    }
  }
  writeFileSync(process.env.STET_IT_OUT, JSON.stringify({ steps: steps.map(([name]) => name), checks: results }, null, 2));
};
