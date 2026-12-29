import { desc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog, handbookConfigs } from "@/db/schema";
import { exportHandbook } from "@/lib/export";
import { CONTENTS_HEADING } from "@/lib/export/model";
import { EXPORT_PROBLEMS, ExportProblem } from "@/lib/export/problems";
import {
  HANDBOOK_TITLE_START,
  NO_PARTS,
  TOO_MANY_PARTS,
  addHandbook,
  editHandbook,
  leftOutNotices,
  listHandbooks,
  listPartChoices,
  listRemovedHandbooks,
  loadHandbook,
  partsCount,
  removeHandbook,
  restoreHandbook,
} from "@/lib/handbooks";
import { addNote, sortNote } from "@/lib/notes";
import { saveOfficial } from "@/lib/official";
import type { Actor } from "@/lib/permissions";
import { EMPTY_DOC } from "@/lib/richtext";
import { archiveSection, createSection, loadTree, restoreSection } from "@/lib/sections";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { docOf, openPdf, openWord, p, sectionId, squash } from "./helpers/export";
import { withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

const NO_PERMISSION = "You don't have permission to do that.";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let wages: string;
let hiring: string;
let training: string;
let benefits: string;

const view = async (id: string) => (await asSystem((db) => loadHandbook(db, id)))!;
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const lastLog = async () => (await asSystem((db) => db.select().from(activityLog).orderBy(desc(activityLog.id)).limit(1)))[0];
const logCount = async () => (await asSystem((db) => db.select({ id: activityLog.id }).from(activityLog))).length;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  [wages, hiring, training, benefits] = await Promise.all(["Wages", "Hiring", "Training", "Benefits"].map(sectionId));
  await saveOfficial(kale, wages, docOf(p("Marker HANDBOOK-WAGES")));
  await saveOfficial(kale, hiring, docOf(p("Marker HANDBOOK-HIRING")));
  await saveOfficial(casey, training, docOf(p("Marker HANDBOOK-TRAINING")));
  // (Benefits has no official text.)
});

