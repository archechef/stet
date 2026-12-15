/**
 * Loaded into the CLI before anything else (`node --require`, see `crash-points.ts`): counts what it
 * writes in the project (files, and git commands that write), and kills it with SIGKILL right before
 * write number STET_CRASH_AT. Every write is logged to STET_CRASH_LOG, so a test knows how many there are.
 */
const fs = require("node:fs");
const childProcess = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const { resolve, sep } = require("node:path");

const at = Number(process.env.STET_CRASH_AT);
const root = process.env.STET_CRASH_ROOT;
const append = fs.appendFileSync;
let n = 0;

function write(what, target) {
  const path = resolve(String(target));
  if (path !== root && !path.startsWith(root + sep)) return;
  n++;
  append(process.env.STET_CRASH_LOG, `${what} ${path.slice(root.length + 1)}\n`);
  if (n === at) process.kill(process.pid, "SIGKILL");
}

const p = fs.promises;
// The path written: the first argument, or the second (what is made from the first).
for (const [name, k] of Object.entries({
  writeFile: 0,
  appendFile: 0,
  rm: 0,
  rmdir: 0,
  unlink: 0,
  mkdir: 0,
  rename: 1,
  link: 1,
  symlink: 1,
  copyFile: 1,
  cp: 1,
  chmod: 0,
})) {
  const real = p[name];
  p[name] = function (...args) {
    // A handle from `open` is counted there; making a folder that is there writes nothing.
    if ((typeof args[k] === "string" || args[k] instanceof URL) && !(name === "mkdir" && fs.existsSync(args[k]))) write(name, args[k]);
    return real.apply(this, args);
  };
}
const open = p.open;
p.open = async function (path, flags = "r", ...rest) {
  const { O_WRONLY, O_RDWR } = fs.constants;
  const writes = typeof flags === "number" ? (flags & (O_WRONLY | O_RDWR)) !== 0 : /[wa+]/.test(flags);
  if (!writes) return open.call(this, path, flags, ...rest);
  write("open", path);
  const handle = await open.call(this, path, flags, ...rest);
  for (const name of ["writeFile", "write", "appendFile"]) {
    const real = handle[name];
    handle[name] = function (...args) {
      write(`handle.${name}`, path);
      return real.apply(this, args);
    };
  }
  return handle;
};

const GIT_WRITES = new Set([
  "add",
  "checkout",
  "checkout-index",
  "commit",
  "commit-tree",
  "hash-object",
  "read-tree",
  "reset",
  "rm",
  "update-index",
  "update-ref",
  "symbolic-ref",
  "worktree",
  "write-tree",
]);
for (const name of ["spawn", "execFile"]) {
  const real = childProcess[name];
  const counted = function (file, args, ...rest) {
    const command = file === "git" && Array.isArray(args) ? args.find((a) => GIT_WRITES.has(a)) : undefined;
    if (command) write(`git ${command}`, root);
    return real.call(this, file, args, ...rest);
  };
  // `promisify(execFile)` gives { stdout, stderr } through this.
  const custom = require("node:util").promisify.custom;
  if (real[custom]) {
    const realAsync = real[custom];
    counted[custom] = (file, args, ...rest) => {
      const command = file === "git" && Array.isArray(args) ? args.find((a) => GIT_WRITES.has(a)) : undefined;
      if (command) write(`git ${command}`, root);
      return realAsync(file, args, ...rest);
    };
  }
  childProcess[name] = counted;
}
syncBuiltinESMExports();
