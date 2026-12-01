/**
 * PDF previews of a change (spec §14): the region of the compiled paper where a change lands,
 * before and after. What compiles the document, and how a change is found on its pages, is the
 * language's typesetter (`Typesetter`, LaTeX's in `lang/latex-preview.ts`). The rest is here:
 * this file holds the settings, what previews need and how their programs run (isolation);
 * `builder.ts` the build cache and pages; `words.ts` the words on them.
 *
 * Compiling a proposal runs TeX on text an agent wrote, and TeX is a programming language. TeX's
 * own restrictions stop shell escape and writing outside the build folder, but not reading:
 * `\input{/etc/passwd}` or `\input{../../.ssh/id_ed25519}` puts the file into the PDF whatever
 * `openin_any` says (tested with TeX Live 2026). So:
 * - every program that touches the build (latexmk, TeX, BibTeX/Biber, SyncTeX, the PDF tools)
 *   runs in a rootless Podman container: no network, read-only system, no privileges, and only
 *   the build folder (read-write), TeX Live and the user's ~/texmf (read-only) mounted. There is
 *   nothing of the user's to read;
 * - shell escape is off, writes are restricted (`openout_any=p`), and latexmk ignores every rc
 *   file (they are Perl code);
 * - the project is exported with symbolic links as plain files, so no link leads out of it;
 * - without a container, previews are off unless the user chooses `isolation: "process"`, and
 *   then Stet says that TeX can read every file the user can.
 *
 * Previews are optional: without TeX (or the image), `previewStatus` says what is missing and
 * everything else in Stet works as before.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative } from "node:path";
import type { Typesetter } from "../lang/profile.js";

export const PREVIEW_ISOLATIONS = ["auto", "container", "process"] as const;

export interface PreviewConfig {
  enabled: boolean;
  /** The document to compile, relative to the project; null: detected (`main.tex`, else the one top-level document). */
  rootFile: string | null;
  /**
   * `auto`, or one of the typesetter's `engines`. LaTeX's `auto`: from a `% !TEX program =` line,
   * else LuaLaTeX with fontspec/unicode-math, else pdfLaTeX.
   */
  engine: string;
  /**
   * `container` (what `auto` means): builds in a Podman container. `process`: as a normal process,
   * where TeX can read every file you can; only on your explicit choice.
   */
  isolation: (typeof PREVIEW_ISOLATIONS)[number];
  /** The container image with the typesetter's tools (LaTeX: Perl and the PDF tools, for the user's own TeX; `stet preview setup` builds it). */
  image: string;
  /** Seconds a build may take before it is stopped. */
  timeout: number;
  /** A typesetter's own settings (LaTeX's `tex`, `texImage`, …): it gives their defaults and checks them (`Typesetter.settings`). */
  [setting: string]: unknown;
}

/** The settings every typesetter has; each adds its own (`Typesetter.settings`, merged in `defaultConfig`). */
export const DEFAULT_PREVIEW: PreviewConfig = {
  enabled: true,
  rootFile: null,
  engine: "auto",
  isolation: "auto",
  image: "localhost/stet-preview:1",
  timeout: 120,
};

export type PreviewIsolation = "container" | "process";

export interface PreviewEnv {
  /** `ready`: previews can be built; `needs-setup`: the image must be built first; `unavailable`: something is missing. */
  status: "ready" | "needs-setup" | "unavailable";
  isolation: PreviewIsolation | null;
  /** What is missing or worth knowing, in a sentence. */
  message: string;
  /** How to fix it, if there is something to do. */
  fix?: string;
  /** The tools' folder (absolute, where they run: on this machine, or in the container): first on the PATH. */
  bin?: string;
  /** Folders mounted read-only into the container: [on this machine, in the container] (LaTeX: TeX Live, ~/texmf). */
  mounts?: [string, string][];
  /** Whether Podman can limit a container's memory here (needs the cgroup memory controller). */
  memoryLimit?: boolean;
  /** The Podman program, and the image builds run in; where the tools come from (the user's own, or the image's). */
  podman?: string;
  image?: string;
  toolSource?: "host" | "image";
  /** The image with its own TeX is the small one: the extra fonts can still be added. */
  extrasAvailable?: boolean;
  /** What building the image downloads, for messages before it: "Debian with TeX Live, about 1 GB". */
  download?: string;
}

