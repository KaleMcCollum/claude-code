import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { desc, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, getDb } from "@/db/client";
import { backupRuns, loginTokens } from "@/db/schema";
import { archiveTables, buildArchive } from "@/lib/archive";
import { BACKUP_PROBLEMS, type BackupStore, LocalBackupStore, backupDay, backupStore, removeOldBackups, runDailyBackup } from "@/lib/backups";
import { LocalFileStore } from "@/lib/files";
import { addComment, addNote, sortNote } from "@/lib/notes";
import { saveOfficial } from "@/lib/official";
import type { Actor } from "@/lib/permissions";
import { createProposal } from "@/lib/proposals";
import { RestoreProblem, restoreArchive } from "@/lib/restore";
import { loadTree } from "@/lib/sections";
import { addDays, centralDateKey } from "@/lib/time";
import { addTodo } from "@/lib/todos";
import { archivesLeftBehind, everything, openArchive, rowsOf, withOwnTempFolder } from "./helpers/archive";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { type Handle, emptyDatabase } from "./helpers/empty-db";
import { addPicture, docOf, p, picture, sectionId, tinyPicture } from "./helpers/export";
import { withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();
withOwnTempFolder();

/**
 * The daily backup: one archive a day in a place of its own, each try
 * recorded; at least 30 days kept; and a backup put back into a new
 * database gives every table as it was. Everything in here is made up.
 */

const cleanups: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});
async function tempFolder(): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ppf-test-backups-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  return folder;
}
const runs = () => asSystem((db) => db.select().from(backupRuns).orderBy(desc(backupRuns.startedAt), desc(backupRuns.day)));
const clearRuns = () => asSystem((db) => db.delete(backupRuns));

let kale: Actor;
let chartBytes: Uint8Array;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  const karen = await insertUser("Karen", "karen@example.com", "advisor");
  chartBytes = await tinyPicture("webp");
  const chart = await addPicture(kale, "Made-up chart.webp", chartBytes);
  const wages = await sectionId("Wages");
  await saveOfficial(kale, wages, docOf(p("Marker BACKUP-OFFICIAL"), picture(chart)));
  const { id } = await addNote(kale, { body: docOf(p("Marker BACKUP-NOTE")) });
  await sortNote(kale, id, await asSystem((db) => loadTree(db)), { sectionIds: [wages], businessTag: "both", sorted: true });
  await addComment(karen, id, docOf(p("Marker BACKUP-COMMENT")));
  await addTodo(kale, { title: "Made-up backup to-do", assignedTo: kale.id, dueDate: "2026-12-04" });
  await createProposal(kale, { kind: "decision", sectionId: await sectionId("Hiring"), title: "Made-up backup proposal", proposedOfficial: docOf(p("Marker BACKUP-PROPOSED")) });
  await asSystem((db) => db.insert(loginTokens).values({ userId: kale.id, tokenHash: "made-up-hash-for-the-backup-test", kind: "login", expiresAt: new Date(Date.now() + 60_000) }));
});

