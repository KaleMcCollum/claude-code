import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, getDb } from "@/db/client";
import { loginTokens, sessions } from "@/db/schema";
import { TABLES_LEFT_OUT, archiveName, archiveTables, buildArchive } from "@/lib/archive";
import { addNote } from "@/lib/notes";
import { saveOfficial } from "@/lib/official";
import { addPayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { centralDateKey } from "@/lib/time";
import { addVendor } from "@/lib/vendors";
import { everything, openArchive, rowsOf, tableNames } from "./helpers/archive";
import { actorFor, withTestDatabase } from "./helpers/db";
import { addPicture, docOf, p, picture, sectionId, tinyPicture } from "./helpers/export";
import { testStore, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * The archive that is both the daily backup and the full export: every
 * table but the three that hold sign-in secrets or switches, every
 * uploaded file under its key, a manifest that says what is in it.
 * Everything in here is made up.
 */

const TOKEN_HASH = "made-up-sign-in-link-hash-0123456789";
const SESSION_HASH = "made-up-session-hash-9876543210";

let kale: Actor;
let chartId: string;
let chartBytes: Uint8Array;
let lostId: string;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  chartBytes = await tinyPicture("png");
  chartId = await addPicture(kale, "Made-up chart: spring/summer.png", chartBytes);
  lostId = await addPicture(kale, "Made-up lost photo.jpg", await tinyPicture("jpeg"));
  await saveOfficial(kale, await sectionId("Wages"), docOf(p("Marker ARCHIVE-OFFICIAL \u6F22"), picture(chartId)));
  await addNote(kale, { body: docOf(p("Marker ARCHIVE-NOTE")) });
  const vendor = (await addVendor(kale, { name: "", company: "Made-up Sign Works", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
  await addPayment(kale, { vendorId: vendor, amount: "9,999,999.99", paidOn: centralDateKey(), method: "check", purpose: "Made-up deposit", businessTag: "both", quoteId: "" });
  await asSystem(async (db) => {
    await db.insert(loginTokens).values({ userId: kale.id, tokenHash: TOKEN_HASH, kind: "login", expiresAt: new Date(Date.now() + 60_000) });
    await db.insert(sessions).values({ userId: kale.id, tokenHash: SESSION_HASH, expiresAt: new Date(Date.now() + 60_000) });
  });
  // The bytes of one document go missing (as after a disk fault).
  const [{ key }] = rowsOf<{ key: string }>(await asSystem((db) => db.execute(sql`select storage_key as key from documents where id = ${lostId}`)));
  await rm(path.join(testStore().folder, key));
});

describe("the archive", () => {
  it("holds every table of the database but the three that are never copied, each as readable rows with its count in the manifest", async () => {
    const archive = await buildArchive();
    try {
      const { entries, manifest } = await openArchive(archive);
      const db = await getDb();
      const inDatabase = await tableNames(db);
      expect(TABLES_LEFT_OUT).toEqual(["login_tokens", "sessions", "system_flags"]);
      const expected = inDatabase.filter((name) => !TABLES_LEFT_OUT.includes(name));
      expect(archiveTables().map((table) => table.name)).toEqual(expected);
      expect([...entries.keys()].filter((name) => name.startsWith("data/")).sort()).toEqual(expected.map((name) => `data/${name}.json`).sort());
      expect(Object.keys(manifest.tables).sort()).toEqual(expected);
      expect(entries.has("README.txt")).toBe(true);

      const live = await everything(db, expected);
      let rows = 0;
      for (const name of expected) {
        const text = entries.get(`data/${name}.json`)!.toString("utf8");
        const parsed = JSON.parse(text) as unknown[];
        expect(parsed.length, name).toBe(live[name].length);
        expect(manifest.tables[name], name).toBe(parsed.length);
        // One record per line, so a person can read it and a restore can read it in pieces.
        if (parsed.length > 0) expect(text.split("\n").filter((line) => line.startsWith("{")).length, name).toBe(parsed.length);
        rows += parsed.length;
      }
      expect(archive.rowCount).toBe(rows);
      expect(manifest.format).toBe(1);
      expect(manifest.databaseSteps.count).toBeGreaterThanOrEqual(29);

      // Words as stored, times in UTC, an amount of money to the cent.
      expect(entries.get("data/official_versions.json")!.toString("utf8")).toContain("Marker ARCHIVE-OFFICIAL \u6F22");
      const users = JSON.parse(entries.get("data/users.json")!.toString("utf8")) as { created_at: string }[];
      expect(users[0].created_at).toMatch(/\+00:00$/);
      expect(entries.get("data/payments.json")!.toString("utf8")).toContain('"amount_cents": 999999999');
    } finally {
      await archive.cleanup();
    }
    expect(existsSync(archive.path)).toBe(false);
  });

  it("never holds a sign-in link, a signed-in device or a switch", async () => {
    const archive = await buildArchive();
    try {
      const { entries } = await openArchive(archive);
      const names = [...entries.keys()].join("\n");
      expect(names).not.toMatch(/login_tokens|sessions|system_flags/);
      for (const [name, bytes] of entries) {
        const text = bytes.toString("latin1");
        expect(text.includes(TOKEN_HASH), name).toBe(false);
        expect(text.includes(SESSION_HASH), name).toBe(false);
        expect(text.includes("allow_set_time"), name).toBe(false);
      }
      // (They are there in the database, so the search above could have found them.)
      const db = await getDb();
      expect(JSON.stringify(await everything(db, ["login_tokens", "sessions", "system_flags"]))).toContain(TOKEN_HASH);
    } finally {
      await archive.cleanup();
    }
  });

  it("holds every uploaded file under its key, byte for byte, and lists one whose bytes are missing", async () => {
    const archive = await buildArchive();
    try {
      const { entries, manifest } = await openArchive(archive);
      const chart = manifest.files.find((file) => file.documentId === chartId)!;
      // (A name is made safe for any computer: no slash or colon.)
      expect(chart.path).toBe(`files/${chart.key}/Made-up chart spring summer.png`);
      expect(chart.name).toBe("Made-up chart: spring/summer.png");
      const inZip = entries.get(chart.path)!;
      expect(Buffer.compare(inZip, Buffer.from(chartBytes))).toBe(0);
      expect(chart.size).toBe(chartBytes.length);
      expect(chart.sha256).toBe(createHash("sha256").update(chartBytes).digest("hex"));
      expect(manifest.missingFiles.map((file) => [file.documentId, file.name])).toEqual([[lostId, "Made-up lost photo.jpg"]]);
      expect(archive.fileCount).toBe(manifest.files.length);
      expect(archive.missingFiles).toBe(1);
      expect([...entries.keys()].filter((name) => name.startsWith("files/")).sort()).toEqual(manifest.files.map((file) => file.path).sort());
    } finally {
      await archive.cleanup();
    }
  });

  it("is made when there is no place for uploaded files at all: every file is then listed as missing", async () => {
    const archive = await buildArchive({ files: null });
    try {
      const { manifest } = await openArchive(archive);
      expect(manifest.files).toEqual([]);
      expect(manifest.missingFiles.length).toBe(2);
    } finally {
      await archive.cleanup();
    }
  });

  it("is named for the US Central day", () => {
    expect(archiveName("backup", new Date("2026-12-04T04:30:00Z"))).toBe("plant-perfect-backup-2026-12-03.zip");
    expect(archiveName("export", new Date("2026-12-04T18:00:00Z"))).toBe("plant-perfect-export-2026-12-04.zip");
  });

  // (The embedded database has one connection, so nothing can be written there while the archive reads.)
  it.skipIf(!process.env.TEST_DATABASE_URL)("is one moment in time: what is added while it is being read is not in it, in any table", async () => {
    let added = false;
    const archive = await buildArchive({
      beforeTable: async (name) => {
        if (name !== "notes" || added) return;
        added = true;
        // The activity log has been read already; vendors has not.
        await addVendor(kale, { name: "", company: "Made-up Latecomer", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" });
      },
    });
    try {
      expect(added).toBe(true);
      const { entries } = await openArchive(archive);
      expect(entries.get("data/vendors.json")!.toString("utf8")).not.toContain("Made-up Latecomer");
      expect(entries.get("data/activity_log.json")!.toString("utf8")).not.toContain("Made-up Latecomer");
      expect(JSON.stringify(await everything(await getDb(), ["vendors"]))).toContain("Made-up Latecomer");
    } finally {
      await archive.cleanup();
    }
  });
});
