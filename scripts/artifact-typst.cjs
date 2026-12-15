// Runs inside VS Code (--extensionTestsPath, from artifact-smoke.mjs) with the installed .vsix, in a
// small Typst project with one proposal: review it, accept it, undo that, and open its PDF preview.
// Only commands, files and the extension's own preview panel are used: what a user of the release gets.
const { existsSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

const { repo, id, file, out, compiles } = JSON.parse(process.env.STET_SMOKE_TYPST);
const store = join(repo, ".git", "stet");
const run = (cmd, ...args) => vscode.commands.executeCommand(cmd, ...args);
async function until(fn, ms) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

exports.run = async () => {
  const checks = [];
  const check = (what, ok, detail = "") => checks.push({ what, ok: !!ok, detail: String(detail) });
  const status = () => JSON.parse(readFileSync(join(store, "items", `${id}.json`), "utf8")).status;
  const text = () => readFileSync(join(repo, file), "utf8");
  try {
    const { preview } = await vscode.extensions.getExtension("archechef.stet-vscode").activate();
    const uri = vscode.Uri.file(join(repo, file));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    const lenses = await until(async () => {
      const titles = ((await run("vscode.executeCodeLensProvider", uri)) || []).map((l) => l.command?.title);
      return titles.includes(`${id}: $(check) Accept`) ? titles : null;
    }, 30000);
    check("the proposal has its Accept row in the Typst file", lenses);

    const ref = { path: repo, id };
    await run("stet.showDiff", ref);
    const review = await until(() => vscode.workspace.textDocuments.find((d) => d.uri.scheme === "stet-review"), 15000);
    check("its review opens with the proposed text", review?.getText().includes("effective in real use"), review?.getText());

    const before = text();
    await run("stet.accept", ref);
    const accepted = await until(() => status() === "accepted", 15000);
    check("Accept writes it to the file", accepted && text().includes("effective in real use"), `${status()}\n${text()}`);
    await run("stet.undoLast");
    const undone = await until(() => status() === "pending", 15000);
    check("Undo takes it out again, pending as before", undone && text() === before, `${status()}\n${text()}`);

    await run("stet.preview", ref);
    if (compiles) {
      const previews = join(store, "previews");
      const result = await until(() => {
        for (const base of existsSync(previews) ? readdirSync(previews) : []) {
          const items = join(previews, base, "items");
          const hit = existsSync(items) && readdirSync(items).find((d) => d.startsWith(`${id}-`) && existsSync(join(items, d, "result.json")));
          const r = hit && JSON.parse(readFileSync(join(items, hit, "result.json"), "utf8"));
          if (r && (r.status !== "ready" || r.pages)) return r;
        }
        return null;
      }, 90000);
      check(
        "its PDF preview shows the change on its page, marked",
        result?.status === "ready" && result.after?.page === 2 && existsSync(result.after.file) && result.pages?.after?.marks?.length > 0,
        JSON.stringify(result && { status: result.status, message: result.message, after: result.after }),
      );
      const shown = await until(() => /id="stet-pages"/.test(preview.html || ""), 15000);
      check("the preview panel shows the page", shown, (preview.html || "").slice(0, 600));
    } else {
      const said = await until(() => /stet preview setup/.test(preview.html || ""), 30000);
      check("without its tools here, the PDF preview says how to set it up", said, (preview.html || "").slice(0, 600));
    }
  } catch (e) {
    check("the Typst review ran to the end", false, e?.stack ?? e);
  }
  writeFileSync(out, JSON.stringify(checks));
};
