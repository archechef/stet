/** *Set up project*: a folder made a Stet project, with git and an identity for commits if it has none. */
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { buildIgnores, DOCUMENT_LANGUAGES, documentProfile, gitIdentity, jj, matchesAny, plural, Repo, readLibrary, Stet, samePlace, usesJj } from "@stet/core";
import * as vscode from "vscode";
import type { StetExtension } from "./extension.js";
import type { Project } from "./project.js";

export class SetupWizard {
  constructor(private readonly ext: StetExtension) {}

  /**
   * The project to act on: the only one, or the one picked. Undefined when there is none; null when
   * the user cancelled "Which project?", which is no reason to say "set up Stet first" (usability
   * review v0.25.0).
   */
  async pickProject(): Promise<Project | undefined | null> {
    const ps = this.ext.allProjects();
    if (ps.length <= 1) return ps[0];
    const pick = await vscode.window.showQuickPick(
      ps.map((p) => ({ label: p.name, description: p.mainPath, p })),
      { title: "Which project?" },
    );
    return pick ? pick.p : null;
  }

  /**
   * Which language the project is written in, where its files are of several: the id, undefined
   * where there is nothing to ask, null if the user cancelled.
   */
  private async askLanguage(
    folderName: string,
    l: { languages: [string, number][]; names: Record<string, string>; fromLibrary: string[] },
  ): Promise<string | undefined | null> {
    if (l.languages.length <= 1) return undefined;
    const name = (id: string) => l.names[id] ?? id;
    const pick = await vscode.window.showQuickPick(
      l.languages.map(([id, n], k) => ({
        label: name(id),
        description: `${plural(n, "file")}${k === 0 ? " (most)" : ""}${l.fromLibrary.includes(id) ? " · from your profile library" : ""}`,
        id,
      })),
      {
        title: `${folderName} has ${l.languages.map(([id, n]) => `${n} ${name(id)}`).join(" and ")} files: which language is the project written in?`,
        placeHolder: "Agents' instructions and examples follow it",
      },
    );
    return pick ? pick.id : null;
  }