/**
 * The most output Stet keeps of one program run (stdout and stderr together). It is kept in Stet's
 * own process (VS Code's, for the extension), which the container's limits don't bound: a program
 * that writes more is stopped (release readiness 0d3e305).
 */
export const MAX_OUTPUT = 256 * 1024 * 1024;

/** Run a program (not isolated: for Podman itself and the like), with an optional timeout. */
export const runProgram = (
  cmd: string,
  args: string[],
  opts: { input?: string; timeout?: number; cwd?: string; env?: NodeJS.ProcessEnv; maxOutput?: number } = {},
) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    let stdout = "";
    let stderr = "";
    let size = 0;
    let overflow = false;
    const limit = opts.maxOutput ?? MAX_OUTPUT;
    let child: ReturnType<typeof spawn>;
    try {
      // Its own process group (POSIX), so a timeout also stops what it started (latexmk → TeX).
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (e: any) {
      return resolve({ code: -1, stdout: "", stderr: String(e?.message ?? e) });
    }
    const kill = () => {
      try {
        if (process.platform !== "win32" && child!.pid) process.kill(-child!.pid, "SIGKILL");
        else child!.kill("SIGKILL");
      } catch {
        child!.kill("SIGKILL");
      }
    };
    const timer = opts.timeout ? setTimeout(kill, opts.timeout) : undefined;
    /** Kept while under the limit; past it, the program is stopped. */
    const take = (d: Buffer, add: (t: string) => void) => {
      if (overflow) return;
      size += d.length;
      if (size > limit) {
        overflow = true;
        kill();
        return;
      }
      add(d.toString());
    };
    child.stdout!.on("data", (d: Buffer) => take(d, (t) => (stdout += t)));
    child.stderr!.on("data", (d: Buffer) => take(d, (t) => (stderr += t)));
    const tooMuch = () => (overflow ? `\n${cmd} wrote more than ${Math.round(limit / 1024 / 1024)} MB of output and was stopped.` : "");
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(e.message) + tooMuch() });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: overflow ? -1 : (code ?? -1), stdout, stderr: stderr + tooMuch() });
    });
    if (opts.input !== undefined) child.stdin!.end(opts.input);
    else child.stdin!.end();
  });

/** Absolute path of `cmd` on the PATH, or null. */
export async function which(cmd: string): Promise<string | null> {
  const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, cmd + ext.toLowerCase());
      if (existsSync(p)) return p;
      if (ext && existsSync(join(dir, cmd + ext))) return join(dir, cmd + ext);
    }
  }
  return null;
}

/** Podman: on the PATH, or where its installers put it (VS Code started from the Dock may lack those on its PATH). */
async function findPodman(): Promise<string | null> {
  if (process.platform === "win32") return null;
  const onPath = await which("podman");
  if (onPath) return onPath;
  for (const p of ["/opt/podman/bin/podman", "/opt/homebrew/bin/podman", "/usr/local/bin/podman", "/usr/bin/podman"]) if (existsSync(p)) return p;
  return null;
}

/** What previews can use here, by the document's typesetter. Never installs or downloads anything. */
export async function detectPreviewEnv(
  cfg: PreviewConfig,
  typesetter: Typesetter,
  /** `podman`: the Podman program to use, or null for none (tests: independent of what the machine has). */
  opts: { podman?: string | null } = {},
): Promise<PreviewEnv> {
  if (!cfg.enabled) return { status: "unavailable", isolation: null, message: "PDF previews are switched off (preview.enabled in .git/stet/config.json)." };
  return typesetter.detect(cfg, opts);
}

/** Build the image previews need here (the typesetter's). Downloads packages: only on the user's explicit request. */
export function setupPreviewImage(
  cfg: PreviewConfig,
  typesetter: Typesetter,
  opts: { action?: string } = {},
): Promise<{ ok: boolean; log: string; settings?: Record<string, unknown> }> {
  // `extras` too, for typesetters that know the action by its old name.
  return typesetter.setupImage(cfg, opts.action ? { action: opts.action, extras: opts.action === "extras" } : {});
}

