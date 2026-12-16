/** The design suggestions of the usability review of v0.25.0: prompts, undo, filter, the commit step, replies, resuming. */
import { type Agent, type Changeset, foldPath, type Group, type Item, type Note } from "@stet/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeActions, undoText } from "../src/actions.js";
import { Navigation } from "../src/commands/navigation.js";
import { ReviewCommands } from "../src/commands/review.js";
import type { El } from "../src/common.js";
import { StetExtension } from "../src/extension.js";
import { filterFor, firstRounds, type PanelFilter, type Snapshot, TreeModel } from "../src/model.js";
import type { Project } from "../src/project.js";
import { bulkQuestion, hiddenText, rejectManyTitle, rejectTitle, undidText } from "../src/questions.js";
import { LastReviewed, leftText, resumeAt } from "../src/resume.js";
import { rowView, statusView } from "../src/rows.js";
import { ago } from "../src/text.js";
import { ReviewTree } from "../src/tree.js";
import { UndoStack } from "../src/undo.js";
import { replyRow, UnreadReplies } from "../src/unread.js";
import { commands, fake, TabInputTextDiff, Uri } from "./fake-vscode.js";
import { makeItem } from "./fixtures.js";

beforeEach(() => fake.reset());
afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse("2026-12-15T12:00:00Z");
const agent = (id: string): Agent => ({ id, kind: "claude-code", worktree: `/w/${id}`, state: "active" }) as Agent;
const round = (id: string, by = "a", submittedAt = ""): Changeset =>
  ({ id, agent: by, title: "t", rationale: "", submittedAt, items: [], groups: [] }) as unknown as Changeset;
const linked = (items: string[], extra: Partial<Group> = {}): Group =>
  ({ id: "G1", agent: "a", changeset: "C1", kind: "linked", title: "Terms", rationale: null, source: "auto", items, state: "open", ...extra }) as Group;
const free = (id: string, extra: Partial<Item> = {}) => makeItem(id, { groups: [], ...extra });
const decided = (status: Item["status"], decision: string) =>
  ({
    status,
    history: [{ at: "", status, by: "user", decision }],
    ...(status === "accepted" ? { resolution: { appliedText: "new", edited: false, committed: null } } : {}),
  }) as Partial<Item>;

const snapshot = (items: Item[], extra: Partial<Snapshot> = {}): Snapshot => ({
  agents: [agent("a")],
  changesets: [round("C1")],
  groups: [],
  items,
  notes: [],
  syncNeeded: new Set(),
  uncommitted: items.filter((i) => i.status === "accepted"),
  unshared: false,
  missing: [],
  ...extra,
});

