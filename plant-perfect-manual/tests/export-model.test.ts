import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { exportHandbook, exportSections } from "@/lib/export";
import { INTERNAL_COPY, MANUAL_TITLE, NO_DISCUSSION, NO_OFFICIAL_TEXT, fileNameFrom, loadExport, loadHandbookExport, readOnly } from "@/lib/export/model";
import { EXPORT_PROBLEMS, ExportProblem } from "@/lib/export/problems";
import { addHandbook } from "@/lib/handbooks";
import { addComment, addNote, editNote, removeNote, sortNote } from "@/lib/notes";
import { loadOfficial, saveOfficial } from "@/lib/official";
import { type Actor, AppError } from "@/lib/permissions";
import { endorseProposal } from "@/lib/proposals";
import { archiveSection, createSection, loadTree } from "@/lib/sections";
import { saveExportSettings } from "@/lib/settings";
import { actorFor, insertUser, refusal, withTestDatabase } from "./helpers/db";
import { addPicture, docOf, openPdf, openWord, p, picture, sectionId, squash, tinyPicture } from "./helpers/export";
import { withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/** A made-up manual: official text on People (2), Wages (2.1) and Store Hours (3.1); discussion on Wages. */
let kale: Actor;
let casey: Actor;
let karen: Actor;
let people: string;
let wages: string;
let benefits: string;
let hours: string;
let storeHours: string;

async function noteOn(actor: Actor, section: string, words: string, more: { businessTag?: string; now?: Date } = {}): Promise<string> {
  const { id } = await addNote(actor, { body: docOf(p(words)), now: more.now });
  await sortNote(actor, id, await asSystem((db) => loadTree(db)), { sectionIds: [section], businessTag: more.businessTag ?? null, sorted: true });
  return id;
}

async function problemOf(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof ExportProblem)) throw new Error(`Expected an export problem, got ${String(error)}`);
  return error.code;
}

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  [people, wages, benefits, hours, storeHours] = await Promise.all(["People", "Wages", "Benefits", "Hours and Daily Operations", "Store Hours"].map(sectionId));

  await saveOfficial(kale, people, docOf(p("Marker OFFICIAL-PEOPLE  with  two spaces")));
  // Approved just after midnight UTC on Dec 4: still Dec 3 in US Central time.
  await saveOfficial(casey, wages, docOf(p("Marker OFFICIAL-WAGES")), { now: new Date("2026-12-04T03:30:00Z") });
  await saveOfficial(kale, storeHours, docOf(p("Marker OFFICIAL-HOURS")));
  const official = await asSystem((db) => loadOfficial(db, wages));
  await endorseProposal(karen, official!.proposalId, { revision: 1 }, { now: new Date("2026-12-05T18:00:00Z") });

  const first = await noteOn(kale, wages, "Marker NOTE-FIRST", { businessTag: "coffee_shop", now: new Date("2026-12-01T15:15:00Z") });
  await addComment(casey, first, docOf(p("Marker COMMENT-ON-FIRST")));
  const edited = await noteOn(casey, wages, "Marker NOTE-EARLIER-WORDING", { now: new Date("2026-12-02T15:15:00Z") });
  await editNote(casey, edited, docOf(p("Marker NOTE-SECOND")));
  const removed = await noteOn(kale, wages, "Marker NOTE-REMOVED");
  await removeNote(kale, removed);
  await noteOn(kale, storeHours, "Marker NOTE-ON-HOURS");
});

const DISCUSSION_MARKERS = ["NOTE-FIRST", "COMMENT-ON-FIRST", "NOTE-SECOND", "Endorsed by Karen", "Discussion", "Coffee Shop"];

