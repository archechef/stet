# Changelog

## Unreleased

Fixes:
- **A project opened through a link** (or, on Windows, by a short folder name such as `RUNNER~1`) was taken for a folder inside a larger repository by **Set up project**, which asked to set up "the repository" instead. `stet status` and `stet list` there suggested creating a workspace although there were some. Stet now compares where the folders really are.
- **The new-replies button** didn't select a decided change in History in VS Code 1.101, which can lose rows while it opens a list. Stet now draws the list again and then selects the change.

## 0.26.0 — 2026-12-15

The preview of all changes, easier to move around in:
- **Go straight to a page:** type its number in the bar (or press `G`), and `Home` and `End` go to the first and last page. Only ◀ and ▶ turned pages, one at a time. A page you turn or jump to opens at its top, not where the last one was scrolled to.
- **After and Before show the same place.** Switching shows the other version at the text you were looking at, on whichever page it is there. Before stayed on the page last shown in it, often the title page. Stet pairs the words both versions share when it builds the preview (previews of all changes built before are built again).
- **A tidier bar:** the changes on one row (the list with ↑ and ↓, Show in editor, This change alone), the page on the next (After and Before, the page, zoom). The keys are behind **?**.

Fixes from the usability review of 0.25.0:
- **Accept from the Command Palette accepted the wrong change** in a change's editable diff: the one selected in the Review list, not the one the cursor was in (and nothing with the list hidden). Commands from the palette now act on the change at the cursor in a review or a change's editor, with its unsaved wording; with the cursor in none, Stet says how to pick one.
- **More… in an editable diff saved your wording just to open its menu**, and didn't open at all after an edit outside the changes. It now opens without saving; the action you choose saves first, as the other buttons do.
- **`stet agent new --kind other` gave Claude's steps**, and promised Stet tools such an agent doesn't get. It now says where the agent's instructions are and how it submits (`stet submit`, `stet feedback`); Codex gets Codex's steps. VS Code's message for an "other" agent says the same. The README's quick-start names `--kind`.
- **Command help:** `stet accept --help` (or `stet help accept`) shows that command's synopsis and options, not the whole index, and a wrong option points there, with the option you likely meant (`--no-commmit`: did you mean `--no-commit`?). `stet preview status --page 2` printed the status and ignored the page: each preview mode now refuses options it doesn't take.
- **The page box in the preview of all changes** went to page 2 for `2abc` and quietly put back `banana` or a page past the end. Anything but a page of the document now stays, selected, with the pages there are, until you correct it or press Escape. `G` goes to the box from the bar's buttons too, and **?** says which keys need the page selected.
- **Setup:** with LaTeX and Typst files in a folder without commits, Escape at "which language?" left the first commit made and Stet not set up. The language is now asked before anything is committed. Escape at **Which project?** (New agent workspace, with several projects) said "Set up Stet for this project first"; it now just closes.
- **The folder button's tooltip** said it copies the path; it opens a menu, where **Copy folder path** is one choice. The tooltip says so.
- **History:** a decided change's diff was titled *current ↔ proposed*. It says what its sides are: *before ↔ accepted*, *before ↔ rejected proposal*, …
- **Proposed text in green** announced "now green" and ticked itself while the workspace's settings kept another colour. Stet now checks the colour in effect, says which settings set it before changing yours, and the tick shows what applies.
- The README and the VS Code guide name Markdown among the project types throughout.

