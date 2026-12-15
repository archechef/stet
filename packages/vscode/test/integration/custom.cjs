// Runs inside VS Code (--extensionTestsPath) for projects in the language of an imported profile
// (fixture.mjs: proofs, latex-profile), a Markdown project (markdown) and a Typst one (typst). Stet must start by
// itself, as it does for LaTeX, Typst and Lean.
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

exports.run = async function run() {
  const out = process.env.STET_IT_OUT;
  const fx = JSON.parse(process.env.STET_IT_FIXTURE);
  const results = [];
  const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
  // Not run here (e.g. needs window focus): reported apart from the checks that passed.
  const skip = (name, reason) => results.push({ name, ok: true, skipped: true, detail: reason });
  const store = join(fx.repo, ".git", "stet");
  const uri = vscode.Uri.file(join(fx.repo, fx.file));
  const steps = [
    [
      "activation",
      async () => {
        // Not activated by the test: only by the project's own files.
        const ext = vscode.extensions.getExtension("archechef.stet-vscode");
        const active = await until("activation", () => ext.isActive, 30000).catch(() => false);
        check(`activates by itself in a ${fx.kind} project`, active, JSON.stringify({ isActive: ext.isActive }));
        if (!active) await ext.activate();
        await until("managed CLI", () => existsSync(join(store, "bin", "stet.mjs")), 30000);
        const cfg = JSON.parse(readFileSync(join(store, "config.json"), "utf8"));
        check(
          `the project's language is ${["markdown", "typst"].includes(fx.kind) ? "" : "the imported "}${fx.language}`,
          cfg.language === fx.language,
          cfg.language,
        );
      },
    ],
    [
      "the proposal in the editor",
      async () => {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
        const titles = await until(
          "code lenses",
          async () => {
            const l = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", uri)) || [];
            const t = l.map((x) => x.command?.title);
            return t.includes(`${fx.items[0]}: $(check) Accept`) ? t : null;
          },
          30000,
        ).catch(() => null);
        check(`the change to ${fx.file} has its Accept lens`, !!titles, JSON.stringify(titles));
      },
    ],
  ];
  if (fx.kind === "markdown")
    steps.push([
      "rendered Markdown previews",
      async () => {
        // A Markdown change shows rendered by VS Code's own Markdown renderer, before and after,
        // its text between marks that the page's script turns into highlights.
        const { preview } = vscode.extensions.getExtension("archechef.stet-vscode").exports;
        const shown = (id) =>
          until(
            `the rendered preview of ${id}`,
            () => {
              const h = preview.html || "";
              return h.includes(`<h2>${id} `) && h.includes('class="rendered after"') ? h : null;
            },
            30000,
          ).catch(() => preview.html || "");
        await vscode.commands.executeCommand("stet.preview", fx.items[0]);
        const page = await shown(fx.items[0]);
        // The page gets the HTML as data; its script shows what is allowed of it (sanitize.ts).
        const data = (h) => JSON.parse(/id="stet-pages">(.*?)<\/script>/s.exec(h)?.[1] ?? "null") ?? {};
        const { after = "", before = "" } = data(page);
        check(
          "a word change shows rendered, marked, before and after",
          /\uE000every( change)?\uE001/.test(after) && /\uE000the( changes)?\uE001/.test(before) && /<a [^>]*href="#getting-started"/.test(after),
          JSON.stringify({ after: after.slice(0, 400), before: before.slice(0, 400) }),
        );
        check("no marks in the HTML's tags", !/<[^>]*[\uE000\uE001][^>]*>/.test(after + before), page.slice(0, 600));
        await vscode.commands.executeCommand("stet.preview", fx.image);
        const img = await shown(fx.image);
        check(
          "a new image shows from the agent's workspace",
          /<img[^>]+src="[^"]*vscode-resource[^"]*images\/panel\.svg"/.test(data(img).after) &&
            (data(img).images ?? []).some((i) => /vscode-resource.*images\/panel\.svg$/.test(i)),
          (/<img[^>]*>/.exec(data(img).after ?? "") ?? [img.slice(0, 600)])[0],
        );
      },
    ]);
  if (fx.kind === "proofs")
    steps.push([
      "long proposals in a plain-text file",
      async () => {
        // VS Code opens .prf files as plain text (no extension knows them). With word wrap, proposed
        // text is an inline hint: shown in full, as Stet sets no limit for plain text; where VS Code's
        // limit holds, or stet.inlineTextLength is set, Stet shortens it itself (the rest is shown elsewhere).
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
        const G = vscode.ConfigurationTarget.Global;
        await vscode.workspace.getConfiguration("editor").update("wordWrap", "on", G);
        await vscode.workspace.getConfiguration("stet").update("newTextStyle", "wrapping", G);
        const longest = async () => {
          const h = (await vscode.commands.executeCommand("vscode.executeInlayHintProvider", uri, new vscode.Range(0, 0, doc.lineCount, 0))) || [];
          return h.map((x) => (typeof x.label === "string" ? x.label : x.label.map((p) => p.value).join(""))).sort((a, b) => b.length - a.length)[0] ?? "";
        };
        const settle = (what, ok) => until(what, async () => ((await ok(await longest())) ? true : null), 10000).catch(() => false);
        const full = await settle("full hint", (l) => l.includes("third_one"));
        check(
          `a long proposal is shown in full in a ${doc.languageId} file`,
          full && doc.languageId === "plaintext",
          JSON.stringify({ lang: doc.languageId, label: await longest() }),
        );
        const plain = vscode.workspace.getConfiguration("editor", { languageId: "plaintext" });
        await plain.update("inlayHints.maximumLength", 43, G, true);
        const cut = await settle("hint within VS Code's limit", (l) => l.length <= 43 && l.endsWith("…"));
        check("where VS Code's limit holds, Stet shortens the text to it", cut, JSON.stringify({ label: await longest() }));
        await plain.update("inlayHints.maximumLength", undefined, G, true);
        await vscode.workspace.getConfiguration("stet").update("inlineTextLength", 20, G);
        const own = await settle("hint within stet.inlineTextLength", (l) => l.length <= 20 && l.endsWith("…"));
        check("stet.inlineTextLength shortens it", own, JSON.stringify({ label: await longest() }));
        await vscode.workspace.getConfiguration("stet").update("inlineTextLength", undefined, G);
      },
    ]);
  if (fx.kind === "latex-profile")
    steps.push([
      "PDF preview with the imported profile",
      async () => {
        // The imported profile's preview backend compiles the document and finds the change on the page.
        if (!fx.compiles) {
          // Named as skipped where nothing can compile (no TeX, no image; CI): the runner expects it.
          skip("the imported profile compiles the document and locates the change on the page", `previews can't compile here: ${fx.why}`);
          return;
        }
        await vscode.commands.executeCommand("stet.preview", fx.items[0]);
        const previewDir = join(store, "previews");
        const result = await until(
          "preview",
          async () => {
            if (!existsSync(previewDir)) return null;
            for (const base of readdirSync(previewDir)) {
              const items = join(previewDir, base, "items");
              if (!existsSync(items)) continue;
              const hit = readdirSync(items).find((d) => d.startsWith(`${fx.items[0]}-`) && existsSync(join(items, d, "result.json")));
              if (hit) return JSON.parse(readFileSync(join(items, hit, "result.json"), "utf8"));
            }
            return null;
          },
          90000,
        ).catch(() => null);
        console.log(`imported-profile preview: ${result?.status}`);
        check(
          "the imported profile compiles the document and locates the change on the page",
          result?.status === "ready" && result.after?.page === 1 && existsSync(result.after.file),
          JSON.stringify(result && { status: result.status, message: result.message, after: result.after }),
        );
      },
    ]);
  if (fx.kind === "typst")
    steps.push([
      "Typst PDF preview",
      async () => {
        // Typst compiles the document; its markers find the change on the page (the second, in an
        // included file), before and after, and the page view marks the changed words.
        await vscode.commands.executeCommand("stet.preview", fx.items[0]);
        if (!fx.compiles) {
          // Without its image, the panel says how to set it up.
          const { preview } = vscode.extensions.getExtension("archechef.stet-vscode").exports;
          const html = await until("the setup message", () => (/stet preview setup/.test(preview.html || "") ? preview.html : null), 30000).catch(
            () => preview.html || "",
          );
          // The rendering checks, named as skipped: the runner expects each of them.
          skip("Typst compiles the document and finds the change on page 2, before and after", "no preview image here");
          skip("the page view marks the changed words", "no preview image here");
          skip("the whole document's preview has every change on its page, marked", "no preview image here");
          check("without its image, the preview says how to set it up", /stet preview setup/.test(html), html.slice(0, 600));
          return;
        }
        skip("without its image, the preview says how to set it up", "previews compile here");
        const previewDir = join(store, "previews");
        const result = await until(
          "preview",
          async () => {
            if (!existsSync(previewDir)) return null;
            for (const base of readdirSync(previewDir)) {
              const items = join(previewDir, base, "items");
              if (!existsSync(items)) continue;
              const hit = readdirSync(items).find((d) => d.startsWith(`${fx.items[0]}-`) && existsSync(join(items, d, "result.json")));
              // The panel's preview: written first with the regions, then with its page view.
              const r = hit && JSON.parse(readFileSync(join(items, hit, "result.json"), "utf8"));
              if (r && (r.status !== "ready" || r.pages)) return r;
            }
            return null;
          },
          90000,
        ).catch(() => null);
        console.log(`Typst preview: ${result?.status}`);
        const detail = JSON.stringify(result && { status: result.status, message: result.message, after: result.after, before: result.before });
        check(
          "Typst compiles the document and finds the change on page 2, before and after",
          result?.status === "ready" && result.after?.page === 2 && result.before?.page === 2 && existsSync(result.after.file),
          detail,
        );
        const marked = (result?.pages?.after?.marks ?? []).length;
        check("the page view marks the changed words", marked > 0, JSON.stringify(result?.pages && Object.keys(result.pages)));

        // The whole document with every change, opened at this one: its change on page 2, marked.
        await vscode.commands.executeCommand("stet.previewAll", fx.items[0]);
        const { preview } = vscode.extensions.getExtension("archechef.stet-vscode").exports;
        const pages = await until(
          "the whole document's preview",
          () => {
            const m = /<script type="application\/json" id="stet-pages">(.*?)<\/script>/s.exec(preview.html || "");
            const d = m && JSON.parse(m[1]);
            return d && d.mode === "document" ? d : null;
          },
          90000,
        ).catch(() => null);
        const mine = pages?.changes?.find((c) => c.id === fx.items[0]);
        check(
          "the whole document's preview has every change on its page, marked",
          !!mine &&
            mine.after?.page === 2 &&
            mine.after.marks.length > 0 &&
            pages.start === fx.items[0] &&
            pages.pages.after >= 2 &&
            // The same places in both versions, for After and Before at the same spot.
            pages.sync.length > 0,
          JSON.stringify(
            pages && {
              start: pages.start,
              pages: pages.pages,
              sync: pages.sync.length,
              changes: pages.changes.map((c) => ({ id: c.id, after: c.after?.page })),
            },
          ) || (preview.html || "").slice(0, 600),
        );
      },
    ]);
  for (const [name, step] of steps) {
    try {
      await step();
    } catch (e) {
      check(`${name}: ran to the end`, false, e?.stack);
    }
  }
  // The steps that ran, so the runner can tell a whole run from one that stopped early.
  writeFileSync(out, JSON.stringify({ steps: steps.map(([name]) => name), checks: results }, null, 2));
};
