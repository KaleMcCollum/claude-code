import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { backupRuns } from "@/db/schema";
import type { Email } from "@/lib/mailer";
import type { Actor } from "@/lib/permissions";
import { createProposal } from "@/lib/proposals";
import { centralDateKey } from "@/lib/time";
import { addTodo } from "@/lib/todos";
import { doc, sectionId } from "./helpers/ai";
import { actorFor, withTestDatabase } from "./helpers/db";
import { withTestFiles } from "./helpers/files";

/**
 * The one address the hosting service's scheduler calls once a day. It is
 * called here the way the framework calls it, with a request. The email
 * module is stood in for (nothing is sent anywhere); the backup and
 * everything else are the real thing, in folders of this test's own.
 */
const mail: { sent: Email[]; fail: boolean; backupsWhenSent: number[] } = { sent: [], fail: false, backupsWhenSent: [] };
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getBaseUrl: async () => "https://manual.example.com" }));
vi.mock("@/lib/mailer", () => ({
  sendEmail: async (email: Email) => {
    if (mail.fail) throw new Error("made-up failure");
    mail.sent.push(email);
    // (How far the backup had come when this email went: the emails go first.)
    const { asSystem: read } = await import("@/db/client");
    const { backupRuns: runs } = await import("@/db/schema");
    mail.backupsWhenSent.push((await read((db) => db.select().from(runs))).length);
  },
}));

const { GET, POST } = await import("@/app/api/daily/route");

withTestDatabase();
withTestFiles();

// (Made for this run; nothing fixed. Long enough to count as set.)
const SECRET = `made-up-${"x".repeat(40)}-${Math.random().toString(36).slice(2)}`;
const ADDRESS = "https://manual.example.com/api/daily";
const env = process.env as Record<string, string | undefined>;
const call = (how: typeof GET, authorization?: string, address = ADDRESS) =>
  how(new Request(address, { method: how === GET ? "GET" : "POST", headers: authorization === undefined ? {} : { authorization } }));

let folder: string;
let kale: Actor;
let casey: Actor;

beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "ppf-test-daily-"));
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
});
afterAll(async () => {
  delete env.CRON_SECRET;
  delete env.BACKUP_DIR;
  await rm(folder, { recursive: true, force: true });
});
beforeEach(() => {
  env.CRON_SECRET = SECRET;
  env.BACKUP_DIR = path.join(folder, "backups");
  mail.sent = [];
  mail.fail = false;
});

const nothingRan = async () => {
  expect(await asSystem((db) => db.select().from(backupRuns))).toEqual([]);
  expect(mail.sent).toEqual([]);
};

