/** On-disk store in `<git-common-dir>/stet/` (spec §4, §15). */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { appendFile, link, mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { configDelta, defaultConfig, mergeConfig, type StetConfig, validateConfig } from "./config.js";
import { StetError } from "./errors.js";
import { groupingDefaults, PROFILES, previewDefaults, profilesFor, projectProfiles } from "./lang/index.js";
import { addProfile, loadProjectProfiles, profileDirectory, profileModuleName, readProfile } from "./lang/load.js";
import {
  type Agent,
  type Changeset,
  compareItemIds,
  type Group,
  type Item,
  type NewEvent,
  type Note,
  STORE_SCHEMA,
  type StetEvent,
  type StoreState,
  upgradeItem,
} from "./model.js";
import { pathExists } from "./paths.js";
import { type RecordKind, recordProblem } from "./records.js";

/**
 * A held lock is refreshed every `heartbeat` ms. It counts as abandoned when its owner process is
 * gone (same machine), or when it was not refreshed for `stale` ms (owner on another machine) or
 * `liveOwner` ms (owner still running here, but hung). Waiting for it gives up after `timeout` ms.
 * Tests pass shorter ones to the `Store`.
 */
export interface LockTiming {
  heartbeat: number;
  stale: number;
  liveOwner: number;
  timeout: number;
}
export const LOCK_TIMING: Readonly<LockTiming> = Object.freeze({ heartbeat: 5_000, stale: 30_000, liveOwner: 10 * 60_000, timeout: 60_000 });

/** Whether a process with this pid exists on this machine. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code === "EPERM";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, path);
      return;
    } catch (e: any) {
      // Windows: the target may be briefly open by a reader.
      if (attempt < 20 && (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES")) await sleep(25);
      else {
        await rm(tmp, { force: true });
        throw e;
      }
    }
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

const lockContext = new AsyncLocalStorage<Store>();

/** Records written together by `Store.writeBatch`. */
export interface RecordBatch {
  deleteGroups?: string[];
  groups?: Group[];
  items?: Item[];
  changesets?: Changeset[];
  agents?: Agent[];
  notes?: Note[];
  events?: NewEvent[];
}
const BATCH_FILE = "batch.json";
/** The notes a delivery marks, as they were before (see `Store.markDelivered`). */
const DELIVERY_FILE = "delivering.json";
type BatchJournal = RecordBatch & { eventsFrom: number };

/** The file in the store's folder rewritten after records change (see `Store.signalChange`). */
export const CHANGED_FILE = "changed";

type Kind = RecordKind;

/** A record as read from disk, in today's shape (see `upgradeItem`). */
function upgrade<T>(kind: Kind, v: T): T {
  return kind === "items" ? (upgradeItem(v as unknown as Item) as T) : v;
}

/** A record Stet can't use: said where, so that it can be restored or removed. */
const damaged = (file: string, why: string) =>
  new StetError(`Stet's record ${file} is damaged (${why}). Restore it from a backup or delete it; \`stet doctor\` lists every damaged record.`);

/** Item, group, changeset and agent ids: a name, never a path. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** An imported profile's own settings (grouping, its typesetter's previews), where the config has none. */
function withProfileDefaults(cfg: StetConfig): StetConfig {
  cfg.preview = { ...previewDefaults(profilesFor(cfg)), ...cfg.preview };
  cfg.grouping = { ...groupingDefaults(profilesFor(cfg)), ...cfg.grouping };
  return cfg;
}

export class Store {
  constructor(
    readonly root: string,
    private readonly timing: Readonly<LockTiming> = LOCK_TIMING,
  ) {}

  /** Record files that could not be parsed or fail their check, with why (skipped by listings; reported by `stet doctor`). */
  readonly unreadable = new Set<string>();

  get lockPath() {
    return join(this.root, "lock");
  }
  private dir(kind: Kind) {
    return join(this.root, kind);
  }

  exists() {
    return pathExists(join(this.root, "state.json"));
  }

  async init(mainBranch: string): Promise<void> {
    // Before anything is created: `stet init` on a newer store recreated missing folders, then refused.
    await this.requireKnownFormat();
    for (const d of ["agents", "changesets", "groups", "items", "notes"] as const) await mkdir(this.dir(d), { recursive: true });
    if (!(await pathExists(join(this.root, "config.json")))) await writeJsonAtomic(join(this.root, "config.json"), configDelta(defaultConfig(mainBranch)));
    if (!(await pathExists(join(this.root, "state.json")))) {
      const state: StoreState = { schema: STORE_SCHEMA, nextChangeset: 1, nextGroup: 1, nextEvent: 1, base: null };
      await writeJsonAtomic(join(this.root, "state.json"), state);
    }
    if (!(await pathExists(join(this.root, "events.jsonl")))) await writeFile(join(this.root, "events.jsonl"), "");
  }

  async config(): Promise<StetConfig> {
    const raw = await readJson<Partial<StetConfig>>(join(this.root, "config.json"));
    const cfg = mergeConfig(defaultConfig(raw?.mainBranch ?? "main"), raw ?? {});
    await loadProjectProfiles(cfg, this.root);
    return validateConfig(withProfileDefaults(cfg));
  }

  /**
   * Install a trusted profile module; `use`: make it the project's language too, in the same
   * step. Returns its id and whether the project's language changed.
   */
  async installProfile(source: Buffer, label: string, opts: { use?: boolean } = {}): Promise<{ id: string; languageChanged: boolean }> {
    const name = profileModuleName(source);
    return this.withLock(async () => {
      const raw = await readJson<Partial<StetConfig>>(join(this.root, "config.json"));
      const cfg = mergeConfig(defaultConfig(raw?.mainBranch ?? "main"), raw ?? {});
      const existing = cfg.profileModules ?? [];
      const same = Array.isArray(existing) ? existing.indexOf(name) : -1;
      if (same >= 0) cfg.profileModules = existing.filter((entry) => entry !== name);
      await loadProjectProfiles(cfg, this.root);
      const profile = await readProfile(source, label);
      const profiles = [...profilesFor(cfg)];
      const old = profiles.findIndex((entry, index) => index >= PROFILES.length && entry.id === profile.id);
      if (old >= 0) {
        profiles.splice(old, 1);
        cfg.profileModules?.splice(old - PROFILES.length, 1);
      }
      addProfile(cfg, profiles, profile);
      cfg[projectProfiles] = profiles;
      withProfileDefaults(cfg);
      const languageChanged = !!opts.use && cfg.language !== profile.id;
      if (opts.use) {
        // Only a profile with examples for agents can be the project's language.
        if (!profile.agentTerms) throw new StetError(`${profile.name} can't be the project's language: its profile has no agentTerms. Nothing was installed.`);
        cfg.language = profile.id;
      }
      const installed = [...(cfg.profileModules ?? [])];
      installed.splice(same >= 0 ? same : old >= 0 ? old - PROFILES.length : installed.length, 0, name);
      cfg.profileModules = installed;
      validateConfig(cfg);

      const directory = await profileDirectory(this.root, true);
      const destination = join(directory, name);
      const temporary = join(directory, `.${randomUUID()}.tmp`);
      await this.fence("installing a profile");
      try {
        await writeFile(temporary, source, { flag: "wx" });
        await rename(temporary, destination);
      } finally {
        await rm(temporary, { force: true });
      }
      await this.saveConfig(cfg);
      return { id: profile.id, languageChanged };
    });
  }

  async saveConfig(cfg: StetConfig): Promise<void> {
    await this.fence("saving the config");
    await writeJsonAtomic(join(this.root, "config.json"), configDelta(cfg));
  }

  async state(): Promise<StoreState> {
    const s = await readJson<StoreState>(join(this.root, "state.json"));
    if (!s) throw new Error("Stet is not initialized in this repository (run `stet init`).");
    return s;
  }
  async saveState(s: StoreState) {
    await this.fence("saving the state");
    return writeJsonAtomic(join(this.root, "state.json"), s);
  }

  /**
   * Run `fn` holding the store lock. Re-entrant within the same async call chain.
   *
   * The lock file names its owner (host, pid, random token). While held, the owner refreshes the
   * file's time every few seconds, so a long operation is never mistaken for an abandoned one.
   * A lock is taken over only if its owner process is gone (same host) or its heartbeat stopped;
   * the takeover renames that exact file away first, so two waiters cannot both take it.
   * The owner removes the lock only if it still holds its token.
   */
  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    if (lockContext.getStore() === this) return fn();
    const token = randomUUID();
    const started = Date.now();
    const owner = JSON.stringify({ pid: process.pid, host: hostname(), token, at: Date.now() });
    for (;;) {
      try {
        await this.createLock(owner, token);
        break;
      } catch (e: any) {
        if (e.code !== "EEXIST" && e.code !== "EPERM") throw e;
        if (await this.takeOverIfAbandoned()) continue;
        if (Date.now() - started > this.timing.timeout) throw new Error(`Timed out waiting for the Stet lock (${this.lockPath}).`);
        await sleep(30 + Math.random() * 70);
      }
    }
    const beat = setInterval(() => {
      const t = new Date();
      utimes(this.lockPath, t, t).catch(() => undefined);
    }, this.timing.heartbeat);
    beat.unref();
    this.session = new Map();
    this.checked = new Set();
    this.token = token;
    this.wrote = false;
    try {
      await this.requireKnownFormat();
      return await lockContext.run(this, async () => {
        await this.finishBatch();
        await this.undoDelivery();
        return fn();
      });
    } finally {
      // One signal per operation that changed records, while the lock is still held.
      if (this.wrote) await this.signalChange();
      // What this operation read and wrote is what is on disk now: nobody else could write while it
      // held the lock. Kept for the next operation (it would read every record again otherwise).
      const session = this.session;
      if (session?.size && (await readJson<{ token?: string }>(this.lockPath).catch(() => null))?.token === token) {
        for (const [kind, records] of session) {
          const key = await this.diskKey(kind);
          if (key !== null) this.shared.set(kind, { key, records });
        }
      }
      this.session = null;
      this.token = null;
      clearInterval(beat);
      const cur = await readJson<{ token?: string }>(this.lockPath).catch(() => null);
      if (cur?.token === token) await rm(this.lockPath, { force: true });
    }
  }

  /**
   * Every write happens under the lock: refuse to take part in one on a store a newer Stet has
   * changed the format of. An older Stet would write records the newer one can't read, or drop
   * what it doesn't know (the bundled CLI, the copy agents run, a colleague's older extension).
   */
  async requireKnownFormat(): Promise<void> {
    const schema = (await readJson<Partial<StoreState>>(join(this.root, "state.json")).catch(() => null))?.schema;
    if (typeof schema === "number" && schema > STORE_SCHEMA)
      throw new StetError(
        `This project's Stet records (${this.root}) were written by a newer version of Stet (store format ${schema}; this one knows ${STORE_SCHEMA}). ` +
          "Update Stet (the VS Code extension, or the stet command) before changing anything here; nothing was written.",
      );
  }

  /**
   * Create the lock file with its owner in it, failing (EEXIST) if it exists. The owner is written
   * to a file of its own first, which is then linked as the lock: the lock appears whole or not at
   * all. Created empty and then written, a process stopped in between (a window reloaded, a
   * command killed) left an empty lock that named no owner, which nobody took over. Where links aren't possible, it is created and written as before.
   */
  private async createLock(owner: string, token: string): Promise<void> {
    const tmp = `${this.lockPath}.${token}.new`;
    await writeFile(tmp, owner);
    try {
      await link(tmp, this.lockPath);
    } catch (e: any) {
      if (e.code === "EEXIST") throw e;
      const fh = await open(this.lockPath, "wx");
      await fh.writeFile(owner);
      await fh.close();
    } finally {
      await rm(tmp, { force: true });
    }
  }

  /** Remove the lock if its owner is gone. Returns true if it was removed. */
  private async takeOverIfAbandoned(): Promise<boolean> {
    let mtime: number;
    try {
      mtime = (await stat(this.lockPath)).mtimeMs;
    } catch {
      return false; // released meanwhile: just retry
    }
    // A lock that doesn't say whose it is (empty, or cut short) counts as another machine's: taken
    // over once it is older than `stale`. Its owner, if any, would have written it in milliseconds.
    const info = await readJson<{ pid?: number; host?: string; token?: string }>(this.lockPath).catch(() => null);
    const age = Date.now() - mtime;
    const here = !!info?.pid && info.host === hostname();
    const alive = here && processAlive(info!.pid!);
    // A live owner here keeps its lock unless it has been silent for very long (hung).
    const abandoned = here ? !alive || age > this.timing.liveOwner : age > this.timing.stale;
    if (!abandoned) return false;
    // Move exactly this lock file away; if someone else was faster, the rename fails or moves a
    // newer lock, which we then put back.
    const aside = `${this.lockPath}.${randomUUID()}.stale`;
    try {
      await rename(this.lockPath, aside);
    } catch {
      return false;
    }
    const moved = await readJson<{ token?: string }>(aside).catch(() => null);
    // Not the lock looked at (a new one appeared meanwhile): put it back.
    if ((moved?.token ?? null) !== (info?.token ?? null)) {
      await rename(aside, this.lockPath).catch(() => undefined);
      return false;
    }
    await rm(aside, { force: true });
    return true;
  }

  /** Token of the lock this process holds (null when not holding it). */
  private token: string | null = null;

  /** Whether the running operation holds this store's lock (is inside `withLock`). */
  get locked(): boolean {
    return lockContext.getStore() === this && !!this.token;
  }

  /**
   * Throw unless the running operation holds the lock: a write outside it could interleave with
   * another process's operation, and nothing else would notice. A mistake in Stet, not the user's.
   */
  assertLocked(what: string): void {
    if (!this.locked) throw new Error(`Internal error: ${what} outside the Stet lock (run it inside withLock).`);
  }

  /**
   * Fencing: before writing, make sure this process still holds the lock. A process whose lock was
   * taken over (after hanging for long) must not keep writing next to the new owner.
   */
  async fence(what = "a write"): Promise<void> {
    this.assertLocked(what);
    const cur = await readJson<{ token?: string }>(this.lockPath).catch(() => null);
    if (cur?.token !== this.token)
      throw new StetError("Stet lost its lock to another process (this one was unresponsive for too long); nothing more was written. Please try again.");
  }

  /** Allocate sequential ids. */
  async allocate(kind: "changeset" | "group" | "note", n = 1): Promise<string[]> {
    this.assertLocked("allocating ids");
    const s = await this.state();
    const key = kind === "changeset" ? "nextChangeset" : kind === "group" ? "nextGroup" : "nextNote";
    const prefix = kind === "changeset" ? "C" : kind === "group" ? "G" : "N";
    const next = s[key] ?? 1;
    const ids = Array.from({ length: n }, (_, i) => `${prefix}${next + i}`);
    s[key] = next + n;
    await this.saveState(s);
    return ids;
  }

  /**
   * Records cached for the operation that holds the lock: nobody else can write the store then,
   * so each kind is read from disk at most once per operation instead of on every lookup.
   * Callers get copies and may change them freely; writes go to disk and to the cache.
   */
  private session: Map<Kind, Map<string, unknown>> | null = null;

  private cached(kind: Kind): Map<string, unknown> | null {
    return lockContext.getStore() === this && this.session ? (this.session.get(kind) ?? null) : null;
  }

  private async getOne<T>(kind: Kind, id: string): Promise<T | null> {
    // Ids come from agents (MCP arguments): never let one name a path.
    if (!SAFE_ID.test(id)) return null;
    const c = this.cached(kind) ?? (await this.keptForSession(kind));
    if (c) return c.has(id) ? structuredClone(c.get(id) as T) : null;
    const file = join(this.dir(kind), `${id}.json`);
    let v: T | null;
    try {
      v = await readJson<T>(file);
    } catch (e: any) {
      throw damaged(file, e.message);
    }
    if (v === null) return null;
    const problem = recordProblem(kind, v);
    if (problem) throw damaged(file, problem);
    return upgrade(kind, v);
  }

  /**
   * Records read before, kept between operations while the store doesn't change: the panel
   * reloads after every decision, and each reload read every record of the history (1,200 items:
   * 70 ms). Keyed by what changes with every write: the kind's folder's times (each record is
   * written by renaming a new file into it) and the store's `changed` stamp.
   */
  private shared = new Map<Kind, { key: string; records: Map<string, unknown> }>();

  private async diskKey(kind: Kind): Promise<string | null> {
    try {
      const [dir, changed] = await Promise.all([stat(this.dir(kind), { bigint: true }), readFile(join(this.root, CHANGED_FILE), "utf8").catch(() => "")]);
      return `${dir.mtimeNs}:${dir.ctimeNs}:${changed.trim()}`;
    } catch {
      return null; // no folder yet
    }
  }

  /**
   * In an operation holding the lock: the records kept from before, if they are still what is on
   * disk (checked once per operation and kind), as the operation's own. Updating a group of 1,200
   * changes read each of them from disk.
   */
  private async keptForSession(kind: Kind): Promise<Map<string, unknown> | null> {
    if (lockContext.getStore() !== this || !this.session || this.checked.has(kind)) return null;
    this.checked.add(kind);
    const kept = this.shared.get(kind);
    if (!kept || kept.key !== (await this.diskKey(kind))) return null;
    // Another call may have read them meanwhile.
    if (!this.session.has(kind)) this.session.set(kind, kept.records);
    return this.session.get(kind)!;
  }

  /** Kinds `keptForSession` checked in this operation. */
  private checked = new Set<Kind>();

  private async list<T>(kind: Kind): Promise<T[]> {
    let records = this.cached(kind) as Map<string, T> | null;
    // Taken before reading: a write while reading changes it, so the next read reads again.
    const key = records ? null : await this.diskKey(kind);
    const kept = key !== null ? this.shared.get(kind) : undefined;
    if (!records && kept?.key === key) {
      records = kept.records as Map<string, T>;
      if (lockContext.getStore() === this && this.session) this.session.set(kind, records);
    }
    if (!records) {
      records = new Map();
      let names: string[] = [];
      try {
        names = await readdir(this.dir(kind));
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e; // no folder: none yet (stores made before notes existed)
      }
      // Read in parallel batches (bounded, so large stores don't run out of file handles).
      const files = names.filter((n) => n.endsWith(".json")).map((n) => join(this.dir(kind), n));
      for (let i = 0; i < files.length; i += 64) {
        const batch = await Promise.all(
          files.slice(i, i + 64).map(async (f) => {
            // A damaged file is skipped rather than failing every listing.
            const v = await readJson<T>(f).catch((e) => {
              this.unreadable.add(`${f} (${e.message})`);
              return null;
            });
            const problem = v === null ? null : recordProblem(kind, v);
            if (problem) this.unreadable.add(`${f} (${problem})`);
            return problem ? null : v;
          }),
        );
        for (const v of batch) if (v) records.set((v as any).id, upgrade(kind, v));
      }
      if (lockContext.getStore() === this && this.session) this.session.set(kind, records);
      if (key !== null) this.shared.set(kind, { key, records });
    }
    return [...records.values()].map((v) => structuredClone(v)).sort((a, b) => byId(String((a as any).id), String((b as any).id)));
  }

  private async put(kind: Kind, v: { id: string }) {
    if (!SAFE_ID.test(v.id)) throw new Error(`Invalid id '${v.id}'.`);
    if (this.pending) {
      // Read first: the records as this operation sees them, its own over those on disk.
      if (!this.cached(kind)) await this.list(kind);
      this.pending[kind].set(v.id, structuredClone(v));
      this.remember(kind, (records) => records.set(v.id, structuredClone(v)));
      if (kind === "groups") this.pending.deletedGroups.delete(v.id);
      return;
    }
    await this.fence(`writing ${kind}`);
    // Stores made before a kind existed (notes) get its folder on first write.
    if (kind === "notes") await mkdir(this.dir(kind), { recursive: true });
    await writeJsonAtomic(join(this.dir(kind), `${v.id}.json`), v);
    this.remember(kind, (records) => records.set(v.id, structuredClone(v)));
    this.wrote = true;
  }

  /** Change the running operation's view of a kind's records; the ones kept for later are read again. */
  private remember(kind: Kind, change: (records: Map<string, unknown>) => void) {
    this.shared.delete(kind);
    const records = this.cached(kind);
    if (records) change(records);
    if (kind === "items") this.itemsView = null;
  }

  /** For what writes files that depend on the records being on disk. */
  assertNotTogether(what: string): void {
    if (this.pending) throw new Error(`Internal error: ${what} inside \`together\`, before its records are.`);
  }

  /** What the operation inside `together` has written so far, or null. */
  private pending: (Record<Kind, Map<string, unknown>> & { deletedGroups: Set<string>; events: NewEvent[] }) | null = null;

  /**
   * Everything `fn` writes (records and events) as one step, `writeBatch`: an interruption leaves
   * all of it or none, and a failure in `fn` none. A decision written record by record and stopped
   * between a change and its event was never told to the agent, and its group kept the state it had
   * (testing audit cdb7007). Reads in `fn` see what it wrote. Only for records: what `fn` does to
   * other files isn't taken back.
   */
  async together<T>(fn: () => Promise<T>): Promise<T> {
    this.assertLocked("writing records together");
    if (this.pending) return fn();
    const pending = (this.pending = {
      items: new Map(),
      groups: new Map(),
      changesets: new Map(),
      agents: new Map(),
      notes: new Map(),
      deletedGroups: new Set(),
      events: [],
    });
    const kinds = ["items", "groups", "changesets", "agents", "notes"] as const;
    try {
      const out = await fn();
      this.pending = null;
      const batch: RecordBatch = {};
      for (const kind of kinds) if (pending[kind].size) (batch[kind] as unknown[]) = [...pending[kind].values()];
      if (pending.deletedGroups.size) batch.deleteGroups = [...pending.deletedGroups];
      if (pending.events.length) batch.events = pending.events;
      if (Object.keys(batch).length) await this.writeBatch(batch);
      return out;
    } catch (e) {
      // Read again: what it wrote may exist only in this operation's view.
      for (const kind of kinds) if (pending[kind].size || (kind === "groups" && pending.deletedGroups.size)) this.forget(kind);
      throw e;
    } finally {
      this.pending = null;
    }
  }

  /** `withLock` and `together`: an operation that only writes records. */
  step<T>(fn: () => Promise<T>): Promise<T> {
    return this.withLock(() => this.together(fn));
  }

  private forget(kind: Kind) {
    this.shared.delete(kind);
    this.session?.delete(kind);
    if (kind === "items") this.itemsView = null;
  }

  private itemsView: { records: Map<string, unknown>; list: readonly Item[] } | null = null;

  /**
   * The items, shared and not copied: for lookups repeated many times in one locked operation,
   * which must not change them. `items()` copies every record on every call: locating the other
   * 750 changes of a file during an accept took 4 s. Outside the
   * lock, the same as `items()`.
   */
  async itemsReadOnly(): Promise<readonly Item[]> {
    if (!this.cached("items")) {
      const fresh = await this.items();
      if (!this.cached("items")) return fresh;
    }
    const records = this.cached("items")!;
    if (this.itemsView?.records !== records) this.itemsView = null;
    if (!this.itemsView) {
      const list = ([...records.values()] as Item[]).sort((a, b) => byId(a.id, b.id));
      this.itemsView = { records, list };
    }
    return this.itemsView.list;
  }

  /** Whether the operation holding the lock wrote a record: `withLock` then signals it once (see `signalChange`). */
  private wrote = false;

  /**
   * Rewrite `changed` in the store's folder: a record (item, group, changeset, agent, note) was
   * written or removed. Watchers of the folder (the VS Code panel) see the records' own files
   * only in subfolders, and not every operation appends an event (merging
   * changes into one, removing a group).
   */
  private async signalChange() {
    // Different at every write, also two in one millisecond: readers key their records on it.
    await writeFile(join(this.root, CHANGED_FILE), `${Date.now()} ${randomUUID()}\n`).catch(() => undefined);
  }

  getAgent = (id: string) => this.getOne<Agent>("agents", id);
  getItem = (id: string) => this.getOne<Item>("items", id);
  getChangeset = (id: string) => this.getOne<Changeset>("changesets", id);
  getGroup = (id: string) => this.getOne<Group>("groups", id);
  agents = () => this.list<Agent>("agents");
  items = () => this.list<Item>("items");
  changesets = () => this.list<Changeset>("changesets");
  groups = () => this.list<Group>("groups");
  getNote = (id: string) => this.getOne<Note>("notes", id);
  notes = () => this.list<Note>("notes");
  putNote = (v: Note) => this.put("notes", v);
  putAgent = (v: Agent) => this.put("agents", v);
  putItem = (v: Item) => this.put("items", v);
  putChangeset = (v: Changeset) => this.put("changesets", v);
  putGroup = (v: Group) => this.put("groups", v);
  deleteGroup = async (id: string) => {
    if (this.pending) {
      if (!this.cached("groups")) await this.list("groups");
      this.pending.groups.delete(id);
      this.pending.deletedGroups.add(id);
      this.remember("groups", (records) => records.delete(id));
      return;
    }
    await this.fence("removing a group");
    await rm(join(this.dir("groups"), `${id}.json`), { force: true });
    this.remember("groups", (records) => records.delete(id));
    this.wrote = true;
  };

  /**
   * Write records of one operation as one step: a record of all of them is written first, then
   * each; an interruption is finished by the next operation (`finishBatch`). A submit cut off
   * between its records left a change without its round, and a retry made a second round for
   * the rest (bug hunt v0.22.1, P1).
   */
  async writeBatch(b: RecordBatch): Promise<void> {
    this.assertNotTogether("a batch written");
    await this.fence("writing records");
    const journal: BatchJournal = { ...b, eventsFrom: (await this.state()).nextEvent };
    await writeJsonAtomic(join(this.root, BATCH_FILE), journal);
    await this.applyBatch(journal);
    await rm(join(this.root, BATCH_FILE), { force: true });
  }

  /**
   * Record `notes` as delivered (their `deliveredAt` set), all or none: a failure part way puts
   * back those written, at once or, if that fails too, at the next operation. A sync stopped
   * between two notes had marked the first delivered without handing it over, and it was never
   * handed over (bug hunt v0.22.2). Call as the last write before handing them over.
   */
  async markDelivered(notes: Note[]): Promise<void> {
    if (!notes.length) return;
    await this.fence("recording notes as delivered");
    const before = await Promise.all(notes.map(async (n) => (await this.getNote(n.id)) ?? { ...n, deliveredAt: null }));
    await writeJsonAtomic(join(this.root, DELIVERY_FILE), before);
    try {
      for (const n of notes) await this.putNote(n);
    } catch (e) {
      await this.undoDelivery().catch(() => undefined);
      throw e;
    }
    await rm(join(this.root, DELIVERY_FILE), { force: true });
  }

  /** Put back the notes of a delivery that was cut off (see `markDelivered`): they are handed over again. */
  private async undoDelivery(): Promise<void> {
    let before: Note[];
    try {
      before = JSON.parse(await readFile(join(this.root, DELIVERY_FILE), "utf8"));
    } catch (e: any) {
      if (e.code === "ENOENT") return;
      // Unreadable: the notes stay as they are (some marked delivered); never block the store.
      await rm(join(this.root, DELIVERY_FILE), { force: true });
      return;
    }
    for (const n of before) {
      const cur = await this.getNote(n.id);
      // Only the delivery is undone: comments or a resolution since are kept.
      if (cur) await this.putNote({ ...cur, deliveredAt: n.deliveredAt });
    }
    await rm(join(this.root, DELIVERY_FILE), { force: true });
  }

  /** Finish a batch an interrupted operation left (see `writeBatch`); its events are added once. */
  private async finishBatch(): Promise<void> {
    let j: BatchJournal;
    try {
      j = JSON.parse(await readFile(join(this.root, BATCH_FILE), "utf8"));
    } catch (e: any) {
      if (e.code === "ENOENT") return;
      throw new StetError(
        `An operation was interrupted, and Stet can't read its record (${join(this.root, BATCH_FILE)}: ${e.message}), so it can't finish it. ` +
          "Run `stet doctor`; deleting that file leaves the operation half done.",
      );
    }
    await this.applyBatch(j);
    await rm(join(this.root, BATCH_FILE), { force: true });
  }

  private async applyBatch(j: BatchJournal): Promise<void> {
    for (const id of j.deleteGroups ?? []) await this.deleteGroup(id);
    for (const g of j.groups ?? []) await this.putGroup(g);
    for (const it of j.items ?? []) await this.putItem(it);
    for (const c of j.changesets ?? []) await this.putChangeset(c);
    for (const a of j.agents ?? []) await this.putAgent(a);
    for (const n of j.notes ?? []) await this.putNote(n);
    const have = new Set((await this.events(j.eventsFrom - 1)).map((e) => e.seq));
    for (const [k, e] of (j.events ?? []).entries()) {
      const seq = j.eventsFrom + k;
      if (have.has(seq)) continue;
      const s = await this.state();
      // Appended with the number it was given, so a retry can tell it was.
      if (s.nextEvent > seq) {
        await appendFile(join(this.root, "events.jsonl"), JSON.stringify({ seq, at: new Date().toISOString(), ...e }) + "\n", "utf8");
        this.wrote = true;
      } else await this.appendEvent(e);
    }
  }

  /** Append an event. */
  async appendEvent(e: NewEvent): Promise<StetEvent> {
    this.assertLocked("appending an event");
    const s = await this.state();
    if (this.pending) {
      this.pending.events.push(structuredClone(e));
      return { seq: s.nextEvent + this.pending.events.length - 1, at: new Date().toISOString(), ...e };
    }
    const ev: StetEvent = { seq: s.nextEvent, at: new Date().toISOString(), ...e };
    s.nextEvent++;
    await this.saveState(s);
    await appendFile(join(this.root, "events.jsonl"), JSON.stringify(ev) + "\n", "utf8");
    return ev;
  }

  /** Parsed events so far; the log is append-only, so later calls only parse what was added. */
  private eventCache: { bytes: number; events: StetEvent[] } = { bytes: 0, events: [] };

  async events(since = 0): Promise<StetEvent[]> {
    let fh: Awaited<ReturnType<typeof open>>;
    try {
      fh = await open(join(this.root, "events.jsonl"), "r");
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    try {
      const size = (await fh.stat()).size;
      if (size < this.eventCache.bytes) this.eventCache = { bytes: 0, events: [] }; // replaced: start over
      if (size > this.eventCache.bytes) {
        const buf = Buffer.alloc(size - this.eventCache.bytes);
        await fh.read(buf, 0, buf.length, this.eventCache.bytes);
        // Only complete lines; a line still being appended is read next time.
        const complete = buf.lastIndexOf(10) + 1;
        for (const line of buf.subarray(0, complete).toString("utf8").split("\n")) {
          if (!line.trim()) continue;
          try {
            this.eventCache.events.push(JSON.parse(line) as StetEvent);
          } catch {
            /* a damaged line: skip it */
          }
        }
        this.eventCache.bytes += complete;
      }
    } finally {
      await fh.close();
    }
    return this.eventCache.events.filter((e) => e.seq > since);
  }
}

/**
 * Order of records by id: items by round and number (1.2 before 1.10: as decimals, 1.10 was 1.1), the others (C3, G12, N4) by their number.
 */
export function byId(a: string, b: string): number {
  if (/^\d+\.\d+$/.test(a) && /^\d+\.\d+$/.test(b)) return compareItemIds(a, b);
  const num = (x: string) => Number(x.replace(/^\D+/, "")) || 0;
  return num(a) - num(b) || a.localeCompare(b);
}
