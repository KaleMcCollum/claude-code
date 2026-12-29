import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { backupRuns, noticesSent, notificationChoices } from "@/db/schema";
import type { Actor } from "@/lib/permissions";
import { BROKE_A_RULE, NOT_ALLOWED, actorFor, insertUser, refusal, withRealTimeOnly, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * What the database itself keeps for the three tables of emails and
 * backups (drizzle/0028), whatever the app code does. These go around the
 * rules layer and talk to the database as each kind of person.
 */

let kale: Actor;
let casey: Actor;
let karen: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  await asSystem(async (db) => {
    await db.insert(notificationChoices).values({ userId: casey.id, kind: "digest", isOn: false });
    await db.insert(noticesSent).values({ userId: casey.id, kind: "digest", key: "2026-12-03" });
    await db.insert(backupRuns).values({ day: "2026-12-03", status: "ok", finishedAt: new Date(), archiveName: "plant-perfect-backup-2026-12-03.zip", bytes: 1000 });
  });
});

describe("database rules: a person's choices about emails are their own", () => {
  it("lets a person add, read and change their own choices, an Advisor too", async () => {
    for (const person of [kale, karen]) {
      await asUser(person.id, (tx) => tx.insert(notificationChoices).values({ userId: person.id, kind: "digest", isOn: true, updatedAt: new Date() }));
      const changed = await asUser(person.id, (tx) =>
        tx.update(notificationChoices).set({ isOn: false, updatedAt: new Date() }).where(eq(notificationChoices.userId, person.id)).returning(),
      );
      expect(changed).toHaveLength(1);
      // Only their own rows are there for them.
      expect((await asUser(person.id, (tx) => tx.select().from(notificationChoices))).map((row) => row.userId)).toEqual([person.id]);
    }
  });

  it("refuses a choice in someone else's name, and leaves someone else's choice alone", async () => {
    expect(await refusal(asUser(kale.id, (tx) => tx.insert(notificationChoices).values({ userId: casey.id, kind: "todo_assigned", isOn: false, updatedAt: new Date() })))).toMatch(BROKE_A_RULE);
    const changed = await asUser(kale.id, (tx) =>
      tx.update(notificationChoices).set({ isOn: true, updatedAt: new Date() }).where(eq(notificationChoices.userId, casey.id)).returning(),
    );
    expect(changed).toEqual([]);
    const [still] = await asSystem((db) => db.select().from(notificationChoices).where(and(eq(notificationChoices.userId, casey.id), eq(notificationChoices.kind, "digest"))));
    expect(still.isOn).toBe(false);
  });

  it("whose a choice is and which kind never change, and nothing can be deleted", async () => {
    expect(await refusal(asUser(kale.id, (tx) => tx.update(notificationChoices).set({ userId: casey.id }).where(eq(notificationChoices.userId, kale.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(notificationChoices).set({ kind: "todo_assigned" }).where(eq(notificationChoices.userId, kale.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(notificationChoices).where(eq(notificationChoices.userId, kale.id))))).toMatch(NOT_ALLOWED);
  });

  it("takes only the real time", async () => {
    await withRealTimeOnly(async () => {
      const longAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
      expect(await refusal(asUser(kale.id, (tx) => tx.insert(notificationChoices).values({ userId: kale.id, kind: "decided_alone", isOn: false, updatedAt: longAgo })))).toMatch(/^PPF02/);
      expect(
        await refusal(asUser(kale.id, (tx) => tx.update(notificationChoices).set({ isOn: true, updatedAt: longAgo }).where(eq(notificationChoices.userId, kale.id)))),
      ).toMatch(/^PPF02/);
    });
  });

  it("someone who has been removed can do none of it", async () => {
    const gone = await insertUser("Made-up Leaver", "leaver@example.com", "owner");
    await asSystem((db) => db.execute(sql`update users set removed_at = now(), removed_by = ${kale.id} where id = ${gone.id}`));
    expect(await refusal(asUser(gone.id, (tx) => tx.insert(notificationChoices).values({ userId: gone.id, kind: "digest", isOn: true, updatedAt: new Date() })))).toMatch(BROKE_A_RULE);
  });
});

describe("database rules: the record of what was emailed", () => {
  it("is out of the app role's reach altogether", async () => {
    for (const person of [kale, karen]) {
      expect(await refusal(asUser(person.id, (tx) => tx.select().from(noticesSent)))).toMatch(NOT_ALLOWED);
      expect(await refusal(asUser(person.id, (tx) => tx.insert(noticesSent).values({ userId: person.id, kind: "digest", key: "made-up" })))).toMatch(NOT_ALLOWED);
      expect(await refusal(asUser(person.id, (tx) => tx.update(noticesSent).set({ sentAt: new Date() })))).toMatch(NOT_ALLOWED);
      expect(await refusal(asUser(person.id, (tx) => tx.delete(noticesSent)))).toMatch(NOT_ALLOWED);
    }
  });

  it("holds each email once, and at most three tries", async () => {
    expect(await refusal(asSystem((db) => db.insert(noticesSent).values({ userId: casey.id, kind: "digest", key: "2026-12-03" })))).toMatch(/^23505/);
    expect(await refusal(asSystem((db) => db.update(noticesSent).set({ attempts: 4 })))).toMatch(/notices_sent_attempts_in_range/);
    expect(await refusal(asSystem((db) => db.insert(noticesSent).values({ userId: casey.id, kind: "digest", key: "" })))).toMatch(/notices_sent_key_is_short/);
  });
});

describe("database rules: the record of backups", () => {
  it("can be read by someone who may open Settings, and by nobody else", async () => {
    expect(await asUser(kale.id, (tx) => tx.select().from(backupRuns))).toHaveLength(1);
    expect(await asUser(karen.id, (tx) => tx.select().from(backupRuns))).toEqual([]);
  });

  it("cannot be written through the app role, by an Owner either", async () => {
    expect(await refusal(asUser(kale.id, (tx) => tx.insert(backupRuns).values({ day: "2026-12-04" })))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(backupRuns).set({ status: "failed", problem: "made-up" })))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(backupRuns)))).toMatch(NOT_ALLOWED);
  });

  it("holds at most one run a day that is running or worked, and each run is whole", async () => {
    // A second one for the day that worked, or one that is running: refused.
    expect(await refusal(asSystem((db) => db.insert(backupRuns).values({ day: "2026-12-03", status: "running" })))).toMatch(/^23505/);
    // Any number that failed are fine.
    await asSystem((db) => db.insert(backupRuns).values({ day: "2026-12-03", status: "failed", finishedAt: new Date(), problem: "it stopped part way" }));
    await asSystem((db) => db.insert(backupRuns).values({ day: "2026-12-03", status: "failed", finishedAt: new Date(), problem: "it stopped part way" }));
    expect(await refusal(asSystem((db) => db.insert(backupRuns).values({ day: "2026-12-05", status: "ok", finishedAt: new Date() })))).toMatch(/backup_runs_ok_is_whole/);
    expect(await refusal(asSystem((db) => db.insert(backupRuns).values({ day: "2026-12-05", status: "failed", finishedAt: new Date() })))).toMatch(/backup_runs_failed_says_why/);
    expect(await refusal(asSystem((db) => db.insert(backupRuns).values({ day: "2026-12-05", status: "failed", problem: "it stopped part way" })))).toMatch(/backup_runs_over_says_when/);
    expect(await refusal(asSystem((db) => db.insert(backupRuns).values({ day: "2026-12-05", status: "running", finishedAt: new Date() })))).toMatch(/backup_runs_over_says_when/);
  });
});