From the design review of 0.25.0:
- **Clearer names:** **Request revision…** (was *Revise…*; the agent revises, not you), **Diff this change** (was *Diff*) and **Diff whole file** (was *Review file*). Their keys and command ids are the same.
- **Deciding in a change's diff stays there:** the next change of the same file opens as a diff too. It went to the file. A change in another file still opens in its file.
- **An agent's first round opens the list** down to its first change and selects it, without taking the focus or changing the file you see. Later rounds leave the list as you have it.
- **Commit accepted changes…** is a row at the top of the Review list once nothing waits for your decision: *2 accepted · Commit accepted changes…* starts **Finish review**.
- **New replies have a button** in the status bar, shown only while there are some. It goes to the reply, or lists them when there are several, also on changes already decided. Before, the count opened the Review list, where such a reply wasn't.
- **Resume last review** (the panel's … menu, or the Command Palette): a reopened window still shows everything; this brings back your last filter and the change you were on.
- **Rounds say when they came:** *4 pending · 2 h ago*.
- **The reason box says what is rejected.** After *Reject all 2*, it was titled "Reject 2.1" and Enter rejected both; now *Reject 2 linked changes (2.1, 2.2)*, and so for each choice, several selected changes, and a round with what is linked with it.
- **Undo says how far it goes:** *Undo linked rejection · 2 changes* where one change was decided with others. The panel's Undo also names other changes that are pending again, as History's did.
- **A filter says what it hides:** *1 shown · 4 pending* on agents, rounds and files, *1 of 2 shown* on groups, and "3 of these 4 changes are hidden by the filter" in the question before a bulk decision. A linked group, which is otherwise decided without a question, asks while some of it is hidden.
- **A new agent's row** says what to do next: *no proposals yet: open its folder and give it a small task*.

Fixes from longer fuzzing:
- **A change of a few words could be made in the wrong sentence.** If you had replaced or deleted its paragraph since, or another paragraph had moved in front of it, accepting could change the same word in other text, where nothing around it fitted. Stet now looks for the words right beside it too: the change goes to its own sentence, or is refused as no longer found.
- **Paragraphs two agents add at one place** go in one order, and undoing either works. They could go in the other way round, and Undo then refused.
- **Undoing a rejection took back too much:** another rejection, when two linked changes or the two ends of a move had been rejected one after the other, and a revision you had asked for yourself before a rejection asked for the rest again. Only what that rejection decided is taken back now.

Security, from the audit before 1.0:
- **Links in place of git's files:** an agent can write its workspace's private git folder. Stet now opens the `HEAD`, `index` and `commondir` files there, and the workspace's `.git`, only as regular files of a sane size: a link is refused, so it can't make Stet take in or change a file elsewhere, and a named pipe can't make it wait forever.
- **Files Stet merges its own entries into** in an agent's workspace (agent settings) are read the same way, without following links.
- **Rendered Markdown previews** show only the formatting of HTML written in the Markdown. Buttons, styles and ids an agent puts there could pass for the preview's own controls, or change how it looks.
- **`*.code-workspace` files** need the same extra confirmation as `.vscode/`: VS Code runs tasks and applies settings from them too.
- **Publishing to Open VSX:** only the publish step gets the token, and the publisher is pinned with all its dependencies.

Fixes from the follow-up testing of 0.25.0:
- **Undo lost your wording.** Undoing a decision brought the change back with the agent's text, also when you had reworded it; your saved wording now comes back with it. History, and lists of decided changes, show the text you accepted, not the agent's.
- **The preview of all changes in a project with several documents:** it names the document it shows, counts only that document's changes, and says in the list which changes are in another. Going to one of those says so and offers **Show …** for its document; following a selected change there did nothing. It also opens on the first page where the change is on none, the page box's error goes once a valid page is shown, and the buttons stay in view in a narrow panel.
- **Missing packages:** a missing local Typst package no longer promises a download, and `stet preview` says how to build again once something is installed (`--retry`).
- **Notes:** when a sync or submit is refused but a note came with the refusal, the agent is told that the note has arrived and won't be sent again, and how to answer with the tools it has; `stet status` and `stet_status` list its open notes. **Show note** on a note whose file was renamed or deleted says where it was and on what, and lets you attach it to the right file or passage.
- **Diff whole file** (*Review file* until now) is offered only for files with changes in their text (it opened to "no changes" for an added or binary one), and its title counts what it shows and what it leaves out. A renamed binary file says so, with both names. Competing proposals for the same text, shown in your lines, say which is whose.
- **Several projects in a window:** the **Undo** button names the project, as ids repeat. The filter lists agents and files per project (two `README.md` were one entry), and can show one project only.
- **The command line's next steps:** `stet status` and `stet list` in your project folder name the workspaces there are, instead of asking you to create one. `stet review` suggests accepting only where something waits for you, and not in an agent's workspace. After `stet submit`, the `stet_group` tool is named only to agents that have it. `stet agent new` prints commands that run where `stet` isn't on the PATH. Accepting on another branch says how to switch back. The README's quick-start says that its ids are examples.
- **Typst: Stet asks again about hidden proposals.** Tinymist turns VS Code's inline hints off in Typst files, which hides proposed text when word wrap is on. Stet offers to turn them back on, but versions up to 0.24.0 noted the question as answered as soon as it appeared, and 0.25.0 read that as **Leave it**: proposals stayed hidden without a word. Only **Leave it** is remembered now, and the old notes are ignored, so you are asked once more.

Fixes from the testing audit before 1.0:
- **New, renamed and deleted files are linked with the definitions they use.** A new chapter that uses a macro (or a Typst function) defined in the same round could be accepted without it, and the document no longer compiled. The same for a file that is renamed, or deleted with a definition in it.
- **Stopped halfway** (a crash, a power cut): a rejection, an undo or a sync could be recorded without the message for the agent, or leave a group in the wrong state. Each now writes all its records in one step.
- **A submit stopped before its last step** blocked the agent's next ones, with a wrong message about staged changes. The next submit now repairs it.
- **An accept or undo stopped while writing** could leave a temporary `.stet-….tmp` file in your project. Recovery now removes it.
- **PDF previews** could mark an earlier, similar phrase on the page instead of the changed one.

## 0.25.0 — 2026-12-08

New:
- **A PDF preview of the whole document with every change still to decide**, as accepting them all would make it (your saved wording where you have one), compiled once. Each change is marked on its page; the current one stands out. Go from change to change with the list, `N` and `P`, or a click on a mark; **Show in editor** (Enter) opens the change, and **This change alone** its own preview. After and Before, zoom, the pages, warnings and **Try again** work as in a change's preview, and the change's preview has **All changes** to come back. Changes proposed against another version of the project, or overlapping one already in the preview, are listed as left out. In VS Code: **PDF preview of all changes** in the Stet panel's title bar and a change's right-click menu, or `Shift+P` in the panel. On the command line: `stet preview all`, and `--page n [--before]` for a page.

Fixes, mostly to previews and Typst:
- **A preview includes the images and other binary files a change adds or replaces** (a figure in `#image("…")` or `\includegraphics`, a PDF figure). They were left out of the build, so a document showing an image the agent added didn't compile ("file not found"), and the preview said only that it was shown without them.
- **Typst: a doubled space in a string of code is proposed**, wherever the string is (`return "two  words"`). Only strings after `#name`, `(`, `,`, `:` or `=` were seen as strings. Others were taken for reflow and dropped, so accepting everything Stet offered could leave a document that didn't compile.
- **Typst: a renamed label is linked with `#link(<label>)`**, as with `#ref` and `@label`. Accepting the rename alone left the link to a label that no longer exists.
- **Typst: a renamed `#let` is linked with its use in a call's argument** (`#text(fill: accent)`). Accepting the definition alone left `unknown variable`.
- **Typst previews find packages in `TYPST_PACKAGE_PATH` and `TYPST_PACKAGE_CACHE_PATH`**, as Typst does. They only looked in the system's own folders, so a package that compiled with Typst was "not found" in the preview.
- **The PDF preview follows your saved wording.** VS Code kept the preview of the agent's wording after you saved a draft of the same length, for the change or one linked with it. It now builds the preview again, also while the panel shows it.
- **Swapped operands are marked in the PDF preview** (`$x-y$` → `$y-x$`). The pieces of a formula were compared in any order, so the change marked nothing. Sub- and superscripts that the PDF reader only read in another order are still no change.
- **A failed preview can be tried again**, after installing what it was missing: **Try again** in the preview panel, or `stet preview <id> --retry`. It builds again what failed or reported errors, including the document's own build. Before, the old error came back until the preview cache was cleared by hand.
- **Stet's review and change editors no longer derail Tinymist.** Their documents had made-up paths (`/ch/two.typ`, `/1.1/two.typ`), which Tinymist took for the file to compile. They now carry the path of the file they are of. Tabs left open by an older version still open.
- **Hidden inline proposals are pointed out when they arrive**, not only when the file next gets focus, and again when the settings change. The fix now goes to the settings that decide the value (a workspace's `[typst]` setting beat the fix in your user settings), and says if it still didn't take effect. Word wrap set for the file's language (Tinymist turns it on for Typst) now counts when Stet picks how to show proposed text.

## 0.24.0 — 2026-12-07

PDF previews that marked no change (feedback 2026-12-07):
- **A change in or next to maths is marked where it is.** Maths prints as a word per symbol ("x", "∈", "Z", "q"), which pushed the words around a change out of the stretch of the page Stet searched. A change whose new text is all maths (`$x\ne0$, … and therefore` → `$x\in\Zq$,`) was marked nowhere, and an inserted proof was marked only up to its first display.
- **Accented words match:** `Erd\H{o}s` and `G\"odel` in the source are "Erdős" and "Gödel" on the page. A change next to them could be marked at the wrong name.
- **The words before a change are read from a paragraph's start,** never from inside a formula. Read from there, the maths was taken for words and the words up to the change for maths.
- **A page never shows a change unmarked without saying so.** Where a change marks no word (text removed, or a `\label` that prints nothing), a thin bar shows the spot. Where Stet can't tell the change's words on the page, a dashed band shows the lines its source is on, and the page view says which of these it is. It showed the page with nothing on it.
- **Previews built by an earlier version are built again** the first time you open them, so their pages get the new marks (the compiled document is reused). An unmarked page stayed in the cache.
- A corpus of realistic changes is now tested against real compiles (`packages/core/test/highlight.test.ts`): reworded sentences with maths, a changed display, an inserted proof, deleted paragraphs, `\ref` and `\label`, accents and macros, a page break, two columns. Recorded page words let it run without TeX; `scripts/highlight-tex.sh` compiles it in the preview's TeX image.

Fixes, from the 1.0 checks (crash drills, 500 randomised rounds, a security review):
- **A sync killed while it updated an agent's files is finished by the next sync or submit.** Killed after writing some files and before moving the agent's branch, the next sync took the reviewer's text for the agent's own edits and told the agent to submit it, and a submit proposed it; killed just after moving the branch, the next sync refused over "staged" changes. Now the update is finished first. Where the agent has since edited a file the update wrote, nothing is synced or submitted, and Stet says which file to put back.
- **A second round that undoes a proposed paragraph move proposes the right text.** Where the agent moved a paragraph back and forth between rounds, the new change could carry the text after it once more (a second `\end{document}`).
- **An insertion where a paragraph moved away from stays there** when the move is accepted first; it went where the paragraph went. Undoing a change right next to an accepted one could be refused for the same reason ("no longer as accepted").
- **More files that take effect are flagged and need a confirmation to accept:** `.vscode/`, `.devcontainer/` and agent settings in a subfolder too (where VS Code or the agent tool is started in that folder), commit hooks (`.pre-commit-config.yaml`, `.husky/`, lefthook), `.zed/` and `.idea/`, and other agent tools' settings and instructions (`.cursor/`, `.gemini/`, `.windsurf/`, `.continue/`, `.aider*`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.github/copilot-instructions.md`).
- **The extension and the standalone CLI carry the licence notice of the library they bundle** (`diff`, BSD-3-Clause), which asks for it in every copy; it was missing from both.

## 0.23.0 — 2026-12-04

Previews of projects with several documents:
- **A change is previewed in the document its file belongs to,** where a project could have one: the one a `% !TEX root = ../paper.tex` line in the file names, the file itself if it is a document, or the one document that includes it (`\input`, `\include`, `\subfile`, `\import`; Typst's `#include` and `#import`). A project with a paper, notes and reports, each in its own folder, gets previews for all of them; `preview.rootFile` is only needed where a file doesn't say and several documents include it. A `% !TEX root` line you add counts at once, before it is committed.
- **A document in a subfolder compiles,** in its own folder as you would compile it (`latexmk -cd`), where its `\input{sections/…}` wasn't found.
- **When Stet can't tell, it says which file, and what to do:** add a `% !TEX root` line (with the path for that file), or pick the document from those it found with **Choose document…** in VS Code's preview panel. It said only "Stet couldn't tell which file is the document to compile" and named a config file.

Fixes, from a bug hunt on 0.22.2:
- **Finish review keeps a version you only staged.** A file staged (`git add`) in a version that is neither committed nor on disk was committed as it is on disk, and the staged version lost. Finish review now refuses, changes nothing, and says how to keep either version. A removal staged with the file kept (`git rm --cached`) counts too, also in agent workspaces, where submit, sync and archive treated it as nothing.
- **Archive deletes only the work it showed you.** Work an agent did while the dialog was open, even in a file it named, was deleted with the folder. The archive now checks the workspace is as it was when you were asked, and asks again if not.
- **Sync doesn't replace an agent's ignored file** where the reviewer starts tracking that path, or needs a folder there; nothing is synced, and the agent is told to move it. Neither does following a Jujutsu rewrite replace an untracked file where the rewrite adds a folder.
- **An agent's status counts only feedback it can read:** a comment on a note not delivered yet arrives with the note, as the feedback list had it, where status already counted it as unread.
- **VS Code: the short Edit & accept box no longer overwrites wording saved since** in another view; the save is refused and what you typed goes to the clipboard.
- **A rename with one of its paths committed stays to commit when you edit the new file.** Finish review had marked it committed, with HEAD still missing the old name's removal or the new file. It now commits the rest, with your edits named, in either order.
- **The same paragraph proposed by two agents is inserted once.** Accepting both inserted it twice; now one is accepted and the other goes stale ("inserts the same text as accepted …"), also when accepted one at a time, and it is pending again if that accept is undone.
- **An accept interrupted while recording it is finished completely:** the changes it makes stale go stale, and each agent is told once. Changes accepted before the interruption were skipped, so the agent got no feedback, and a competing proposal stayed pending.
- **A sync stopped while handing over notes hands them over at the next sync.** A note marked delivered before the failure was never handed over.

- Development tools updated for new `minimatch` advisories (`npm audit` is clean): vsce's pinned `minimatch` moves to 11.0.10, and `@vscode/vsce` to 4.1.1. The extension and CLI were not affected; the packaged .vsix has the same files.

## 0.22.2 — 2026-12-03

Fixes, from a bug hunt on 0.22.1:
- **An accept interrupted while saving its records keeps one decision.** An accept of several changes cut off after writing your files finished every change, but one of them lost the decision it shared with the rest: undoing a linked change then took back only part of it. Stet's record of an accept now holds the decision, and finishing it gives every change that decision.
- **A submit interrupted while saving its records is finished by the next operation.** A change could be left without its round, and a retry made a second round for the rest. A submit's changes, groups, round, the agent's new tip and its event are now written as one step.
- **A version an agent only staged isn't lost.** Stet works from the workspace's files: a version staged with `git add` and then changed back in the file was overwritten by a submit, and deleted by archiving with the folder. Submit, sync and archive now count it as unsubmitted work and say how to keep it.
- **A rename with only one of its names committed is still to commit.** Committing only the new name with git marked the rename committed (with edits), Finish review committed nothing, and Undo refused; committing only the old name's removal made Finish review fail. Finish review now commits the other name, for text and binary files.
- **Undo refuses a change you committed yourself,** where it took the change out of your working copy with the commit keeping it. With Jujutsu, Stet's commit given a new description is followed, where its record was dropped.
- **A renamed image is linked with the reference to its new name** (Typst `image()`, LaTeX `\includegraphics`), where accepting the rename alone broke the document.
- **A linked change with a stale part can't be accepted as a whole,** and a unit of it can't be accepted without its stale piece unless you override: accepting the rest wrote a reference to a label that would never come.
- **Two renames of one file:** accepting one makes the other stale, where it stayed pending.
- **Jujutsu:** an agent's proposal in a file the reviewer's squash also changed is followed, not proposed again; the agent's edit in such a file is merged when the workspace moves onto the rewritten commits (as `git merge-file` does); a move Stet can't make records nothing.
- **Permissions:** a renamed executable stays executable, through accept and undo. A file made executable, or a change of its mode alone, isn't proposed (Stet proposes contents): the agent and the reviewer are told.
- **VS Code: an older single-change editor no longer overwrites wording saved since** in another view; the save is refused and your text stays in the editor.
- **Sandboxed commands can't write the workspace's tool settings** (`.mcp.json`, `.claude/settings.json`, `.codex/`), which start programs outside the sandbox: Stet's Claude settings deny them explicitly (`sandbox.filesystem.denyWrite`), where this rested on Claude Code's defaults. SECURITY.md says what protects them with each tool.
- **Claude Code's sandbox no longer locks Stet out of a workspace.** Its sandbox leaves an empty `config.worktree` in the workspace's git folder (where it protects that file), and Stet took it for a changed git setup: every command the agent ran, and Stet's own tools, were refused. An empty one sets nothing and is now accepted; one with settings, a link or a folder there is still refused.
- **A note on lines that aren't in the file, or the wrong way round, is refused** (`stet note a main.md:990-991`), where it was put at the end of the file.

## 0.22.1 — 2026-12-02

Fixes:
- **Jujutsu: an agent's workspace keeps working when jj rewrites its commits.** Rewording, squashing into or rebasing a change of yours below an agent's work makes jj rewrite the agent's commits too, move its branch and leave its workspace detached at the old commits; submit, sync and archive then refused the workspace ("not a Stet agent workspace"). Stet now moves the workspace onto the rewritten commits, keeping the agent's uncommitted edits, and moves its own records with them, so the next submit proposes only what is new. Where an edit of the agent's is in a file the rewrite changes, or jj left a conflict, the workspace is left as it is and Stet says why; `stet doctor` explains a workspace jj detached.
- **`stet init` with git's HEAD detached says why:** a rebase or bisect under way, a commit checked out, or a Jujutsu folder that isn't next to `.git` (Stet supports colocated jj projects only), and what to do, where it said only "detached HEAD?". VS Code shows the same message.
- **Stet's guard (for hooks written by an older Stet) checks a known agent workspace with git's HEAD detached,** where it let its tool calls through.

## 0.22.0 — 2026-12-02

New:
- **Jujutsu:** projects that use jj on top of git (a `.jj` folder next to `.git`) work. Accepting needs your working copy on top of the main bookmark or your own commits after it, where it needed the branch checked out (jj leaves git's HEAD detached); agents see those commits too. Stet commits with `jj commit`, keeping your working copy's description, where a git commit left your change behind as a second head. Agents can't run `jj` in their workspaces. `stet doctor` says how to keep agents' branches out of `jj log`. See "Jujutsu" in the user guides.

Fixes, from a release-readiness review:
- **Accept changes the right one of two like sentences on a line.** With the word you were changing reworded by you first, accepting could change the same word in the other sentence. Stet now compares a changed line character by character when it checks where the change's words still are.
- **A sync keeps a change whose wording you wrote elsewhere.** An agent's replacement sentence that you had also written yourself in another section was taken as already made, went stale at the sync, and left the agent's workspace. Text found elsewhere now counts only when a change you accepted since brought it in.
- **A Review file saved after you changed a wording in another view is refused,** and nothing is saved: it saved every change of the older review again, putting back the wording you had replaced. Copy your edits, close the review and open it again. A save also writes only the changes you edited in it.
- **Options that contradict each other, and stray operands, are refused** before anything changes (exit 2): `stet accept --commit --no-commit`, `--text` with `--text-file`, `stet reject --all --only`, `stet commit <something>`, `stet setup` with two tools. `stet setup <tool> --print --json` prints JSON.
- **`stet agent refresh` after an update records the new CLI** when the script recorded for agents is gone (a new file name), where it wrote the missing one into the agent's settings again. When the command for agents changes, each agent's files are rewritten on their own: one that fails no longer leaves the rest on the old command, and it is retried at the next refresh.
- **A store of a newer Stet is left as it is** also by `stet init` (it recreated missing folders) and agent refreshes (they rewrote the agent's tool settings before refusing); VS Code no longer installs its CLI into such a store.
- **The minimum versions are stated right:** VS Code 1.101, and Node.js 22 for `stet.runtime` `auto`.

Fixes, from a follow-up review:
- **Accept never changes a like sentence elsewhere when you rewrote the change's words.** With the word a change replaces rewritten by you, and the same word in a like sentence of a very long line, or written by you in a like section, accepting changed that one. Where the text around the change's place is still there, the change now can't be located (Reject or Revise), however alike the other place is.
- **A sync keeps a change you made the same way elsewhere.** A replacement whose old text was still at its place went stale as already made when you had made the same word change in a like section.
- **A Review file whose changes were decided since is refused** when you edited them in it, and nothing is saved; saving the rest dropped those edits without a word.
- **A sync that stopped after updating the agent's workspace is finished by the next sync or submit,** where they refused it ("unsubmitted commits") or proposed Stet's own replay as the agent's changes.
- **Jujutsu:**
  - A new file jj doesn't track (`snapshot.auto-track`) isn't recorded as committed: its change stays accepted, not committed, and Stet says to `jj file track` it. Stet checks what jj committed before recording anything.
  - A merge working copy (`jj new a b`) is refused for accepting, in either parent order, where one order was allowed and its agents missed the other parent's files.
  - Moving the working copy to another line (`jj new main`) no longer reopens changes Stet committed: they are still committed when you come back.
  - When jj's working copy description can't be put back after a commit, the commit is still recorded, and you are told.
  - A new jj project without a main bookmark says how to make one (`jj bookmark create main -r @-`); VS Code's setup asks which bookmark, or creates `main`.
- **`stet agent new` and `stet agent refresh` check their arguments before anything changes** (a missing name changed the project's settings, then failed). A refresh run again rewrites the workspaces an earlier one couldn't; a removed Node.js is noticed like a moved script, by the refresh and `stet doctor`, which also names workspaces left on an old command.

Fixes, from a review of Jujutsu, language profiles, agent workflows, usability and security:
- **Archiving an agent with its folder no longer deletes work it committed but didn't submit.** Commits since its last submit count as unsubmitted work, like changed files, and a workspace Stet can't check is never taken for an empty one (nothing is deleted). VS Code offers only to keep the folder then, and discards only the unsubmitted work its dialog named.
- **A renamed file is linked with the change that reads it in under its new name** (a Typst `#include`, a LaTeX `\input`, a Lean `import`): accepted alone, the reviewer's document read a file that wasn't there. Spaces in Typst strings (`#include "chapter  one.typ"`) count, where they were taken for reflow.
- **A renamed Lean `public theorem` is linked with its uses:** `public` and `meta` were not known as modifiers.
- **Undoing Stet's commit at once (`git reset --hard`, `jj abandon`) is noticed:** the change was still "committed" when no refresh ran in between.
- **VS Code's diff of a whole-file change shows text that isn't UTF-8,** the bytes marked ⟨0x..⟩, where both sides said "(binary file)"; a binary file says whether it is added, deleted or replaced. Whole-file changes no longer take the focus from the Review panel when you move through it with j/k.
- **Jujutsu:** a commit of a file git converts (`text eol=lf` with CRLF line ends) is recorded, where Finish review said it didn't match; a jj that fails to answer keeps committed changes committed, where it reopened them; an agent's branch that jj deleted with the reviewer's abandoned change is put back, where the workspace couldn't sync.
- **Markdown:** a hard break (two spaces at a line end) and a list item's indentation are proposed, where a submission of them had "nothing new"; renaming a repeated heading is linked with a link to its numbered anchor (`#setup-1`).
- **Setup picks LaTeX only on a tie it is part of,** where two Typst, two Lean and one LaTeX file made a LaTeX project.
- **A rejection is a reason to reject a repeat only at the same place:** the same word change elsewhere, by another agent, was rejected as a repeat.
- **Agents' inboxes:** `stet watch --once` resumes where the last run stopped, so news written between two runs isn't missed, and `stet watch` ends when the workspace is deleted; two sessions in one workspace write a line once; *batched* news waits at most two and a half minutes, however busy other agents keep Stet; a comment on a note the agent hasn't received yet doesn't wake it, and a note opened again before it was received alerts again; with Jujutsu, saved edits are told from commits.
- **PDF previews show your saved wording,** where they kept showing the agent's. A preview cache record cut short is rebuilt, where every later preview of the change failed; records are written whole. A program writing more than 256 MB of output is stopped, as that is kept in Stet's (or VS Code's) process.
- **Setting up a folder of a larger repository names the repository** and asks first, where it set up the parent while naming the folder.
- **Imports into the shared profile library from several projects at once keep every profile,** and **the build-ignore action writes `.gitignore` like any other file Stet writes** (never through a link, under the lock).

Release process:
- **Files published under a version are never replaced.** Run again, the release job checks that the GitHub release's files are byte for byte the ones it built, all of them before uploading anything, and adds missing ones, the checksums last; any change after publishing needs a new patch version (CONTRIBUTING.md). The registries publish only after the GitHub release, so a rebuild with other bytes never reaches them.
- **The Jujutsu tests run in CI** with a pinned jj, and fail there instead of skipping. The VS Code integration test checks that each run reports every expected step and check (`test/integration/expected.json`).

## 0.21.1 — 2026-12-01

Documentation:
- **Plainer, illustrated documentation for VS Code readers:** the user guide explains the terms it uses, annotated screenshots show where things are, and a short guide sets up Claude Code in the desktop app.

Fixes, from a bug report (an accepted deletion lost):
- **A change in a line you reworded is found.** Accepting a deletion at the start of a sentence whose rest you had reworded failed with "can't be located", and the change went stale at the agent's next sync, though its words and the text before them were unchanged. Stet compared changed lines only as a whole; it now compares them character by character.
- **A Review file saved from text without its changes is refused.** Saved from an editor still on an older version (before a round arrived), every change of the round became "your wording", equal to your own text, and accepting the round changed nothing. A save that puts your own text back for a change now changes nothing and says so; reject the change instead.
- **A change your text has already is not made twice.** An agent that proposed again what you had accepted since (a proof put in another place, a clause), from its older base, had it inserted a second time in its workspace at the sync, and pending for you. It is now stale: "the reviewer's text has this change already".
- **A sentence deleted and inserted again after an align keeps its place.** Turning a display into an align split the sentence after it into a deletion and an insertion; the insertion was taken as already made and went stale, the two were no longer linked, and accepting the rest dropped the sentence.
- **A change rewriting one accepted since its base names it** when it goes stale ("changes text that 123.1 changed, accepted after this change's base"), where it said "the surrounding text changed".
- **The same fix from two agents is shown once in the editor.** When two agents proposed the same change at one place ("layed" to "laid"), its new text was shown twice ("laidlaid"). Both changes are still in the hover and the panel; accepting one makes the other stale.

## 0.21.0 — 2026-11-28

New:
- **Resolve all notes** in the Review panel's title bar (✓✓, while notes are open) resolves every open note after asking.
- **A new round's first PDF previews are built when it arrives,** so the first changes you look at are ready. The setting `stet.previewsAhead` says how many (2; `0` builds a preview only when you select or hover a change). They are built after anything you ask for.

Faster, from a performance review (a 6-page paper, previews in Podman):
- **PDF previews are about four times faster:** from the command line, a preview took 6.1 s and now takes 1.3 s; the first of a round, which also compiles your current version, 7.4 s and now 2.7 s. The programs that find a change on the page (SyncTeX, Poppler) run in one container per version instead of one each, the versions before and after at the same time; starting a container took 0.13 s, ten times per preview. A hover's preview no longer waits for the whole pages of the page view: they are rendered when the Preview panel shows the change, from the same build. Each version's page size and words are read once instead of twice. On Linux, Stet checks a local Podman with `podman version` and the user's cgroup instead of `podman info` (a remote Podman service is still asked with `podman info`), which took 1.4 s at every command line call.
- **Changes that make the same document share one compile:** the second change of a linked part, or of a round shown together, skips LaTeX (6.1 s to 0.7 s). Stet keeps the last three compiled documents per version of your project.
- **The change you select is built next,** before the changes the panel was building ahead for the one before; a change hovered again while it builds is built once.
- **Accepting changes in many files is faster** with a commit: one `git status` and one `git ls-tree` for all files, instead of one each per file (25 files: about 56% less time).
- **Rejecting or previewing a change reads only its linked changes,** not every change in the history; with 1,200 recorded changes a reject read all of them.
- **VS Code accepts without checking twice** when the files involved have no unsaved edits.
- **Long histories decide and reload faster:** Stet keeps the store's records between operations while nothing changes them (it checks the folders' times and the store's `changed` stamp), so an operation no longer reads every record from disk. With 1,200 changes: the panel's reload 70 ms to 11 ms, an accept 170 ms to 38 ms, a reject 77 ms to 4 ms, VS Code's check before an accept 74 ms to 4 ms. Locating changes next to accepted ones no longer compares each with all the others, and no longer searches the whole file for each change's context where its place is clear.
- **VS Code's hovers, CodeLens and inlay hints** no longer write out every change of the file to see whether it changed.

Fixes, from randomised rounds (accepting, rejecting and undoing in random order on generated papers):
- **Two paragraphs added at one place keep their order when the later one is accepted first,** also when a change in the sentence before (a label renamed) was accepted too; the earlier one landed after the later one.
- **Undoing two changes added at one place and accepted together** was refused (“no longer as accepted”): Stet rebuilt their text the other way round.
- **A change right after an accepted insertion and deletion at one place is found:** they looked like an overlap, and the change couldn't be located.

Fixes, from two maintainer reviews:
- **Finishing a review commits only the files it names.** Git read file names as patterns, so committing `draft[1].tex` took `draft1.tex` along. Stet now has git read every path literally.
- **Accepting keeps a file's permissions.** A replaced file got the default ones, so a private file could become readable by others and a script lost its executable bit; accept, undo and recovery after a crash now keep them.
- **`stet accept 1.1 1.1` applies the change once,** as does a round given with one of its changes.
- **`stet accept G1 99.99` checks every id before applying any:** it used to accept G1 and then fail on 99.99. Groups, rounds and changes are now one accept.
- **Your own wording needs one change:** `stet accept C1 --text …` used to accept the agent's text and drop yours; now it is refused.
- **A commit git refuses is reported** (a hook, a signing failure), with git's message, and leaves the index as it was, where Stet said everything was committed. An accept with `--commit` keeps the accept and says why it isn't committed.
- **VS Code stops when a file can't be saved,** naming it, where Accept, Undo, *Finish review* and *Share my edits* went ahead on the old file.
- **A commit of other hunks of a file** (`git add -p`, a hunk staged earlier) no longer counts as committing an accepted change in it: it stays not committed, undoable and in what agents see, until a commit has it.
- **Edit & accept on a change whose tab has unsaved wording shows that tab,** where it replaced your wording with the agent's.
- **Undoing one accepted change brings back a stale change only when nothing it overlapped is still accepted:** a change made stale by two accepts used to come back when either was undone. Accepting a rename makes changes in the old file stale too, and undoing it brings them back.
- **Undo in VS Code saves every file it writes,** those of the rest of a linked change too, and **a failed Undo stays available** for another try.
- **`stet submit` shows the notes its sync delivers,** which the agent otherwise never saw.
- **`stet agent notify … off --on typo` changes nothing:** both settings are checked, then saved together.
- **A note whose agent you didn't pick stays in its thread** with *Send note* and *Discard note*, where VS Code discarded it.
- **Clearer hints:** `stet review` suggests rejecting or a revision for a change it can't find, not `accept --text` (which needs to find it too); `stet submit` points agents to the `stet_group` tool and `submit --groups`, not the reviewer's `stet group`.
- **`stet list --agent` refuses a name that doesn't exist,** where it said "No items."

For maintainers:
- **Randomised rounds** (`packages/core/test/fuzz.ts`): generated papers and agent edits, with what accepting, rejecting and undoing in any order must give. `npm run test:perf` runs 60 seeds (`FUZZ_N`, `FUZZ_START`, `FUZZ_SEED` choose); every test run runs six and the seeds that found bugs.
- **The release script's `set` is all or nothing:** a failed npm step puts every file back, and `check` reads the lock file's versions too.
- **The release workflow publishes to GitHub, the Marketplace and Open VSX in separate jobs** from one tested build, so one failing holds back none of the others and can be re-run alone.
- **The integration test** refuses an unknown `STET_IT_ONLY` value, and finds VS Code on macOS through a linked `code`.

## 0.20.1 — 2026-11-26

Fixes:
- **CI on Windows:** the paths where Typst keeps its packages and fonts use the system's separators in the tests, as Stet already did when running.
- **Accept and Undo follow a sentence's own section when sections are swapped.** When the same sentence is in two sections and you swap them, Stet used to change the copy at the old place. It now follows the text around the change as recorded, when only one place matches it.
- **An insertion at the end of a file needs its preceding text to survive.** After you rewrote the whole file, Accept used to append the old proposal to your new text (and Undo the deleted appendix); now it says the change can't be found. An insertion into an empty file still goes at its end.
- **A refused Undo of several decisions changes nothing.** When one accept couldn't be undone (you edited its text since), a rejection undone in the same call used to come back pending anyway.
- **Undo in VS Code takes back only its own decision.** When the CLI or another window undid it and decided again since, *Undo* used to undo that newer decision; now it says the decision was already undone or decided again. Each decision has its own id, revision requests too, and Stet checks it under its lock.
- **Finish review commits only what it asked about.** When the CLI or another window accepted another change or a file changed while the question was open, it used to commit that too; now nothing is committed and the question comes again with what is there now. Saved unsaved edits count as what you were shown.
- **`stet reject G1` with nothing pending is an error,** as `stet accept G1` is, instead of an empty success.
- **PDF previews follow the project's language and settings.** Switching the language (Markdown to Typst, LaTeX to an imported language) used to keep the old builder, and fail or compile with the old one; builds are now cached per language, imported profile and preview settings, so a changed root or engine never shows an old build.
- **A typesetter's PDF may be anywhere in the build:** the builder keeps the path it returns, where it used to assume `stet-build/`.
- **A typesetter's source pattern is matched against the path from the project's top** when finding the document, as everywhere else (`src/*.tex`).
- **VS Code offers PDF previews only where they are built:** in a LaTeX project, a `.typ` file has none (no action, no hover, no `p`).
- **A preview is built with the changes accepted with it, whatever their file:** a citation with its bibliography entry, an `\include` with the chapter it adds, a deleted or renamed file. A binary file can't be included; the preview's note names it.
- **A macro's name in a file of another language isn't a use of it:** a `\foo` mentioned in `notes.txt` no longer links it with the macro's definition.
- **A bibliography the config maps to BibTeX** (`files.bib`, say `*.refs`) is read for its keys, as a `.bib` file is: renaming a key links the entry with its citations.
- **`stet preview setup --extras` in a Typst project** says there are none, where it announced TeX's extra fonts and built Typst's image.

Also, for profiles:
- **Rendered previews come from the profile:** `renderSource` gives the Markdown to render for a change, its changed text marked. VS Code keeps rendering it and handling the HTML, so a Markdown dialect can bring its own.
- **A typesetter's setup actions come with their texts:** `setupActions` (LaTeX's `extras`: TeX's extra fonts) say what each adds, may bring and downloads; the CLI and VS Code ask and report with them. `setupPreview({ action })` runs one; `extras: true` still means the action `extras`.
- **The rules for latexmk's, Lake's and elan's files are in the LaTeX and Lean profiles** (`fileEffects`), where an imported language keeps its own. They apply in every project, as before.
- `hasPdfPreview(cfg, profile, path)` says whether a change has a PDF preview in a project, for the service and front ends alike.

## 0.20.0 — 2026-11-26

**Markdown.** Stet reviews Markdown (`*.md`, `*.markdown`) as prose, like LaTeX and Typst, where it used to propose whole changed lines.

- **Changes are split by words and sentences.** Code spans and fenced code keep their spaces. Maths (`$…$`, `$$…$$`), link targets, URLs and HTML tags stay whole, and a changed URL is a change of its own. A new code block is one change, blank lines and all.
- **Links are linked with what they point to.** A renamed heading is linked with the `#anchor` links to it, in the file and in others ("Rename heading anchor #getting-started → #installation"). The same goes for a reference definition (`[docs]: …`) and its links, a footnote and its marks, and a new image or page and the link that shows it.
- **A project of Markdown alone is a Markdown project:** agents get Markdown examples. A README doesn't change a LaTeX, Typst or Lean project's language.
- **In VS Code, a Markdown change shows rendered.** **Rendered preview** (`p` in the panel) shows the block around the change after and before, as VS Code's Markdown preview renders it, with the change highlighted. New images come from the agent's workspace. There is nothing to compile or set up; the CLI has no preview for Markdown.

**PDF previews for Typst.** A change in a `.typ` file gets the same preview as in LaTeX: the region of the page where it lands, after and before, the whole page with the changed words highlighted, in the hover and the Preview panel (`stet preview` in the CLI).

- **Typst compiles in its own container image** with Typst and Poppler: **Set up PDF previews** (`stet preview setup`) builds it once, about 150 MB, from Typst's release checked against its published checksum. Like LaTeX's, the container has no network and sees only the build. Your Typst package cache and fonts are mounted read-only, so `@preview` packages you have compiled with once are there. `preview.typstImage` names the image.
- **Stet finds the change on the page by asking Typst.** Typst has no SyncTeX: Stet puts invisible markers at the change's lines in a scratch copy and asks the laid-out document where they are. They take no space, so the page is the one you'd compile. Changes to `#let`, `#set` and `#show` have no place of their own and get no preview.
- **Typst's errors** are shown as its diagnostics; a missing package is named, with how to get it.
- The messages about setting up previews say what the project's image downloads, in VS Code and the CLI.

**Changes by file in VS Code.**

- **View options → Group changes by file** (`stet.groupBy`) lists each agent's changes as agent → file → change, rounds merged, in the order they come in the file. Each change says its line, round and group.
- **A file's row has Accept all and Reject all,** and the editor's right-click menu has *Accept all changes in this file* and *Reject all changes in this file…*. When some of its changes are linked with changes in other files, Stet asks whether to take those along or to decide only the changes that stand alone; the linked ones stay pending.
- **A file's row has a diff button** (*Review file*): the whole file, yours ↔ with its pending changes, editable, as from the editor. When other agents also have changes in the file, it shows only that row's agent's.
- **History by file shows each file's latest rounds,** 3 by default (`stet.historyRoundsPerFile`, also under View options: 1, 3, 5, 10 or all). *Show older rounds* at the end of a file shows more.

Fixes:
- **Accept all on a group no longer fails when one of its changes is also in a linked group** with changes outside it (a related group and a linked group sharing a change, in one round). Stet now asks whether to take the linked changes along, naming their group, or to decide only the changes that stand alone; *Reject all* asks the same, where it used to reject the other group's changes without a word. Links are followed to the end (a change in two linked groups brings both), and the refusal from `stet accept` names the group ("linked with 1.2 (G1 “Terms”)") instead of saying to accept the whole group.

Also:
- A typesetter's `locate` also gets the document's root file, and a preview environment can say what building its image downloads (`download`); both optional, so existing profiles work as before.
- Profiles can say their files are *incidental* (detected as the project's language only when no other language has files), that front ends render them (`renderer`), and which nesting counts go modulo 2 (`nestingParity`).

## 0.19.0 — 2026-11-24

**Language profiles of your own.** Stet can now review documents in languages it doesn't know, from a trusted JavaScript profile you import, kept for your other projects in your profile library. The built-in LaTeX, Typst, BibTeX and Lean profiles are written the same way, with only the public profile kit.

- **Local language profiles.** `stet profile import <file.mjs>` (VS Code: **Import language profile…**) installs a trusted, self-contained JavaScript profile for another language in `.git/stet/profiles/`; Stet checks the installed copy before loading it. `--use` makes it the project's language (VS Code asks), which rewrites the agents' instructions, and `--ignore-build-files` adds its build files to `.gitignore` (VS Code offers them). A profile's `fileEffects` flag build scripts and config files that need a confirmation to accept. A profile can bring PDF previews: LaTeX's preview backend, bundled under another id, compiles and finds changes on the page. VS Code now starts in every folder set up for Stet, whatever its language. A profile runs with your permissions: import only profiles you trust.
- **Your profile library.** An imported profile is kept for your other projects (`~/.local/share/stet/profiles` on Linux): `stet profile use <id>` or **Import language profile…** installs it without the file, `stet profile list` and `forget` manage it, and setup recognises its languages by their files. Each project still gets its own copy pinned by hash, which is what Stet and the agents' tools load.
- **Profiles get Stet's helpers from the profile kit** (`@stet/profile-kit`: splitting, tokenizing, shared key kinds, the preview tool chain), which Stet hands to a module when it imports it, instead of the module carrying a copy. The built-in LaTeX, Typst, BibTeX and Lean profiles use only the kit and the profile types now, so they are worked examples; bundled as modules and imported, they review changes exactly as built in. LaTeX's own preview settings (`preview.tex`, `texImage`, `texExtras`, `texExtrasImage`) are declared and checked by its typesetter; config files are unchanged.
- **LaTeX's `grouping.refCommands` and `grouping.citeCommands` are declared by its profile** (`groupingSettings`), as any profile can declare its own settings; config files are unchanged.

Fixes:
- **Long proposals are no longer cut off in the editor.** With word wrap on, VS Code cut inline text at 43 characters in files it opens as plain text or Markdown (a `.lean` file with the Lean extension disabled, `.typ` without a Typst extension, an imported language's files). Stet now sets no limit there and for LaTeX Workshop's other languages too; where a limit still holds, Stet shortens the text itself and shows it in full as `stet.longChanges` says. The new setting `stet.inlineTextLength` sets how much is shown inline (no limit by default).
- **Undoing a rejection checks that the change can still be applied.** It comes back as pending only if it still finds its text in your file and the agent hasn't proposed something else for the same text since; otherwise Stet says which and why, and nothing is undone. Before, such a change came back pending and then failed to accept, or competed with the agent's revision.
- **History folds an agent's resolved notes into one Notes row**, collapsed until you open it, instead of listing every note under the agent.

## 0.18.0 — 2026-11-23

**Lean projects.** Stet reviews Lean 4 projects: a `.lean` file's changes are split by declaration, so the changed lines of one theorem and its proof (with its doc comment and attributes) are one change, and changes to different declarations stay separate. `stet init` and *Set up project* recognise a Lean project by its `.lean` files (`--language lean`), agents get Lean examples, and VS Code starts in folders with `.lean` files. Lake's `.lake/` build folder is offered for `.gitignore` at setup; `lakefile.lean`, `lakefile.toml`, `lean-toolchain` and `lake-manifest.json` are flagged as files that take effect (Lake runs the lakefile and fetches packages, elan runs the toolchain) and need a confirmation to accept. A declaration renamed, added or removed is linked with the changes that start or stop using it ("Rename declaration double_eq → double_eq_add"), and a new or deleted module with the `import` that reads it: in Lean either alone is an error. Names are compared by their last component (`foo` in `MyProject.foo` or `h.foo`), since `namespace` and `open` decide the rest. No previews.

## 0.17.1 — 2026-11-21

- **New releases go to the VS Code Marketplace by themselves**, from the release workflow with the Marketplace's Trusted Publishing (no stored token).
- **`stet doctor` no longer counts an identity git guessed as set** (an email made from your account and the computer's name, as git does on macOS); it says to set `user.name` and `user.email`. Identities from `GIT_AUTHOR_*` and `GIT_COMMITTER_*` still count.
- Tests: two tests assumed Linux's git. Where file names ignore case (macOS, Windows), git skips a folder named `.GIT` like `.git` (it is never proposed) instead of refusing it, and guesses an identity where the computer's name has a domain.

## 0.17.0 — 2026-11-21

**Typst projects.** Stet reviews Typst as it does LaTeX: changes are split by words and sentences, with maths, labels and references (`<a>`, `@a`, `#ref(<a>)`) kept whole; a renamed label or citation key is linked with its uses, a `#let` with the code that uses it, a new chapter or figure with the `#include` or `#image` that reads it in; moved paragraphs and blocks are moves. `@key` is a citation when the bibliography (a .bib file) has the key, else a reference. `stet init` and *Set up project* tell a Typst project by its files, and agents get Typst examples. In Typst a reference to a missing label or citation is an error, not LaTeX's `??`: a label or citation key and its references are never in separately acceptable parts, and a new label is linked with new references to it. No PDF previews for Typst yet; their entries are hidden for Typst changes. Also for LaTeX: a .bib entry whose key alone changed is one change, linked with the renamed `\cite`s.

**Requirements and compatibility.**
- **Node.js 22 or newer** (Node.js 20 reached its end of life in April 2026), and VS Code 1.101 or newer, whose own runtime is Node.js 22. CI tests Node.js 22, 24 and 26.
- **What 1.x will keep stable** is written down (README, *Compatibility*): commands, options, exit codes and `--json` output, MCP tools, config keys, VS Code settings and command ids, and the data in `.git/stet/`.
- **A Stet that finds a store in a newer format than it knows refuses to write to it** and says to update, instead of writing records the newer one can't read. It still shows what is there. Today's format is the only one so far; older stores are read as before.
- The extension is no longer marked *Preview*.
- The command line is installed from a release's `stet-<version>.mjs` (docs/cli.md says how); building it from the source is the other way.

**Not in this version:** PDF previews for Typst; Hayagriva (`.yml`) bibliographies in Typst projects (`.bib` files are read); Overleaf pull/push helpers (M4); a web UI (M6). On native Windows, where Claude Code has no sandbox, the guard parses shell commands heuristically (SECURITY.md).

Fixes from the security review and the test report of commit 5e4c6af (2026-11-21).

**Security**
- **An agent could make Stet run git hooks outside its sandbox.** By pointing its workspace's `.git` link at a repository of its own, an agent made the Stet MCP server (which runs outside the sandbox) run that repository's hooks. The MCP server and the guard now open the project from the folder recorded at setup and check the workspace's git link before running git there.
- **Agent text could add working Stet links to a change's hover**, through a group title in a link's tooltip, or hide Stet's own links behind a `~~~` fence and a lone carriage return. Agent text in hovers, link tooltips, notifications, panel labels, pickers and the inline text is now escaped, kept on one line where it must be, and can't form links in notifications.
- **Invisible characters are shown:** control characters, direction overrides, zero-width and tag characters, soft hyphens and byte-order marks in agent text are shown as markers such as `⟨U+202E⟩`, in the terminal and in VS Code; they were dropped from the display but still written into your file. A lone carriage return shows as a line break, and Stet's own colours can no longer be faked in `stet review`. Titles and replies on several lines can't pass for rows of their own. Commit messages get agent titles on one line, without control characters.
- **The guard fails closed:** when it can't check a tool call it blocks it (it let every call through). Links whose target doesn't exist yet are followed.
- `stet show` says when it shows only the first 40 lines of an added or deleted file; `--full` shows them all.

**Your files and decisions**
- **Typst: accepting a label's part alone broke the document.** A label or citation-key rename was split into parts as in LaTeX, where a missing reference is only `??`; in Typst it stops the build. They are now one unit, and Stet says "the document may not compile" when you accept only some.
- **Multi-select Accept asks about the other parts of the changes' linked groups**, as a single Accept does.
- **Escape in "which one?" decides nothing:** it accepted (rejected, revised) the change selected in the panel, in another file.
- **A sentence added before a new heading or code block** came out as the old sentence replaced by the text after the heading; accepting some of the changes lost or doubled a sentence. Each change now only inserts.
- **A new label and a new reference to it** (Typst) are linked, also with a pending rename of the label from an earlier round.
- **A new image read in by a relative path** (`../figures/x.png` from a chapter in a subfolder, or `/figures/x.png`) is grouped with the `#image` that reads it.
- **A re-indented code block is one change**, not one per line (accepting one line left broken code).
- **A renamed `@key` next to a maths edit is a change of its own**, not merged with it.

**Bugs**
- Linked groups listed changes twice in their parts, and joined titles grew with every revision; `stet accept G1.1` could fail for parts an agent declared.
- Typst comments and strings in code no longer count as labels or references.
- **Set up PDF previews**, the panel's *PDF preview* and `p` are gone for Typst changes and projects (they pretended to build or opened an empty panel). *Don't show again* on a preview notice applies to one project and reason.
- Opening a decided change from History marks its replies as read.
- **Undo of a large accept is one operation**, with progress: 400 changes took 16 s, one at a time.
- *Reopen note* is no longer in the Command Palette, where it did nothing.
- Deleting the last entry of a `.bib` file left a blank line at its end.

**Reviewing in VS Code**
- *Set up project* and `stet init` say which language Stet found (LaTeX or Typst).
- Without a Typst extension, `.typ` files open as plain text: Stet no longer offers to change a setting for every plain-text file, and says what helps.
- Several projects in one window: results, the Finish review question and Undo name the project; projects are named after their workspace folder; `navigationOrder: document` goes through projects in the panel's order.
- With several changes selected, Revise, Comment, Edit and Diff say which one change they act on.
- "Which one?" names changes by their full id (2.1, not 1).
- A failed accept says "change", not "item", and that you edited its text or the text around it.
- Every panel row is read out in words by screen readers (messages, warnings), not only change rows; the High Contrast offer no longer implies that either style is read out.

Decisions on the open points of the 5e4c6af reports.

**Security**
- **Stet's MCP server refuses to work in a workspace whose tool settings were changed** (`.mcp.json`, `.codex/config.toml`, the Claude settings): they start programs outside the sandbox. Stet keeps a hash of what it wrote and checks it at every start; `stet agent refresh` writes them again.
- **Files that take effect are flagged** (`.latexmkrc`, `.gitattributes`, `.vscode/`, agent settings, `CLAUDE.md`, `AGENTS.md`, workflows, Makefiles, …): the review says what they set off and shows their content, and accepting one needs `stet accept --confirm` or a confirmation in VS Code.
- **A text file with bytes that aren't UTF-8 is shown as text**, each such byte as `⟨0xFF⟩`, instead of as a binary file without content; accepting it still writes it byte for byte.
- Files are written through a newly created temporary file, and Stet checks that they landed where it meant; automatic detection of the main LaTeX file skips names starting with `-`.
- A very large round (1000 changes or 200 files) gets a warning, for the agent and in `stet review` and the panel.

**Reviewing**
- **A folder with both LaTeX and Typst files:** *Set up project* asks which language; `stet init` takes the one with more files, says so, and takes `--language latex|typst`.
- **Accept says the same thing everywhere:** *Accept part 1 of 2*, *Accept all of G1*, *Accept only 1.10 (breaks G1)*, in the CodeLens, the hover, the panel and the questions.
- **Shorter summaries:** a change's row starts at the argument or field that changed, a key-only change of a `.bib` entry shows only its key line, and a changed call names the call. Diffs of long changes show the changed lines with a little context.
- **Spoken maths says only what differs**, with labels and references read out in words.
- **A failed accept of a change that can't be found** offers *Reject…* and *Revise…* in its message.
- **A project folder with `%` in its name** (`50% done`) broke diffs, the Review file and the edit tab in VS Code: its path was decoded twice.

Fixes from the test report of Stet v0.16.0 (2026-11-20, three testers, VS Code focus).

**Your files and decisions**
- **Fix: undoing an accept could revert a different accepted change.** With two accepted changes of the same words (both "in every round" → "all rounds") and the second one edited since, `stet undo` of the second one reverted the first one instead. Undo now refuses when an accepted change is no longer as accepted.
- **Edit & accept in VS Code shows where the change is.** The input box holds the change in the words around it on its line, with the change selected, and only that part can be edited: a reworded phrase no longer doubles the words next to it ("a simplea simple idea").
- **Accepting one part of a linked group warns that the rest is still to decide** (a renamed `\label` without its `\ref`s), in `stet accept` and VS Code. In VS Code every Accept of a linked change asks what to accept (its part, the whole group, or only it), from the CodeLens, the hover and *Edit & accept* too; *Edit & accept* took a whole group of 57 changes along without asking.
- **Accepting saves your unsaved wording first**, in the Review file and in a change's own tab: `a` in the panel used the agent's wording.
- **Finish review says what it commits:** the files with edits of yours, that undo ends there, and which files have unsaved edits; those are no longer saved and committed without asking (*Save and commit* does).
- **A failed accept no longer saves your unsaved edits first.** VS Code checks the accept against the editor's text, and saves only for one that works.

**Bugs**
- **Set up project** asks for your name and email when git has none (saved for this project), instead of failing with git's message and leaving a repository without a commit and with staged files. In an agent's workspace it offers to open the project instead of setting it up again.
- **The VS Code panel redraws much faster with many changes:** the lines of all changes are found in one go (424 changes: about 6.5 s per decision before). While it redraws, keys act on the change you had selected.
- `j`/`k` on a round or group row go to the change after or before it, not to the top or bottom of the panel.
- **Undo goes back further:** `u` takes back one decision per press, revision requests included (`stet undo` takes back a revision request the agent hasn't answered yet). Finish review clears the accepts it committed from it, and the Undo button with them.
- Commands from the palette or your own key bindings leave the focus where it is, and act on the change at the cursor when a round or group is selected in the panel.
- **Share my edits set from View options** applies to one project in a window with several (it changed both projects' setting).
- **Rewording a change as a whole in the Review file** is saved: words retyped right next to a change become part of it. It was refused as "outside the proposed changes".
- An archived agent no longer shows as "behind your latest text" in the status bar.
- Hovers with your wording show it as a code block again; small wording slips ("when i pause", "speed.. Do not", the change's number twice in the More… title).
- Agent and round rows count changes waiting for the agent's revision apart ("3 pending · 1 awaiting revision").
- When an accept fails because the text around a change was edited since, the message says what to do next.

**Reviewing in VS Code**
- **Agent replies are marked until you see them:** "💬 3 (1 new)" and a speech-bubble icon on the change or note, a count on the agent's row and in the status bar. Going to the change or note marks them seen.
- **A change that can't be found in your file any more says so** on its row (⚠ *not found in main.tex*), and its actions offer Reject and Revise first; accepting it can't work.
- **Several changes can be selected** (Ctrl/Shift+click) and accepted or rejected together, with one reason; Stet asks whether to take along what they are linked with.
- **Resolved notes are in History**, with their replies, and can be reopened (the agent gets `note_reopened`).
- **Undo my last decision** is a button in the panel's title while there is something to undo.
- With the cursor in two overlapping changes, palette commands and *More…* ask which one.
- `stet.navigationOrder`: `j`/`k` go through the changes as the panel lists them (default) or by file and line.
- **Set up project:** one question for a new repository and its first commit, with an offer to leave LaTeX's build files out (a `.gitignore`); a question for a folder without `.tex` files; the CLI's warning about uncommitted edits; and a short message when it was set up already.
- An agent without proposals says *no proposals yet*, and its tooltip what to do next.
- Several projects in one window: project names on threads, diffs and the PDF preview, counts per project on its row and in the status bar's tooltip, the project next to each agent in agent pickers, and Finish review offers only projects with something to commit.
- Dissolving a related group asks first, as it can't be undone; with several changes on a line, *Reject…* and *More…* name theirs; messages without command-line jargon (`stet_sync`, `stet undo`, "C1" for round 1, the main branch).
- Locating changes while you type no longer reads every change from disk each time: it took seconds while background checks ran.

**Agents and the command line**
- Ids are listed in order: 1.2 before 1.10.
- Agents no longer get "joined parts … both contain 1.60" when a new linked group is merged with an earlier one it overlaps.

**Accessibility**
- The PDF preview turns pages with Page Up/Down and shows after and before with A/B, and its picture's text says what the change is.
- In a High Contrast theme, where proposed text that wraps with the line has no border and isn't read, Stet offers once to use the highlighted style.
- Results reach screen readers (as notifications when VS Code's screen-reader mode is on), and comments, revision requests, replies and resolved notes say they were sent.
- "Your wording for … is saved" reaches screen readers too; it went only to the status bar.
- A change's spoken label says what its row says: *revision requested*, *your wording*, the number of messages, and the wording a change was accepted with.
- The PDF preview's title names the project in a window with several; the Reject… CodeLens has a tooltip.
- Setting texts match what is shown (`stet.codeLens`, `stet.longChanges`, `stet.shareEdits`).

- **Internal: no logic reads message text any more.** Errors carry a code (`usage`, `not_found`, `not_applied`, `linked`), which sets the command line's exit code, adds the advice to a refused reject, and gives VS Code's failed accept its Reject… and Revise… buttons. An accept by hand is stored as `committedWithEdits`, and a change an accept made stale names that accept (`staleBy`); older stores are read in this shape. Events have one typed payload per kind. `stet` exits with 3 for an unknown change id (`Unknown change '9.9'`) too, like for other unknown ids.
- **Failures are no longer dropped silently.** An interrupted accept whose record Stet can't read stops Stet with what to check and what to delete; it was skipped, left in place, and the accept neither finished nor undone. `stet doctor` reports when the review base can't be updated, and with why. The VS Code extension notes the failures it handles without a message (a project that doesn't open, a status check that fails, a note's file it can't read) in its output channel (*View → Output → Stet*), each once, and a command that fails says why.
- **Damaged records are named.** A record in `.git/stet/` that lacks a field or has one of the wrong type is skipped like an unreadable file, and `stet doctor` says which field (`items/3.2.json (range.end: not a whole number)`); looked up by its id, Stet says it is damaged. Records of every earlier version pass.
- **Internal: the extension's view model by topic.** `model.ts` (1,000 lines) holds the panel's model and the filter; row texts and menus (`rows.ts`), hover Markdown (`markdown.ts`), text helpers (`text.ts`) and the questions Stet asks (`questions.ts`) are files of their own. Every row of the panel and History comes from one function, `rowView`, which tests can call; its `contextValue` comes from `contextValueOf`, and a test checks the menus' `when` clauses against it, so a typo can't leave a menu entry nowhere. Commands read their argument once, as a `CommandTarget`; a cancelled "which one?" is a result of its own instead of a flag.
- **Internal: accepted changes have their own type.** `isAccepted` and `isUncommitted` tell an accepted change, whose record has what the accept applied; the core needs no `resolution!` any more. Merging changes into one in a submit (`mergedEdit`) and folding an earlier linked group into a new one (`absorbLinked`) are written once. Telling whether the user has committed an accepted change's file only reads; the status queries say that they update the review base first.
- **Internal: the extension's settings in one place.** `packages/vscode/src/settings.ts` holds every `stet.*` setting's values and default, and a test checks them against `package.json`; the extension read them in 17 places, each with its own copy of the default. A value VS Code only warns about in settings.json (`"stet.pdfPreviews": "Off"`) now counts as unset; it was used as it was.
- **Internal: the store's lock is checked.** Writing a record, the state or the config, taking new ids, appending an event, and the operations that must run under the lock (updating the review base, recovering an interrupted accept, delivering notes, undoing an accept) throw an internal error outside it. Calling them under the lock was a convention: a write outside it went through unfenced.
- **Internal: smaller findings of the code quality report.**
  - The extension starts only in windows with LaTeX or Typst files, or when its panel or a command is used (it started in every window).
  - `stet agent new --kind` and `stet group --kind` name the kinds there are when given another (exit code 2).
  - The tests stop and say to build first when the CLI isn't built (the CLI tests were skipped without a word).
  - The release script finds the CLI's version again (it looked in `index.ts`, which no longer holds it).
  - Comments give reasons without the ids of the reports that found them; orphaned doc comments are where they belong; dead code is gone; lists of statuses, kinds and modes are written once.
- **Internal: no language rules outside the profiles.** How spoken maths reads labels and references is the profile's (`spoken`), and the PDF engines `preview.engine` accepts come from the typesetter (`engines`); the shared code named LaTeX's commands and engines itself. A Typst project's `preview.engine` takes only `auto`.
- **Internal: a narrower core API.** `@stet/core` exports the `Stet` service, the MCP server, the guard, setup and the types its callers use; the splitting, the profiles, the preview helpers and the hooks' internals are no longer exported, and `Stet`'s parts are `@internal` (left out of the built types). The command line and the extension go through `Stet` (`hookStatus`, `installHooks`, `storeRoot`, …). `api.test.ts` checks the built types.
- **Internal: the PDF preview in parts.** `preview.ts` (1,200 lines) is now `preview/env.ts` (settings, what previews need, running their programs isolated), `preview/builder.ts` (the build cache, building a change, cropping, whole pages) and `preview/words.ts` (finding a change's words on the page). The preview page's script and style are files of their own (`src/webview/preview.ts`, type-checked with the DOM's types, and `media/preview.css`), so the page's security policy no longer allows inline styles.
- **Internal: the splitter reads in steps.** `split.ts` names its pieces (`Step`, `Sides`, `Span`) and its helpers (`diffRange`, `alignTokens`, `gap`) instead of passing six-element tuples, and has one word extractor; splitting is unchanged.
- **Internal: the integration suite in named steps.** A failing step is reported and the next still runs (one failure skipped every check after it), and the suite checks that every command in `package.json` is registered, instead of a hand-kept list.
- **The moved-in half of a move showed its text in VS Code** as well as the note saying where it came from; it shows only the note.
- **Internal: the code quality report's low findings.**
  - `Stet.group` takes the explanation, the parts and the reason as one options object; accepting's undo and a merged group's quiet overlaps are named options, not trailing `true`s.
  - Every older record format is read in one place (`upgradeItem`), now also a move's single-id ends, and the rest of Stet sees only today's shape. Records are upgraded as they are read, not rewritten when a store is opened, because the guard and the MCP server open stores too and must not write.
  - The pending check, the main-branch check before writing your files, the reject message and the diff documents' URI scheme are each written once.
  - The store lock's and the inbox's timings are constructor options with frozen defaults; tests no longer change module globals.
  - The editor's CodeLens, hover, inlay hint and Quick Fix providers are registered for the open projects' folders, not for every file.
  - Counts and their nouns come from one `plural()`.
- **Internal: the Stet service in parts.** `Stet` (3,250 lines) opens the project and holds the helpers its parts share; the operations are in `packages/core/src/service/` (review base, agents, submit, groups, decisions, previews, drafts, notes), and `Stet`'s methods forward to them, so callers are unchanged. A submit's records are written in one step at its end: a submit that fails halfway leaves the store as it was (it could leave a change superseded by a revision that was never recorded).
- **Internal: the VS Code extension in parts.** `extension.ts` (2,900 lines) is now a hub of 850: the projects, the views and what every command needs. The panel's rows (`tree.ts`), Undo, unread replies, PDF preview commands, *Set up project* and the commands (`commands/`: review, notes, navigation, agents, view options) are classes of their own. Nothing changes in use.
- **Internal: the command line is a table of commands.** Each command (`packages/cli/src/commands.ts`) carries its help lines and the options it takes; `stet --help` is made from the table, and an option another command takes is refused: `stet review --commit` says "`stet review` has no option --commit" (it was ignored). `main(argv, io)` returns the exit code and nothing runs on import, so tests call the CLI in their own process.
- **Internal: one copy of the rules both front ends use.** Reading ids (G3, G3.2, C12, N4, 12.3), which changes go with a linked change or a move, which decisions can be undone, a round's pending changes, what a change's description says (what it revises, your wording, its move, a whole file's first lines) and what setting up a folder finds (set up already, an agent's workspace, its languages, uncommitted edits) are now in core; `stet show`, the MCP server and the extension use them. Differences that come with it: a whole file shows its first 40 lines in the hover too (was 60), and a file that isn't UTF-8 its first 40 changed lines in `stet show` (was 80; `--full` shows all). VS Code asks about the linked group of a move's other end before accepting, as `stet accept` does, and *Set up project* keeps another `stet` only when its script is there, as on startup.
- **Internal: the extension's tests check behaviour, not source text.** They call what the extension draws and decides (the preview page and its keys, row and status-bar texts, menu entries, the High Contrast offer, which change a command acts on) instead of searching the source for strings; these parts moved into functions of their own, and the tests use a small stand-in for the `vscode` module. Both packages build test changes with one shared helper. The preview page's script nonce comes from `crypto`.
- **Internal: tests sorted by topic.** Test files are named after what they test (undo, linked groups, paths and links, the MCP server, …) instead of the report that found a bug; each regression test names its report and finding.
- **Internal: language profiles.** Everything Stet knows about LaTeX and BibTeX (tokens, structure, maths, labels, citations, macros, included files, and PDF previews with latexmk and SyncTeX) is now in one place per language, `packages/core/src/lang/`, and the rest of Stet asks the file's profile. Nothing changes in use: same items, groups, parts and previews, and `config.json` keeps its shape. This is the groundwork for other document languages (Typst).

## 0.16.0 — 2026-11-20

Fixes from the test report of 2026-11-20 (three testers, Stet 0.14.0).

**Your files and decisions**
- **Fix: accepting a change in a file that isn't UTF-8 (Latin-1, say) damaged the whole file.** Every character outside ASCII became �, on every line, for good. Such files are now proposed and accepted whole, byte for byte; a file you saved in another encoding since is left alone, with a message.
- **Fix: undoing one part of a linked group you accepted whole undid only that part** (a `\label` renamed back, its `\ref`s not). Everything the accept took along is undone together. Undoing a rejection made with `--revise-rest` also takes back the revision requests it sent.
- **A linked group decided differently in its parts now tells you** (a `\ref` accepted, its `\label` rejected), when you accept or reject, and in `stet show G1`. Only the agent was told before.
- **Archiving an agent with its folder no longer deletes its unsubmitted work without asking.** `stet agent archive --remove` refuses while the agent has changes it didn't submit (`--force` deletes them anyway); in VS Code, *Archive, keep folder* is the first button (Enter), and the delete button says how many files it loses.
- **A new file and the `\input` (or `\include`, `\includegraphics`) that reads it in are linked**, as are a deleted file and the `\input` taken out: the command alone stopped LaTeX.
- **Fix: changes of spaces inside `verbatim`, `lstlisting`, `minted` and the like were dropped**, and the agent's next sync undid them silently. Spaces there are content now; elsewhere, reflowed text is still ignored.
- **`stet commit` names the files where it also commits your own edits** (it commits whole files), in its output and in the commit message.
- **Changes whose commit was dropped from your branch (`git reset --hard`) no longer count as committed.** Gone from your file, they are pending again (the agent is told); still in it, they are accepted but uncommitted again, so undo works.
- **Two edits that rebuild one sentence together are one change** ("Plants are … and therefore" → "Because plants are …, they"): edits at most six words apart, one of which changes the sentence's punctuation or a word's capitals. Either alone left a broken sentence. Plain word swaps stay separate.
- **A sentence that only changes paragraph is one change, not a move.** When the agent moved a paragraph break past a sentence (it ended one paragraph and now starts the next), the sentence showed as moved "word for word". It is now one change, *paragraph break moved*, and the editor and `stet show` mark just the breaks; splits and joins are named as such (`paragraph split`, `paragraphs joined`), with ¶ and ␣ for the breaks instead of invisible whitespace.
- **Files larger than 20 MB are refused** at submit (`maxFileMB` in the config); `stet review` shows the size of new and deleted files.
- **Reviewer commands are refused in an agent's workspace** (`stet accept` and the like): an agent without a sandbox could have accepted its own proposals.

**Bugs**
- **Much faster with many changes in one file:** 750 changes in a 3000-line file took 160 s to submit and 25 s to list; now under a second each. Accepting one of them took 4 s, now 0.1 s.
- **The command line:** a wrong option gives a one-line error instead of a stack trace; `stet --version`; exit codes tell a wrong command line (2) and an unknown id (3) from other errors (1); `--status` and `--agent` with a typo are refused instead of finding nothing.
- **An archived agent's name can be used again** once its folder and branch are gone, as the manual says for recreating a workspace.
- **A revision says what it revises** (`revises 2.3`) in `stet review`, the panel and the hover, and `stet show` gives what you asked for there. `stet show` gives the wording you accepted (or saved) next to the agent's.
- **Summaries show where a change differs**, not the same cut-off start on both sides, and make whitespace visible (`"␣" → "~"`, `¶` for a paragraph break).
- MCP tools refuse calls without their required arguments; a path git won't take (`sub/.GIT/config`) gets a clear message; `stet doctor` accepts a git identity from `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.
- **VS Code:** a command from the palette acts on the change you picked last (in the panel, or at the cursor), and at the cursor on the change it is in or the nearest one on the line, not the line's first. `u` in History undoes the History item (it used the panel's selection). An agent's own window says where to review instead of "not set up".

**Using it**
- `stet accept C3` / `stet reject C3` decide a whole round. `stet review` mentions accepted changes not committed yet, marks changes no longer found in your file (with what to do), suggests next steps, and reminds you of `stet share` only when there are agents. `stet init` says when Stet is already set up, and warns about uncommitted edits. Statuses read as words, times in your time zone, and `stet show` explains `[-…-]{+…+}`.
- **VS Code: undo your last decision.** `u` in the Review panel (or *Stet: Undo my last decision*) takes back your last accept or reject, with everything it decided; for 15 seconds after each decision the status bar shows an **Undo** button too.
- **VS Code: filter and search the panel** (`/`, or the funnel in its title): by agent, file, waiting for you or for a revision, or words in a change, its note or its conversation. ✕ shows everything again; `j`/`k` move through what is shown.
- **VS Code:** long round titles are shortened at a word in the panel, and a decided change's hover shows its whole conversation (a pending one its last three messages, with a note that there are more).
- **VS Code:** *Accept all* and *Reject all* ask first whenever they decide more than one change (except a linked group, which goes together anyway); dissolving a linked group asks first. The counts include only changes waiting for you, not those waiting for the agent's revision.
- **Accessibility:** changes and the status bar are read out in words by screen readers; inserted text has a border in high-contrast themes; the PDF preview names its buttons and pictures, marks the pressed version, announces the page, and moves and zooms from the keyboard.
- **Docs:** a glossary in the command-line manual (with the panel's names), the README's example is real `stet review` output, and outdated names in the manuals and settings are fixed.

## 0.15.0 — 2026-11-20

- **Fix: Stet could stop accepting anything ("Timed out waiting for the Stet lock").** A Stet process stopped just as it took the store's lock (a window reloaded, a command killed) left an empty lock behind that named no owner, and nobody took it over: every decision timed out while hovers and previews kept working. The lock is now written whole before it appears, and an empty or unreadable lock older than 30 seconds is taken over.
- **Fix: PDF previews of long rewrites highlighted only their end.** A change of more than about 80 words was searched for on the page in too short a stretch, so only the edits near its end were marked. All of it is found now.
- **Diffs show your text on the left, not your text with the proposals in it.** The left side of Diff and Review file is your text as it is, read-only, with what the changes remove in red. **View options → Diffs: your side shows the proposals too** brings back your file itself there (editable, marked as in the editor).
- **Save your wording without accepting.** Editing a longer change opens an editor of its own instead of an untitled tab and a notification: Ctrl+S keeps your wording (the change stays pending), and Accept with this wording, Agent's wording and More… are above the text and in the title bar. The input box for short changes has a save button for the same.
- **Going to a change uses the tab that has its file open,** in whichever editor group, instead of opening the file again in the focused one; and it no longer covers the PDF preview.
- **PDF previews read maths alike in both versions.** pdftotext breaks lines around formulas into pieces in no stable order, and splits `p+i` or not depending on the line's spacing, so unchanged formulas were marked. Lines are rebuilt from where the words are, maths compares symbol by symbol, and a formula that only moved because the words around it changed isn't marked.

## 0.14.0 — 2026-11-20

- **Faster submits of large revisions:** paragraphs are paired from the words they share, counted once for the whole region, and the word-by-word comparison runs only for pairs that can be alike. Move detection skips pairs with too few words in common the same way. A section of 60 paragraphs reordered takes 0.2 s instead of 1.2 s, a 400-paragraph paper with an edit in every paragraph 0.3 s instead of 2 s, with the same results.
- **Fewer git calls:** opening a project takes one git call instead of four from the project folder, and two from an agent workspace (`stet` commands, the agent guard on every tool call, the extension). The guard no longer looks up the repository twice. A submit reads each file and the list of changed files once.
- **Edit & accept** uses the small input box only for changes of one short line (up to 80 characters, what the box shows); longer ones open in a tab right away. The box has a button to continue in a tab, keeping what you typed.
- **Diff works like Review file:** on a pending change it opens an editable review of just that change (plus what accepting it takes along: its linked group, a move's other half), instead of a read-only diff. Decided and whole-file changes keep the read-only diff.
- **Decide in the review with the same actions as in your file:** the buttons above a change now say *Accept move* or *Accept all 3 linked* where the change must be decided that way, and the hover (with its PDF preview) and Ctrl+. work in the review too. Every action there saves your unsaved edits in the review first, so a decision uses the wording you see.
- **Edit & accept** starts from your wording when you have one from a review.
- **Fix: the Stet panel kept changes and groups that were gone** after an agent merged changes into one (`stet_group` atomic) or removed a group, until something else reloaded it. Those changes append no event, and the panel only watched the event log. The store now rewrites a `changed` file after every operation that changes its records, and the panel reloads on it.
- **PDF previews highlight the change, and only it.** The page view no longer marks what a change merely causes (equations and references renumbered further down). Words compare as typeset, so a change in a formula (`k` → `k^2`) marks the exponent, not the equation number that looked the same without its brackets, and a comma added is marked. A mostly rewritten sentence is marked whole, as the editor shows it, instead of in fragments around common words like "the".
- Tests: the real-world review checks run four at a time and build their repositories with fewer git calls. One of them hit the 120 s limit where starting git is slow.

## 0.13.0 — 2026-11-19

- **Fix: a paragraph inserted next to one edited in place** showed as "old paragraph → new paragraph" plus the edited paragraph inserted again, so accepting only some of them dropped or duplicated text (bug report C42). Paragraphs are now paired by similarity, not position: you get an insertion, and small edits in place. An unrelated paragraph replacing another is still one replacement, unless the old one moved elsewhere: then it's an insertion and a move.
- **Moves:** a short paragraph with a changed word, or a single sentence of 7 words or more, is a move now. One changed word per 10 words (at least one) is allowed, with no upper limit. A passage moved and rewritten beyond that is a linked deletion and insertion (*Moved and rewritten*), so accepting one alone can't lose or duplicate it (bug report C38).
- **A heavily rewritten sentence is one change** instead of word-sized fragments that don't read on their own (bug report C31). A sentence moved inside its paragraph comes out as whole sentences.
- **Smaller linked groups:** "linked" (all or nothing) is kept for changes that break the document without each other: a macro and its uses, a `\begin` and its `\end`, one symbol renamed across formulas, moves. An agent's linked group without such a dependency becomes a related group (Accept all still works), with only the changes that need each other linked, and the agent is told. It can insist with a reason, which you see on the group. The agents' instructions say this more plainly.
- **Fix: a sync during submit** could leave a paragraph twice in the agent's workspace (a consequence of the C42 pairing). The submit result now also says which changes went stale and that they are no longer in the workspace (bug report C36).
- **One change per new paragraph:** several paragraphs inserted (or deleted) in a row are one change each, and so is a heading; an inserted environment stays whole. Paragraphs that move together, in the same order, are one move; a reordered section is a move per paragraph (it came out as a few huge changes), not one all-or-nothing change.
- **Macro renames are linked automatically** with the changes that use them: a renamed or new `\newcommand`, environment, or TikZ style (`vertex/.style`). Accepting a use without its definition is a LaTeX error.
- **Fix: headings stuck to the paragraph after them** when paragraphs were paired, so a paragraph inserted after a heading showed as heading plus paragraph inserted and the old heading deleted. A moved heading is a move.
- **Fix: TikZ pictures** with several small edits came out as one change; statements (`;`) are kept apart now. Several paragraphs replaced by unrelated text are one replacement instead of fragments.
- **Guard:** the Stet command's `help` and `--help`, and reading `.stet/` with output thrown away (`2>/dev/null`) or in a chain of reading commands, are no longer blocked. `find -delete` and `find -exec` count as writes.
- **One set of actions on every change, everywhere.** The hover, the row above a change, the Stet panel and the new lists all offer the same actions under the same names, in the same order: Accept, Reject…, Edit & accept…, Revise…, Comment…, Diff, PDF preview, Review file, Use agent's wording, Undo. "…" means it asks you something first.
  - **Above a change:** Accept · Reject… · More…, a shorter line.
  - **More…** lists every action on a change with its key and what it does; **Ctrl+.** (Cmd+.) in a change shows the same list in VS Code's Quick Fix menu.
  - **Keys in the panel** for the rest: `p` PDF preview, `f` Review file, `u` Undo, `.` More… (and `d`, `u` in the History view).
  - **Accept on a linked change** accepts its group (or part) wherever its label can say so; the panel's button and `a` still ask. *Accept only 2.3* breaks the group on purpose.
- **Tidier panel title:** only Share my edits and Finish review (when they apply) and View options; New agent workspace, Refresh, Set up PDF previews, Check setup and Set up project are in the `…` menu.
- **View options** now also hold how new text is drawn (`stet.newTextStyle`) and the green colour for wrapping text, which was a separate title-bar button.
- **Agents:** one icon per agent (the notification bell); *Notify now* is the megaphone in the bell's checklist, and in the right-click menu.
- **New Marketplace page:** the extension's README describes reviewing, PDF previews, notifications, notes, View options and all settings.
- **Fix: hovers that were hard to open and closed at the slightest movement.** A change's hover answered only to the struck-through old text, so short changes were hard to hit and insertions (no old text) could hardly be hit at all; and it closed as soon as the mouse left that text. It now answers to the change and the word before and after it, and stays open while the mouse is anywhere in that area.
- **The green proposed text has the full hover**, with the actions and the PDF preview, instead of only the proposed text (with word wrap on, where it is an inline hint).
- **Fix: the hover changed size when its preview loaded.** The preview image now has its size from the start.
- **Faster first hovers:** where the changes are in a file is looked up again only when its changes change (a new proposal, a decision, a reply), not on every refresh of the project.
- Integration test: on Linux it starts VS Code's binary rather than the `code` script, which could hand off to an open VS Code and return without running the test.

## 0.12.0 — 2026-11-19

- **Page view in the Preview panel:** the whole page with the change, opened at it, with the changed words highlighted (inserted in green, removed in red), from a word diff of the two versions that ignores reflowed text. **After | Before** flips at the same zoom and position, ◀ ▶ turn pages (rendered on demand). `stet preview <id> --page <n> [--before]` gives a whole page on the command line. The hover still shows the region.
- **Fix: previews show the right part of the page.** The region came from SyncTeX, which maps source lines to the page; a LaTeX paragraph is often one source line, so a change deep in a long paragraph got the whole paragraph, from the page where it starts. Stet now finds the change's words on the page (with Poppler's word positions) and crops to them, with a few lines of context, falling back to SyncTeX where the words can't be found. A preview that shows several changes together (a linked part, or the changes completing it) now crops to all of them, in *before* as in *after*.
- **Preview zoom like a PDF viewer:** zooming enlarges the page inside its frame instead of the whole panel. Ctrl/Cmd + wheel zooms around the pointer, dragging moves the page (as does the wheel when zoomed in), and double-click zooms in on a spot or back. *After* and *Before* move together.
- **Review all changes in a file:** a diff of your file against the same file with all its pending changes applied, with real line breaks and word wrap. The right side is editable: saving keeps your wording for those changes, which stay pending; ✓ Accept above each change accepts it with your wording (as does accepting it anywhere else), ↺ Agent's wording drops yours, and edits outside the proposed changes are refused. Open it from the editor title bar, the editor's context menu, *All changes* in the hover, or the Stet panel.
- **Missing packages in previews:** a preview that fails because LaTeX can't find a file now names it (`dsfont.sty isn't in the preview's TeX`). With the image that brings its own TeX, Stet asks once whether to install TeX's extra fonts (dsfont, bbm, bbold and many more, about 2 GB more; Debian packs them together), and the preview panel offers the same as a button. The image stays small unless you agree. `stet preview setup --extras` does the same on the command line. With your own TeX, the message points to installing the package there.
- **Fix: release build of 0.11.1.** The same preview-setup test expected Podman in its message on Windows too, where Stet says previews aren't supported yet. It now expects each platform's own message. This release contains all changes of 0.11.0 and 0.11.1, whose release builds stopped at that test.

## 0.11.1 — 2026-11-19

- **Fix: release build of 0.11.0.** A test of the preview setup assumed Podman wasn't installed, and failed on build machines that have it. It now rules Podman out itself. 0.11.1 contains all changes of 0.11.0.

## 0.11.0 — 2026-11-19

- **Previews on macOS:** previews used your own TeX inside the container, which works only on Linux (MacTeX's programs can't run in Podman's Linux machine), so macOS only got a message. Where your TeX can't be used (macOS, or Linux with a distribution's TeX), the preview image now brings its own TeX Live (about 1.5 GB, built once with Set up). Stet also finds Podman where its macOS installers put it, and says so when Podman's machine isn't running.
- **Zoom in previews:** zoom buttons, Ctrl/Cmd + wheel and double-click in the preview panel; images are rendered at 200 dpi so they stay sharp.
- **Proposed text with word wrap:** inline proposals wrap with the line (now up to 2000 characters before the panel takes over). If your VS Code settings cut inline text (`editor.inlayHints.maximumLength`) or hide it (`editor.inlayHints.enabled`) for your LaTeX files, Stet says so once and offers to fix them for that language. Line breaks can't be shown inline (⏎); the panel under the change shows them.
- **Fix: previews of changes that only work together.** A preview applied the change alone, so one end of a pair (a `\begin{proof}` removed in one change and its `\end{proof}` in another, or the two ends of a move) failed with "\begin{proof} … ended by \end{document}". A preview now applies what accepting the change would apply, then the changes of its round that complete it, then the whole round, and says which it shows.
- **Fix: previews of papers with an error elsewhere.** Builds stopped at the first LaTeX error, so a document with any error got no previews at all. They now continue like a normal compile; errors that only the change brings are shown next to its preview.
- **Previews in the hover:** a change's hover shows its PDF preview once it is built (selecting a change starts building it). The setting `stet.pdfPreviews` (also under View options) chooses where previews appear: hover and panel, one of them, or off.

## 0.10.0 — 2026-11-19

- **Security review before the release:**
  - Preview containers never download an image (`--pull=never`); a changed `preview.image` could otherwise have fetched and run any image. They are now limited in file size, open files and memory as well as processes.
  - An agent could put a named pipe where its inbox or `AGENTS.md` should be, and Stet (in VS Code, too) would wait on it forever. Agents' files are now opened only if they are regular files, without blocking.
  - Agent-written text no longer reaches the terminal with control characters or Unicode direction overrides (`stet review`, `show`, feedback), which could rewrite, hide or reorder what the reviewer sees.
  - Previews: images are shown only from Stet's own cache, cache folders are named only by real commit hashes, git filter programs stay off when exporting the project, and a timeout without a container stops TeX as well as latexmk.
- **Faster previews on large projects:** a preview's copy of the project uses copy-on-write where the filesystem supports it (btrfs, XFS, APFS), so figures aren't duplicated; the panel no longer redraws while the cursor stays in one change.
- **Smaller linked groups:** a group's parts could only name changes by line, and a LaTeX paragraph is often one line, so agents couldn't split changes within a paragraph into separate parts: Stet had to join them. Locations now take a quoted snippet of the new text, `main.tex:12 "suggestion"`, which picks one change on a line. Agents are told to use it, and the note when parts are joined says how. Checking that one part doesn't block another now also treats the first part's text as accepted, as a real accept does.
- **What wakes an agent:** the bell next to an agent opens one checklist: when it is woken (when you pause, or right away) and by what: accepted changes, rejections, revision requests, comments and replies, new notes, commits and shared edits, and saves. Untick everything to turn notifications off. `stet agent notify <name> --on <kinds>` on the command line. Switched-off news still reaches the agent when it next checks.
- **Notify now:** the megaphone next to an agent (or `stet agent ping <name> -m <text>`) wakes it at once, whatever its settings, with an optional message.
- **PDF previews:** *Preview in PDF* (VS Code) or `stet preview <id>` shows the region of the compiled paper where a change lands, after and before. Changes appear at once; previews compile in the background and fill in a second or two later. Changes with no place on the page get none, and a change that breaks compilation shows the LaTeX error. Builds run in an isolated Podman container with your own TeX Live, because LaTeX can read any file you can. Stet offers to build the container image once (`stet preview setup`, about 150 MB) and otherwise says what is missing; everything else works without previews.

## 0.9.0 — 2026-11-18

- **Undo in the History:** the new ↶ button (or `stet undo <id>`) undoes a rejection, or an accept until you finish the review. The change is pending again, an undone accept is taken out of your file, and changes the accept had made stale are pending again too. Changes decided together (a linked group, a move) are undone together, and the agent is told.
- **Notifications per agent:** the bell next to an agent (or `stet agent notify <name>`) chooses when an agent waiting with `stet watch` is woken. *When I pause* (the new default) waits until you have stopped for half a minute, so the agent hears about a review at once instead of after every click. *Right away* is the behaviour of 0.8.0. *Off* doesn't wake it at all; switching back on delivers what arrived meanwhile.
- **View options in the panel:** a gear in the Stet panel's title switches the settings you may change back and forth: changes inline, Accept / Reject actions above changes, going to the next change, how long changes are shown, and which of your edits agents see.
- **Accepted changes that can't reach agents are shown:** if the review base can't apply an accepted change on top of your last commit or shared edits, the panel, the status bar, `stet review` and `stet doctor` say so, and the agent is told not to propose it again. Nothing is shown while everything works.

## 0.8.1 — 2026-11-18

- **Fix: Windows build of 0.8.0.** The release build of 0.8.0 failed on Windows: when an agent's Stet tools stopped, the inbox writer could still be busy in the agent's workspace, so it couldn't be removed right away. Stopping now waits for it. 0.8.1 contains all changes of 0.8.0.

## 0.8.0 — 2026-11-18

- **Agents are told when something arrives, instead of polling:** while an agent's session runs, the Stet MCP server writes a line to `.stet/inbox` in its workspace for each decision, comment, note, needed sync, or archiving. The new agent-side command `stet watch` waits for these lines and prints them (`--once`: exits after the first ones), so an agent can wait for you in the background. It is read-only, works in the sandbox, and the guard allows the workspace's own `stet watch` command. Every Stet tool result also mentions unread feedback, waiting notes and a needed sync. Run **Refresh** (or `stet agent refresh <name>`) to give existing agents the new instructions.
- **Fix: accepted changes missing from agents' copies.** An accepted change right next to another accepted one (a sentence rewritten up to the line break that the next change removes) could not be located on top of your commit or shared edits, and was left out of what agents sync onto. Re-proposing it then failed with "could not be applied". Stet now locates such a change with its accepted neighbours.
- **Fix: changes right next to each other.** Accepting a change after its neighbour failed with "the surrounding text changed", and a sync marked it stale. `stet_group` refused to merge such changes into an atomic group when one of them crossed a paragraph break itself; only the text between them counts now.
- **Fix: a failed accept no longer blocks a change for good.** If accepting fails and you then reject the change, the rejection doesn't count when Stet looks for repeats, and the agent is told to propose it again against the current text instead of never again.
- **Fix: a reworded sentence is kept together** when a piece of it repeats a change you rejected. Before, only that piece was auto-rejected, and accepting the rest would have left a broken sentence.
- **Fix: several insertions at one spot** (entries appended to a `.bib` file, paragraphs added at the end of a section) no longer go stale at every sync, and keep their order when you accept them one at a time.

## 0.7.3 — 2026-11-17

- **Fix: projects inside a git submodule.** Stet took the submodule's git directory (`.git/modules/<name>` in the parent repository) for the project folder. VS Code then treated the project as an agent workspace and never offered **New agent workspace** after setup, and agent workspaces were placed inside the parent's `.git`. Stet now uses the submodule's folder.

## 0.7.2 — 2026-11-13

- **Fix: more moves recognised.** Moving a passage word for word was often not shown as a move:
  - A block inserted or deleted right before a paragraph that starts with words also found in the block came out as a changed paragraph instead of a pure insertion or deletion.
  - The two sides of a move were only paired within one submission; a later submit that re-splits pending changes could put them in different ones.
  - Moving a block next to another pending move merged the two and left the old move's group linking unrelated changes. Moves that lose a change are now dissolved and detected again, and a deletion and an insertion holding the same paragraphs in another order are one move.

## 0.7.1 — 2026-11-13

- **Fix: moves next to each other.** Moves were not recognised once two moved blocks ended up next to each other, or next to a heading with another change below it. Blocks moved from different places to one spot (or from one spot to different places) are now one move, and the new place lists where each block came from. Changes that start or end at a paragraph break are no longer merged with the neighbouring paragraph.

## 0.7.0 — 2026-11-13

- **Moves:** when an agent moves a passage (two sentences or more, a whole paragraph or an environment), Stet shows it as one move instead of an unrelated deletion and insertion. The old place says *moved to line N*, the new one *moved here from line N, word for word*. If a few words changed on the way, the note lists them in a warning colour. Accepting or rejecting either end decides the whole move. Agents are asked to move text word for word where they can. Setting `grouping.moves` in `.git/stet/config.json`.
- **Refresh updates agents:** the *Refresh* button in the Stet panel also rewrites the active agents' instructions, tool configuration and guardrails, so after an update new agent sessions get the new instructions without a sync first. Restart running agent sessions to load them.
- **Long changes closed by default:** the panel with a long change's full new text (several lines, or over 80 characters) now starts closed; click the change's marker in the gutter to open it. The setting `stet.longChanges` set to `expanded` brings back the open panels.

## 0.6.2 — 2026-11-12

- **Fix: timing case for older accepted changes.** The release build of 0.6.1 could fail on a test that depended on machine speed; 0.6.2 contains all changes of 0.6.1. For changes accepted before 0.6.1, a commit made in the same second, just before the accept, no longer counts as committing it.

## 0.6.1 — 2026-11-12

- **Fix: accepted changes duplicated in agents' copies.** If you edited, moved or removed text after accepting it (especially an inserted paragraph or environment), agents could see it twice, or see it again after you had removed it. Stet now treats an accepted change as yours once you commit its file, and takes your saved text as it is when sharing it. Agents' copies are corrected at their next sync.
- **Smaller parts:** agents are told to make parts of linked groups as small as possible (a sentence, a formula, a label with its references) instead of one per paragraph or section. They are also told that their instruction file is rewritten at every sync, so they no longer suggest adding your wishes to it.

## 0.6.0 — 2026-11-11

- **Notes for an agent:** select a passage and choose *Stet: Note for agent…* (or click the gutter `+` on a line without a proposed change) to ask one agent for something, e.g. "shorten this paragraph". The agent receives it at its next sync, located in its own copy, and is told when one is waiting. Notes show as threads at their passage and under their agent in the panel; the agent can reply, and you resolve them when done. Command line: `stet note <agent> main.tex:42-47 -m "…"`, `stet notes`, `stet note resolve N3`.
- **Parts of linked groups:** a long linked group can be split into parts that you accept or reject one at a time (*Part 1: …* in the panel, `G3.2` on the command line). A part is only kept if accepting it alone still compiles (warnings such as a missing reference are fine) and blocks no other part; Stet joins parts that make the same change, need each other's macro definitions, or touch the same text. Agents can declare parts in `stet_submit` and `stet_group`; a detected label rename is split into the label and its references. If some parts are accepted and others rejected, the agent is told so it can make the paper consistent.
- **Fix: label renames not linked.** A label rename was not detected when two references to it were close together (within about 80 characters).

## 0.5.1 — 2026-11-11

- **Fix: comments left behind.** After archiving an agent (or another change to the proposals), comment threads in the editor could remain although their proposals were gone, and a thread could appear twice. The extension now updates its threads one pass at a time. Leftover threads disappear when you reload the window.
- Development tools updated for security advisories (`npm audit` is clean): `vitest`, `@vscode/vsce` and its dependencies; vsce's `minimatch` is pinned to a fixed version until vsce adopts one. The extension and CLI were not affected.

## 0.5.0 — 2026-10-21

- **Fix: accepted changes applied twice.** An accepted change whose new text contains its old text (`pk` → `\pk`, `H` → `\Hash`) was applied a second time when Stet built the agents' view of your text: after *Share my edits*, or after you committed accepted changes with git yourself. Agents then saw `\\pk` and `\\Hashash`, text that isn't in your document, and proposed "fixes" for it. Workspaces affected by this are repaired at the agent's next sync; their proposals for the broken text become stale. Accepting a proposal that is already in your text is now refused instead of applied twice.
- **Rounds:** each agent submission is a round, and its changes are numbered within it: `12.3` is change 3 of round 12. The panel shows "Round 12: title" with the changes numbered 1, 2, 3 … underneath. The ids are the same for agents and the command line. Existing changes keep their old ids (`S412`).
- **History view:** decided changes (accepted, rejected, withdrawn, stale) move from the Review panel to a separate History view, by round, newest first, each round with a summary such as "4 accepted · 1 rejected". Clicking a change shows what was accepted. The *Show/Hide resolved* button is gone.
- **Faster accepting:** accepting a change and moving on to the next takes about 0.15 s (was 0.25–0.9 s). Accept starts fewer git processes, the panel redraws before updating its buttons, and the background checks wait for a 2-second pause, so they don't hold up the next accept.
- **Quick key presses:** pressing `a` (or `r`, `j`, …) again before the panel has moved on no longer acts on the change just decided; decisions run one after another.
- The buttons in the panel title no longer change order when one of them is toggled.
- Development tools: `vite` (used by the test runner) updated for a security advisory. The extension and CLI were not affected.

## 0.4.3 — 2026-10-20

- **Colours:** removed text is struck through in red, new text is green. With word wrap on (where new text is an inlay hint, so it wraps), a button in the Stet panel makes it green as well. Setting `stet.newTextStyle` to choose explicitly.
- **Faster reviewing:** moving on to the next change after a decision takes about 0.3 s instead of 2 s. The checks whether agents are behind and whether you have unshared edits now run in the background once you pause.

## 0.4.2 — 2026-10-19

- **Clearer changes in long formulas:** a change to a formula covers the whole formula (it is reviewed as a unit), but the editor now marks only the symbols that actually differ, instead of striking through the whole formula and repeating it.
- **Word wrap:** the proposed new text after a change now wraps with the line (it is shown as an inlay hint instead of a decoration, which word wrap ignored). With word wrap on, single-line proposals up to 400 characters are shown inline in full.
- **Faster reviewing:** after you accept, reject, edit or request a revision of a change, the extension selects the next pending change and shows it (setting `stet.autoAdvance`).

## 0.4.1 — 2026-10-19

- **VS Code Marketplace:** the extension is published as a preview under the publisher *archechef*, with an icon and a self-contained Marketplace page.
- **Release script:** `release.mjs set` checks the changelog before changing any file.

## 0.4.0 — 2026-10-15

- **Share my edits:** agents can see your own edits without you committing them first. Click **Share my edits with agents** (VS Code) or run `stet share`. The setting `shareEdits` (`stet.shareEdits` in VS Code) chooses between this (`manual`, default), sharing every save (`saved`), and committed text only (`committed`, the old behaviour).
- **Long changes in the editor:** proposals with several lines or more than 80 characters were only shown shortened in the grey inline text. Their full new text now appears in a panel directly below the change (setting `stet.longChanges`).
- **Guard:** compares real paths, so a link or an alternative spelling of the project folder (macOS `/private/var`, Windows short names) is recognised.

## 0.3.0 — 2026-09-27

**VS Code extension (milestone M3).**
- **Stet panel:** agent → changeset → group → change, with keyboard review:
  - `a` accept, `r` reject, `e` edit and accept, `v` request revision, `c` comment, `d` diff;
  - `A`/`R` for the whole group;
  - `j`/`k` for the next/previous change.
- **In the editor:** changes shown inline, CodeLens actions and hovers.
- **Comment threads** with the agent.
- **Setup without a command line:** set up a project, create/open/archive agent workspaces, check setup.
- **Finish review:** accepted changes are committed in one commit with an editable summary line (`autoCommit: "on-finish"`, the new default). `stet commit` does the same on the command line.
- **Runtime:** the extension brings its own `stet` for the agents and runs it with Node.js or with VS Code's own runtime (setting `stet.runtime`).
- **Archiving an agent** tells the agent (on its next action) and you what happened.
- Runs only in trusted folders (Restricted Mode).

**Security.** Findings from an independent audit and two Codex reviews are fixed, each with a regression test:
- **Agent files:** handled through the project's repository with Stet's own index, never through the agent worktree's git metadata. Hooks, filters, submodules, fsmonitor and signing are off.
- **Paths and ids:** checked; no writes through links.
- **Accept:** all-or-nothing, with crash recovery.
- **Lock:** owned, with heartbeat and fencing.
- **Guard and hooks:** the guard hook command is single-quoted, config values are validated, and the git hooks chain existing hooks correctly.

**Performance** (3,000-line paper, 300 proposals):
- Accepting one change: 1.9 s → 0.16 s.
- Relocating changes after each keystroke: 650 ms → 5 ms.

## 0.2.0 — 2026-09-26

**MCP server and guardrails (milestone M2).**
- MCP tools for agents: `stet_submit`, `stet_sync`, `stet_get_feedback`, `stet_reply`, …
- Agent workspaces with instructions for Claude (`CLAUDE.local.md`) and Codex (`AGENTS.override.md`).
- Guard hook, deny rules and sandbox settings for Claude Code; git hooks against merging or pushing agent branches.
- Live-tested with the Claude desktop app.

## 0.1.0 — 2026-09-26

**Core library and CLI (milestone M1).**
- LaTeX-aware splitting of agent edits into reviewable items.
- Anchoring of changes in text you keep editing.
- Accept, reject, revise, replay (sync), stale detection and grouping (linked / atomic / related).
- `stet doctor`.