describe("what goes into an export", () => {
  it("is official text only unless discussion is asked for: no note, comment or endorsement words, in Word and in PDF", async () => {
    for (const discussion of [undefined, false, "true", 1, "on", null]) {
      const word = await openWord((await exportSections(kale, { sectionIds: [people, wages], format: "word", discussion })).bytes);
      expect(word.words).toContain("Marker OFFICIAL-PEOPLE  with  two spaces");
      expect(word.words).toContain("Marker OFFICIAL-WAGES");
      for (const marker of DISCUSSION_MARKERS) expect(word.words, `${String(discussion)} ${marker}`).not.toContain(marker);
      expect(word.words).not.toContain(INTERNAL_COPY);
    }
    const file = await exportSections(kale, { sectionIds: [people, wages], format: "pdf" });
    expect(file.fileName).toBe("2-People.pdf");
    expect(file.contentType).toBe("application/pdf");
    const pdf = squash((await openPdf(file.bytes)).words);
    expect(pdf).toContain("Marker OFFICIAL-PEOPLE with two spaces");
    for (const marker of DISCUSSION_MARKERS) expect(pdf, marker).not.toContain(marker);
  });

  it("without the tick, discussion and endorsements are not even read: what the two writers are handed holds none", async () => {
    const official = await readOnly(kale, (tx) => loadExport(tx, kale, { sectionIds: [people, wages], discussion: false }));
    expect(official.internal).toBe(false);
    expect(official.parts.map((part) => [part.title, part.discussion, part.endorsements])).toEqual([
      ["People", [], []],
      ["Wages", [], []],
    ]);
    // (The same read with the tick holds them, so the lines above are not empty for want of anything to find.)
    const internal = await readOnly(kale, (tx) => loadExport(tx, kale, { sectionIds: [wages], discussion: true }));
    expect(internal.internal).toBe(true);
    expect(internal.parts[0].discussion).toHaveLength(2);
    expect(internal.parts[0].endorsements).toEqual(["Endorsed by Karen, Dec 5, 2026"]);

    // A handbook is read the same way, always.
    const { id } = await addHandbook(kale, { title: "Made-up official only", sectionIds: [wages] });
    const handbook = await readOnly(kale, (tx) => loadHandbookExport(tx, kale, id));
    expect(handbook.internal).toBe(false);
    expect(handbook.parts.map((part) => [part.title, part.number, part.approval, part.discussion, part.endorsements])).toEqual([
      ["Wages", null, "Approved by Casey, Dec 3, 2026", [], []],
    ]);
  });

  it("with the tick, has each section's endorsements and all of its discussion, newest first, and says it is an internal copy", async () => {
    const file = await exportSections(kale, { sectionIds: [wages, people], format: "word", discussion: true });
    expect(file.fileName).toBe("2-People-internal.docx");
    const word = await openWord(file.bytes);
    const wanted = [
      MANUAL_TITLE,
      INTERNAL_COPY,
      "2 People",
      "Marker OFFICIAL-PEOPLE  with  two spaces",
      NO_DISCUSSION,
      "2.1 Wages",
      "Marker OFFICIAL-WAGES",
      "Approved by Casey, Dec 3, 2026",
      "Endorsed by Karen, Dec 5, 2026",
      "Casey, Dec 2, 2026, 9:15 AM",
      "Marker NOTE-SECOND",
      "Kale, Dec 1, 2026, 9:15 AM · Coffee Shop",
      "Marker NOTE-FIRST",
      "Marker COMMENT-ON-FIRST",
    ];
    expect(word.paragraphs.filter((line) => wanted.includes(line))).toEqual(wanted);
    expect(word.paragraphs.some((line) => /^Comment by Casey, .+ (AM|PM)$/.test(line))).toBe(true);
    // Never: a removed note, a note's earlier wording, another section's note.
    for (const never of ["NOTE-REMOVED", "NOTE-EARLIER-WORDING", "NOTE-ON-HOURS"]) expect(word.words).not.toContain(never);

    const pdf = squash((await openPdf((await exportSections(karen, { sectionIds: [wages], format: "pdf", discussion: true })).bytes)).words);
    expect(pdf).toContain(`${INTERNAL_COPY} 2.1 Wages Marker OFFICIAL-WAGES Approved by Casey, Dec 3, 2026 Endorsed by Karen, Dec 5, 2026 Discussion Casey, Dec 2, 2026, 9:15 AM Marker NOTE-SECOND`);
  });

  it("exports exactly what was ticked, in the manual's order whatever order the ticks came in, and nothing that was not sent", async () => {
    const model = await readOnly(kale, (tx) => loadExport(tx, kale, { sectionIds: [storeHours, wages, people, wages.toUpperCase()], discussion: false }));
    expect(model.parts.map((part) => `${part.number} ${part.title} (level ${part.level})`)).toEqual([
      "2 People (level 1)",
      "2.1 Wages (level 2)",
      "3.1 Store Hours (level 2)",
    ]);
    // Benefits (2.2) is under People and was not ticked: it is not in the file.
    expect(model.parts.some((part) => part.id === benefits)).toBe(false);
    expect(model.fileBase).toMatch(/^Manual-\d{4}-\d{2}-\d{2}$/);
    // A section alone starts at the top level; one with no official text says so.
    const alone = await readOnly(kale, (tx) => loadExport(tx, kale, { sectionIds: [benefits], discussion: false }));
    expect(alone.parts).toEqual([
      { id: benefits, number: "2.2", title: "Benefits", level: 1, official: null, approval: null, endorsements: [], discussion: [] },
    ]);
    const word = await openWord((await exportSections(kale, { sectionIds: [benefits], format: "word" })).bytes);
    expect(word.paragraphs).toContain(NO_OFFICIAL_TEXT);
    expect(word.paragraphs).not.toContain("2 People");
  });

  it("names the file after one section (with or without what is under it), or after the day in US Central time", async () => {
    const name = async (ids: string[], now?: Date) => (await readOnly(kale, (tx) => loadExport(tx, kale, { sectionIds: ids, discussion: false, now }))).fileBase;
    expect(await name([wages])).toBe("2.1-Wages");
    expect(await name([people, wages, benefits])).toBe("2-People");
    expect(await name([hours, storeHours])).toBe("3-Hours-and-Daily-Operations");
    // Two that are side by side, or far apart: the manual, by day. Just after midnight UTC is the day before in Central time.
    expect(await name([wages, benefits], new Date("2026-12-04T03:30:00Z"))).toBe("Manual-2026-12-03");
    expect(await name([people, storeHours], new Date("2026-12-04T03:30:00Z"))).toBe("Manual-2026-12-03");
    expect(fileNameFrom('2.1-Pay: "rates" / hours? <new>')).toBe("2.1-Pay-rates-hours-new");
    expect(fileNameFrom("../..")).toBe("Export");
    expect(fileNameFrom("Caf\u00E9 \u{1F331} menu")).toBe("Caf\u00E9-menu");
  });

  it("shows every date in US Central time", async () => {
    const file = await exportSections(kale, { sectionIds: [wages], format: "word", now: new Date("2026-12-10T04:10:00Z") });
    const word = await openWord(file.bytes);
    // Approved at 03:30 UTC on Dec 4, exported at 04:10 UTC on Dec 10.
    expect(word.paragraphs).toContain("Approved by Casey, Dec 3, 2026");
    const footer = [...word.files].find(([name]) => /^word\/footer\d*\.xml$/.test(name))?.[1].toString("utf8") ?? "";
    expect(footer).toContain("Exported Dec 9, 2026 · Page ");
  });

  it("refuses with a fixed sentence: nothing ticked, a section that is not in use, too many, a file type that is not one", async () => {
    expect(await problemOf(exportSections(kale, { sectionIds: [], format: "word" }))).toBe("none");
    expect(await problemOf(exportSections(kale, { sectionIds: undefined, format: "word" }))).toBe("none");
    expect(await problemOf(exportSections(kale, { sectionIds: "x", format: "word" }))).toBe("none");
    expect(await problemOf(exportSections(kale, { sectionIds: [wages, "not-an-id"], format: "word" }))).toBe("gone");
    expect(await problemOf(exportSections(kale, { sectionIds: [wages, "11111111-1111-4111-8111-111111111111"], format: "word" }))).toBe("gone");
    expect(await problemOf(exportSections(kale, { sectionIds: [wages], format: "html" }))).toBe("failed");
    const many = Array.from({ length: 201 }, (_, index) => `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`);
    expect(await problemOf(exportSections(kale, { sectionIds: many, format: "word" }))).toBe("too_many");
    expect(EXPORT_PROBLEMS.too_many).toBe("That is more than 200 sections in one file. Export it in two parts.");

    // Archived: the section itself, and what is under an archived section.
    const top = await createSection(kale, { title: "Made-up old section", parentId: null });
    const under = await createSection(kale, { title: "Made-up old part", parentId: top });
    await saveOfficial(kale, under, docOf(p("Marker ARCHIVED-WORDS")));
    expect((await exportSections(kale, { sectionIds: [under], format: "word" })).fileName).toMatch(/Made-up-old-part\.docx$/);
    await archiveSection(kale, top);
    expect(await problemOf(exportSections(kale, { sectionIds: [top], format: "word" }))).toBe("gone");
    expect(await problemOf(exportSections(kale, { sectionIds: [wages, under], format: "pdf" }))).toBe("gone");
  });

  it("lets an Advisor export what they can read, with and without discussion, and nobody who cannot read", async () => {
    const plain = await openWord((await exportSections(karen, { sectionIds: [wages], format: "word" })).bytes);
    expect(plain.words).toContain("Marker OFFICIAL-WAGES");
    expect(plain.words).not.toContain("NOTE-FIRST");
    const internal = await openWord((await exportSections(karen, { sectionIds: [wages], format: "word", discussion: true })).bytes);
    expect(internal.words).toContain("Marker NOTE-FIRST");

    const nobody: Actor = { ...karen, permissions: [] };
    await expect(exportSections(nobody, { sectionIds: [wages], format: "word" })).rejects.toThrow(AppError);
    // The database says the same for someone whose role lost "read" a moment ago: they are handed nothing.
    await asSystem((db) => db.execute(sql`insert into roles (key, name, permissions) values ('none', 'Made-up role', '{}')`));
    const stranger = await insertUser("Made-up stranger", "stranger@example.com", "none");
    const asReader: Actor = { ...stranger, permissions: ["read"] };
    expect(await problemOf(exportSections(asReader, { sectionIds: [wages], format: "word" }))).toBe("gone");
  });

  it("puts the pictures of official text and of discussion in, and a line for one whose file is gone", async () => {
    const shown = await addPicture(kale, "Made-up chart.png", await tinyPicture("png"));
    const inNote = await addPicture(kale, "Made-up photo.webp", await tinyPicture("webp"));
    const section = await sectionId("Training");
    await saveOfficial(kale, section, docOf(p("Marker WITH-PICTURE"), picture(shown)));
    const { id } = await addNote(kale, { body: docOf(p("Marker NOTE-WITH-PICTURE"), picture(inNote)) });
    await sortNote(kale, id, await asSystem((db) => loadTree(db)), { sectionIds: [section], businessTag: null, sorted: true });

    const plain = await openWord((await exportSections(kale, { sectionIds: [section], format: "word" })).bytes);
    expect(plain.media).toHaveLength(2);
    const internal = await openWord((await exportSections(kale, { sectionIds: [section], format: "word", discussion: true })).bytes);
    expect(internal.media).toHaveLength(3);
    expect((await exportSections(kale, { sectionIds: [section], format: "pdf", discussion: true })).bytes.length).toBeGreaterThan(1000);

    // The file store loses the picture's bytes: the export still comes out, with one line in its place.
    const before = process.env.FILES_DIR;
    process.env.FILES_DIR = `${before}-not-there`;
    try {
      const without = await openWord((await exportSections(kale, { sectionIds: [section], format: "word" })).bytes);
      const at = without.paragraphs.indexOf("Marker WITH-PICTURE");
      expect(without.paragraphs[at + 1]).toBe("[Picture not included: Made-up chart.png]");
    } finally {
      process.env.FILES_DIR = before;
    }
  });

  it("uses the logo Settings names, and the built-in one again when that picture is removed or was never chosen", async () => {
    const logoBytes = async (actor: Actor) => {
      const word = await openWord((await exportSections(actor, { sectionIds: [benefits], format: "word" })).bytes);
      expect(word.media).toHaveLength(1);
      return word.files.get(word.media[0])!;
    };
    const builtIn = await logoBytes(kale);
    const own = await addPicture(kale, "Made-up logo.png", await tinyPicture("png", { width: 120, height: 60 }));
    await saveExportSettings(kale, { fileType: "word", logoDocumentId: own });
    const chosen = await logoBytes(kale);
    expect(chosen.equals(builtIn)).toBe(false);
    // An Advisor's export finds the same logo (settings are readable with "read").
    expect((await logoBytes(karen)).equals(chosen)).toBe(true);
    await saveExportSettings(kale, { fileType: "word", logoDocumentId: null });
    expect((await logoBytes(kale)).equals(builtIn)).toBe(true);
  });
});

describe("an export only reads", () => {
  it("runs in a transaction the database itself refuses to write in", async () => {
    const why = await refusal(readOnly(kale, (tx) => tx.execute(sql`update sections set title = 'Made-up change' where id = ${wages}`)));
    expect(why).toMatch(/read-only transaction/);
    const insert = await refusal(
      readOnly(kale, (tx) => tx.execute(sql`insert into activity_log (user_id, action, entity_type, summary) values (${kale.id}, 'export.made', 'export', 'x')`)),
    );
    expect(insert).toMatch(/read-only transaction/);
    // The read itself works in it, under the person's own rights.
    expect((await readOnly(karen, (tx) => loadExport(tx, karen, { sectionIds: [wages], discussion: false }))).parts).toHaveLength(1);
  });

  it("a handbook cannot be exported by an Advisor", async () => {
    await expect(exportHandbook(karen, "11111111-1111-4111-8111-111111111111", "word")).rejects.toThrow("You don't have permission to do that.");
  });
});
