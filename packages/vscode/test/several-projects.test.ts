/** Two projects in one window with the same agent, file and change ids (follow-up testing cdb7007). */
import { beforeEach, describe, expect, it } from "vitest";
import type { StetExtension } from "../src/extension.js";
import { filterFor, filterText, type PanelFilter, type Snapshot, TreeModel } from "../src/model.js";
import type { Project } from "../src/project.js";
import { ReviewTree } from "../src/tree.js";
import { UndoStack } from "../src/undo.js";
import { UnreadReplies } from "../src/unread.js";
import { fake } from "./fake-vscode.js";
import { makeItem } from "./fixtures.js";

beforeEach(() => fake.reset());

const project = (name: string, files: string[]) => {
  const items = files.map((file, k) => makeItem(`1.${k + 1}`, { agent: "claude-1", file, changeset: "C1", groups: [] }));
  const snapshot = {
    agents: [{ id: "claude-1", kind: "claude-code", state: "active" }],
    changesets: [{ id: "C1", agent: "claude-1", title: "t", rationale: "", submittedAt: "", items: [], groups: [] }],
    groups: [],
    items,
    notes: [],
    syncNeeded: new Set(),
    uncommitted: [],
    unshared: false,
    missing: [],
  } as unknown as Snapshot;
  return { name, mainPath: `/w/${name}`, snapshot } as unknown as Project;
};

function window(...ps: Project[]) {
  const ext = {
    allProjects: () => ps,
    projects: new Map(ps.map((p) => [p.mainPath, p])),
    models: new Map(ps.map((p) => [`review|${p.mainPath}`, new TreeModel(p.snapshot, "review")])),
    model: (p: Project) => ext.models.get(`review|${p.mainPath}`)!,
    tree: { message: undefined as string | undefined },
    last: { filtered() {} },
  } as any;
  ext.replies = new UnreadReplies(ext as StetExtension);
  return { ext: ext as StetExtension, panel: new ReviewTree(ext as StetExtension), message: () => ext.tree.message as string | undefined };
}

describe("the filter", () => {
  const alpha = project("Alpha", ["README.md", "a.md"]);
  const beta = project("Beta", ["README.md"]);
  type Pick = { label: string; description?: string; set?: PanelFilter };
  /** Open the picker and choose the entry with that label and description. */
  const choose = async (panel: ReviewTree, label: string, description: string) => {
    await panel.pickFilter(); // dismissed: what it offers
    const hit = (fake.quickPickItems.at(-1) as Pick[]).find((i) => i.label.replace("$(check) ", "") === label && i.description === description);
    expect(hit, `${label} (${description})`).toBeDefined();
    fake.quickPicks.push(hit);
    await panel.pickFilter();
  };
  /** The files shown, by project. */
  const shown = (panel: ReviewTree) => {
    const out: string[] = [];
    const walk = (el?: Parameters<ReviewTree["getChildren"]>[0]) => {
      for (const c of panel.getChildren(el)) {
        if (c.node?.type === "item") out.push(`${c.project.name}:${c.node.item.file}`);
        else walk(c);
      }
    };
    walk();
    return out;
  };

  it("has an entry per project for an agent or file they both have, and shows only that project's", async () => {
    const { panel, message } = window(alpha, beta);
    expect(shown(panel)).toEqual(["Alpha:README.md", "Alpha:a.md", "Beta:README.md"]);
    await choose(panel, "README.md", "Beta · 1 pending");
    expect(shown(panel)).toEqual(["Beta:README.md"]);
    expect(panel.getChildren().map((e) => e.project.name)).toEqual(["Beta"]);
    expect(message()).toContain("Showing only: README.md · in Beta");
    // The other project's agent instead: the file went with its project.
    await choose(panel, "claude-1", "Alpha · 2 pending");
    expect(shown(panel)).toEqual(["Alpha:README.md", "Alpha:a.md"]);
    await panel.setFilter(null);
    expect(shown(panel)).toHaveLength(3);
  });

  it("filters by project", async () => {
    const { panel } = window(alpha, beta);
    await choose(panel, "Alpha", "2 pending");
    expect(shown(panel)).toEqual(["Alpha:README.md", "Alpha:a.md"]);
    await choose(panel, "Alpha", "2 pending"); // again: dropped
    expect(shown(panel)).toHaveLength(3);
  });

  it("names no project in a window with one", async () => {
    const { panel } = window(alpha);
    await panel.pickFilter();
    const labels = (fake.quickPickItems[0] as Pick[]).map((i) => `${i.label}|${i.description ?? ""}`);
    expect(labels).toContain("README.md|1 pending");
    expect(labels.join()).not.toContain("Alpha");
    const f = { file: "a.md", project: { path: "/w/Alpha", name: "Alpha" } };
    expect(filterFor(f, "/w/Alpha")).toEqual({ file: "a.md" });
    expect(filterFor(f, "/w/Beta")).toBe(f);
    expect(filterText({ status: "pending" })).toBe("waiting for you");
  });
});

describe("Undo in the status bar", () => {
  const decided = [{ id: "1.1", history: [{ at: "", status: "accepted" as const, by: "user" as const, decision: "d1" }] }];
  it("names the project whose 1.1 it takes back, for screen readers too", () => {
    const [a, b] = [project("Alpha", ["a.md"]), project("Beta", ["a.md"])];
    const undo = new UndoStack(window(a, b).ext);
    undo.noteDecision(a, decided, "accept");
    undo.noteDecision(b, decided, "accept");
    expect(undo.undoButton.tooltip).toBe("Undo the accept of 1.1 in Beta (u in the Stet panel)");
    expect(undo.undoButton.accessibilityInformation?.label).toBe("Undo the accept of 1.1 in Beta");
    const one = new UndoStack(window(a).ext);
    one.noteDecision(a, decided, "accept");
    expect(one.undoButton.tooltip).toBe("Undo the accept of 1.1 (u in the Stet panel)");
  });
});
