import { createReadStream } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { and, desc, eq, inArray, lt, min } from "drizzle-orm";
import { type Queryable, asSystem } from "@/db/client";
import { backupRuns, users } from "@/db/schema";
import { archiveName, buildArchive } from "./archive";
import { addDays, centralDateKey, formatDateTime } from "./time";

/**
 * The daily backup: the archive of `src/lib/archive.ts`, written to a
 * place that is separate from the app.
 *
 * The app talks to that place through one small interface, `BackupStore`,
 * as it does to the place for uploaded files. Only one store is built: a
 * folder (`BACKUP_DIR`). Where backups are really kept once the app is
 * online is decided then, with its cost, by the owner; a hosted store
 * goes behind the same three operations.
 *
 * Each try is one row of `backup_runs`, written with full access (the
 * backup acts for no signed-in person). Settings shows the last one.
 */

export interface BackupStore {
  /** Keep the archive under this name. It is there whole or not at all. */
  put(name: string, bytes: Readable): Promise<void>;
  /** The names of the archives kept. */
  list(): Promise<string[]>;
  /** Throw one archive away (an old copy, when newer ones are kept). */
  remove(name: string): Promise<void>;
}

const BACKUP_NAME = /^plant-perfect-backup-(\d{4}-\d{2}-\d{2})\.zip$/;

/** The day in a backup archive's name, or null for any other name. */
export function backupDay(name: string): string | null {
  return BACKUP_NAME.exec(name)?.[1] ?? null;
}

/** The backup store that is a folder. A folder it makes, and every archive it writes, can be opened by the app's own user only. */
export class LocalBackupStore implements BackupStore {
  constructor(readonly folder: string) {}

  private at(name: string): string {
    // (A path is only ever made from a name the app itself gives an archive.)
    if (backupDay(name) === null) throw new Error("Not a backup archive's name.");
    return path.join(this.folder, name);
  }

