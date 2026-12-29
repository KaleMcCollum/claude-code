import { describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { asc } from "drizzle-orm";
import { backupRuns, users } from "@/db/schema";
import { BACKUP_INTRO, type BackupRun, backupStatusWords, loadBackupStatus } from "@/lib/backups";
import { formatDateTime } from "@/lib/time";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/** What Settings says about backups: each sentence, and where it reads them from. */

const NOW = new Date("2026-12-03T18:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);
const run = (hours: number, status: "ok" | "failed", more: Partial<BackupRun> = {}): BackupRun => ({ at: hoursAgo(hours), status, problem: null, missingFiles: 0, ...more });

describe("the backup status in Settings", () => {
  it("says so when none has been made yet, and asks for a look once the app has been in use for more than a day and a half", () => {
    expect(backupStatusWords({ last: null, lastGood: null, since: null }, NOW)).toEqual(["No backup has been made yet."]);
    expect(backupStatusWords({ last: null, lastGood: null, since: hoursAgo(1) }, NOW)).toEqual(["No backup has been made yet."]);
    expect(backupStatusWords({ last: null, lastGood: null, since: hoursAgo(35) }, NOW)).toEqual(["No backup has been made yet."]);
    // The daily call was never connected, or its secret is not set: nothing is ever recorded, and this is where it shows.
    expect(backupStatusWords({ last: null, lastGood: null, since: hoursAgo(48) }, NOW)).toEqual([
      "No backup has been made yet.",
      "Whoever looks after the app needs to look at this.",
    ]);
    expect(BACKUP_INTRO).toBe("A copy of everything (all records and uploaded files) is made once a day and kept for at least 30 days.");
  });

  it("says when the last one was, in US Central time, and that it worked", () => {
    const last = run(6, "ok");
    expect(backupStatusWords({ last, lastGood: last, since: hoursAgo(900) }, NOW)).toEqual(["Last backup: Dec 3, 2026, 6:00 AM. It worked."]);
  });

  it("says when the last one did not work, why, and when the last good one was", () => {
    const words = backupStatusWords({ last: run(6, "failed", { problem: "no place for backups has been set up" }), lastGood: run(30, "ok"), since: hoursAgo(900) }, NOW);
    expect(words).toEqual([
      "The last backup, Dec 3, 2026, 6:00 AM, did not work (no place for backups has been set up). The last one that worked: Dec 2, 2026, 6:00 AM.",
      "Whoever looks after the app needs to look at this.",
    ]);
    expect(backupStatusWords({ last: run(6, "failed", { problem: "it stopped part way" }), lastGood: null, since: hoursAgo(900) }, NOW)).toEqual([
      "The last backup, Dec 3, 2026, 6:00 AM, did not work (it stopped part way). None has worked yet.",
      "Whoever looks after the app needs to look at this.",
    ]);
  });

  it("asks for a look when the newest good one is more than 36 hours old, and not before", () => {
    const fresh = run(35, "ok");
    expect(backupStatusWords({ last: fresh, lastGood: fresh, since: hoursAgo(900) }, NOW)).toHaveLength(1);
    const old = run(37, "ok");
    expect(backupStatusWords({ last: old, lastGood: old, since: hoursAgo(900) }, NOW)).toEqual([`Last backup: ${formatDateTime(old.at)}. It worked.`, "Whoever looks after the app needs to look at this."]);
  });

  it("says how many uploaded files were not in it", () => {
    const one = run(2, "ok", { missingFiles: 1 });
    expect(backupStatusWords({ last: one, lastGood: one, since: hoursAgo(900) }, NOW)[1]).toBe("1 uploaded file could not be found and is not in it.");
    const three = run(2, "ok", { missingFiles: 3 });
    expect(backupStatusWords({ last: three, lastGood: three, since: hoursAgo(900) }, NOW)[1]).toBe("3 uploaded files could not be found and are not in it.");
  });

  it("is read from the recorded runs: the newest that is over, and the newest that worked", async () => {
    const kale = await actorFor("kale@example.com");
    const karen = await insertUser("Karen", "karen@example.com", "advisor");
    const before = await asUser(kale.id, (tx) => loadBackupStatus(tx));
    // Since when the app is in use: when its first person was added.
    const [first] = await asSystem((db) => db.select({ at: users.createdAt }).from(users).orderBy(asc(users.createdAt)).limit(1));
    expect(before).toEqual({ last: null, lastGood: null, since: first.at });
    // With nothing recorded but a run that never finished, two days on: still "none yet", and worth a look.
    await asSystem((db) => db.insert(backupRuns).values({ day: "2026-11-30", startedAt: hoursAgo(60), status: "running" }));
    const stuck = await asUser(kale.id, (tx) => loadBackupStatus(tx));
    expect(backupStatusWords({ ...stuck, since: hoursAgo(72) }, NOW)).toEqual(["No backup has been made yet.", "Whoever looks after the app needs to look at this."]);
    await asSystem((db) => db.delete(backupRuns));
    await asSystem(async (db) => {
      await db.insert(backupRuns).values({ day: "2026-12-01", startedAt: hoursAgo(54), finishedAt: hoursAgo(54), status: "ok", archiveName: "plant-perfect-backup-2026-12-01.zip", bytes: 10, missingFiles: 2 });
      await db.insert(backupRuns).values({ day: "2026-12-02", startedAt: hoursAgo(30), finishedAt: hoursAgo(30), status: "failed", problem: "the records could not be read" });
      // (One that is still running is not "the last backup" yet.)
      await db.insert(backupRuns).values({ day: "2026-12-03", startedAt: hoursAgo(0), status: "running" });
    });
    const status = await asUser(kale.id, (tx) => loadBackupStatus(tx));
    expect(status).toEqual({
      since: first.at,
      last: { at: hoursAgo(30), status: "failed", problem: "the records could not be read", missingFiles: 0 },
      lastGood: { at: hoursAgo(54), status: "ok", problem: null, missingFiles: 2 },
    });
    expect(backupStatusWords(status, NOW)).toEqual([
      "The last backup, Dec 2, 2026, 6:00 AM, did not work (the records could not be read). The last one that worked: Dec 1, 2026, 6:00 AM.",
      "2 uploaded files could not be found and are not in it.",
      "Whoever looks after the app needs to look at this.",
    ]);
    // An Advisor is shown none of it by the database (and has no Settings page).
    expect(await asUser(karen.id, (tx) => loadBackupStatus(tx))).toMatchObject({ last: null, lastGood: null });
  });
});