describe("the daily address", () => {
  it("is not there at all while no secret is set, or one shorter than 32 characters", async () => {
    delete env.CRON_SECRET;
    for (const how of [GET, POST]) {
      const answer = await call(how, "Bearer ");
      expect(answer.status).toBe(404);
      expect(await answer.text()).toBe("Not found");
    }
    env.CRON_SECRET = "only-31-characters-long-1234567";
    expect(env.CRON_SECRET).toHaveLength(31);
    expect((await call(POST, `Bearer ${env.CRON_SECRET}`)).status).toBe(404);
    await nothingRan();
  });

  it("refuses a call without the secret, with a wrong one, or with the secret anywhere but the header", async () => {
    for (const given of [undefined, "", "Bearer", "Bearer wrong", `Bearer ${SECRET}x`, `bearer ${SECRET}`, SECRET, `Basic ${SECRET}`]) {
      const answer = await call(POST, given);
      expect(answer.status, String(given)).toBe(401);
      expect(await answer.text()).toBe("Not allowed");
    }
    // In the address it counts for nothing (addresses end up in logs).
    expect((await call(GET, undefined, `${ADDRESS}?secret=${SECRET}`)).status).toBe(401);
    expect((await call(GET, undefined, `${ADDRESS}?authorization=Bearer%20${SECRET}`)).status).toBe(401);
    await nothingRan();
  });

  it("with the secret: makes the backup, sends what is owed and the morning emails, and says so in counts only", async () => {
    await createProposal(kale, { kind: "decision", sectionId: await sectionId("Wages"), title: "Made-up daily proposal", proposedOfficial: doc("Marker DAILY") });
    await addTodo(kale, { title: "Made-up due to-do", assignedTo: kale.id, dueDate: centralDateKey() });
    const answer = await call(GET, `Bearer ${SECRET}`);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const text = await answer.text();
    expect(JSON.parse(text)).toEqual({ backup: "made", notices: { sent: 1, failed: 0 }, digest: { sent: 1, failed: 0 } });
    // No name, address, title or secret in the answer.
    expect(text).not.toMatch(/Made-up|example\.com|Kale|Casey/);
    expect(text).not.toContain(SECRET);
    expect(mail.sent.map((email) => [email.to, email.subject.split(":")[0]])).toEqual([
      [casey.email, "Waiting for your approval"],
      [kale.email, "Coming up"],
    ]);
    // Both emails were sent before the backup was begun (a backup that is cut off must not take the emails with it).
    expect(mail.backupsWhenSent).toEqual([0, 0]);
    expect(await readdir(env.BACKUP_DIR as string)).toEqual([`plant-perfect-backup-${centralDateKey()}.zip`]);
    expect((await asSystem((db) => db.select().from(backupRuns))).map((run) => run.status)).toEqual(["ok"]);
  });

  it("called a second time the same day it does nothing more", async () => {
    const answer = await call(POST, `Bearer ${SECRET}`);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ backup: "already made", notices: { sent: 0, failed: 0 }, digest: { sent: 0, failed: 0 } });
    expect(mail.sent).toEqual([]);
    expect(await readdir(env.BACKUP_DIR as string)).toHaveLength(1);
    expect(await asSystem((db) => db.select().from(backupRuns))).toHaveLength(1);
  });

  it("answers 500 when a step fails, and the other steps still run", async () => {
    // The backup has nowhere to go; the emails still go out.
    await asSystem((db) => db.delete(backupRuns));
    await writeFile(path.join(folder, "a-file"), "x");
    env.BACKUP_DIR = path.join(folder, "a-file", "kept");
    await createProposal(kale, { kind: "decision", sectionId: await sectionId("Hiring"), title: "Made-up second proposal", proposedOfficial: doc("Marker DAILY-2") });
    const answer = await call(POST, `Bearer ${SECRET}`);
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({ backup: "failed", notices: { sent: 1, failed: 0 }, digest: { sent: 0, failed: 0 } });
    expect(mail.sent.map((email) => email.subject)).toEqual(["Waiting for your approval: Made-up second proposal"]);

    // The email service is down; the backup is still made.
    env.BACKUP_DIR = path.join(folder, "backups-2");
    mail.fail = true;
    await createProposal(kale, { kind: "decision", sectionId: await sectionId("Training"), title: "Made-up third proposal", proposedOfficial: doc("Marker DAILY-3") });
    const second = await call(POST, `Bearer ${SECRET}`);
    expect(second.status).toBe(500);
    expect(await second.json()).toEqual({ backup: "made", notices: { sent: 0, failed: 1 }, digest: { sent: 0, failed: 0 } });
    expect(await readdir(env.BACKUP_DIR)).toHaveLength(1);

    // Called again at once with the service back: the email is not tried yet, and the answer still says something is owed.
    mail.fail = false;
    mail.sent = [];
    const third = await call(POST, `Bearer ${SECRET}`);
    expect(third.status).toBe(500);
    expect(await third.json()).toEqual({ backup: "already made", notices: { sent: 0, failed: 1 }, digest: { sent: 0, failed: 0 } });
    expect(mail.sent).toEqual([]);
  });
});
