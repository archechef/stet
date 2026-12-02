/**
 * Before any test: the end-to-end tests run the built CLI (`packages/cli/dist`). Without it they
 * failed to run, or were skipped without a word; now the run stops and says what to do.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export default function setup(): () => void {
  const cli = fileURLToPath(new URL("./packages/cli/dist/index.js", import.meta.url));
  if (!existsSync(cli)) throw new Error(`The CLI isn't built (${cli} is missing): run \`npm run build\` first.`);
  // Git as it comes, whatever the machine's settings: required commit signing without a signer
  // failed the fixtures' commits (bug hunt v0.22.1). Inherited by the test workers and the git
  // and CLI processes they start; a test about such a setting gives it to its own repository.
  const dir = mkdtempSync(join(tmpdir(), "stet-gitconfig-"));
  writeFileSync(join(dir, "gitconfig"), "");
  process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  return () => rmSync(dir, { recursive: true, force: true });
}