/** A window's hub with these projects, recording where it goes. */
function hub(projects: Record<string, Snapshot>, opts: { visible?: boolean; memory?: Record<string, unknown> } = {}) {
  const went: string[] = [];
  const revealed: { id: string; select?: boolean; focus?: boolean }[] = [];
  const memory = opts.memory ?? {};
  const stet: Record<string, (...a: any[]) => Promise<any>> = {};
  const ps = Object.entries(projects).map(
    ([name, s]) => ({ name, mainPath: `/w/${name}`, snapshot: s, stet, fileUri: (f: string) => Uri.file(`/w/${name}/${f}`) }) as unknown as Project,
  );
  const ext: any = {
    allProjects: () => ps,
    projects: new Map(ps.map((p) => [foldPath(p.mainPath), p])),
    models: new Map<string, TreeModel>(),
    model(p: Project, mode: "review" | "history" = "review") {
      const key = `${mode}|${p.mainPath}`;
      if (!ext.models.has(key)) ext.models.set(key, new TreeModel(p.snapshot, mode, mode === "review" ? filterFor(ext.panel.filter, p.mainPath) : null));
      return ext.models.get(key);
    },
    tree: {
      visible: opts.visible ?? true,
      selection: [] as El[],
      message: undefined,
      reveal: async (e: El, o: { select?: boolean; focus?: boolean }) =>
        void revealed.push({ id: e.node?.type === "item" ? e.node.item.id : (e.node?.type ?? ""), ...o }),
    },
    ctx: { workspaceState: { get: (k: string) => memory[k], update: async (k: string, v: unknown) => void (memory[k] = JSON.parse(JSON.stringify(v))) } },
    onProjectChanged: async () => undefined,
    preview: { follow: () => undefined },
    run: async (_p: Project, fn: () => Promise<unknown>) => fn(),
    saveFiles: async () => undefined,
    revealInHistory: async (i: Item) => void went.push(`history ${i.id}`),
    targetItem: async (arg: any) => {
      const p = arg.project ?? ext.projects.get(foldPath(arg.path));
      const item = ext.model(p).item(arg.node?.item.id ?? arg.id);
      return item && { project: p, item };
    },
    target: async (arg: unknown) => arg,
  };
  ext.panel = new ReviewTree(ext as StetExtension);
  ext.last = new LastReviewed(ext as StetExtension);
  ext.replies = new UnreadReplies(ext as StetExtension);
  ext.undos = new UndoStack(ext as StetExtension);
  ext.reviewing = new ReviewCommands(ext as StetExtension);
  const nav = new Navigation(ext as StetExtension);
  ext.navigation = {
    showItem: async (e: El) => {
      const item = (e.node as { item: Item }).item;
      went.push(`file ${item.id}`);
      ext.last.at(e.project, item);
    },
    showDiff: async (e: El) => void went.push(`diff ${(e.node as { item: Item }).item.id}`),
    showNextDiff: async (e: El) => void went.push(`diff ${(e.node as { item: Item }).item.id}`),
    showsDiffOf: (p: Project, i: Item) => nav.showsDiffOf(p, i),
  };
  ext.notes = { showNote: async (e: El) => void went.push(`note ${(e.node as { note: Note }).note.id}`) };
  /** The project after a decision: its snapshot changed and the models with it. */
  const change = (p: Project, items: Item[]) => {
    (p as { snapshot: Snapshot }).snapshot = { ...p.snapshot, items, uncommitted: items.filter((i) => i.status === "accepted") };
    ext.models.clear();
  };
  return { ext: ext as StetExtension, ps, went, revealed, memory, stet, change };
}
const el = (project: Project, item: Item): El => ({ project, node: { type: "item", item, parent: "C1" } });

describe("the reason box says what is rejected", () => {
  it("names the scope chosen for a linked change", () => {
    expect(rejectTitle(["2.1"], [])).toBe("Reject 2.1");
    expect(rejectTitle(["2.1"], ["2.2"], "all")).toBe("Reject 2 linked changes (2.1, 2.2)");
    expect(rejectTitle(["2.1"], ["2.2"], "revise-rest")).toBe("Reject 2.1 and request a revision of the rest (2.2)");
    expect(rejectTitle(["2.1"], ["2.2"], "only")).toBe("Reject only 2.1");
    const many = Array.from({ length: 9 }, (_, i) => `2.${i + 2}`);
    expect(rejectTitle(["2.1"], many, "all")).toBe("Reject 10 linked changes (2.1, 2.2, 2.3, 2.4, 2.5 and 5 more)");
    expect(rejectManyTitle(3, 2, "all")).toBe("Reject the 3 selected changes and the 2 linked with them");
    expect(rejectManyTitle(3, 2, "only")).toBe("Reject only the 3 selected changes");
    expect(rejectManyTitle(3, 0)).toBe("Reject 3 changes");
  });

  it.each([
    [0, "Reject 2 linked changes (1.1, 1.2)", "all"],
    [1, "Reject 1.1 and request a revision of the rest (1.2)", "revise-rest"],
    [2, "Reject only 1.1", "only"],
  ])("after choice %i in the list, with that choice acted on", async (k, title, mode) => {
    const items = [makeItem("1.1"), makeItem("1.2")];
    const h = hub({ P: snapshot(items, { groups: [linked(["1.1", "1.2"])] }) });
    const asked: unknown[] = [];
    h.stet.reject = async (ids: string[], o: unknown) => {
      asked.push([ids, o]);
      return items.slice(0, 1);
    };
    h.stet.partlyDecided = async () => [];
    vi.spyOn(fake.quickPicks, "shift").mockImplementation(() => (fake.quickPickItems.at(-1) as unknown[])[k]);
    fake.inputs.push("");
    await h.ext.reviewing.reject({ path: "/w/P", id: "1.1" });
    expect(fake.inputTitles).toEqual([title]);
    expect(asked).toEqual([[["1.1"], { mode }]]);
    // Undo takes the revision request back too, and says so.
    const undo = h.ext.undos.undoButton.tooltip as string;
    expect(undo).toContain("Undo the rejection of 1.1");
    expect(undo.includes("and the revision request for 1.2")).toBe(mode === "revise-rest");
  });
});