describe("the daily backup", () => {
  it("writes one archive into a folder only the app can open, and records the run", async () => {
    const folder = path.join(await tempFolder(), "kept");
    const store = new LocalBackupStore(folder);
    const now = new Date();
    expect(await runDailyBackup({ now, store })).toBe("made");
    const name = `plant-perfect-backup-${centralDateKey(now)}.zip`;
    expect(await readdir(folder)).toEqual([name]);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(folder, name))).mode & 0o777).toBe(0o600);
    const [run] = await runs();
    expect(run).toMatchObject({ day: centralDateKey(now), status: "ok", archiveName: name, problem: null, missingFiles: 0, fileCount: 1 });
    expect(run.bytes).toBe((await stat(path.join(folder, name))).size);
    expect(run.finishedAt).not.toBeNull();
    const { manifest, entries } = await openArchive({ path: path.join(folder, name) });
    expect(run.rowCount).toBe(Object.values(manifest.tables).reduce((sum, n) => sum + n, 0));
    expect(entries.get("data/notes.json")!.toString("utf8")).toContain("Marker BACKUP-NOTE");

    // Called again the same day: nothing more is made or recorded.
    expect(await runDailyBackup({ now: new Date(now.getTime() + 1000), store })).toBe("already made");
    expect(await readdir(folder)).toEqual([name]);
    expect(await runs()).toHaveLength(1);
    // Nothing is left in the temporary folder.
    expect(await archivesLeftBehind()).toEqual([]);
  });

  it("uses a folder that is there already as it is: its mode is not changed", async () => {
    // A second disk is often set up by someone else, for a group: the store must not take that away (nor fail trying).
    const folder = await tempFolder();
    await chmod(folder, 0o770);
    const store = new LocalBackupStore(folder);
    await store.put("plant-perfect-backup-2026-12-01.zip", Readable.from([Buffer.from("made-up bytes")]));
    expect((await stat(folder)).mode & 0o777).toBe(0o770);
    expect((await stat(path.join(folder, "plant-perfect-backup-2026-12-01.zip"))).mode & 0o777).toBe(0o600);
    // One it had to make is the app's own user's only.
    const made = new LocalBackupStore(path.join(folder, "made", "kept"));
    await made.put("plant-perfect-backup-2026-12-01.zip", Readable.from([Buffer.from("made-up bytes")]));
    expect((await stat(path.join(folder, "made", "kept"))).mode & 0o777).toBe(0o700);
  });

  it("with no place for backups the run is recorded as failed, with the reason, and a later one the same day can still work", async () => {
    await clearRuns();
    expect(await runDailyBackup({ store: null })).toBe("failed");
    expect((await runs())[0]).toMatchObject({ status: "failed", problem: BACKUP_PROBLEMS.no_place, archiveName: null });
    const store = new LocalBackupStore(await tempFolder());
    expect(await runDailyBackup({ store })).toBe("made");
    expect((await runs()).map((run) => run.status).sort()).toEqual(["failed", "ok"]);
  });

  it("when the copy cannot be written the run says so in a fixed sentence, and no half-written file is left", async () => {
    await clearRuns();
    // (A place that cannot be a folder: it is under a plain file.)
    const base = await tempFolder();
    await writeFile(path.join(base, "a-file"), "x");
    expect(await runDailyBackup({ store: new LocalBackupStore(path.join(base, "a-file", "kept")) })).toBe("failed");
    const [run] = await runs();
    expect(run).toMatchObject({ status: "failed", problem: "the copy could not be written to the place for backups" });
    // (Never an error's own words or a path.)
    expect(Object.values(BACKUP_PROBLEMS)).toContain(run.problem);
    // The temporary archive is thrown away after a failure too.
    expect(await archivesLeftBehind()).toEqual([]);

    // A copy that breaks off half way leaves nothing behind, and an earlier archive is untouched.
    const folder = await tempFolder();
    const store = new LocalBackupStore(folder);
    await store.put("plant-perfect-backup-2026-01-01.zip", Readable.from([Buffer.from("made-up earlier archive")]));
    const breaking = new Readable({
      read() {
        this.push(Buffer.alloc(1000));
        this.destroy(new Error("made-up break"));
      },
    });
    await expect(store.put("plant-perfect-backup-2026-01-02.zip", breaking)).rejects.toThrow("made-up break");
    expect(await readdir(folder)).toEqual(["plant-perfect-backup-2026-01-01.zip"]);
    expect(await readFile(path.join(folder, "plant-perfect-backup-2026-01-01.zip"), "utf8")).toBe("made-up earlier archive");
    await expect(store.put("../outside.zip", Readable.from([]))).rejects.toThrow("Not a backup archive's name.");
  });

  it("a run that never finished stops blocking after an hour; a fresh one still counts as being made", async () => {
    await clearRuns();
    const store = new LocalBackupStore(await tempFolder());
    const now = new Date();
    const day = centralDateKey(now);
    await asSystem((db) => db.insert(backupRuns).values({ day, startedAt: new Date(now.getTime() - 10 * 60 * 1000), status: "running" }));
    expect(await runDailyBackup({ now, store })).toBe("already made");
    expect(await store.list()).toEqual([]);

    await asSystem((db) => db.update(backupRuns).set({ startedAt: new Date(now.getTime() - 61 * 60 * 1000) }));
    expect(await runDailyBackup({ now, store })).toBe("made");
    const all = await runs();
    expect(all.map((run) => [run.status, run.problem])).toEqual([
      ["ok", null],
      ["failed", "it stopped part way"],
    ]);
  });

  it("keeps archives for at least 30 days and never fewer than the newest 30", async () => {
    const today = "2026-12-03";
    const fake = (names: string[]): BackupStore & { names: string[] } => ({
      names,
      async put() {},
      async list() {
        return this.names;
      },
      async remove(name) {
        this.names = this.names.filter((kept) => kept !== name);
      },
    });
    const name = (daysAgo: number) => `plant-perfect-backup-${addDays(today, -daysAgo)}.zip`;

    // Forty days in a row: the nine that are more than 30 days old go.
    const daily = fake(Array.from({ length: 40 }, (_, i) => name(i)));
    expect((await removeOldBackups(daily, today)).sort()).toEqual(Array.from({ length: 9 }, (_, i) => name(31 + i)).sort());
    expect(daily.names).toHaveLength(31);
    expect(daily.names).toContain(name(30));

    // Thirty-five weekly ones: the newest 30 stay however old they are.
    const weekly = fake(Array.from({ length: 35 }, (_, i) => name(i * 7)));
    expect(await removeOldBackups(weekly, today)).toHaveLength(5);
    expect(weekly.names).toContain(name(29 * 7));
    expect(weekly.names).not.toContain(name(30 * 7));

    // Only old ones, and fewer than 30: nothing goes.
    const old = fake(Array.from({ length: 10 }, (_, i) => name(100 + i)));
    expect(await removeOldBackups(old, today)).toEqual([]);

    expect(backupDay("plant-perfect-backup-2026-12-03.zip")).toBe("2026-12-03");
    expect(backupDay("plant-perfect-backup-2026-12-03.zip.part")).toBeNull();
    expect(backupDay("holiday-photos.zip")).toBeNull();
  });

  it("removes old archives after a good run, and leaves every other file in the folder alone", async () => {
    await clearRuns();
    const folder = await tempFolder();
    const store = new LocalBackupStore(folder);
    const now = new Date();
    const today = centralDateKey(now);
    for (let i = 1; i <= 34; i += 1) await store.put(`plant-perfect-backup-${addDays(today, -i)}.zip`, Readable.from([Buffer.from("made-up")]));
    await writeFile(path.join(folder, "notes-of-my-own.txt"), "made-up");
    expect(await runDailyBackup({ now, store })).toBe("made");
    const kept = await readdir(folder);
    expect(kept).toContain("notes-of-my-own.txt");
    expect(kept).toContain(`plant-perfect-backup-${today}.zip`);
    expect(kept).toContain(`plant-perfect-backup-${addDays(today, -30)}.zip`);
    for (const gone of [31, 32, 33, 34]) expect(kept).not.toContain(`plant-perfect-backup-${addDays(today, -gone)}.zip`);
    expect(await store.list()).toHaveLength(31);
  });

  it("outside production the place is BACKUP_DIR, or a folder beside the development database; in production only BACKUP_DIR", async () => {
    const before = { dir: process.env.BACKUP_DIR, env: process.env.NODE_ENV };
    const set = (key: string, value: string | undefined) => {
      if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
      else (process.env as Record<string, string | undefined>)[key] = value;
    };
    try {
      set("BACKUP_DIR", "/made-up/place");
      expect((backupStore() as LocalBackupStore).folder).toBe("/made-up/place");
      set("BACKUP_DIR", undefined);
      expect((backupStore() as LocalBackupStore).folder).toBe(path.resolve(".data/backups"));
      set("NODE_ENV", "production");
      expect(backupStore()).toBeNull();
      set("BACKUP_DIR", "/made-up/place");
      expect((backupStore() as LocalBackupStore).folder).toBe("/made-up/place");
    } finally {
      set("BACKUP_DIR", before.dir);
      set("NODE_ENV", before.env);
    }
  });
});