  async put(name: string, bytes: Readable): Promise<void> {
    // A folder the app makes is its own user's only. One that is there already is used as it is: it may
    // belong to someone else (a second disk), and changing its mode would fail there, or undo what was set up.
    const made = await mkdir(this.folder, { recursive: true, mode: 0o700 });
    if (made) await chmod(this.folder, 0o700);
    const part = `${this.at(name)}.part`;
    try {
      await pipeline(bytes, createWriteStream(part, { mode: 0o600, flush: true }));
      await rename(part, this.at(name));
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
  }

  async list(): Promise<string[]> {
    try {
      return (await readdir(this.folder)).filter((name) => backupDay(name) !== null).sort();
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ENOENT") return [];
      throw error;
    }
  }

  async remove(name: string): Promise<void> {
    await rm(this.at(name), { force: true });
  }

  /** How many bytes an archive kept here has, or null when it is not there. (For tests.) */
  async size(name: string): Promise<number | null> {
    try {
      return (await stat(this.at(name))).size;
    } catch {
      return null;
    }
  }
}

/**
 * The place for backups, or null when there is none: in production it is
 * used only when `BACKUP_DIR` is set (nothing is ever written to a folder
 * nobody chose). In development and in tests it is `BACKUP_DIR`, or
 * `.data/backups`.
 */
export function backupStore(): BackupStore | null {
  const dir = process.env.BACKUP_DIR || undefined;
  if (process.env.NODE_ENV === "production" && !dir) return null;
  // (The comment inside the call tells the build not to bundle this folder.)
  return new LocalBackupStore(path.resolve(/*turbopackIgnore: true*/ dir ?? ".data/backups"));
}

// ---------------------------------------------------------------- reasons

/** Why a backup did not work. Only these sentences are ever stored: never an error's own words, a path or data. */
export const BACKUP_PROBLEMS = {
  no_place: "no place for backups has been set up",
  not_read: "the records could not be read",
  not_written: "the copy could not be written to the place for backups",
  stopped: "it stopped part way",
} as const;

/** Archives are kept at least this many days, and never fewer than this many of them. */
export const KEEP_DAYS = 30;
const STALE_AFTER_MS = 60 * 60 * 1000;

export type BackupOutcome = "made" | "already made" | "failed";

/**
 * Throw away archives older than 30 days, but never one of the newest 30.
 * (Removing an old copy is not a delete of any record.)
 */
export async function removeOldBackups(store: BackupStore, today: string): Promise<string[]> {
  const newestFirst = (await store.list()).filter((name) => backupDay(name) !== null).sort().reverse();
  const oldest = addDays(today, -KEEP_DAYS);
  const removed: string[] = [];
  for (const name of newestFirst.slice(KEEP_DAYS)) {
    if ((backupDay(name) as string) < oldest) {
      await store.remove(name);
      removed.push(name);
    }
  }
  return removed;
}

/**
 * Make today's backup, unless today's has been made (or is being made
 * right now). Safe to call twice. It never throws: what happened is the
 * answer, and is recorded for Settings.
 */
export async function runDailyBackup(options: { now?: Date; store?: BackupStore | null } = {}): Promise<BackupOutcome> {
  const now = options.now ?? new Date();
  const day = centralDateKey(now);
  let runId: string | null = null;
  const fail = async (problem: string): Promise<BackupOutcome> => {
    if (runId) {
      await asSystem((db) =>
        db.update(backupRuns).set({ status: "failed", finishedAt: new Date(), problem }).where(and(eq(backupRuns.id, runId as string), eq(backupRuns.status, "running"))),
      ).catch(() => {});
    }
    return "failed";
  };
  try {
    runId = await asSystem(async (db) => {
      // A run that never finished (the app was stopped in the middle) would block every later one.
      await db
        .update(backupRuns)
        .set({ status: "failed", finishedAt: now, problem: BACKUP_PROBLEMS.stopped })
        .where(and(eq(backupRuns.status, "running"), lt(backupRuns.startedAt, new Date(now.getTime() - STALE_AFTER_MS))));
      // (The database keeps at most one run a day that is running or has worked: a second one adds nothing.)
      const [row] = await db.insert(backupRuns).values({ day, startedAt: now, status: "running" }).onConflictDoNothing().returning({ id: backupRuns.id });
      return row?.id ?? null;
    });
  } catch (error) {
    console.error("[backup] could not be started", error);
    return "failed";
  }
  if (!runId) return "already made";

  const store = options.store === undefined ? backupStore() : options.store;
  if (!store) return fail(BACKUP_PROBLEMS.no_place);

  let archive: Awaited<ReturnType<typeof buildArchive>>;
  try {
    archive = await buildArchive({ now });
  } catch (error) {
    console.error("[backup] the records could not be read", error);
    return fail(BACKUP_PROBLEMS.not_read);
  }
  const name = archiveName("backup", now);
  try {
    await store.put(name, createReadStream(archive.path));
  } catch (error) {
    console.error("[backup] the copy could not be written", error);
    return fail(BACKUP_PROBLEMS.not_written);
  } finally {
    await archive.cleanup().catch(() => {});
  }
  try {
    await asSystem((db) =>
      db
        .update(backupRuns)
        .set({
          status: "ok",
          finishedAt: new Date(),
          archiveName: name,
          bytes: archive.bytes,
          rowCount: archive.rowCount,
          fileCount: archive.fileCount,
          missingFiles: archive.missingFiles,
        })
        .where(eq(backupRuns.id, runId as string)),
    );
  } catch (error) {
    console.error("[backup] the run could not be recorded", error);
    return fail(BACKUP_PROBLEMS.stopped);
  }
  // (An old copy that could not be removed does not make today's backup a failure.)
  await removeOldBackups(store, day).catch((error) => console.error("[backup] old copies could not be removed", error));
  return "made";
}

// ------------------------------------------------------------ for Settings

export type BackupRun = { at: Date; status: "running" | "ok" | "failed"; problem: string | null; missingFiles: number };

export type BackupStatus = {
  /** The newest run that is over, or null when none has ever been made. */
  last: BackupRun | null;
  /** The newest run that worked (the same as `last` when that one worked). */
  lastGood: BackupRun | null;
  /** Since when the app has been in use (when its first person was added), or null when that is not known. */
  since: Date | null;
};

/** What Settings needs to say about backups. Read as the signed-in person: the database shows these rows to someone who may open Settings. */
export async function loadBackupStatus(q: Queryable): Promise<BackupStatus> {
  const pick = { at: backupRuns.finishedAt, started: backupRuns.startedAt, status: backupRuns.status, problem: backupRuns.problem, missingFiles: backupRuns.missingFiles };
  const toRun = (row: { at: Date | null; started: Date; status: BackupRun["status"]; problem: string | null; missingFiles: number | null } | undefined): BackupRun | null =>
    row ? { at: row.at ?? row.started, status: row.status, problem: row.problem, missingFiles: row.missingFiles ?? 0 } : null;
  const [last] = await q.select(pick).from(backupRuns).where(inArray(backupRuns.status, ["ok", "failed"])).orderBy(desc(backupRuns.startedAt)).limit(1);
  const [good] = await q.select(pick).from(backupRuns).where(eq(backupRuns.status, "ok")).orderBy(desc(backupRuns.startedAt)).limit(1);
  const [first] = await q.select({ at: min(users.createdAt) }).from(users);
  return { last: toRun(last), lastGood: toRun(good), since: first?.at ?? null };
}

export const BACKUP_INTRO = "A copy of everything (all records and uploaded files) is made once a day and kept for at least 30 days.";
export const NO_BACKUP_YET = "No backup has been made yet.";
export const BACKUP_NEEDS_A_LOOK = "Whoever looks after the app needs to look at this.";
/** A good backup older than this is worth a look. */
const LATE_AFTER_MS = 36 * 60 * 60 * 1000;

/** The sentences of the backup status in Settings, in order. */
export function backupStatusWords(status: BackupStatus, now: Date = new Date()): string[] {
  const words: string[] = [];
  const { last, lastGood } = status;
  if (!last) {
    words.push(NO_BACKUP_YET);
  } else if (last.status === "ok") {
    words.push(`Last backup: ${formatDateTime(last.at)}. It worked.`);
  } else {
    const why = last.problem ?? BACKUP_PROBLEMS.stopped;
    words.push(
      `The last backup, ${formatDateTime(last.at)}, did not work (${why}). ` +
        (lastGood ? `The last one that worked: ${formatDateTime(lastGood.at)}.` : "None has worked yet."),
    );
  }
  if (lastGood && lastGood.missingFiles > 0) {
    words.push(
      lastGood.missingFiles === 1
        ? "1 uploaded file could not be found and is not in it."
        : `${lastGood.missingFiles} uploaded files could not be found and are not in it.`,
    );
  }
  // Worth a look: the last one failed, or the newest good one is getting old, or the app has been in use for
  // more than a day and a half and none was ever made (the daily call was never connected, or its secret is
  // not set: nothing is recorded then, and this is the only place it shows).
  const old = (since: Date) => now.getTime() - since.getTime() > LATE_AFTER_MS;
  const late = lastGood ? old(lastGood.at) : last !== null || (status.since !== null && old(status.since));
  if (last?.status === "failed" || late) words.push(BACKUP_NEEDS_A_LOOK);
  return words;
}
