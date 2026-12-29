import { readdir } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { exportHandbook, exportSections } from "@/lib/export";
import { addHandbook } from "@/lib/handbooks";
import { addComment, addNote, sortNote } from "@/lib/notes";
import { saveOfficial } from "@/lib/official";
import type { Actor } from "@/lib/permissions";
import { loadTree } from "@/lib/sections";
import { saveExportSettings } from "@/lib/settings";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { addPicture, docOf, p, picture, sectionId, tinyPicture } from "./helpers/export";
import { withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * An export never changes anything in the app: not a record, not a
 * setting, not a line in the activity log, not a file. Every table of the
 * database (the list is the database's own, so a table added later is
 * covered without anyone remembering) and the folder of uploaded files
 * are compared before and after each kind of export, the refused ones too.
 */

function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}

async function everything(): Promise<Record<string, unknown[]>> {
  return asSystem(async (db) => {
    const tables = rowsOf<{ name: string }>(await db.execute(sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`)).map((t) => t.name);
    const all: Record<string, unknown[]> = {};
    for (const table of tables) {
      all[table] = rowsOf<{ row: unknown }>(await db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(table)} t order by to_jsonb(t)::text`)).map((r) => r.row);
    }
    return all;
  });
}

const files = async () => (await readdir(process.env.FILES_DIR as string)).sort();

let kale: Actor;
let karen: Actor;
let wages: string;
let hiring: string;
let handbook: string;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  wages = await sectionId("Wages");
  hiring = await sectionId("Hiring");
  const shown = await addPicture(kale, "Made-up chart.png", await tinyPicture("png"));
  await saveOfficial(kale, wages, docOf(p("Marker UNCHANGED-WAGES"), picture(shown)));
  await saveOfficial(kale, hiring, docOf(p("Marker UNCHANGED-HIRING \u6F22")));
  const { id } = await addNote(kale, { body: docOf(p("Marker UNCHANGED-NOTE")) });
  await sortNote(kale, id, await asSystem((db) => loadTree(db)), { sectionIds: [wages], businessTag: "both", sorted: true });
  await addComment(karen, id, docOf(p("Marker UNCHANGED-COMMENT")));
  handbook = (await addHandbook(kale, { title: "Made-up handbook", sectionIds: [wages] })).id;
  const logo = await addPicture(kale, "Made-up logo.png", await tinyPicture("png"));
  await saveExportSettings(kale, { fileType: "pdf", logoDocumentId: logo });
});

describe("an export changes nothing", () => {
  it("covers every table there is", async () => {
    const before = await everything();
    expect(Object.keys(before)).toEqual(expect.arrayContaining(["activity_log", "sections", "official_versions", "notes", "settings", "handbook_configs", "documents", "sessions"]));
    expect(before.activity_log.length).toBeGreaterThan(5);
    expect(before.handbook_configs).toHaveLength(1);
  });

  const kinds: [string, () => Promise<unknown>][] = [
    ["a section to Word", () => exportSections(kale, { sectionIds: [wages], format: "word" })],
    ["a section to PDF", () => exportSections(kale, { sectionIds: [wages], format: "pdf" })],
    ["a selection with discussion to Word", () => exportSections(kale, { sectionIds: [wages, hiring], format: "word", discussion: true })],
    ["a section with discussion to PDF", () => exportSections(kale, { sectionIds: [wages], format: "pdf", discussion: true })],
    ["an Advisor's export", () => exportSections(karen, { sectionIds: [wages, hiring], format: "word", discussion: true })],
    ["a handbook to Word", () => exportHandbook(kale, handbook, "word")],
    ["a handbook to PDF", () => exportHandbook(kale, handbook, "pdf")],
  ];
  for (const [name, run] of kinds) {
    it(`${name}: every row of every table, the activity log and the files are the same afterwards`, async () => {
      const before = await everything();
      const filesBefore = await files();
      const made = (await run()) as { bytes: Buffer };
      expect(made.bytes.length).toBeGreaterThan(500);
      expect(await everything()).toEqual(before);
      expect(await files()).toEqual(filesBefore);
    });
  }

  it("an export that is refused changes nothing either", async () => {
    const before = await everything();
    const filesBefore = await files();
    // (The official text of Hiring has a character a PDF made here cannot draw.)
    await expect(exportSections(kale, { sectionIds: [hiring], format: "pdf" })).rejects.toThrow(/"2.3 Hiring" has a character/);
    await expect(exportSections(kale, { sectionIds: [], format: "word" })).rejects.toThrow("Tick at least one section.");
    await expect(exportSections(kale, { sectionIds: [wages], format: "other" })).rejects.toThrow();
    await expect(exportHandbook(karen, handbook, "word")).rejects.toThrow();
    expect(await everything()).toEqual(before);
    expect(await files()).toEqual(filesBefore);
  });
});