describe("a saved handbook", () => {
  it("keeps its parts in the order chosen, not the manual's, and its title as one line", async () => {
    const { id } = await addHandbook(kale, { title: "  Made-up \t Handbook \n 2027 ", subtitle: "  For the   made-up team ", sectionIds: [training, wages, hiring] });
    const saved = await view(id);
    expect(saved.title).toBe("Made-up Handbook 2027");
    expect(saved.subtitle).toBe("For the made-up team");
    expect(saved.parts).toEqual([
      { sectionId: training, state: "ok", number: "2.4", title: "Training" },
      { sectionId: wages, state: "ok", number: "2.1", title: "Wages" },
      { sectionId: hiring, state: "ok", number: "2.3", title: "Hiring" },
    ]);
    expect(saved.history.addedByName).toBe("Kale");
    expect(leftOutNotices(saved)).toEqual([]);
    const log = await lastLog();
    expect(log).toMatchObject({ userId: kale.id, action: "handbook.added", entityId: id, summary: 'Added the handbook "Made-up Handbook 2027" (3 parts)' });
    expect(partsCount(1)).toBe("1 part");
    expect(HANDBOOK_TITLE_START).toBe("Employee Handbook");
    // The line under the title is optional.
    const plain = await addHandbook(casey, { title: "Made-up plain", subtitle: "   ", sectionIds: [wages] });
    expect((await view(plain.id)).subtitle).toBeNull();
  });

  it("is for Owners: an Advisor can make, change, remove or restore none", async () => {
    const { id } = await addHandbook(kale, { title: "Made-up owners only", sectionIds: [wages] });
    const before = await logCount();
    await expect(addHandbook(karen, { title: "Made-up", sectionIds: [wages] })).rejects.toThrow(NO_PERMISSION);
    await expect(editHandbook(karen, id, { title: "Changed", sectionIds: [wages] }, await seenOf(id))).rejects.toThrow(NO_PERMISSION);
    await expect(removeHandbook(karen, id)).rejects.toThrow(NO_PERMISSION);
    await expect(restoreHandbook(karen, id)).rejects.toThrow(NO_PERMISSION);
    // Someone the app still takes for an Owner, whose role lost the permission a moment ago: the database has the last word.
    const stale: Actor = { ...karen, permissions: kale.permissions };
    await expect(addHandbook(stale, { title: "Made-up", sectionIds: [wages] })).rejects.toThrow(NO_PERMISSION);
    await expect(removeHandbook(stale, id)).rejects.toThrow(NO_PERMISSION);
    expect(await view(id)).toMatchObject({ title: "Made-up owners only", removedAt: null });
    expect(await logCount()).toBe(before);
  });

  it("needs a title and at least one part, each a section in use with official text, none twice", async () => {
    const refused = (input: Parameters<typeof addHandbook>[1]) => addHandbook(kale, input).then(
      () => "saved",
      (error: Error) => error.message,
    );
    expect(await refused({ title: "  ", sectionIds: [wages] })).toBe('Fill in "Title" before saving.');
    expect(await refused({ title: "x".repeat(121), sectionIds: [wages] })).toBe('"Title" can be up to 120 characters. This is 121.');
    expect(await refused({ title: "Made-up", sectionIds: [] })).toBe(NO_PARTS);
    expect(await refused({ title: "Made-up", sectionIds: [wages, hiring, wages] })).toBe('"2.1 Wages" is in the parts twice. Take one of them out, then save again.');
    expect(await refused({ title: "Made-up", sectionIds: [wages, benefits] })).toBe(
      '"2.2 Benefits" has no official text right now, so it can\'t be a part. Take it out of the parts, then save again.',
    );
    expect(await refused({ title: "Made-up", sectionIds: Array.from({ length: 201 }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`) })).toBe(TOO_MANY_PARTS);
    for (const unreadable of [undefined, "x", [wages, 7], ["not-an-id"]]) {
      expect(await refused({ title: "Made-up", sectionIds: unreadable })).toMatch(/^That could not be read, so nothing was saved\./);
    }
    const old = await createSection(kale, { title: "Made-up archived part", parentId: null });
    await saveOfficial(kale, old, docOf(p("Marker OLD")));
    await archiveSection(kale, old);
    expect(await refused({ title: "Made-up", sectionIds: [wages, old] })).toBe(
      '"Made-up archived part" is no longer in the manual. Take it out of the parts, then save again.',
    );
    expect(await asSystem((db) => db.select().from(handbookConfigs).where(eq(handbookConfigs.title, "Made-up")))).toEqual([]);
  });

  it("offers every section as a part, in the manual's order, and marks the ones with no official text", async () => {
    const choices = await asSystem((db) => listPartChoices(db));
    const tree = await asSystem((db) => loadTree(db));
    expect(choices.slice(0, 2).map((choice) => choice.number)).toEqual([tree[0].number, tree[0].children[0].number]);
    const byTitle = new Map(choices.map((choice) => [choice.title, choice]));
    expect(byTitle.get("Wages")).toMatchObject({ number: "2.1", depth: 2, hasText: true });
    expect(byTitle.get("Benefits")).toMatchObject({ number: "2.2", hasText: false });
    // Official text that was emptied again counts as none.
    const emptied = await sectionId("Scheduling");
    await saveOfficial(kale, emptied, docOf(p("Marker SOON-EMPTY")));
    await saveOfficial(kale, emptied, EMPTY_DOC);
    expect((await asSystem((db) => listPartChoices(db))).find((choice) => choice.id === emptied)?.hasText).toBe(false);
  });

  it("a change is saved with what changed in the log; saving the same again changes and logs nothing", async () => {
    const { id } = await addHandbook(kale, { title: "Made-up to change", sectionIds: [wages, hiring] });
    expect(await editHandbook(casey, id, { title: "Made-up to change", sectionIds: [hiring, wages] }, await seenOf(id))).toEqual({ changed: true });
    expect((await view(id)).parts.map((part) => part.title)).toEqual(["Hiring", "Wages"]);
    expect(await lastLog()).toMatchObject({ userId: casey.id, action: "handbook.changed", summary: 'Changed the handbook "Made-up to change": parts' });
    expect(await view(id)).toMatchObject({ updatedByName: "Casey" });

    const before = await logCount();
    expect(await editHandbook(kale, id, { title: " Made-up  to change ", subtitle: "", sectionIds: [hiring, wages] }, await seenOf(id))).toEqual({ changed: false });
    expect(await logCount()).toBe(before);

    await editHandbook(kale, id, { title: "Made-up changed", subtitle: "A made-up line", sectionIds: [hiring] }, await seenOf(id));
    expect((await lastLog()).summary).toBe('Changed the handbook "Made-up changed": title, line under the title, parts');
    // The parts are checked on a change as well.
    await expect(editHandbook(kale, id, { title: "Made-up changed", sectionIds: [benefits] }, await seenOf(id))).rejects.toThrow(/has no official text right now/);
  });

  it("is not overwritten unnoticed: a save from a page opened before someone else's change is refused, saying who", async () => {
    const { id } = await addHandbook(kale, { title: "Made-up shared", sectionIds: [wages] });
    const opened = await seenOf(id);
    await editHandbook(casey, id, { title: "Made-up shared", sectionIds: [wages, hiring] }, opened);
    await expect(editHandbook(kale, id, { title: "Made-up mine", sectionIds: [wages] }, opened)).rejects.toThrow(
      "Casey changed this handbook while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect((await view(id)).title).toBe("Made-up shared");
    // The same press again, from the page as redrawn, goes through.
    expect(await editHandbook(kale, id, { title: "Made-up mine", sectionIds: [wages] }, await seenOf(id))).toEqual({ changed: true });
    for (const unreadable of [undefined, "yesterday", 5]) {
      await expect(editHandbook(kale, id, { title: "Made-up again", sectionIds: [wages] }, unreadable)).rejects.toThrow(/could not be read/);
    }
  });

  it("is removed softly and restored as it was; a second press changes nothing; a removed one cannot be changed", async () => {
    const { id } = await addHandbook(kale, { title: "Made-up to remove", subtitle: "Kept line", sectionIds: [hiring, wages] });
    await removeHandbook(casey, id);
    expect(await view(id)).toMatchObject({ removedByName: "Casey" });
    expect((await asSystem((db) => listHandbooks(db))).some((handbook) => handbook.id === id)).toBe(false);
    expect((await asSystem((db) => listRemovedHandbooks(db))).map((handbook) => handbook.id)).toContain(id);
    expect((await lastLog()).summary).toBe('Removed the handbook "Made-up to remove"');
    const before = await logCount();
    await removeHandbook(kale, id);
    expect(await logCount()).toBe(before);
    expect(await view(id)).toMatchObject({ removedByName: "Casey" });

    await expect(editHandbook(kale, id, { title: "Made-up changed", sectionIds: [wages] }, await seenOf(id))).rejects.toThrow(
      /^Casey removed this handbook while you had it open, so nothing was saved\./,
    );
    await expect(exportHandbook(kale, id, "word")).rejects.toThrow(EXPORT_PROBLEMS.no_handbook);

    await restoreHandbook(kale, id);
    expect(await view(id)).toMatchObject({ title: "Made-up to remove", subtitle: "Kept line", removedAt: null, removedByName: null });
    expect((await view(id)).parts.map((part) => part.title)).toEqual(["Hiring", "Wages"]);
    expect((await lastLog()).summary).toBe('Restored the handbook "Made-up to remove"');
    const after = await logCount();
    await restoreHandbook(casey, id);
    expect(await logCount()).toBe(after);
    await expect(removeHandbook(kale, "11111111-1111-4111-8111-111111111111")).rejects.toThrow("That handbook could not be found. Reload the page and try again.");
  });
});

describe("exporting a saved handbook", () => {
  it("has a title page, contents, and the parts in the saved order under the sections' names without their numbers", async () => {
    const { id } = await addHandbook(kale, { title: "Made-up Staff Handbook", subtitle: "For the made-up team", sectionIds: [training, wages] });
    const file = await exportHandbook(kale, id, "word", new Date("2026-12-03T18:00:00Z"));
    expect(file.fileName).toBe("Made-up-Staff-Handbook.docx");
    const lines = (await openWord(file.bytes)).paragraphs.filter((line) => line.trim() !== "");
    const approved = (name: string) => expect.stringMatching(new RegExp(`^Approved by ${name}, `));
    expect(lines).toEqual([
      "Made-up Staff Handbook",
      "For the made-up team",
      "December 3, 2026",
      CONTENTS_HEADING,
      "Training",
      "Wages",
      "Training",
      "Marker HANDBOOK-TRAINING",
      approved("Casey"),
      "Wages",
      "Marker HANDBOOK-WAGES",
      approved("Kale"),
    ]);
    const pdf = await openPdf((await exportHandbook(casey, id, "pdf", new Date("2026-12-03T18:00:00Z"))).bytes);
    expect(pdf.pages).toHaveLength(4);
    expect(squash(pdf.pages[1])).toContain(`${CONTENTS_HEADING} Training 3 Wages 4`);
    expect(squash(pdf.pages[2])).toMatch(/^Training Marker HANDBOOK-TRAINING Approved by Casey, /);
  });

  it("never has discussion in it, whatever is filed under its sections", async () => {
    const { id: note } = await addNote(kale, { body: docOf(p("Marker HANDBOOK-NOTE")) });
    await sortNote(kale, note, await asSystem((db) => loadTree(db)), { sectionIds: [wages], businessTag: null, sorted: true });
    const { id } = await addHandbook(kale, { title: "Made-up official only", sectionIds: [wages] });
    const word = await openWord((await exportHandbook(kale, id, "word")).bytes);
    expect(word.words).toContain("Marker HANDBOOK-WAGES");
    expect(word.words).not.toContain("HANDBOOK-NOTE");
    expect(word.words).not.toContain("Discussion");
    expect(word.words).not.toContain("Internal copy");
  });

  it("has the manual's words as they are now: the saved handbook stores which sections, never their words", async () => {
    const section = await sectionId("Store Hours");
    await saveOfficial(kale, section, docOf(p("Marker HOURS-BEFORE")));
    const { id } = await addHandbook(kale, { title: "Made-up current", sectionIds: [section] });
    expect((await openWord((await exportHandbook(kale, id, "word")).bytes)).words).toContain("Marker HOURS-BEFORE");
    const saved = await asSystem((db) => db.select().from(handbookConfigs).where(eq(handbookConfigs.id, id)));
    await saveOfficial(casey, section, docOf(p("Marker HOURS-AFTER")));
    const again = await openWord((await exportHandbook(kale, id, "word")).bytes);
    expect(again.words).toContain("Marker HOURS-AFTER");
    expect(again.words).not.toContain("HOURS-BEFORE");
    expect(again.paragraphs.some((line) => /^Approved by Casey, /.test(line))).toBe(true);
    // Exporting and the change to the manual left the saved handbook exactly as it was.
    expect(await asSystem((db) => db.select().from(handbookConfigs).where(eq(handbookConfigs.id, id)))).toEqual(saved);
  });

  it("leaves out parts that are no longer in the manual or have no official text now, and its page says which beforehand", async () => {
    const leaving = await createSection(kale, { title: "Made-up leaving", parentId: null });
    await saveOfficial(kale, leaving, docOf(p("Marker LEAVING")));
    const emptied = await sectionId("Opening Procedures");
    await saveOfficial(kale, emptied, docOf(p("Marker EMPTIED")));
    const { id } = await addHandbook(kale, { title: "Made-up with gaps", sectionIds: [leaving, wages, emptied] });
    await archiveSection(kale, leaving);
    await saveOfficial(kale, emptied, EMPTY_DOC);

    const saved = await view(id);
    expect(saved.parts.map((part) => part.state)).toEqual(["gone", "ok", "no_text"]);
    expect(leftOutNotices(saved)).toEqual([
      "These parts are no longer in the manual and will be left out: Made-up leaving",
      "These parts have no official text right now and will be left out: 3.2 Opening Procedures",
    ]);
    const word = await openWord((await exportHandbook(kale, id, "word")).bytes);
    expect(word.words).toContain("Marker HANDBOOK-WAGES");
    expect(word.words).not.toContain("LEAVING");
    expect(word.paragraphs).not.toContain("Opening Procedures");
    // The saved list is kept as it is: when the section comes back, so does the part.
    await restoreSection(kale, leaving);
    expect((await view(id)).parts[0]).toMatchObject({ state: "ok", title: "Made-up leaving" });
    expect((await openWord((await exportHandbook(kale, id, "word")).bytes)).words).toContain("Marker LEAVING");

    // Nothing left to export: a sentence, not an empty file.
    const only = await addHandbook(kale, { title: "Made-up nothing left", sectionIds: [leaving] });
    await archiveSection(kale, leaving);
    const refused = await exportHandbook(kale, only.id, "pdf").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ExportProblem);
    expect((refused as ExportProblem).code).toBe("nothing");
  });

  it("is for Owners only, by the rules and by the file type asked for", async () => {
    const { id } = await addHandbook(kale, { title: "Made-up for owners", sectionIds: [wages] });
    await expect(exportHandbook(karen, id, "word")).rejects.toThrow(NO_PERMISSION);
    await expect(exportHandbook(kale, id, "html")).rejects.toThrow(EXPORT_PROBLEMS.failed);
    await expect(exportHandbook(kale, "not-an-id", "word")).rejects.toThrow(EXPORT_PROBLEMS.no_handbook);
    await expect(exportHandbook(kale, undefined, "word")).rejects.toThrow(EXPORT_PROBLEMS.no_handbook);
  });
});