/**
 * Podman, for builds in a container: the program and whether it can limit memory, or why it
 * can't be used. `program`: what the container keeps from the user's files ("TeX").
 */
export async function containerRuntime(opts: { podman?: string | null }, program: string): Promise<{ podman: string; memoryLimit: boolean } | PreviewEnv> {
  const trusted = `Or, for material you trust, set preview.isolation to "process" in .git/stet/config.json: ${program} can then read every file you can.`;
  const podman = opts.podman !== undefined ? opts.podman : await findPodman();
  if (!podman) {
    return {
      status: "unavailable",
      isolation: "container",
      message:
        process.platform === "win32"
          ? `PDF previews compile agents' text in a container, so ${program} can't read your files, and that isn't supported on Windows yet.`
          : `PDF previews compile agents' text in a container, so ${program} can't read your files, and Podman isn't installed.`,
      fix:
        (process.platform === "win32" ? "Use Stet in WSL2 for previews. " : "Install Podman (podman.io), then try again (in VS Code: reload the window). ") +
        trusted,
    };
  }
  // Rootless Podman on Linux with systemd, running containers here: the controllers it may use are
  // those of the user's own cgroup, and `podman version` says it runs. `podman info` says both
  // too, but takes over a second, on every command line call. With a remote service (a
  // connection, CONTAINER_HOST) `podman version` also names the server, and this machine's
  // cgroup says nothing about it: then `podman info`.
  const own = await ownCgroupControllers();
  if (own !== null) {
    const v = await runProgram(podman, ["version", "--format", "json"], { timeout: 30_000 });
    const local = v.code === 0 && localEngine(v.stdout);
    if (local) return { podman, memoryLimit: /\bmemory\b/.test(own) };
  }
  // Podman answers only while its service runs: on macOS, its Linux machine.
  const info = await runProgram(podman, ["info", "--format", "{{.Host.CgroupControllers}}"], { timeout: 30_000 });
  if (info.code !== 0) {
    return {
      status: "unavailable",
      isolation: "container",
      message: `PDF previews run in a Podman container, but Podman doesn't answer${process.platform === "darwin" ? " (its machine isn't running)" : ""}.`,
      fix:
        process.platform === "darwin"
          ? "Start it with `podman machine start` (once: `podman machine init`), then try again (in VS Code: reload the window)."
          : `Check \`podman info\`: ${oneLineOf(info.stderr)}`,
    };
  }
  return { podman, memoryLimit: /\bmemory\b/.test(info.stdout) };
}

/** Whether `podman version --format json` describes Podman running containers itself (no server). */
export function localEngine(json: string): boolean {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    return !!v && typeof v === "object" && !!v.Client && !v.Server;
  } catch {
    return false;
  }
}

/**
 * The cgroup controllers delegated to this user's systemd instance (cgroup v2), which rootless
 * Podman's containers can use; null where that isn't how this machine works (macOS, cgroup v1,
 * root, no systemd).
 */
async function ownCgroupControllers(): Promise<string | null> {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return null;
  const uid = process.getuid();
  if (uid === 0) return null;
  return readFile(`/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/cgroup.controllers`, "utf8").catch(() => null);
}

/** Builds as a normal process need Poppler's pdftoppm and pdfinfo on the PATH: why not, or null. */
export async function popplerMissing(): Promise<PreviewEnv | null> {
  if ((await which("pdftoppm")) && (await which("pdfinfo"))) return null;
  return {
    status: "unavailable",
    isolation: "process",
    message: "PDF previews need Poppler's pdftoppm and pdfinfo to show pages, and they aren't on the PATH.",
    fix: process.platform === "darwin" ? "Install Poppler (brew install poppler)." : "Install poppler-utils.",
  };
}

const oneLineOf = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200);