describe("Undo names its scope", () => {
  const m = (items: Item[], groups: Group[] = []) => new TreeModel(snapshot(items, { groups }), "history");
  const undo = (model: TreeModel, id: string) => changeActions(model, "/p", model.item(id)!).find((a) => a.command === "stet.undo")!;

  it("for one change, and for each change of a linked decision", () => {
    const one = m([free("1.1", decided("rejected", "d1"))]);
    expect(undo(one, "1.1").label).toBe("Undo");
    const two = m([makeItem("1.1", decided("rejected", "d1")), makeItem("1.2", decided("rejected", "d1"))], [linked(["1.1", "1.2"])]);
    for (const id of ["1.1", "1.2"]) expect(undo(two, id).label).toBe("Undo linked rejection · 2 changes");
    expect(undo(two, "1.2").detail).toContain("1.2, 1.1");
    const acc = m([makeItem("1.1", decided("accepted", "d1")), makeItem("1.2", decided("accepted", "d1"))], [linked(["1.1", "1.2"])]);
    expect(undo(acc, "1.1").label).toBe("Undo linked accept · 2 changes");
    const row = rowView({ type: "item", item: acc.item("1.1")!, parent: "C1" }, acc, { history: true, unread: 0 });
    expect(row.tooltip).toContain("*Undo* takes back the whole linked accept: 1\\.1, 1\\.2");
    const plain = rowView({ type: "item", item: one.item("1.1")!, parent: "C1" }, one, { history: true, unread: 0 });
    expect(plain.tooltip).not.toContain("takes back");
  });

  it("counts the revision request a rejection sent along, and a move's other end; a revision request goes alone", () => {
    const g = [
      linked(["1.1", "1.2"], {
        parts: [
          { title: "A", items: ["1.1"] },
          { title: "B", items: ["1.2"] },
        ],
      } as Partial<Group>),
    ];
    const rest = m([makeItem("1.1", decided("rejected", "d1")), makeItem("1.2", decided("needs_revision", "d1"))], g);
    expect(undoText(rest, rest.item("1.1")!).label).toBe("Undo linked rejection · 2 changes");
    expect(undoText(rest, rest.item("1.2")!).label).toBe("Undo");
    // Another decision, another part: not with it.
    const apart = m([makeItem("1.1", decided("rejected", "d1")), makeItem("1.2", decided("rejected", "d2"))], g);
    expect(undoText(apart, apart.item("1.1")!).label).toBe("Undo");
  });

  it("the panel's Undo says which other changes are pending again, as History's does", async () => {
    const it1 = free("1.1", decided("accepted", "d1"));
    const it2 = free("2.1", { status: "stale" });
    const h = hub({ P: snapshot([it1, it2]) });
    h.stet.getItem = async () => it1;
    h.stet.undoFiles = async () => [];
    h.stet.undoMany = async () => ({ reopened: [it1], restored: [it2] });
    h.stet.undo = h.stet.undoMany;
    h.ext.undos.noteDecision(h.ps[0]!, [it1], "accept");
    await h.ext.undos.undoLast();
    await h.ext.undos.undo({ path: "/w/P", id: "1.1" });
    expect(fake.statusMessages.map((s) => s.text)).toEqual(Array(2).fill("$(discard) Undid the accept of 1.1; 2.1 pending again too"));
    expect(undidText("rejection", ["1.1", "1.1"], [])).toBe("$(discard) Undid the rejection of 1.1");
  });
});

