# Stet for VS Code — user guide

The Stet extension lets you check changes that an AI suggests for your LaTeX, Typst, Lean or Markdown project, entirely in VS Code. The AI (an *agent*, such as Claude or Codex) works on its own copy of the project and never touches your files. Each change it suggests appears in VS Code, and it reaches your document only when you accept it.

You don't need the command line or Node.js for any of this.

New here? Read the [quick tour](#a-quick-tour) first. Unfamiliar words are in the [word list](#words-used-in-this-guide).

---

## A quick tour

**1. Set up.** Open your project folder, click the **Stet** icon ①, then **Set up project** ②.

<img src="images/vscode-setup.png" width="428" alt="The Stet icon (1) at the left edge and the Set up project button (2)">

**2. Create the agent's copy.** Click **New agent workspace** ③, then open the new folder in your agent and ask it for changes.

<img src="images/vscode-new-agent.png" width="428" alt="The New agent workspace button (3)">

**3. Review.** The agent's changes appear in your window:

![A review in VS Code with six numbered places](images/vscode-review.png)

| | Where | What it is for |
|---|---|---|
| ① | **Stet icon**, in the activity bar | Opens the Stet panel. The number counts pending changes. |
| ② | **Stet panel** | All pending changes. Click one to jump to it; ✓ accepts, ✗ rejects. |
| ③ | **The change in your text** | Struck through in red: old. Green (grey with word wrap on): new. |
| ④ | **Buttons above the change** | **Accept**, **Reject…**, **More…** |
| ⑤ | **Finish review** | Saves what you accepted as one commit. Shown once there is something to save. |
| ⑥ | **View options** | Switches for what is shown and how. |

---

## Words used in this guide

**Stet and AI**

| Word | Meaning |
|---|---|
| **Agent** | The AI assistant that edits your text (Claude, Codex, …). |
| **Agent workspace** | The agent's own copy of your project, in a separate folder. |
| **Change** | One suggested edit that you accept or reject. |
| **Round** | The changes an agent hands in at one time. |
| **Group** | Changes that belong together (*linked* or *related*, see §4.1). |
| **Pending** | Not decided yet. |
| **Stale** | The text the change was meant for has since changed, so it no longer fits. |
| **Rationale** | The agent's reason for a change. |
| **Thread** | The conversation about one change or passage. |
| **Sync** | The agent updating its copy to your latest text. |

**VS Code**

| Word | Meaning |
|---|---|
| **Activity bar** | The narrow strip of icons at the left edge of the window. |
| **Panel, view** | A part of the window. *Stet panel* is the list next to the activity bar. |
| **Editor** | Where your file's text is. |
| **Status bar** | The thin line at the bottom of the window. |
| **Gutter** | The margin next to the line numbers. |
| **Hover** | Rest the mouse on something; a pop-up appears. |
| **CodeLens** | The small clickable line above a piece of text; here, **Accept · Reject… · More…**. |
| **Command Palette** | A search box for every command: **Ctrl+Shift+P** (Cmd+Shift+P on macOS). |
| **Diff** | Two versions of a text side by side, with the differences marked. |

**git** (the version-history tool that Stet is built on; you don't need to know it)

| Word | Meaning |
|---|---|
| **Repository** | A project folder whose history git keeps. |
| **Commit** | One saved version in that history. |
| **Branch** | A separate line of versions; each agent has its own. |
| **Push** | Uploading your commits, for example to Overleaf or GitHub. |
| **Hook** | A check git runs by itself before doing something. |

---

## 1. Installation

- **From the Marketplace:** search for **Stet** (publisher *archechef*) in VS Code's Extensions view and click **Install**.
- **From a file:** download `stet-vscode-<version>.vsix` from the repository's Releases page, then Extensions view → `…` menu → **Install from VSIX…**, or `code --install-extension stet-vscode-<version>.vsix`.

**Requirements:**
- VS Code 1.101 or newer
- git 2.28 or newer (on Windows: *Git for Windows*, which Claude Code needs anyway)

Node.js (a program for running JavaScript) is optional (see [§9](#9-settings)).

**Building the `.vsix` yourself** (in the Stet repository):

```bash
npm install
npm run build
npm run package:vscode      # → packages/vscode/stet-vscode.vsix
```

---

## 2. Setting up a project

1. Open the folder of your LaTeX, Typst or Lean project in VS Code.
2. Click the **Stet** icon in the activity bar. It looks like a page with a tick.
3. Click **Set up project**.
   - If the folder is not a git repository yet, Stet offers, in one question, to create one and commit your current files as a starting point. If there are build files (files made when typesetting, such as `.aux`, `.log` and the PDF) and no `.gitignore` (the list of files git should leave out), **Commit, ignoring build files** writes a `.gitignore` for them first, so they aren't committed.
   - If git doesn't know your name and email yet (it records them with each commit), Stet asks for them first and saves them for this project only.
   - In an agent's workspace there is nothing to set up: Stet offers to open the project's window instead.
   - If the repository has no commits yet, Stet offers to commit the current files (with the same `.gitignore` offer). Stet reviews every change against your last commit.
   - A folder without any `.tex`, `.typ` or `.lean` file is probably the wrong one: Stet asks before setting it up. In a Lean project, the build files offered for `.gitignore` include Lake's `.lake/` folder.
   - Stet says which language it found (LaTeX, Typst or Lean); agents' instructions follow it. A folder with several asks which one; you can change it later with `"language"` in `.git/stet/config.json`.
   - If you have uncommitted edits, Stet says so: agents start from your last commit. Running **Set up project** again only refreshes the setup, and says so.
   - Stet also installs git hooks that stop an agent's work from being merged into yours or uploaded by accident. Existing hooks are kept and still run.
4. Stet then offers to create the first agent workspace. Until the agent proposes something, its row in the panel says *no proposals yet: open its folder and give it a small task*, and its tooltip how.

Everything Stet stores lives in the hidden `.git/stet/` folder of your project. It is never committed or pushed (see the word list), so Overleaf and your co-authors don't see it.

**Overleaf:** clone the project with Overleaf's git integration and open that clone in VS Code. Nothing else is needed.

**Jujutsu:** a project that uses [Jujutsu](https://jj-vcs.github.io/jj/) on top of git (a `.jj` folder next to `.git`, made with `jj git init --colocate`) works too. What differs:
- **Make a main bookmark first.** A new jj project has none, and Stet needs one to work on: `jj bookmark create main -r @-` puts it at your last commit. Stet finds `main`, `master` or `trunk`; setup asks which one when it finds none of these, and can create `main` for you.
- Stet works on the line of that bookmark: accepting needs your working copy on top of it, or on top of your own commits after it. Bookmarks don't move by themselves in jj, so you don't have to move it; agents see your commits after it as well. On another line, or on a merge (`jj new a b`), accepting is refused until you are back (`jj new main`). Going to another line for a while doesn't undo what Stet committed: back on top of it, it is as before.
- Stet commits accepted changes with `jj commit` (when it commits: **Finish review**, or `autoCommit`). Your working copy's description stays with your remaining edits. A new file jj doesn't track (its `snapshot.auto-track` setting) isn't committed: its change stays accepted, and Stet says to track it (`jj file track <file>`).
- Agents' branches (`stet/…`) show up as bookmarks in jj. To keep them out of `jj log` in this project: `jj config set --repo revsets.log '(present(@) | ancestors(immutable_heads().., 2) | present(trunk())) ~ (::bookmarks(glob:"stet/*") ~ ::@)'`.
- Agents use git in their workspaces; Stet's guard stops them from running `jj`, which would find your repository from there.

---

## 3. Agent workspaces

Every AI session works in its own workspace: a separate folder next to your project, `<project>.stet/<name>/`, on its own git branch `stet/<name>`.

**Creating one:** **Stet: New agent workspace** (the `+` in the panel title).
1. Choose which agent will work there: Claude, Codex or Other.
2. Accept or change the suggested name (`claude-1`, `codex-1`, …).
3. Choose what to do with the folder:
   - **Copy folder path**, then open that folder in your agent:
     - *Claude desktop app:* see [the steps below](#claude-code-in-the-desktop-app).
     - *Claude Code / Codex CLI:* `cd` into it and start the agent.
   - **Reveal in file manager.**
   - **Open in new VS Code window:** for agents that run inside VS Code, such as the Codex or Claude Code extensions.

### Claude Code in the desktop app

1. Install the [Claude desktop app](https://claude.ai/download) and sign in.
2. In VS Code, click **New agent workspace**, choose **Claude**, keep the suggested name (`claude-1`) and choose **Copy folder path**.
3. In the Claude app, open the **Code** tab and start a new session. Under the message box, keep **This computer** (A).
4. Click **Choose folder** (B) and pick the folder you just copied. It is next to your project, in `<project>.stet/claude-1`. Choose that folder, **not your project folder**. If a **Worktree** box appears, leave it unticked.

   <img src="images/claude-folder.png" width="625" alt="Under the message box of the Claude app: This computer (A) and Choose folder (B)">

5. If Claude asks whether you trust the folder, say yes.
6. Ask for what you want, for example *"Tighten the introduction."* The changes then appear in VS Code.

There is nothing else to configure: the folder already holds the instructions and tools Claude needs. To check, ask Claude *"Which Stet tools do you have?"*; it should name tools starting with `stet_`. After you have reviewed, tell it *"Check your feedback."*

**Optional: save the folder for next time.** Click **This computer** (A) under the message box and choose to create a new environment. In the window that opens, stay on **Local** (C), add the agent workspace folder with **+ Add** (D), give it a name, and click **Create environment** (E).

<img src="images/claude-environment.png" width="400" alt="The New environment window: Local (C), + Add (D) and Create environment (E)">

**Other platforms work similarly** (Codex, Claude Code in a terminal or inside VS Code, other agents): create a workspace for it, open that folder in the tool, and ask for changes. Details per tool: [agents.md](agents.md).

**What the workspace already contains:**
- the agent's instructions (`CLAUDE.local.md`, `AGENTS.override.md`);
- the Stet tools the agent uses to hand in changes, connected through MCP, a standard way of giving AI assistants tools (`.mcp.json`, `.codex/config.toml`);
- safety rules (`.claude/settings.json`), which block edits outside the workspace and git commands that would get around your review.

The agent needs no further setup. The first time it opens the folder, Claude asks you once to trust it.

**Working with the agent:** ask it to improve the paper as usual, for example "Tighten the introduction". It edits its own copy and submits the result for review by itself. Several agents can work in parallel, each in its own workspace.

**Notifications** (the bell next to the agent): an agent that waits for you with `stet watch` is woken when something arrives for it. The bell opens one checklist:
- **When**, one of two: **When I pause** (the default: once you have stopped for half a minute, with all your decisions together, not after every click) or **Right away** (at each decision, comment or note).
- **Wake it for:** the kinds of news that should wake it: accepted changes, rejected changes, revision requests, comments and replies, new notes, commits and shared edits, and saves (when agents see your saved edits). News left out doesn't wake the agent, but it still finds it when it next checks, and it arrives if you tick that kind again.
- Untick every kind to turn notifications **off** (the bell is crossed out).

**Notify now** (the megaphone at the top of that checklist, or right-click the agent): wakes the agent at once, whatever the settings above, with an optional message such as *I've finished reviewing round 3*.

A woken agent starts working without you prompting it, so *Off* is also the way to keep it waiting for you.

**Right-click an agent in the panel** to open its workspace again, copy its path, set its notifications, or **Archive** it. Archiving withdraws its pending changes and can also delete the folder and its branch. *Archive, keep folder* is the first button (what Enter does); the delete button says how many files the agent changed without submitting, which deleting loses. Stet shows what it did, and an agent session that is still open is told on its next action that its workspace was archived (and asked to stop); you can then close that session.

More on how agents work with Stet, per tool: [agents.md](agents.md).

---

## 4. Reviewing

### 4.1 The Stet panel

```
claude-1                                       3 pending
└─ Round 2: Polish the introduction            3 pending
   ├─ 🔗 Rename sec:intro → sec:introduction    linked · 2
   │  ├─ 1  “\label{sec:intro}” → “\label{sec:introduction}”   main.tex:3
   │  └─ 3  “\ref{sec:intro}” → “\ref{sec:introduction}”       main.tex:12
   └─ 2  “problem” → “task”                                     main.tex:4
```

The panel is a tree: **agent → round → group → change.** It shows only what is still open; decided changes move to the **History** view (below).

**Numbering:** each time an agent hands in changes, that is a **round**, numbered in the order they arrive. Changes are numbered within their round, so change 3 of round 12 is `12.3`. The panel shows the round number on the round and just the number on each change; the full id appears in the editor's actions, hovers and messages, and is what the agent and the command line use. Changes from before this numbering keep their old ids (`S412`).

- **Round:** one submission by the agent, with its title and rationale. Its row says what is pending and when it came (*4 pending · 2 h ago*). Hover it to read the rationale.
- **Group:**
  - 🔗 **linked:** changes that must be accepted together because accepting only some would break the document or lose text: a macro and its uses, a moved passage, the same symbol renamed in several formulas. Stet checks agents' linked groups and makes them *related* when it sees no such dependency (the agent can insist with a reason, shown as "Linked because: …" in the group's rationale). A large linked group can be split into **parts** (*Part 1: …*, *Part 2: …*). Each part has its own ✓/✗ buttons: accepting a part alone keeps the document compiling and leaves the other parts acceptable.
  - ▣ **related:** changes on the same theme, which you can accept or reject in one go.
  - The tag *auto* means Stet detected the group itself. *broken* means the group was resolved inconsistently, and the agent has been asked to repair the document.
- **Change** (`1.2`: round 1, change 2): a single edit, located at `file:line` in your current text. In the panel it shows its number within the round.

**Grouped by file** (**View options → Group changes by file**, `stet.groupBy`): **agent → file → change** instead, with each agent's rounds merged. Each file lists its changes in the order they come in the file, and each change says its line, round and group (*line 12 · round 3 · G2 linked*). Groups are not rows of their own here, but accepting a linked change still asks what to take along.
- A file's row has three buttons: **Diff whole file** (the diff of the whole file: yours ↔ with its pending changes, see *Reviewing a whole file*), **✓ Accept all** and **✗ Reject all**; right-click has them too. When another agent also has changes in the file, the row's diff shows only this agent's. The editor's right-click menu and the Command Palette have the same for the file you're in: *Accept all changes in this file*, *Reject all changes in this file…* (when several agents have changes there, you pick one).
- When some of the file's changes are linked with changes in other files (a linked group or a move across files), Stet asks first. You can take the changes in the other files along (**Accept all 7, with those in refs.bib**), or decide only the changes that stand alone (**Accept only the 5 without links elsewhere**). A change stands alone when everything it must be decided with is in this file: its move, and its linked group or the part of it. The linked ones stay pending. Without such links it asks only as for a round (*Accept all 4 changes in main.tex?*).
  - Icons show its status: pending, *revision requested*, accepted, rejected, stale.
  - Selecting a change shows it in the editor. Ctrl/Shift+click selects several: **Accept** and **Reject…** (buttons, right-click, `a`, `r`) then decide them together, with one reason for a rejection. If they are linked with changes you didn't select, Stet asks whether to take those along.
  - **⚠ takes effect:** a file that a build, git, VS Code or an AI agent runs or reads once accepted (`.latexmkrc`, `.vscode/settings.json`, `CLAUDE.md`, …). Its hover says what it sets off and shows its content; accepting it asks you to confirm.
  - **⚠ not found in main.tex:** you edited the text around the change since it was proposed, so Stet can't tell where it goes, and accepting it can't work. Its actions offer **Reject…** and **Request revision…** first. The change stays pending until you decide.
  - **💬 3 (1 new):** the change's conversation, with the agent's replies you haven't seen. They are also counted on the agent's row and in the status bar, and the row's icon shows a speech bubble. Going to the change (or note) marks them seen.
  - Agent and round rows say how many changes are pending, and apart from that how many wait for the agent's revision. While a filter hides some, they also say how many are shown (*1 shown · 4 pending*).
- **An agent's first round** opens the list down to its first change and selects it. The focus stays in the editor, and a change you are already on stays selected. If the panel isn't in view, this happens when you open it. Later rounds leave the list as you have it.
- **2 accepted · Commit accepted changes…** comes first once nothing is waiting for your decision and there is something to commit. It starts **Finish review**. Changes waiting for the agent's revision don't hold it back.

**Other parts of the window:**
- The number on the Stet icon and in the status bar counts the changes waiting for you. **2 new replies** beside it is shown while there are agent replies you haven't seen. Click it to go to the reply, or to pick one of several, also when the change is decided and in History (then a message shows the reply, with **Reply…**).
- With several projects in the window, each project's row has its own counts, and the status bar's tooltip lists them per project. Comment threads, diffs and the PDF preview name the project, since both can have a change 1.1.
- The status bar also shows how many accepted changes are not committed yet, and a sync icon while an agent is working on an older version of your text. The agent catches up by itself.
- A cloud icon means you have saved edits that agents don't see yet (see *Sharing your edits* below).
- A warning icon, and a line at the top of the panel, appear only if an accepted change can't reach agents: Stet could not apply it on top of your last commit or shared edits. **Finish review** or **Share my edits** passes it on. While everything works, neither is shown.

**Panel title:** only what you act on now, and the View options.
- **Filter and search** (funnel, `/`; with several projects, also by project), and ✕ to show everything again while a filter is on. The line at the top of the panel says what it shows.
- **Share my edits with agents** (cloud): shown only when you have saved edits that agents don't see.
- **Undo my last decision** (↶): shown while there is a decision of this session to undo, as `u` does.
- **Finish review** (commit): shown only when there is something to commit. With several projects it offers only those with something to commit.
- **View options** (sliders icon): everything you may want to switch while you work, with a checkmark at the current choice:
  - changes shown in your text, the buttons above changes (CodeLens), going to the next change after deciding, what the left side of a diff shows;
  - how new text is drawn (by word wrap, highlighted, or wrapping), and whether wrapping text is green too (see 4.2);
  - how long changes are shown, which of your edits agents see, and where PDF previews appear;
  - whether changes are grouped by round or by file, and how many rounds per file History shows.
  
  They are the settings of §9, so the Settings editor shows the same values. Settings you choose once (such as `stet.runtime`) are only there.
- `…` menu: **Resume last review** (a reopened window shows all changes; this brings back the filter you had and goes to the change you were on last, its new version, or the next one if it was decided), **New agent workspace**, **Refresh** (reloads the panel and rewrites the active agents' instructions, tool configuration and guardrails, e.g. after you updated Stet; agent sessions read them when they start, so restart running ones), **Set up PDF previews**, **Check setup**, **Set up project**, **Import language profile…** (a trusted local profile for another language, from your profile library or a file; for a file it warns that the profile is code, asks whether it is the project's language, and offers its build files for `.gitignore`; Stet then starts by itself in that project).

#### The History view

The **History** view (under Review in the Stet sidebar; click its title to open it) lists the decided changes: accepted, rejected, withdrawn or stale. It has the same structure, agent → round → change, with the newest round first. Each round is closed by default and says how it was decided, e.g. *4 accepted · 1 rejected*.

- Clicking a change shows its diff: the old text against the text that was accepted (your edited version, if you edited it), in its original context. Its tab says which: *before ↔ accepted*, *before ↔ rejected proposal*, and so on.
- Right-click for **Comment…** (the agent can still reply), **Diff this change**, **PDF preview** and **Go to change**, with the same names as everywhere (4.3). `d` shows the diff, `u` undoes.
- **Where changes open:** going to a change (or a note, or a diff) uses the editor group that already has its file open, even when another one has the focus. Otherwise it opens in the active group, unless that shows the PDF preview: then in a group showing text, or beside it.
- **Undo** (the ↶ button): the change is pending again, and the agent is told. Undoing an accept takes the change out of your file again, your wording of a change is kept, and changes the accept had made stale are pending again too. A change decided together with others (a linked group, a move) is undone with them: its tooltip names them, and the message afterwards says which changes are pending again. A revision request the agent hasn't answered yet can be taken back too. A rejection is undone only while the change can still be applied: if your file changed where it was, or the agent has proposed something else for the same text since (reject or withdraw that first), Stet says so and nothing is undone. You can undo an accept until you **Finish review**; after that it is in git's history, and its diff still shows here.
- A round that is partly decided appears in both views: its open changes under Review, the decided ones under History.
- **Grouped by file** (`stet.groupBy`): agent → file → change, each file closed by default. A file shows the changes of its latest rounds, the newest first: 3 by default, as **View options → History by file: rounds per file…** (`stet.historyRoundsPerFile`) sets, from 1 to all. These are the latest rounds that changed that file, not the project's latest rounds. A row at the end, **Show 3 older rounds**, shows that file's next older rounds.
- **Resolved notes** are listed under their agent in a **Notes** row, collapsed until you open it, with their replies in the tooltip. **Reopen note** opens one again; the agent is told.

### 4.2 In the editor

Open a `.tex` or `.typ` file with pending changes:

- **only what actually changes is marked:** a change may span a whole formula (math is always reviewed whole, so it can't end up half-edited), but only the symbols that differ are marked, and the new ones appear right where they go. Everything unchanged stays plain;
- the **old text is struck through in red**, and the **new text follows in green**; where several proposals compete for the same text, each is shown with its id (`2.1: …`);
- **with word wrap on** (long lines broken to fit the window), the new text wraps with the line. VS Code then draws it as an *inlay hint* (extra text shown but not part of the file), in your colour theme's colour for those, usually grey. **View options → Proposed text in green, also when it wraps** makes them green: it sets the colour of parameter-name hints in your user settings, so other extensions' parameter hints turn green too (LaTeX files rarely have any). Untick it to undo; a value you had set before is restored. Where the workspace's settings (or a block for your colour theme) set that colour, theirs applies: Stet says so and offers to open them, and the tick shows the colour in effect. Inlay hints must be enabled (`editor.inlayHints.enabled`, on by default);
- **View options → New text** (the setting `stet.newTextStyle`) chooses explicitly: *highlighted* (always green, doesn't wrap) or *wraps with the line*. The default follows the word wrap setting. Toggling word wrap with Alt+Z doesn't change that setting, so if you toggle it that way, choose explicitly;
- new text that doesn't fit there is shortened, and shown **in full in a panel directly below the change**, closed until you click its marker in the gutter. That is new text longer than the setting `stet.inlineTextLength` (no limit with word wrap on, 80 characters without, unless you set it), or longer than VS Code's own limit for inline text in that kind of file (`editor.inlayHints.maximumLength`, 43 unless set; Stet sets no limit for LaTeX, BibTeX, Typst, Lean, Markdown and plain-text files). The panel is the change's thread: you can reply to the agent from it, and close it with its collapse button. The setting `stet.longChanges` keeps these panels closed until you click the gutter marker (`collapsed`, default), opens them (`expanded`), or leaves the full text to the hover (`hover`);
- above each change: **2.2: ✓ Accept · ✗ Reject… · ⋯ More…**. For a member of a linked group, *Accept* reads **Accept all of G1…**, **Accept part 2 of 3…** when the group has parts, or **Accept…**, and asks what to accept (see *Linked groups* below). *More…* lists every action on the change (4.3);
- with several changes on one line, *Reject…* and *More…* name their change (**Reject 2.2…**), so VS Code's *Show CodeLens commands for current line* tells them apart;
- **Ctrl+.** (Cmd+. on macOS, VS Code's Quick Fix) with the cursor in a change lists the same actions; a light bulb shows they're there. A command from the palette acts on the change at the cursor; if the cursor is inside two overlapping changes (of two agents, say), it asks which;
- **hovering** a change shows the agent, the round and its rationale, the groups, the diff, the thread (its last three messages while the change is pending, all of it once decided), and every action. It opens over the change and the word before and after it (so short changes and insertions are easy to hit) and stays open while the mouse is in that area; the green proposed text has the same hover;
- **moved passages:** when an agent moves a passage of two sentences or more, or a whole paragraph or environment, the old place is struck through with a note **⇣ moved to line N**, and the new place shows **⇡ moved here from line N, word for word** instead of repeating the text. If a few words changed on the way, the note says which, e.g. **with 1 word changed: "small" → "short"**, in the editor's warning colour. Above both: **✓ Accept move · ✗ Reject move… · ⋯ More…**, where *More…* also goes to the other end. Accepting or rejecting either end decides the whole move. Several blocks moved next to each other are one move: the new place says **moved here from lines 12 and 40**. In the panel, a move is a group *Move "…"* (or *Move 2 passages …*) with its parts *⇣ moved out* and *⇡ moved in*. A sentence that only changes paragraph (the break before or after it moved) is no move but one change, labelled *paragraph break moved*, and the editor marks just the breaks: **¶** where one goes in, **␣** where one is taken out. A split or a join says *paragraph split* / *paragraphs joined*.

You can keep typing in the file while changes are pending. Stet finds each change again in your current text, including unsaved edits.

### Reviewing a whole file

**Diff whole file** opens VS Code's diff editor: on the left your text as it is (read-only, with what the changes remove in red), on the right the same file with every pending change in it applied. **View options → Diffs: your side shows the proposals too** (`stet.diffShowsProposals`) puts your file itself on the left instead: editable, with the proposals marked in it as in the editor. Real line breaks and word wrap, so long rewrites read like text; VS Code's *Inline View* (the diff's **…** menu) shows both in one column, like tracked changes.

- **Open it from:** the button in the editor's title bar (shown when the file has pending changes), the editor's right-click menu, or a change's actions (hover, *More…*, Ctrl+., right-click in the panel, `f` in the panel).
- **Edit the right side** to reword proposals. Saving keeps your wording for those changes (the panel marks them *your wording*); nothing is accepted. Rewording a change as a whole is fine: words you retype right next to a change (with only spaces or punctuation between) become part of it, the change growing to take them in. Edits apart from every change are refused when you save: make those in your file itself.
- **Decide** right there, with the same actions as in your file: the buttons above each change (**✓ Accept**, as the change must be decided, so *Accept move* or *Accept all of G1* where it says so; **✗ Reject…**; **Use agent's wording** to drop yours; **More…**), the hover with its PDF preview, and Ctrl+. in the change. Each saves your unsaved edits in the review first, so Accept uses the wording you see. Accepting elsewhere (panel, editor, `stet accept`) uses your wording too. The agent is told when you accept a change in your own wording.
- **Diff this change** on a pending change opens the same review with only that change in it, plus what accepting it takes along in the same file (its linked group, a move's other half): editable, with the same actions. Decided changes and whole-file changes get a plain, read-only diff. When you decide a change in its diff, the next change of the same file opens as a diff too; one in another file opens in its file.
- Changes that overlap another one (two agents on the same text) are not in it; a line at the top names them, and the title says how many of the file's changes are shown.
- Files that are only added, deleted, renamed or binary have no text to review this way: their rows have **Diff this change** instead.

### 4.3 Actions

Every change has the same actions, under the same names and in the same order, wherever you meet it:

| Where | What it shows |
|---|---|
| **Hover** over a change | every action, as links |
| **Above the change** (CodeLens) | Accept, Reject… and *More…* |
| **More…** (CodeLens, or `.` in the panel) | every action, with its key and what it does |
| **Ctrl+.** (Cmd+. on macOS) in the change | every action, in VS Code's Quick Fix menu |
| **Stet panel**, change row | Diff this change, Accept, Reject as buttons; right-click for every action |
| **Keys** in the panel | one letter per action (below) |

An action that ends in "…" asks you something first (a reason, your wording, a message).

A key in the panel acts on the change selected there. From the Command Palette, an action takes the change you picked last: the one selected in the panel, or, once you have moved the cursor in a file, the change the cursor is in (or the nearest one on its line).

| Action | Key in the panel | What happens |
|---|---|---|
| **Accept** | `a` | Applies the change to your file. It is committed together with the rest of the review when you click **Finish review**. On a linked change it asks what to accept (see below). |
| **Reject…** | `r` | Asks for an optional reason. The agent gets the reason and won't propose the same change again. |
| **Edit & accept…** | `e` | Lets you change the wording first, then accepts it. The agent sees your version and adapts to your style. Short changes (one line, up to 80 characters) are edited in an input box, which shows the change in the words around it on its line with the change selected: only the selected part can change, so you see where the change begins and ends. Enter accepts (on a linked change, after asking what to accept, as *Accept* does), its save button saves your wording without accepting, and "Edit in a tab" moves to an editor if you need more room. Longer ones open in an editor of their own: **Ctrl+S saves your wording** (the change stays pending, the panel marks it *your wording*), and above the text, also in the title bar, are **Accept … with this wording**, **Agent's wording** and **More…**. The editor closes when the change is decided. To reword several changes and decide later, use **Diff whole file**. |
| **Request revision…** | `v` | Tells the agent what to change. The change stays open until the agent resubmits it. |
| **Comment…** | `c` | Sends a message about the change; the agent can reply. |
| **Diff this change** | `d` | Your file and the file with this change, side by side: a review of just this change (and what accepting it takes along), editable, with the same actions (see *Reviewing a whole file*). Decided changes, and file additions, deletions and renames, get a read-only diff. |
| **PDF preview** | `p` | The compiled page with the change, after and before (see *PDF previews*). |
| **Rendered preview** | `p` | For Markdown: the change as VS Code's Markdown preview shows it, after and before (see *Rendered Markdown previews*). |
| **Diff whole file** | `f` | All pending changes of the file in one editable diff (see *Reviewing a whole file*). |
| **Use agent's wording** | | Drops the wording you gave the change. |
| **Undo** | `u` in History | For a decided change: it is pending again (see *The History view*). When others were decided with it, the action says so: *Undo linked rejection · 2 changes*. |
| **Undo my last decision** | `u` in the panel | Takes back your last accept, reject or revision request, with everything it decided; press it again to go further back. Accepts you committed with **Finish review** can't be taken back. For 15 seconds after each decision, the status bar also shows an **Undo** button (its tooltip says what it takes back and, with several projects, in which). |
| **Filter and search…** | `/` | Shows only the changes of one agent, of one file, waiting for you or for the agent's revision, or with some words in their text, note or conversation (all of them). With several projects in the window, each agent and file is listed with its project, and you can show one project only. Pick an entry again to drop it; ✕ in the panel title shows everything again. What a filter hides is still decided by *Accept all* on its group, file or round, and the question before it says how many are hidden; `j`/`k` move through what is shown. |
| **More…** | `.` | Lists every action on the change. |
| **Accept all** | `Shift+A` | Accepts the whole group, part or round. It asks first when that is more than one change, except for a linked group or part, whose changes go together anyway. When a change of the group is also in a linked group with changes outside it (a related group and a linked one share it), it asks whether to take those along (**Accept all 3, with those in G1 “Terms”**) or to accept only the changes that stand alone; the linked ones stay pending. |
| **Reject all…** | `Shift+R` | Rejects the whole group, part or round with one reason, asking first as *Accept all* does. |
| **Dissolve group** | (right-click) | Removes a group, for example a wrong automatic one. The changes themselves stay. It asks first, since it can't be undone; for a linked group, its changes can then be accepted apart. |
| **Next / previous change** | `j` / `k` | Selects the next or previous change and shows it in the editor, keeping the focus in the panel. The arrow keys move through the panel too; press Enter to show the change. |

After you accept, reject, edit or request a revision, Stet **moves on to the next pending change** and shows it, so reviewing takes one key per change. From the panel, the focus stays in the panel; from the actions in the editor, the editor moves to the next change. Deciding in a change's diff opens the next change of that file as a diff too. The setting `stet.autoAdvance` turns all this off.

**Linked changes:**
- **Accept** on a linked change, wherever you click it (panel, `a`, CodeLens, hover, *Edit & accept*), asks what to accept: its part, if the group has parts; the whole group; or only this change. The same phrases are used everywhere: *Accept part 2 of 3*, *Accept all of G1*, **Accept only 2.3 (breaks G1)**, which breaks the group; the agent is asked to repair the document (in Typst, the document may not compile until then). Accepting one part while others are still pending (a renamed `\label` without its `\ref`s, say) gives a warning that the rest is still to decide.
- Rejecting one member asks what to do with the rest: *Reject all*, *Reject this one and ask the agent to revise the rest*, or *Reject only this one*.
- Accepting a linked group is all-or-nothing: if any member can't be applied, nothing is applied.

**Committing: Finish review.** Accepting only writes your files; nothing is committed per change. When you're done reviewing, click **Finish review** (the commit icon in the panel title, also shown in the status bar with the number of accepted changes). It asks for the commit message's summary line, prefilled with the title of the accepted round (several titles joined with "; " while they fit in 60 characters, else *Accept n changes from <agents>*), and makes **one commit** for the whole review. Stet commits the changed files whole, so your own uncommitted edits in them go into that commit too. The dialog lists the files, names those with edits of yours, and says that undo ends with the commit. Text you haven't saved isn't committed: if one of the files has unsaved edits, the dialog says so, and *Save and commit* saves them first. The commit message names the files with edits of yours. The commit body lists the accepted changes per changeset, with a `Stet-Applied:` trailer.

- The files are committed as they are at that moment, including your own edits in them.
- Accepted but not yet committed changes already count as your latest text: agents sync onto them.
- Prefer a commit per accepted change? Set `"autoCommit": "when-clean"` in `.git/stet/config.json`. Stet then commits after each accept, unless the file had your own uncommitted edits.

**Sharing your edits.** Changes you accept always reach agents. Your own edits reach them when you click **Share my edits with agents** (cloud icon in the panel title, or *Stet: Share my edits with agents* in the command palette). It saves your open project files, and agents work on that version from their next sync. You don't need to commit first.

- The setting `stet.shareEdits` changes this: `saved` shares every save automatically (agents may then see half-written drafts); `committed` shares only committed text.
- Shared are your tracked files, files staged with `git add`, and new `.tex`, `.typ` and `.bib` files. Build output such as `.aux` or `.pdf` stays out. Your git staging area is not changed.
- After a new commit, agents see the commit; share again if you have edits on top of it.

**Stale changes:** a change becomes *stale* when:
- its text was rewritten in the meantime, by you or by accepting another agent's overlapping change, so it no longer applies; or
- it overlaps a change you accepted.

The agent is told and can propose it again against the current text.

### PDF previews

PDF previews are for LaTeX and Typst projects. Changes to Markdown files show rendered instead (see *Rendered Markdown previews* below).

**PDF preview** (among a change's actions: hover, *More…*, Ctrl+., right-click, `p` in the panel) opens a panel next to the editor. It shows the region of the compiled paper where the change lands, after and before. The change itself is in the editor at once; the panel says *Building the preview…* and fills in a second or two later. While the panel is open it follows the change you select or put the cursor on, and prepares the next two changes in the background, so moving through a review stays quick.

- **In the hover, too:** a change's hover shows its preview once it is built. Selecting a change starts building it, so it is usually ready by the time you hover. The setting `stet.pdfPreviews` (also under **View options**) chooses where previews appear: in the hover and the panel (default), only one of them, or off (nothing is compiled).
- **A new round's first changes are built when it arrives** (the first two in the panel's order, after anything you ask for), so they are ready when you get to them. The setting `stet.previewsAhead` says how many; `0` builds a preview only when you select or hover a change. Each one compiles your document.
- **Built once:** a change hovered while its preview is building isn't built again, and the change you select goes before those the panel was preparing ahead. Changes that make the same document (the other change of a linked part, or a round shown together) share one compile. The hover's preview skips the page view's whole pages; the panel renders them from the same build when it shows the change.
- **What a preview includes:** the change with what accepting it would apply too (the rest of its move or linked part). If that alone breaks the document (say, the change removes a `\begin{proof}` and another change its `\end{proof}`), the preview adds the changes of its round that complete it, or the whole round, and says so: accept them together.
- **Which document:** a project can hold several (a paper, notes, reports, each in its own folder). A change is shown in the document its file belongs to: the one a `% !TEX root = ../paper.tex` line at the top of the file names (as TeXShop, TeXstudio and LaTeX Workshop read it, path from that file), the file itself if it is a document, else the one document that includes it (`\input`, `\include`, `\subfile`, `\import`; in Typst `#include` and `#import`). A file several documents include, or none, uses the project's document (`preview.rootFile`), else `main.tex` or the one document at the top. When Stet still can't tell, the panel says which file it is, how to name its document in it, and offers **Choose document…**: pick one of those it found, kept as the project's document. A `% !TEX root` line you add counts at once, before you commit it. Each document compiles in its own folder, as you would compile it.
- Changes with no place of their own on the page (the preamble, a macro definition, bibliography data, files that aren't `.tex`; in Typst a `#let`, `#set` or `#show`) get no preview, and the panel says so.
- **LaTeX errors:** previews are built like your own compile, past errors, so a paper with a small error elsewhere still gets them. Errors that only appear with the change are shown as a warning next to the preview. If no PDF comes out, the panel shows the LaTeX error, or says the document doesn't compile without the change either.

**The page view:** the Preview panel shows the whole page with the change, opened at it. The changed words are highlighted: inserted ones in green in *After*, removed ones in red in *Before*. The highlighting compares the words of the two versions as typeset, punctuation included, so a paragraph that only reflowed isn't marked, and a comma added is. Only the change itself is highlighted: an equation or a reference that got another number because of it is not. A change the editor shows whole (mostly rewritten) is highlighted whole; inside a formula, the symbols that differ. Formulas that only moved because the words around them changed are not highlighted. **After | Before** flips between the versions at the same zoom and position (`A` and `B` on the page), and ◀ ▶ turn the pages (Page Up and Page Down) (other pages are rendered when you go there, without highlights). The hover keeps showing just the region of the change.

**Zoom** works like a PDF viewer: the page keeps its place in the panel, and zooming enlarges it inside. Ctrl/Cmd + wheel zooms around the mouse pointer, dragging moves the page, and when zoomed in the wheel moves it too. Double-click zooms in on a spot, or back to the whole width; the buttons above the images (−, *Fit*, +) do the same. Zoom and position stay while you flip and while you move from change to change.

**All changes at once:** **PDF preview of all changes** (the Stet panel's title bar, a change's right-click menu, `Shift+P` in the panel) compiles the whole document once with every change still to decide, as accepting them all would make it, your saved wording where you have one. Every change is marked on its page, the current one more strongly. The **Change** list (each with its page), `N` and `P` (next and previous) and a click on a mark go to a change, switching to *Before* for a change that only removed text; **Show in editor** (Enter) opens it, **This change alone** its own preview, and a change's own preview has **All changes** to come back. The bar has the changes on its first row and the page on its second: **After | Before** switches to the same place in the other version (the text in the middle of the view, on whichever page it is there), the **Page** box goes to a page by its number (`G` on the page or the bar to type one, `Home` and `End` for the first and last; an entry that is no page of the document stays, with the pages there are, until you correct it or press Escape), and zoom, warnings and **Try again** work as above. **?** lists the keys. Opened from a change, it starts there; while it is open it follows the change you select, if that is in the document shown. It is built again when changes arrive or are decided, or when you save a wording. Changes proposed against another version of the project (until their agent syncs), or overlapping one already in the preview, are left out and listed under the page. In a project with several documents it names the one it shows; a change of another is marked with its document in the list, and going to it offers **Show …** to switch there. It opens with the document of the change it was opened from, else the project's document, with **Choose document…** where Stet can't tell.

**What it needs:** Podman (a program that runs other programs in a sealed-off box, a *container*), and for LaTeX on Linux preferably TeX Live. Previews compile the agents' text in such a container, because LaTeX can read any file you can and copy it into the PDF. The container has no network and sees only the build folder.
- **Typst:** the image brings Typst and Poppler (**Set up**, about 150 MB). Packages (`@preview/…`) come from your Typst package cache, read-only: compile the document once with Typst or Tinymist and they are there. Your installed fonts are used too. Typst stops at an error, so a change that breaks the document shows Typst's message instead of a page. The setting `preview.typstImage` names the image.
- **Linux with a standalone TeX Live** (from tug.org): the container uses your TeX, read-only. Its image is small (**Set up**, about 150 MB: Debian, Perl and Poppler).
- **macOS, or Linux with a distribution's TeX:** your TeX can't run in the Linux container, so the image brings its own (Debian's TeX Live with the common packages, about 1 GB). If a preview fails because a file isn't there (say `dsfont.sty`), Stet names it and asks once whether to install TeX's extra fonts (dsfont, bbm, bbold and many more, about 2 GB more); the panel offers the same as a button. Nothing is downloaded without your click. On macOS, Podman runs containers in its machine: start it once with `podman machine init` and `podman machine start`. Projects must be in your home folder, which Podman shares with its machine.
- The setting `preview.tex` in `.git/stet/config.json` chooses where TeX comes from: `auto` (default), `host` or `image`.

The first time, Stet offers to build the image (**Set up**). It never downloads anything without that click. If something is missing (Podman, its machine, the image), Stet says once what and how to fix it; everything else works as usual. *Stet: Set up PDF previews* builds the image at any time.

Without Podman, previews stay off. For material you trust, you can set `"preview": { "isolation": "process" }` in `.git/stet/config.json` to compile without a container, with your own TeX or Typst. TeX can then read every file you can, and Typst every file in the project (and download packages).

### Rendered Markdown previews

A change in review to a Markdown file (`*.md`) offers **Rendered preview** instead (same places, `p` in the panel). The preview panel shows the block the change is in (the paragraph, list, table or whole code block, a few dozen lines at most) as VS Code's own Markdown preview renders it, after and before, with the changed text highlighted: green in *After*, red and struck through in *Before*. Nothing is compiled and nothing needs setting up, whatever `stet.pdfPreviews` says.

- Links and images that use a reference definition elsewhere in the file render as links and images. Images come from your files in *Before* and from the agent's workspace in *After*, so a new figure shows; images from the web are not loaded. Links in the preview don't open (hover one to see where it leads). HTML written in the Markdown shows with its formatting only: no styles, buttons, SVG drawings or embedded pages.
- Maths (`$…$`) shows as VS Code's Markdown preview shows it, when its maths support is on.
- It needs VS Code's built-in *Markdown Language Features* extension; if that is disabled, the panel says so.

### 4.4 Threads

Comments and revision requests appear as threads on the change, in the editor and in the **Comments** view (the panel area at the bottom). Agent replies show up there too.

- To answer, type in the thread and click **Send to agent**.
- To start a new thread, use **Comment…** among the change's actions, or the `+` in the gutter on a line that has a pending change.

**Notes for an agent.** To ask an agent for something about a passage it hasn't changed ("shorten this paragraph", "check this proof"), select the passage and choose **Stet: Note for agent…** from the editor's context menu, or click the gutter `+` on a line without a pending change and type. With several agents, Stet asks which one. If you dismiss that question, the note stays in its thread, marked *not sent yet*: **Send note** asks again, **Discard note** drops it, and a reply there adds to it.
- The agent receives the note at its next sync, at the passage as it is in its copy. It is told when a note is waiting, and gets it even if it is in the middle of other work.
- The note shows as a thread at its passage (labelled *arrives at its next sync* until then) and under its agent in the panel. Replies go both ways, as with comments.
- If the passage or its file is gone (rewritten, renamed, deleted), **Show note** says what the note was on and lets you choose its file, or select the passage it belongs to now and **Attach to selection**. The note keeps its thread.
- When it's done, click **Resolve** (✓) on the thread or the note in the panel. **Resolve all notes** (✓✓ in the Review panel's title bar, while notes are open) resolves every open note after asking. Archiving an agent resolves its notes.

---

### 4.5 With a screen reader or the keyboard only

The colours and the new text shown inside your lines are only drawn on top of your file, which screen readers don't read, so review from the panel and the hovers:

- **The panel** reads each change in words: "Change 2.1, replace “problem” with “task”, in main.tex line 4, pending". Rounds and groups read their titles; the status bar reads how many changes wait for you. Focus the panel with **Stet: Focus on Review View** (Command Palette).
- **Keys in the panel** (4.3): `j`/`k` next and previous, `a` accept, `r` reject, `e` edit the wording, `c` comment, `v` revise, `d` diff, `.` every action. After a decision, `u` undoes it (press again to go further back). Selecting a change moves the editor's cursor to it.
- **A change's text:** in the editor, put the cursor in the change and open its hover with **Ctrl+K Ctrl+I**, then **Alt+F2** (Accessible View) to read it as plain text, links to its actions included. **Ctrl+.** lists its actions as a menu.
- **Diff this change** (`d`) opens VS Code's diff editor; its **Accessible Diff Viewer** (**F7** / **Shift+F7**) reads the change line by line.
- **The PDF preview** names its buttons and announces the page; Tab to the page, then the arrow keys move it, `+`/`-` zoom, Page Up/Down turn pages, and `A`/`B` show it after and before the change. Its picture says what the change is.
- **Results** (accepted, rejected, comment sent, …) show in the status bar for a few seconds. With VS Code's screen-reader mode on (`editor.accessibilitySupport`), they are also notifications, which screen readers read.
- **High-contrast themes:** removed text is struck through, and inserted text has a dashed border, so neither depends on colour. Inserted text that wraps with the line (the *wrapping* style, or *auto* with word wrap on) is an inlay hint, which can't have a border: Stet offers once to switch to the highlighted style.
- The command line reads well in a terminal too: `stet review`, `stet show 2.1` (without colours, `[-…-]` marks removed text and `{+…+}` added text).

## 5. Keeping in sync

- The panel updates by itself when an agent submits, replies or withdraws something.
- **Agents catch up themselves:** when you accept changes or edit the document, an agent's workspace falls behind. It catches up with your latest text when it next calls `stet_sync`, which its instructions tell it to do before new work.
- **Rejected changes disappear** from the agent's copy at the same time.

---

## 6. Other agents, other editors

- **Codex in VS Code:** open the agent workspace in a new VS Code window (**Open in new VS Code window**) and use the Codex extension there. Stet itself is only active in your project window. It deliberately ignores agent workspaces, so the agent's window shows no review panel.
- **Reviewing from the command line:** the review commands work just as well in a terminal (`stet review`, `stet accept 2.2`, …; see [cli.md](cli.md)). The extension and the command line share the same data and see each other's actions immediately.

---

## 7. Troubleshooting

Run **Stet: Check setup** first. It checks git, the hooks, the agent workspaces and their configuration, and prints fixes in the **Stet** output channel.

| Symptom | Cause and fix |
|---|---|
| Panel says "This folder is an AI agent's workspace" | You opened an agent's folder. Review in your project's window: **Open the project**. |
| Panel says "Stet is not set up" | Run **Set up project**. If the folder you opened is a sub-folder of the repository, open the repository root instead. |
| An agent can't find the Stet tools | Start a new agent session in the workspace folder. A session started before a Stet update keeps using the old server until it restarts. |
| "Your project folder is on '…', not 'master'" | Switch your project back to the main branch before accepting. |
| Accept says "Nothing was applied … the change can't be located" | You edited the text around the change since it was proposed, so Stet can't tell where it goes. The message has **Reject…** and **Request revision…** buttons: reject it, or ask the agent for a revision against your current text. The agent is told when a change goes stale. |
| A commit or push of an agent branch is refused | That's the git hooks protecting your review. Accept the changes through Stet instead. |
| The Stet panel stays empty, VS Code shows *Restricted Mode* | Stet only runs in trusted folders. Choose *Trust* in the Restricted Mode banner. |
| An agent says its workspace was archived | It was: create a new agent workspace and open that folder in the agent instead. |
| "Stet lost its lock to another process" | A Stet process was unresponsive for over 10 minutes and another one took over. Nothing more was written; repeat the action. |
| Check setup reports *damaged record files* | A file in `.git/stet/` could not be read and is skipped. Restore it from a backup or delete it. |

---

## 8. Security

Agents can write only their own workspace folder. Your project, its `.git` folder and Stet's data are read-only to them, and Stet checks what they submit (paths, git links, ids) before using it. On macOS, Linux and WSL2 (Linux inside Windows) the agent programs enforce this with their *sandbox*, a fence around what they may touch. On Windows without WSL2, Claude Code has no sandbox: a guard hook blocks edits and commands aimed at your project, which reliably catches mistakes, but a deliberately evasive agent (for example one following instructions hidden in a source document) can get around it. For untrusted material, run the agent in WSL2. Details: [spec.md](spec.md) §9.

**Restricted Mode:** Stet runs git in your project and writes accepted changes to your files, so it only works in folders you trust. If VS Code opens a folder in Restricted Mode, choose *Trust* to use Stet there.

---

## 9. Settings

Most of these can also be switched from the panel's **View options** (§4.1).

| Setting | Default | Meaning |
|---|---|---|
| `stet.codeLens` | `true` | Actions above each proposed change. |
| `stet.autoAdvance` | `true` | After a decision on a change, select the next pending change and show it. |
| `stet.groupBy` | `round` | How the panel and History group each agent's changes: `round` (round → group → change) or `file` (file → change, rounds merged; see *Grouped by file*). |
| `stet.historyRoundsPerFile` | `3` | History grouped by file: how many of a file's latest rounds it shows; the older ones are one click away. `0`: all. |
| `stet.navigationOrder` | `panel` | The order `j`/`k` go through changes: `panel` (as the panel lists them, by agent, round and group) or `document` (by file and line). |
| `stet.diffShowsProposals` | `false` | In **Diff this change** and **Diff whole file**, your file itself on the left (editable, with the proposals in it) instead of your text as it is, read-only. |
| `stet.inlineChanges` | `true` | Strike-through and the new text in the editor. With word wrap on, the new text wraps with the line. VS Code can't show line breaks inline (⏎ marks them); the panel under a long change shows its text in full. Stet sets VS Code's `editor.inlayHints.maximumLength` to no limit for LaTeX, BibTeX, Typst, Lean, Markdown and plain-text files; where a limit holds, Stet shortens the text to it and shows it in full as `stet.longChanges` says. If your settings hide inline text, Stet says so once and offers to fix them for that language. |
| `stet.longChanges` | `collapsed` | How changes too long for one line of grey text are shown: in full in a panel under the change that you open from the gutter (`collapsed`), the same panel open (`expanded`), or only in the hover (`hover`). |
| `stet.inlineTextLength` | `0` | Characters of proposed text shown in the editor per change; longer text is shortened and shown in full as `stet.longChanges` says. `0`: no limit with word wrap on, 80 characters without. |
| `stet.newTextStyle` | `auto` | How new text is drawn: `highlighted` (green, doesn't wrap), `wrapping` (wraps with the line, in the inlay-hint colour), or `auto` (by the word wrap setting). |
| `stet.runtime` | `auto` | What runs the Stet server for the agents. `auto`: Node.js ≥ 22 if installed, otherwise VS Code's own runtime. `node` or `vscode` to force one. |
| `stet.pdfPreviews` | `both` | Where PDF previews of changes appear: in the hover and the Preview panel (`both`), only `hover`, only `panel`, or `off` (nothing is compiled). |
| `stet.previewsAhead` | `2` | How many changes of a round that just arrived get their PDF preview built in the background, in the panel's order; `0`: only when you select or hover a change. |
| `stet.shareEdits` | `manual` | Which of your own edits agents see: `manual` (when you click *Share my edits*), `saved` (every save), `committed` (only commits). Accepted changes always reach agents. Stored in the project, so the command line follows it too. In a window with several projects, View options asks which project it is for. |

**Colours:** the theme colours `stet.insertedText.foreground`/`.background`/`.border` and `stet.removedText.foreground`/`.background` can be changed in `workbench.colorCustomizations`. In high-contrast themes, inserted text has a dashed border (`.border`), so it isn't marked by colour alone; removed text is always struck through.

For LaTeX (with LaTeX Workshop's `.sty`, `.cls` and `.dtx` languages), BibTeX, Typst, Lean, Markdown and plain-text files, the extension sets `editor.inlayHints.maximumLength` to `0` (no limit), so proposed text isn't cut at VS Code's default of 43 characters. Plain text covers files VS Code knows no language for, such as `.typ` files without a Typst extension, `.lean` files with the Lean extension disabled, or files of an imported profile's language. You can override it in your settings; where a limit holds, Stet shortens proposed text to it and shows it in full as `stet.longChanges` says, instead of VS Code cutting it.

**How the agents reach Stet:**
- The extension brings its own copy of the `stet` program and places it in `.git/stet/bin/stet.mjs`. That path stays valid across extension updates.
- The agent workspaces point there. When that changes (after an update, or after switching `stet.runtime`), the extension rewrites the workspaces' configuration.
- If you installed the `stet` command-line tool yourself and ran `stet init`, the extension leaves that configuration alone.

---

## 10. For developers

Development setup, tests and packaging: [CONTRIBUTING.md](../CONTRIBUTING.md).

- **Source:** `packages/vscode/src`
  - `extension.ts`: the hub (projects, views, which change a command acts on) and command registration; its parts are
    - `tree.ts`: the Review panel and History rows, their order, the filter
    - `commands/`: review (accept, reject, edit, …), notes, navigation, agents, view options
    - `undo.ts`, `unread.ts`, `previews.ts`, `setup.ts`: Undo, unread replies, PDF preview commands, *Set up project*
  - `previewPage.ts`: the PDF preview's page, free of `vscode`; its script is `webview/preview.ts` (built to `dist/preview.js`, type-checked with `tsconfig.webview.json`), its style `media/preview.css`
  - `editor.ts`: decorations, CodeLens, hovers, diff documents
  - `comments.ts`: threads
  - `project.ts`: store access, live updates
  - `runtime.ts`: bundled CLI and runtime choice
  - `log.ts`: the output channel, where handled failures are noted
  - `settings.ts`: the `stet.*` settings, their values and defaults (a test checks them against `package.json`)
  - free of `vscode`, unit-tested:
    - `model.ts`: the panel's view model (a project's snapshot as a tree), the filter, and what a command acts on (`CommandTarget`)
    - `rows.ts`: what each row of the panel and History shows (`rowView`), and the `contextValue` its menus match (`contextValueOf`)
    - `markdown.ts`, `text.ts`: hover and tooltip Markdown; escaping, cutting and positions in text
    - `questions.ts`: the questions asked before accepting, finishing or archiving
- **Build:** `npm run build` (the TypeScript type check plus esbuild bundles `dist/extension.js`, `dist/stet.mjs` and the preview page's `dist/preview.js`).
- **Tests:**
  - `npm test` for the unit tests.
  - `npm run test:integration -w stet-vscode` starts your installed VS Code with a throwaway profile against a fixture project, once with each runtime. A VS Code window appears briefly. CI runs it under Xvfb in VS Code 1.101.0 and a recent version.
- **Design:** see [spec.md](spec.md) §12.2 and the M3 notes in §16.
