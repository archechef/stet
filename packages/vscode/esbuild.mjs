// Bundles the extension (CommonJS, as VS Code loads it) and the `stet` CLI that agents' tools run.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { build as esbuild } from "esbuild";

const common = { bundle: true, platform: "node", target: "node22", sourcemap: false, logLevel: "info" };

/**
 * Build, then put the licence of every package from node_modules bundled into the file at its top
 * (after a hashbang): their licences (diff's BSD-3-Clause) ask for their notice in every copy, and
 * the CLI is published as this one file.
 */
async function build(options) {
  const { metafile } = await esbuild({ ...options, metafile: true });
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const m = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (m && !packages.has(m[1])) packages.set(m[1], m[1]);
  }
  const notices = [...packages.keys()].sort().flatMap((dir) => {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    if (!file) throw new Error(`${pkg.name} has no licence file to bundle with it`);
    return [`${pkg.name} ${pkg.version} (${pkg.license})`, "", readFileSync(join(dir, file), "utf8").trim(), ""];
  });
  if (!notices.length) return;
  const comment = `/*!\n * Third-party software bundled in this file:\n *\n${notices
    .join("\n")
    .split("\n")
    .map((l) => ` * ${l}`.trimEnd())
    .join("\n")
    .replaceAll("*/", "* /")}\n */\n`;
  const out = options.outfile;
  if (!existsSync(dirname(out))) return;
  const code = readFileSync(out, "utf8");
  const bang = code.startsWith("#!") ? code.slice(0, code.indexOf("\n") + 1) : "";
  writeFileSync(out, bang + comment + code.slice(bang.length));
}

await build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.js", format: "cjs", external: ["vscode"] });
await build({ ...common, entryPoints: ["../cli/src/index.ts"], outfile: "dist/stet.mjs", format: "esm" });
// The PDF preview page's script, for the webview (a browser).
await build({ ...common, entryPoints: ["src/webview/preview.ts"], outfile: "dist/preview.js", format: "iife", platform: "browser", target: "es2022" });
// The integration test's fixture, with Stet's core bundled in, so the test needs no node_modules
// where VS Code runs (.vscodeignore keeps it out of the .vsix).
await build({ ...common, entryPoints: ["test/integration/fixture.mjs"], outfile: "dist/it-fixture.mjs", format: "esm", logLevel: "warning" });
// A local language profile with LaTeX's preview backend, for the integration test's imported-profile run.
// Built as profile authors build theirs: the profile kit is left to the Stet that imports it.
const profileKit = {
  name: "profile-kit",
  setup(b) {
    b.onResolve({ filter: /^\.\/kit\.js$/ }, () => ({ path: "@stet/profile-kit", external: true }));
  },
};
await build({
  ...common,
  entryPoints: ["test/integration/latex-profile.ts"],
  outfile: "dist/it-latex-profile.mjs",
  format: "esm",
  logLevel: "warning",
  plugins: [profileKit],
});