describe("what a filter hides", () => {
  const items = [
    free("1.1", { file: "a.tex" }),
    free("1.2", { file: "b.tex" }),
    free("1.3", { file: "b.tex" }),
    free("1.4", { file: "b.tex", status: "needs_revision" }),
  ];
  it("is on the rows of agents, rounds, files and groups", () => {
    const m = new TreeModel(snapshot(items), "review", { file: "a.tex" });
    const text = (node: Parameters<typeof rowView>[0], on = m) => rowView(node, on, { history: false, unread: 0 }).description;
    expect(text({ type: "agent", agent: agent("a") })).toBe("1 shown · 3 pending · 1 awaiting revision");
    expect(text({ type: "changeset", changeset: round("C1") })).toBe("1 shown · 3 pending · 1 awaiting revision");
    expect(m.openText((i) => i.file === "a.tex")).toBe("1 pending"); // nothing hidden there
    expect(new TreeModel(snapshot(items)).openText(() => true)).toBe("3 pending · 1 awaiting revision");
    const g = linked(["1.1", "1.2"]);
    const grouped = new TreeModel(snapshot([makeItem("1.1", { file: "a.tex" }), makeItem("1.2", { file: "b.tex" })], { groups: [g] }), "review", {
      file: "a.tex",
    });
    expect(text({ type: "group", group: g }, grouped)).toBe("linked · auto · 1 of 2 shown");
  });

  it("is said before a bulk decision, also of a linked group, which otherwise asks nothing", async () => {
    expect(hiddenText(0, 4)).toBe("");
    expect(hiddenText(3, 4)).toBe("3 of these 4 changes are hidden by the filter.");
    expect(hiddenText(1, 4)).toBe("1 of these 4 changes is hidden by the filter.");
    expect(hiddenText(4, 4)).toBe("All 4 are hidden by the filter.");
    const g = { count: 2, what: "G1 “Terms”", changeset: false, linked: true };
    expect(bulkQuestion("Accept", g)).toBeNull();
    expect(bulkQuestion("Accept", { ...g, hidden: 1 })).toBe("Accept all 2 changes of G1 “Terms”?");

    const h = hub({ P: snapshot(items) });
    await h.ext.panel.setFilter({ file: "a.tex" });
    const row: El = { project: h.ps[0]!, node: { type: "changeset", changeset: round("C1") } };
    await h.ext.reviewing.acceptAll(row);
    await h.ext.reviewing.rejectAll(row);
    expect(fake.warnings).toEqual(["Accept all 4 changes of round 1 “t”?", "Reject all 4 changes of round 1 “t”?"]);
    for (const o of fake.warningOptions) expect(o).toEqual({ modal: true, detail: "3 of these 4 changes are hidden by the filter." });
    await h.ext.panel.setFilter(null);
    await h.ext.reviewing.acceptAll(row);
    expect(fake.warningOptions.at(-1)).toEqual({ modal: true });
  });

  it("a file's question says it too", async () => {
    const h = hub({ P: snapshot(items) });
    await h.ext.panel.setFilter({ text: "nowhere" });
    await h.ext.reviewing.acceptAll({ project: h.ps[0]!, node: { type: "file", agent: agent("a"), file: "b.tex" } } satisfies El);
    expect(fake.warnings).toEqual(["Accept all 2 changes in b.tex?"]);
    expect(fake.warningOptions).toEqual([{ modal: true, detail: "All 2 are hidden by the filter." }]);
  });
});