describe("putting a backup back", () => {
  const REAL_STEPS = path.join(process.cwd(), "drizzle");
  let target: Handle;
  let archivePath: string;
  let filesBack: LocalFileStore;

  beforeAll(async () => {
    const archive = await buildArchive();
    cleanups.push(archive.cleanup);
    archivePath = archive.path;
    target = await emptyDatabase();
    cleanups.push(target.close);
    filesBack = new LocalFileStore(await tempFolder());
  });

  it("refuses a database that is not at the backup's database step, and a file that is no backup, changing nothing", async () => {
    await expect(restoreArchive(target.db, path.join(REAL_STEPS, "0000_foundation.sql"), { files: filesBack })).rejects.toThrow("That file is not a backup of this app");
    // (The steps are applied only now: before, the database is at no step at all.)
    await target.db.execute(sql`create schema if not exists drizzle`);
    await target.db.execute(sql`create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`);
    await expect(restoreArchive(target.db, archivePath, { files: filesBack })).rejects.toThrow(/this database has 0\. .*Nothing was changed\./);
    await expect(restoreArchive(target.db, archivePath, { files: filesBack })).rejects.toBeInstanceOf(RestoreProblem);
  });

  it("into a new database gives every table exactly as it was, the uploaded files byte for byte, and no sign-in", async () => {
    await target.migrate(REAL_STEPS);
    const summary = await restoreArchive(target.db, archivePath, { files: filesBack });
    const names = archiveTables().map((table) => table.name);
    const source = await getDb();
    const [was, is] = [await everything(source, names), await everything(target.db, names)];
    for (const name of names) expect(is[name], name).toEqual(was[name]);
    expect(summary).toEqual({ rows: Object.values(was).reduce((sum, rows) => sum + rows.length, 0), tables: names.length, files: 1, filesAlreadyThere: 0, missingFiles: 0 });
    expect(was.notes.length).toBeGreaterThan(0);
    expect(was.proposals.length).toBeGreaterThan(0);
    expect(was.backup_runs.length).toBeGreaterThan(0);

    // Everyone signs in again: no link and no device came across.
    expect(await everything(target.db, ["login_tokens", "sessions"])).toEqual({ login_tokens: [], sessions: [] });
    expect((await everything(source, ["login_tokens"])).login_tokens.length).toBeGreaterThan(0);

    const [{ key }] = rowsOf<{ key: string }>(await target.db.execute(sql`select storage_key as key from documents`));
    expect(Buffer.compare(await readFile(path.join(filesBack.folder, key)), Buffer.from(chartBytes))).toBe(0);
    expect(await readdir(filesBack.folder)).toEqual([key]);

    // The counter that numbers the activity log carries on after the highest number put back.
    const [{ top }] = rowsOf<{ top: number | string }>(await target.db.execute(sql`select max(id) as top from activity_log`));
    const [{ id }] = rowsOf<{ id: number | string }>(
      await target.db.execute(sql`insert into activity_log (action, entity_type, summary) values ('made.up', 'test', 'A made-up line after the restore') returning id`),
    );
    expect(Number(id)).toBe(Number(top) + 1);
    // The database's rules are in force again afterwards: the app's role still cannot delete.
    expect(rowsOf<{ ok: boolean }>(await target.db.execute(sql`select has_table_privilege('ppf_app', 'notes', 'DELETE') as ok`))[0].ok).toBe(false);
  });

  it("refuses a database that already holds records", async () => {
    await expect(restoreArchive(target.db, archivePath, { files: filesBack })).rejects.toThrow(/This database is not empty \(the table "[a-z_]+" has rows\)/);
  });

  it("puts nothing into the database when a file did not come out as it went in", async () => {
    const other = await emptyDatabase();
    cleanups.push(other.close);
    await other.migrate(REAL_STEPS);
    // The file is there already with other bytes (a stored file is never written again).
    const store = new LocalFileStore(await tempFolder());
    const { manifest } = await openArchive({ path: archivePath });
    await writeFile(path.join(store.folder, manifest.files[0].key), "made-up other bytes");
    await expect(restoreArchive(other.db, archivePath, { files: store })).rejects.toThrow('The file "Made-up chart.webp" did not come out of the backup as it went in.');
    expect((await everything(other.db, ["users", "notes"])).users).toEqual([]);
    await expect(restoreArchive(other.db, archivePath, { files: null })).rejects.toThrow("The place for uploaded files has not been set up");
  });
});