/** Build a container image from a Containerfile, in an empty build context. */
export async function buildImage(podman: string, tag: string, containerfile: string): Promise<{ ok: boolean; log: string }> {
  // An empty build context with just the Containerfile (podman can't read it from a Node pipe).
  const dir = await mkdtemp(join(tmpdir(), "stet-preview-image-"));
  try {
    await writeFile(join(dir, "Containerfile"), containerfile);
    const r = await runProgram(podman, ["build", "--tag", tag, "--file", join(dir, "Containerfile"), dir], { timeout: 60 * 60_000 });
    return { ok: r.code === 0, log: (r.stdout + r.stderr).trim() };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Arguments of `podman run` for one isolated command in `work`. Exported for tests. */
export function containerArgs(env: PreviewEnv, image: string, work: string, name: string, cmd: string[], extra: Record<string, string> = {}): string[] {
  const vars = { PATH: `${env.bin}:/usr/bin:/bin`, HOME: "/tmp", ...extra };
  return [
    "run",
    "--rm",
    "--name",
    name,
    // Only ever the image the user built: a missing one is an error, never a download.
    "--pull=never",
    "--network=none",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,size=256m",
    "--userns=keep-id",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    // A hostile document can loop, write or allocate until the timeout: bound what it can use.
    "--pids-limit=256",
    "--ulimit",
    "fsize=536870912:536870912",
    "--ulimit",
    "nofile=1024:1024",
    ...(env.memoryLimit ? ["--memory=2g", "--memory-swap=2g"] : []),
    ...(env.mounts ?? []).flatMap(([host, at]) => ["--volume", `${host}:${at}:ro`]),
    "--volume",
    `${work}:/work`,
    "--workdir",
    "/work",
    ...Object.entries(vars).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
    image,
    ...cmd,
  ];
}

/** Commands run in one isolated place, one after another; `close` when done. */
export interface IsolatedSession {
  /** Run `cmd` in `dir` (the session's folder, or a folder in it), as `runIsolated` would. */
  run(dir: string, cmd: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  close(): Promise<void>;
}

/**
 * The shell loop of a session's container: each line of its input is one command, quoted; its
 * output and errors go to files, then come back after a header with their exit code and sizes.
 */
const SESSION_LOOP = [
  "while IFS= read -r l; do",
  '  ( eval "$l" ) </dev/null >/tmp/.stet-out 2>/tmp/.stet-err',
  "  c=$?",
  `  printf '@@STET@@ %s %s %s\\n' "$c" "$(wc -c </tmp/.stet-out)" "$(wc -c </tmp/.stet-err)"`,
  "  cat /tmp/.stet-out /tmp/.stet-err",
  "done",
].join("\n");

/** `s` as one word for the shell. */
const shellWord = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Several commands of a build in one container, isolated exactly as `runIsolated` isolates one:
 * starting a container takes about 0.13 s, and finding a change on the page takes five commands
 * per version. Each command still has the build's timeout; one that runs over stops the container,
 * and the rest run in containers of their own. Without a container, each runs as `runIsolated` does.
 */
export function openIsolated(env: PreviewEnv, cfg: PreviewConfig, typesetter: Typesetter, work: string): IsolatedSession {
  const single: IsolatedSession = { run: (dir, cmd) => runIsolated(env, cfg, typesetter, dir, cmd), close: async () => undefined };
  if (env.isolation !== "container" || /[:,]/.test(work)) return single;
  const podman = env.podman ?? "podman";
  const name = `stet-preview-${randomBytes(6).toString("hex")}`;
  let child: ReturnType<typeof spawn> | null = null;
  let dead = false;
  let timedOut = false;
  let buf = Buffer.alloc(0);
  let waiting: ((r: { code: number; stdout: string; stderr: string } | null) => void) | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  /** The container ended: what waits for it gets null. */
  const ended = () => {
    dead = true;
    waiting?.(null);
    waiting = null;
  };
  /** Stop it (a timeout, or output it can't read). */
  const stop = () => {
    if (dead) return;
    try {
      child?.kill("SIGKILL");
    } catch {
      /* gone already */
    }
    void runProgram(podman, ["rm", "--force", "--ignore", name]);
    ended();
  };
  /** A whole answer in the buffer, taken out of it. */
  const answer = () => {
    const nl = buf.indexOf(10);
    if (nl < 0) return null;
    const m = /^@@STET@@\s+(-?\d+)\s+(\d+)\s+(\d+)$/.exec(buf.subarray(0, nl).toString("utf8").trim());
    if (!m) {
      stop();
      return null;
    }
    const [o, e] = [Number(m[2]), Number(m[3])];
    // A length past the limit is never waited for: the session is stopped, and the command runs alone.
    if (o + e > MAX_OUTPUT) {
      stop();
      return null;
    }
    if (buf.length < nl + 1 + o + e) return null;
    const out = buf.subarray(nl + 1, nl + 1 + o).toString("utf8");
    const err = buf.subarray(nl + 1 + o, nl + 1 + o + e).toString("utf8");
    buf = buf.subarray(nl + 1 + o + e);
    return { code: Number(m[1]), stdout: out, stderr: err };
  };
  const start = () => {
    try {
      // `--interactive`: the commands come on its input.
      const args = containerArgs(env, env.image ?? cfg.image, work, name, ["sh", "-c", SESSION_LOOP], typesetter.buildEnv(env, "/tmp", true));
      child = spawn(podman, [args[0]!, "--interactive", ...args.slice(1)], {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      dead = true;
      return;
    }
    child.stdout!.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > MAX_OUTPUT + 4096) return stop();
      const r = waiting && answer();
      if (r) {
        const w = waiting!;
        waiting = null;
        w(r);
      }
    });
    child.on("error", stop);
    child.on("close", ended);
    child.stdin!.on("error", stop);
  };
  const runOne = async (dir: string, cmd: string[]) => {
    const rel = relative(work, dir);
    // Outside its folder, or a word the loop can't take: a container of its own.
    if (rel.startsWith("..") || isAbsolute(rel) || cmd.some((a) => /[\n\r\0]/.test(a))) return single.run(dir, cmd);
    if (!child && !dead) start();
    if (dead) return single.run(dir, cmd);
    const line = `${rel ? `cd ${shellWord(rel.split("\\").join("/"))} && ` : ""}${cmd.map(shellWord).join(" ")}\n`;
    const got = new Promise<{ code: number; stdout: string; stderr: string } | null>((resolve) => {
      waiting = resolve;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, cfg.timeout * 1000);
    child!.stdin!.write(line);
    const r = await got;
    clearTimeout(timer);
    if (r) return r;
    // Ran over its time: as a single command reports it. The container didn't start or ended
    // otherwise: this command, and the rest, in containers of their own.
    return timedOut ? { code: -1, stdout: "", stderr: `Stopped after ${cfg.timeout} s.` } : single.run(dir, cmd);
  };
  return {
    run: (dir, cmd) => {
      const p = queue.then(() => runOne(dir, cmd));
      queue = p.catch(() => undefined);
      return p;
    },
    close: async () => {
      await queue;
      if (!child || dead) return;
      const c = child;
      const ended = new Promise<void>((r) => c.on("close", () => r()));
      c.stdin!.end();
      const t = setTimeout(stop, 10_000);
      await ended;
      clearTimeout(t);
    },
  };
}

/** Run one command of a build, isolated as configured, in `work` (paths inside it are relative). */
export async function runIsolated(
  env: PreviewEnv,
  cfg: PreviewConfig,
  typesetter: Typesetter,
  work: string,
  cmd: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const timeout = cfg.timeout * 1000;
  if (env.isolation === "container") {
    if (/[:,]/.test(work)) return { code: -1, stdout: "", stderr: `Can't mount ${work} into a container: its path contains ':' or ','.` };
    const name = `stet-preview-${randomBytes(6).toString("hex")}`;
    const podman = env.podman ?? "podman";
    const r = await runProgram(podman, containerArgs(env, env.image ?? cfg.image, work, name, cmd, typesetter.buildEnv(env, "/tmp", true)), { timeout });
    if (r.code !== 0) await runProgram(podman, ["rm", "--force", "--ignore", name]); // after a timeout
    return r;
  }
  // A normal process: the restrictions above, a private HOME, and nothing else from the environment.
  const home = join(work, "stet-home");
  await mkdir(home, { recursive: true });
  const path = [env.bin, ...(process.env.PATH ?? "").split(delimiter).filter((p) => p && p !== env.bin)].join(delimiter);
  const vars: NodeJS.ProcessEnv = { PATH: path, HOME: home, USERPROFILE: home, ...typesetter.buildEnv(env, home, false) };
  for (const k of ["SystemRoot", "TEMP", "TMP", "LANG"]) if (process.env[k]) vars[k] = process.env[k];
  return runProgram(cmd[0]!, cmd.slice(1), { cwd: work, env: vars, timeout });
}