describe("the commit step in the Review list", () => {
  const done = (id: string) => free(id, decided("accepted", id));
  it("is a row once nothing waits for the user, also while the agent revises", () => {
    const top = (items: Item[], mode: "review" | "history" = "review", f: PanelFilter | null = null) => new TreeModel(snapshot(items), mode, f).children();
    expect(top([done("1.1"), free("1.2")]).map((n) => n.type)).toEqual(["agent"]); // one still waits
    expect(top([free("1.1", { status: "rejected" })]).map((n) => n.type)).toEqual(["agent"]); // nothing to commit
    expect(top([done("1.1")], "history").map((n) => n.type)).toEqual(["agent"]);
    const items = [done("1.1"), done("1.2"), free("1.3", { status: "needs_revision" })];
    expect(top(items)[0]).toEqual({ type: "commit", accepted: 2 });
    expect(top(items, "review", { text: "nowhere" })).toEqual([{ type: "commit", accepted: 2 }]);
    const m = new TreeModel(snapshot(items));
    const row = rowView(m.children()[0]!, m, { history: false, unread: 0 });
    expect(row).toMatchObject({ label: "2 accepted · Commit accepted changes…", description: "1 awaiting revision", contextValue: "commit", expand: "none" });
    expect(row.tooltip).toContain("1\\.1, 1\\.2");
  });

  it("starts Finish review for its own project, without asking which", async () => {
    const h = hub({ P: snapshot([done("1.1")]), Q: snapshot([done("1.1")]) });
    const rows = h.ext.panel.getChildren().map((p) => h.ext.panel.getChildren(p)[0]!);
    expect(rows.map((r) => r.node?.type)).toEqual(["commit", "commit"]);
    expect(h.ext.panel.getParent(rows[1]!)).toEqual({ project: h.ps[1] });
    const finished: string[] = [];
    vi.spyOn(h.ext.reviewing as any, "finishProject").mockImplementation(async (p: any) => void finished.push(p.name));
    await h.ext.reviewing.finishReview(rows[1]);
    expect(finished).toEqual(["Q"]);
    expect(fake.quickPickTitles).toEqual([]);
  });
});