  async setup(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length)
      return void vscode.window.showInformationMessage(
        `Open the folder of your ${DOCUMENT_LANGUAGES.map((p) => p.name)
          .join(", ")
          .replace(/, ([^,]*)$/, " or $1")} project first.`,
      );
    const folder =
      folders.length === 1
        ? folders[0]!
        : (
            await vscode.window.showQuickPick(
              folders.map((f) => ({ label: f.name, description: f.uri.fsPath, f })),
              { title: "Set up Stet for which folder?" },
            )
          )?.f;
    if (!folder) return;
    const dir = folder.uri.fsPath;
    // An agent's workspace is set up already, as part of its project: setting it up again made it
    // a project of its own.
    const loc = await Stet.locate(dir).catch(() => null);
    if (loc?.agentWorkspace) {
      const open = await vscode.window.showInformationMessage(
        `${folder.name} is a workspace of the project ${loc.mainPath}, not a project of its own. Review and create agents in the project's window.`,
        "Open the project",
      );
      if (open) await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(loc.mainPath), { forceNewWindow: true });
      return;
    }
    // A folder inside a larger repository: Stet works on the whole repository (its store, the
    // agents' workspaces with every file of it). Said, with a way out, before anything changes:
    // the parent was set up while the messages named the folder (release readiness 0d3e305). A folder
    // opened through a link is the repository itself, which git names by its real path.
    const root = loc && !(await samePlace(loc.mainPath, dir)) ? loc.mainPath : null;
    if (root) {
      const go = `Set up ${basename(root)}`;
      const ok = await vscode.window.showWarningMessage(
        `${folder.name} is a folder of the git repository ${basename(root)}.`,
        {
          modal: true,
          detail: `Stet works on a whole repository: it would be set up for ${root}, and agents' workspaces get all of its files, not only those of ${folder.name}. To review ${folder.name} alone, make it a repository of its own first.`,
        },
        go,
      );
      if (ok !== go) return;
    }
    /** The project as messages name it: the repository's folder. */
    const projectName = root ? basename(root) : folder.name;
    try {
      const repo = new Repo(dir);
      // Git must know who commits before anything is created: else the first commit failed with
      // git's own message, and left a repository with no commit and staged files.
      let identity: { name: string; email: string } | null = null;
      if (!(await gitIdentity(dir))) {
        identity = await this.askIdentity();
        if (!identity) return;
      }
      const files = (await vscode.workspace.findFiles(new vscode.RelativePattern(folder, "**/*"), "**/{.git,node_modules,.lake}/**", 5000)).map((u) =>
        vscode.workspace.asRelativePath(u, false),
      );
      // A folder without any document file is likely the wrong one.
      // The built-in languages and those of your profile library.
      const library = (await readLibrary()).filter((e) => e.selectable);
      const known = [...DOCUMENT_LANGUAGES, ...library];
      const names = new Intl.ListFormat("en", { type: "disjunction" }).format(known.map((p) => p.name));
      if (!files.some((f) => known.some((p) => matchesAny(f, p.defaultFiles ?? [])))) {
        const go = await vscode.window.showWarningMessage(
          `${folder.name} has no ${names} files.`,
          {
            modal: true,
            detail: `Stet reviews changes to a ${names} project. Set it up for this folder anyway? For another language, import its profile after setup (Stet: Import language profile…).`,
          },
          "Set up anyway",
        );
        if (go !== "Set up anyway") return;
      }
      const isRepo = (await repo.tryRun(["rev-parse", "--is-inside-work-tree"])) === "true";
      /** The language picked, if asked: before the first commit, where there is one to make. */
      let language: string | undefined;
      let askedLanguage = false;
      if (!isRepo || !(await repo.revParse("HEAD"))) {
        // Asked before anything is committed: Escape here changes nothing. Asked after the commit,
        // Escape left the commit made and Stet not set up (usability review v0.25.0).
        const picked = await this.askLanguage(folder.name, await Stet.languagesOf(files));
        if (picked === null) return;
        language = picked;
        askedLanguage = true;
        // One question for a new repository and its first commit (it was two in a row), with the
        // build files left out if you like: they went into that commit.
        const ignores = files.includes(".gitignore") ? [] : buildIgnores(files);
        const commit = "Commit files";
        const ignoring = "Commit, ignoring build files";
        const ok = await vscode.window.showWarningMessage(
          isRepo ? "The repository has no commits yet." : `${folder.name} is not a git repository yet.`,
          {
            modal: true,
            detail:
              (isRepo
                ? "Stet reviews changes against your last commit. Commit the current files now?"
                : "Stet uses git to keep the agents' proposals apart from your files. Create a repository here and commit the current files as a starting point?") +
              (ignores.length
                ? `\n\n“${ignoring}” first writes a .gitignore for the build files (${ignores.slice(0, 4).join(", ")}${ignores.length > 4 ? ", …" : ""}), so it isn't committed.`
                : ""),
          },
          ...(ignores.length ? [ignoring, commit] : [commit]),
        );
        if (!ok) return;
        if (!isRepo) await repo.run(["init"]);
        if (identity) await this.setIdentity(repo, identity);
        if (ok === ignoring) await writeFile(join(dir, ".gitignore"), `# Build files (written by Stet's setup)\n${ignores.join("\n")}\n`, { flag: "wx" });
        await repo.run(["add", "-A"]);
        try {
          await repo.run(["commit", "-m", "Initial commit"]);
        } catch (e) {
          await repo.tryRun(["reset", "-q"]); // nothing left staged
          throw e;
        }
      } else if (identity) await this.setIdentity(repo, identity);
      const loc = await Stet.locate(dir);
      const current = await Stet.open(dir, loc)
        .then((st) => st.config())
        .then((c) => c.cli)
        .catch(() => undefined); // first setup
      const bundled = await this.ext.bundledCli(current, join(loc.commonDir, "stet"));
      const opts: Parameters<typeof Stet.init>[1] = bundled ? { cli: bundled.cli } : {};
      const { setUp: already, languages: counts, names: languageNames, fromLibrary } = await Stet.inspectSetup(dir, loc);
      // Files of several languages: asked, not guessed (a Typst thesis with one old .tex file was
      // set up as LaTeX without a word).
      if (!already && !askedLanguage) {
        const picked = await this.askLanguage(folder.name, { languages: counts, names: languageNames, fromLibrary });
        if (picked === null) return;
        language = picked;
      }
      if (!already && language) opts.language = language;
      // No branch checked out (Jujutsu leaves git's HEAD detached) and none of the usual names:
      // asked which, where setup failed with "Can't determine the main branch" (release readiness follow-up).
      if (!already && !(await repo.tryRun(["symbolic-ref", "--short", "HEAD"]))) {
        const branches = (await repo.run(["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(Boolean);
        if (!["main", "master", "trunk"].some((b) => branches.includes(b))) {
          const isJj = await usesJj(loc.mainPath);
          const create = "$(add) Create the bookmark 'main' at your last commit";
          const pick = await vscode.window.showQuickPick(
            [
              ...branches.map((b) => ({ label: b, description: isJj ? "bookmark" : "branch" })),
              ...(isJj ? [{ label: create, description: "jj bookmark create main -r @-" }] : []),
            ],
            {
              title: `Which ${isJj ? "bookmark" : "branch"} of ${projectName} is your main line of work?`,
              placeHolder: "Agents start from it, and you accept their changes on it",
            },
          );
          if (!pick) return;
          if (pick.label === create) await jj(["bookmark", "create", "main", "-r", "@-"], loc.mainPath);
          else opts.mainBranch = pick.label;
        }
      }
      const stet = await Stet.init(dir, opts);
      await this.ext.discover();
      // Agents start from the last commit: edits not committed yet are not theirs to see (as `stet init` says).
      const dirty = await stet.uncommittedEdits();
      const edits = dirty ? " You have uncommitted edits: agents start from your last commit, so commit them first, or use Share my edits." : "";
      const hasAgents = (await stet.listAgents()).some((a) => a.state === "active");
      // A second run refreshes the setup; it says so, instead of the first-time message.
      // Which language was detected: agents' instructions follow it.
      const lang = ` It is a ${documentProfile(await stet.config()).name} project for Stet (setting "language" in .git/stet/config.json).`;
      if (already) return void vscode.window.showInformationMessage(`Stet was already set up for ${projectName}; its setup is refreshed.${lang}${edits}`);
      const next = await vscode.window.showInformationMessage(
        `Stet is set up for ${projectName}.${lang}${edits} Next, create a workspace for an AI agent.`,
        ...(hasAgents ? [] : ["New agent workspace"]),
      );
      if (next) await this.ext.agents.newAgent();
    } catch (e: any) {
      void vscode.window.showErrorMessage(`Stet setup failed: ${e?.message ?? e}`);
    }
  }

  /**
   * *Import language profile*: one of your profile library (imported in another project, trusted
   * then), or a trusted profile module from a file (`stet profile import`), after a warning that
   * it runs as code; then whether it is the project's language, and its build files for .gitignore.
   */
  async importProfile(): Promise<void> {
    const p = await this.pickProject();
    if (p === null) return;
    if (!p) return void vscode.window.showInformationMessage("Set up the project first (Stet: Set up project), then import a language profile.");
    const library = (await p.stet.profileLibrary().catch(() => [])).filter((e) => !e.current);
    let r: Awaited<ReturnType<typeof p.stet.importProfile>> | undefined;
    if (library.length) {
      const fromFile = { label: "$(folder-opened) Import from a file…", id: "" };
      const pick = await vscode.window.showQuickPick(
        [
          ...library.map((e) => ({
            label: e.name,
            description: `${e.id} · ${e.defaultFiles.join(", ")}`,
            detail: `From your profile library, imported ${new Date(e.importedAt).toLocaleDateString()}${e.installed ? "; replaces the version this project has" : ""}`,
            id: e.id,
          })),
          fromFile,
        ],
        { title: "Which language profile?", placeHolder: "Profiles you imported in other projects, or a file" },
      );
      if (!pick) return;
      if (pick.id) {
        r = await this.ext.run(p, () => p.stet.useProfile(pick.id, { use: false }));
        if (!r) return;
      }
    }
    if (!r) r = await this.importFromFile(p);
    if (!r) return;
    await this.afterImport(p, r);
  }

  private async importFromFile(p: Project): Promise<Awaited<ReturnType<Project["stet"]["importProfile"]>> | undefined> {
    const [file] =
      (await vscode.window.showOpenDialog({
        title: "Import a language profile",
        openLabel: "Import",
        canSelectMany: false,
        filters: { "Stet language profile": ["mjs"] },
      })) ?? [];
    if (!file) return;
    const trust = await vscode.window.showWarningMessage(
      `Import ${file.path.split("/").pop()} only if you trust it.`,
      {
        modal: true,
        detail:
          "A language profile is a program. Stet runs it with your permissions every time it reads the project: in VS Code, the stet command and the agents' Stet tools. Stet keeps a copy and checks that it stays unchanged.",
      },
      "Import",
    );
    if (trust !== "Import") return;
    return this.ext.run(p, () => p.stet.importProfile(file.fsPath));
  }

  /** After an import: whether it is the project's language, and its build files for .gitignore. */
  private async afterImport(p: Project, r: Awaited<ReturnType<Project["stet"]["importProfile"]>>): Promise<void> {
    const said = [`Installed the language profile ${r.name}.`];
    if (r.selectable && r.language !== r.id) {
      const current = documentProfile(await p.stet.config()).name;
      const use = `Use ${r.name}`;
      const pick = await vscode.window.showInformationMessage(
        `Make ${r.name} the language of ${p.name}?`,
        { modal: true, detail: `Agents' instructions and examples, and PDF previews, follow the project's language (now ${current}).` },
        use,
        `Keep ${current}`,
      );
      if (pick === use) {
        const done = await this.ext.run(p, () => p.stet.setLanguage(r.id).then(() => true));
        if (done) said.push(`It is the project's language now.`);
      }
    } else if (r.language === r.id) said.push(`It is the project's language.`);
    if (r.buildFiles.length) {
      const add = "Add to .gitignore";
      const pick = await vscode.window.showInformationMessage(
        `${r.name} has build files git doesn't ignore yet: ${r.buildFiles.slice(0, 4).join(", ")}${r.buildFiles.length > 4 ? ", …" : ""}`,
        { modal: true, detail: "Add them to the project's .gitignore, so they are never committed or proposed?" },
        add,
      );
      if (pick === add) {
        const lines = await this.ext.run(p, () => p.stet.ignoreBuildFiles(r.id));
        if (lines?.length) said.push(`Added ${lines.join(", ")} to .gitignore.`);
      }
    }
    void vscode.window.showInformationMessage(said.join(" "));
  }

  private async setIdentity(repo: Repo, id: { name: string; email: string }): Promise<void> {
    await repo.run(["config", "user.name", id.name]);
    await repo.run(["config", "user.email", id.email]);
  }

  /** Name and email for git's commits in this repository, asked when git has none; null if cancelled. */
  private async askIdentity(): Promise<{ name: string; email: string } | null> {
    const why = "Git records who made each commit, and has no name for you yet. It is saved for this project only.";
    const name = await vscode.window.showInputBox({
      title: "Your name for commits (1/2)",
      prompt: why,
      placeHolder: "e.g. Ada Lovelace",
      ignoreFocusOut: true,
      validateInput: (v) => (v.trim() ? undefined : "Enter a name."),
    });
    if (!name) return null;
    const email = await vscode.window.showInputBox({
      title: "Your email for commits (2/2)",
      prompt: why,
      placeHolder: "e.g. ada@example.org",
      ignoreFocusOut: true,
      validateInput: (v) => (/^\S+@\S+$/.test(v.trim()) ? undefined : "Enter an email address."),
    });
    if (!email) return null;
    return { name: name.trim(), email: email.trim() };
  }
}
