import { spawnSync } from "node:child_process";

export function requireRenderers(missing: string[]): void {
  if (process.env.STET_REQUIRE_RENDERERS === "1" && missing.length) {
    throw new Error(`STET_REQUIRE_RENDERERS is set, but the test toolchain is missing: ${missing.join(", ")}.`);
  }
}

export const hasTypst = spawnSync("typst", ["--version"], { stdio: "ignore" }).status === 0;
