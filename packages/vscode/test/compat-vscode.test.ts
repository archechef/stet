/**
 * The extension's settings and command ids, pinned for 1.x (README, *Compatibility*): users
 * write them in settings.json and keybindings.json. Every setting keeps its type and the values
 * its enum allows; every command id stays. Additions pass (see `core/test/compat.ts`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import { expectBaseline } from "../../core/test/compat.js";

const here = __dirname;
const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
const BASELINE = join(here, "fixtures", "vscode-1x.json");

describe("the extension's settings and commands, pinned for 1.x", () => {
  it("keeps every setting (its type and enum values), command id and view id", () => {
    const c = pkg.contributes;
    const config = (Array.isArray(c.configuration) ? c.configuration : [c.configuration]).flatMap((s: any) => Object.entries(s.properties ?? {}));
    const settings = config.flatMap(([key, p]: [string, any]) => [
      `${key}: ${[p.type].flat().join("|")}`,
      ...(p.enum ?? []).map((v: unknown) => `${key} = ${JSON.stringify(v)}`),
    ]);
    const commands = c.commands.map((x: { command: string }) => x.command);
    const views = Object.values(c.views ?? {}).flatMap((vs: any) => vs.map((v: { id: string }) => v.id));
    expectBaseline(BASELINE, { settings, commands, views, publisher: [`${pkg.publisher}.${pkg.name}`] });
  });
});