describe("when a round came", () => {
  it("is on its row, in short", () => {
    const at = (ms: number) => ago(new Date(NOW - ms).toISOString(), NOW);
    const min = 60_000;
    expect([0, 5 * min, 59 * min, 60 * min, 23 * 60 * min, 24 * 60 * min, 3 * 24 * 60 * min].map(at)).toEqual([
      "just now",
      "5 min ago",
      "59 min ago",
      "1 h ago",
      "23 h ago",
      "1 day ago",
      "3 days ago",
    ]);
    expect(at(-5 * min)).toBe("just now"); // another machine's clock
    expect(at(30 * 24 * 60 * min)).not.toContain("ago"); // a date
    expect(at(400 * 24 * 60 * min)).toContain("2025");
    expect(ago("", NOW)).toBe("");
    const m = new TreeModel(snapshot([free("1.1")]));
    const row = (at: string, history = false) =>
      rowView({ type: "changeset", changeset: round("C1", "a", at) }, m, { history, unread: 0, now: NOW }).description;
    expect(row("2026-12-15T10:00:00Z")).toBe("1 pending · 2 h ago");
    expect(row("")).toBe("1 pending");
  });

  it("is redrawn when it isn't true any more, and only then", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const h = hub({ P: snapshot([free("1.1")], { changesets: [round("C1", "a", new Date(NOW).toISOString())] }) });
      let drawn = 0;
      h.ext.panel.onDidChangeTreeData(() => drawn++);
      h.ext.panel.refreshAges();
      h.ext.panel.refreshAges();
      expect(drawn).toBe(1);
      vi.setSystemTime(NOW + 5 * 60_000);
      h.ext.panel.refreshAges();
      expect(drawn).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the next change after deciding in a diff", () => {
  const items = [free("1.1", { file: "a.tex" }), free("1.2", { file: "a.tex" }), free("1.3", { file: "b.tex" })];
  const diffOf = (query: string, scheme = "stet-review") => new TabInputTextDiff(Uri.file("/w/P/a.tex"), Uri.from({ scheme, path: "/w/P/a.tex", query }));
  const proj = `p=${encodeURIComponent("/w/P")}`;
  const accept = async (tab: unknown, all = items, id = "1.1") => {
    const h = hub({ P: snapshot(all) });
    fake.tab = tab;
    await h.ext.panel.decide(h.ps[0]!, id, false, async () =>
      h.change(
        h.ps[0]!,
        all.map((i) => (i.id === id ? { ...i, ...decided("accepted", "d") } : i) as Item),
      ),
    );
    return h;
  };

  it("opens as a diff too when it is in the same file", async () => {
    const h = await accept(diffOf(`${proj}&f=a.tex&ids=1.1`));
    expect(h.went).toEqual(["diff 1.2"]);
    // Selected in the list by Stet: the selection doesn't open the file over the diff.
    expect(h.revealed).toEqual([{ id: "1.2", select: true, focus: false }]);
    const [p] = h.ps;
    expect(h.ext.panel.selectedByStet(h.ext.panel.itemsInOrder()[0])).toMatchObject({ keepPick: false });
    expect(h.ext.panel.selectedByStet(el(p!, items[2]!))).toBeUndefined();
    expect((await accept(diffOf(`${proj}&id=1.1&side=after`, "stet-diff"))).went).toEqual(["diff 1.2"]);
  });

  it("opens in its file when it is in another one, or when you weren't in the change's diff", async () => {
    const late = [items[0]!, items[2]!];
    expect((await accept(diffOf(`${proj}&f=a.tex&ids=1.1`), late)).went).toEqual(["file 1.3"]);
    expect((await accept(undefined)).went).toEqual(["file 1.2"]);
    expect((await accept(diffOf(`${proj}&f=a.tex`))).went).toEqual(["file 1.2"]); // the whole file's
    expect((await accept(diffOf(`${proj}&f=a.tex&ids=1.2`))).went).toEqual(["file 1.2"]); // another change's
    expect((await accept(diffOf(`p=${encodeURIComponent("/w/Q")}&f=a.tex&ids=1.1`))).went).toEqual(["file 1.2"]); // another project's
  });

  it("knows the diff of a linked change by all it shows, whichever of them is decided", () => {
    const two = [makeItem("1.1", { file: "a.tex" }), makeItem("1.2", { file: "a.tex" })];
    const h = hub({ P: snapshot(two, { groups: [linked(["1.1", "1.2"])] }) });
    fake.tab = diffOf(`${proj}&f=a.tex&ids=1.2,1.1`);
    for (const i of two) expect(h.ext.navigation.showsDiffOf(h.ps[0]!, i)).toBe(true);
  });
});

describe("an agent's first round", () => {
  it("is told from its later ones", () => {
    const cs = [round("C1"), round("C2"), round("C3", "b"), round("C4", "b")];
    expect(firstRounds(cs, ["C2"])).toEqual([]);
    expect(firstRounds(cs, ["C2", "C3", "C4"])).toEqual(["C3", "C4"]);
    expect(firstRounds(cs, [])).toEqual([]);
  });

  it("has its first change selected in the list, without the focus and without opening it", async () => {
    const h = hub({ P: snapshot([free("1.1"), free("1.2")]) });
    await h.ext.panel.showFirst(h.ps[0]!, ["C1"]);
    expect(h.revealed).toEqual([{ id: "1.1", select: true, focus: false }]);
    expect(h.went).toEqual([]);
    expect(h.ext.panel.selectedByStet(h.ext.panel.itemsInOrder()[0])).toMatchObject({ keepPick: true });
  });

  it("waits for the list to come into view, and leaves the change you are on selected", async () => {
    const h = hub({ P: snapshot([free("1.1"), free("2.1", { changeset: "C2" })], { changesets: [round("C1"), round("C2")] }) }, { visible: false });
    await h.ext.panel.showFirst(h.ps[0]!, ["C2"]);
    expect(h.revealed).toEqual([]);
    (h.ext.tree as { visible: boolean }).visible = true;
    (h.ext.tree as unknown as { selection: El[] }).selection = [el(h.ps[0]!, free("1.1"))];
    await h.ext.panel.shown();
    expect(h.revealed).toEqual([{ id: "2.1", select: false, focus: false }]);
    await h.ext.panel.shown(); // once
    expect(h.revealed).toHaveLength(1);
  });
});

describe("new replies have a way to them", () => {
  const says = (text: string, author = "agent") => ({ at: "", author, text }) as Item["thread"][number];
  const open = free("1.1", { thread: [says("shorter now")] });
  const old = free("1.2", { ...decided("accepted", "d"), thread: [says("why?", "user"), says("It repeats [x](command:y) the definition.")] });
  const note = { id: "N1", agent: "a", file: "main.tex", body: "b", state: "open", thread: [says("done")] } as unknown as Note;

  it("a button while there are some, beside the counts", () => {
    const h = hub({ P: snapshot([open]) });
    const shown: string[] = [];
    h.ext.replies.button.show = () => void shown.push("show");
    h.ext.replies.button.hide = () => void shown.push("hide");
    h.ext.replies.showButton(1);
    expect(h.ext.replies.button.text).toBe("$(comment-unresolved) 1 new reply");
    h.ext.replies.showButton(0);
    expect(shown).toEqual(["show", "hide"]);
    expect(fake.context.get("stet.unread")).toBe(false);
    expect(statusView({ pending: 1, unread: 1, uncommitted: 0, behind: [], unshared: [], missing: [], projects: [] }).text).toBe("$(checklist) 1");
  });

  it("goes straight to a single one: an open change, a decided one in History, a note", async () => {
    const one = hub({ P: snapshot([open]) });
    await one.ext.replies.show();
    expect(one.went).toEqual(["file 1.1"]);
    expect(fake.notifications).toEqual([]);

    const ran: unknown[] = [];
    vi.spyOn(commands, "executeCommand").mockImplementation(async (...a) => void ran.push(a));
    fake.notificationAnswers.push("Reply…");
    const past = hub({ P: snapshot([old]) });
    await past.ext.replies.show();
    expect(past.went).toEqual(["diff 1.2", "history 1.2"]);
    // The diff doesn't show the conversation: the reply does, with no working link from its text.
    expect(fake.notifications).toEqual(["a on 1.2 (accepted): “It repeats [x] (command:y) the definition.”"]);
    expect(ran).toEqual([["stet.comment", { path: "/w/P", id: "1.2" }]]);

    const noted = hub({ P: snapshot([], { notes: [note] }) });
    await noted.ext.replies.show();
    expect(noted.went).toEqual(["note N1"]);
  });

  it("selects a decided one in History after the redraw that marking it read causes", async () => {
    const h = hub({ P: snapshot([old]) });
    const order: string[] = [];
    (h.ext as any).onProjectChanged = async () => void order.push("redraw");
    (h.ext as any).revealInHistory = async (i: Item) => void order.push(`select ${i.id}`);
    // As the real one: opening the diff marks it read.
    (h.ext.navigation as any).showDiff = async (e: El) => h.ext.replies.markRead(e.project, (e.node as { item: Item }).item);
    await h.ext.replies.show();
    expect(order).toEqual(["redraw", "select 1.2"]);
  });

  it("draws History again where VS Code has lost the change's row, then selects it (CI on VS Code 1.101, v0.26.0)", async () => {
    const reveal = async (works: (drawn: number) => boolean) => {
      const h = hub({ P: snapshot([old]) });
      const log: string[] = [];
      let drawn = 0;
      h.ext.panel.historyChanged.event(() => {
        drawn++;
        log.push("redraw");
      });
      const history = {
        selection: [] as El[],
        reveal: async (e: El) => {
          log.push(`reveal ${(e.node as { item: Item }).item.id}`);
          if (works(drawn)) setTimeout(() => (history.selection = [e]), 5);
        },
      };
      (h.ext as any).history = history;
      await StetExtension.prototype.revealInHistory.call(h.ext, old, h.ps[0]!);
      return log;
    };
    expect(await reveal(() => true)).toEqual(["reveal 1.2"]);
    expect(await reveal((drawn) => drawn > 0)).toEqual(["reveal 1.2", "redraw", "reveal 1.2"]);
    // Never: it stops, without an error.
    expect(await reveal(() => false)).toEqual(["reveal 1.2", "redraw", "reveal 1.2"]);
  });

  it("lists several, the open ones first, with the reply and where it is; a read one is gone", async () => {
    const h = hub({ P: snapshot([old, open], { notes: [note] }) });
    await h.ext.replies.show(); // dismissed
    const rows = fake.quickPickItems[0] as { label: string; description: string; detail: string }[];
    expect(rows.map((r) => `${r.label} | ${r.description}`)).toEqual([
      "1.1 main.tex | a · pending",
      "N1 main.tex | a · note",
      "1.2 main.tex | a · accepted, in History",
    ]);
    expect(rows[0]!.detail).toBe("“shorter now”");
    expect(h.went).toEqual([]);
    h.ext.replies.markRead(h.ps[0]!, open);
    expect(h.ext.replies.threads().map((t) => (t.item ?? t.note).id)).toEqual(["N1", "1.2"]);
    expect(replyRow({ project: h.ps[0]!, item: old, unread: 2 }, " in P").description).toBe("a in P · accepted, in History · 2 new");
  });

  it("says so when there are none", async () => {
    await hub({ P: snapshot([free("1.1")]) }).ext.replies.show();
    expect(fake.notifications).toEqual(["No new replies from agents."]);
  });
});

describe("Resume last review", () => {
  const items = [free("1.1", { file: "a.tex" }), free("1.2", { file: "b.tex" }), free("1.3", { file: "b.tex", status: "needs_revision" })];
  /** A window in which the user filtered and went to a change, closed; its memory. */
  const before = async (filter: PanelFilter | null, id: string) => {
    const h = hub({ P: snapshot(items) });
    await h.ext.panel.setFilter(filter);
    h.ext.last.at(h.ps[0]!, items.find((i) => i.id === id)!);
    return h.memory;
  };

  it("a reopened window shows everything; the command brings back the filter and the change", async () => {
    const h = hub({ P: snapshot(items) }, { memory: await before({ file: "b.tex" }, "1.2") });
    expect(h.ext.panel.filter).toBeNull();
    // Going somewhere else first doesn't lose it.
    h.ext.last.at(h.ps[0]!, items[0]!);
    await h.ext.last.resume();
    expect(h.ext.panel.filter).toEqual({ file: "b.tex" });
    expect(h.went).toEqual(["file 1.2"]);
    expect(fake.statusMessages.at(-1)!.text).toBe("$(debug-continue) At 1.2 · 2 waiting for you · 1 awaiting revision");
  });

  it("goes to the new version, or on to the next change when it was decided", async () => {
    const memory = await before(null, "1.1");
    const revised = [free("1.1", { status: "superseded" }), items[1]!, free("2.1", { supersedes: "1.1" })];
    const a = hub({ P: snapshot(revised) }, { memory: { ...memory } });
    await a.ext.last.resume();
    expect(a.went).toEqual(["file 2.1"]);
    expect(fake.statusMessages.at(-1)!.text).toContain("At 2.1, the new version of 1.1");
    const b = hub({ P: snapshot([free("1.1", { status: "rejected" }), items[2]!, items[1]!]) }, { memory: { ...memory } });
    await b.ext.last.resume();
    expect(b.went).toEqual(["file 1.2"]); // not 1.3, which waits for the agent
    expect(resumeAt([free("1.1", { status: "superseded" }), free("2.1", { supersedes: "1.1", status: "withdrawn" })], "1.1")).toBeUndefined();
  });

  it("drops a filter that matches nothing any more, and says so", async () => {
    const h = hub({ P: snapshot([items[0]!]) }, { memory: await before({ file: "b.tex" }, "1.2") });
    await h.ext.last.resume();
    expect(h.ext.panel.filter).toBeNull();
    expect(h.went).toEqual(["file 1.1"]);
    expect(fake.notifications.at(-1)).toContain("Your filter (b.tex) matches nothing now, so everything is shown.");
  });

  it("with nothing to decide, or nothing to resume, says which", async () => {
    const h = hub({ P: snapshot([items[2]!]) }, { memory: await before(null, "1.1") });
    await h.ext.last.resume();
    expect(h.went).toEqual([]);
    expect(fake.notifications.at(-1)).toBe("Nothing is waiting for your decision: 1 change awaiting the agent's revision.");
    await hub({ P: snapshot(items) }).ext.last.resume();
    expect(fake.notifications.at(-1)).toContain("No review to resume here yet");
    expect(leftText([])).toBe("0 waiting for you");
  });

  it("a project that isn't open any more: the change is looked for in those that are", async () => {
    const h = hub({ Q: snapshot([items[0]!]) }, { memory: await before(null, "1.2") });
    await h.ext.last.resume();
    expect(h.went).toEqual(["file 1.1"]);
  });
});
