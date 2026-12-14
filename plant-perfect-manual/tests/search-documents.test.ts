import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { documents } from "@/db/schema";
import { linkDocumentToSection, loadDocument, recordDocument, removeDocument, renameDocument, restoreDocument, takeOffDocument } from "@/lib/documents";
import type { Actor } from "@/lib/permissions";
import { MAX_PER_TYPE, type SearchFilters, search } from "@/lib/search";
import { archiveSection, createSection, flattenTree, loadTree } from "@/lib/sections";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * Search over the documents library. A document is found by its name and
 * by nothing else: what is inside a file is not searched. Everything in
 * here is made up.
 *
 *   Kind      Words searched   Date        Written by     Section                    Business
 *   Document  name             day added   who uploaded   linked sections and below  tag
 */

const run = (query: string, filters?: SearchFilters) => asSystem(async (db) => search(db, await loadTree(db), query, filters));
const names = async (query: string, filters?: SearchFilters) => (await run(query, filters)).documents.map((hit) => hit.name);
/** A time in the past, a number of minutes after noon (US Central) on November 5, 2026: "newest added first" is then known. */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 5, 18, minutes));

let kale: Actor;
let casey: Actor;
let karen: Actor;
const ids: Record<string, string> = {};
const section: Record<string, string> = {};

async function upload(by: Actor, name: string, bytes: Uint8Array, more: { businessTag?: string; now?: Date } = {}): Promise<string> {
  return (await recordDocument(by, { key: await storeFile(bytes), name, ...more })).id;
}

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  for (const node of flattenTree(await asSystem((db) => loadTree(db)))) section[node.title] = node.id;

  ids.permit = await upload(kale, "Kumquat grove permit.pdf", sampleFile.pdf("walnut inside"), { businessTag: "garden_center", now: at(1) });
  ids.photo = await upload(casey, "kumquat stand.jpg", sampleFile.jpeg("stand"), { businessTag: "coffee_shop", now: at(2) });
  ids.prices = await upload(kale, "Prices for KUMQUAT jam.xlsx", sampleFile.zip("prices"), { businessTag: "both", now: at(3) });
  ids.notes = await upload(casey, "Call list.txt", sampleFile.text("Call the kumquat grower about the walnut crates"), { now: at(4) });
  // Late in the evening of November 6, US Central: already November 7 by the clock the database keeps.
  ids.late = await upload(kale, "Kumquat night delivery.png", sampleFile.png("late"), { now: new Date("2026-11-07T04:30:00Z") });
  ids.old = await upload(kale, "Kumquat leaflet.pdf", sampleFile.pdf("leaflet"), { now: at(6) });
  await removeDocument(kale, ids.old);

  await linkDocumentToSection(kale, ids.permit, section.Signage);
  await linkDocumentToSection(kale, ids.photo, section.Quotes);
  await linkDocumentToSection(kale, ids.prices, section.Finance);
  await linkDocumentToSection(kale, ids.prices, section.Wages);
});

describe("search over the documents library", () => {
  it("finds a document by the words of its name, capitals ignored, the newest added first, and never a removed one", async () => {
    expect(await names("kumquat")).toEqual(["Kumquat night delivery.png", "Prices for KUMQUAT jam.xlsx", "kumquat stand.jpg", "Kumquat grove permit.pdf"]);
    expect(await names("jam kumquat")).toEqual(["Prices for KUMQUAT jam.xlsx"]);
    expect(await names("PERMIT")).toEqual(["Kumquat grove permit.pdf"]);
    expect(await names(".jpg")).toEqual(["kumquat stand.jpg"]);
    expect(await names("kumquat leaflet")).toEqual([]);
    expect((await run("kumquat")).moreDocuments).toBe(false);
    await restoreDocument(kale, ids.old);
    expect(await names("kumquat leaflet")).toEqual(["Kumquat leaflet.pdf"]);
    await removeDocument(kale, ids.old);
    expect(await names("kumquat leaflet")).toEqual([]);
  });

  it("looks at the name and nothing else: not what is inside the file, its type, or who uploaded it", async () => {
    // "walnut" is inside two of the files, in none of the names.
    expect(await names("walnut")).toEqual([]);
    expect(await names("grower")).toEqual([]);
    expect(await names("photo")).toEqual([]);
    expect(await names("excel")).toEqual([]);
    expect(await names("casey")).toEqual([]);
    // A percent sign or an underscore is a character like any other, not "anything".
    expect(await names("kum%at")).toEqual([]);
    expect(await names("kumqua_")).toEqual([]);
    // A name that changes is found by its new words, and no longer by the old ones.
    await renameDocument(kale, ids.notes, "Kumquat growers to call.txt");
    expect(await names("growers")).toEqual(["Kumquat growers to call.txt"]);
    expect(await names("call list")).toEqual([]);
    await renameDocument(kale, ids.notes, "Call list.txt");
  });

  it("hands over what a row shows and where it leads", async () => {
    const [hit] = (await run("grove permit")).documents;
    expect(hit).toEqual({
      id: ids.permit,
      href: `/documents/${ids.permit}`,
      name: "Kumquat grove permit.pdf",
      kind: "pdf",
      kindWords: "PDF",
      sizeWords: `${sampleFile.pdf("walnut inside").length} bytes`,
      excerpt: null,
      businessTag: "garden_center",
      createdAt: at(1),
      addedByName: "Kale",
    });
    expect((await run("kumquat stand")).documents[0]).toMatchObject({ kind: "jpeg", kindWords: "Photo", businessTag: "coffee_shop", addedByName: "Casey" });
    // An Advisor finds documents like anyone who can read.
    expect((await asUser(karen.id, async (tx) => search(tx, await loadTree(tx), "kumquat"))).documents).toHaveLength(4);
  });

  it("the date filter looks at the day the document was added, in US Central time", async () => {
    expect(await names("kumquat", { from: "2026-11-06" })).toEqual(["Kumquat night delivery.png"]);
    expect(await names("kumquat", { from: "2026-11-06", to: "2026-11-06" })).toEqual(["Kumquat night delivery.png"]);
    expect(await names("kumquat", { from: "2026-11-07" })).toEqual([]);
    expect(await names("kumquat", { to: "2026-11-05" })).toEqual(["Prices for KUMQUAT jam.xlsx", "kumquat stand.jpg", "Kumquat grove permit.pdf"]);
    expect(await names("kumquat", { to: "2026-11-04" })).toEqual([]);
    expect(await names("kumquat", { from: "2026-11-05", to: "2026-11-05" })).toHaveLength(3);
  });

  it("'written by' is who uploaded it", async () => {
    expect(await names("kumquat", { authorId: casey.id })).toEqual(["kumquat stand.jpg"]);
    expect(await names("kumquat", { authorId: kale.id })).toEqual(["Kumquat night delivery.png", "Prices for KUMQUAT jam.xlsx", "Kumquat grove permit.pdf"]);
    expect(await names("kumquat", { authorId: karen.id })).toEqual([]);
    // Renaming a document does not make it the renamer's.
    await renameDocument(casey, ids.permit, "Kumquat grove permit, signed.pdf");
    expect(await names("signed", { authorId: casey.id })).toEqual([]);
    expect(await names("signed", { authorId: kale.id })).toEqual(["Kumquat grove permit, signed.pdf"]);
    await renameDocument(kale, ids.permit, "Kumquat grove permit.pdf");
  });

  it("the business filter also finds what is tagged Both, and leaves out what has no business", async () => {
    expect(await names("kumquat", { business: "garden_center" })).toEqual(["Prices for KUMQUAT jam.xlsx", "Kumquat grove permit.pdf"]);
    expect(await names("kumquat", { business: "coffee_shop" })).toEqual(["Prices for KUMQUAT jam.xlsx", "kumquat stand.jpg"]);
    expect(await names("kumquat", { business: "both" })).toEqual(["Prices for KUMQUAT jam.xlsx"]);
  });

  it("the section filter finds what is linked to that section or to one under it, as it is linked now", async () => {
    expect(await names("kumquat", { sectionId: section.Signage })).toEqual(["Kumquat grove permit.pdf"]);
    // Finance holds Quotes.
    expect(await names("kumquat", { sectionId: section.Finance })).toEqual(["Prices for KUMQUAT jam.xlsx", "kumquat stand.jpg"]);
    expect(await names("kumquat", { sectionId: section.Quotes })).toEqual(["kumquat stand.jpg"]);
    expect(await names("kumquat", { sectionId: section.Wages })).toEqual(["Prices for KUMQUAT jam.xlsx"]);
    // A document in two sections is found once under a section that holds both.
    await linkDocumentToSection(kale, ids.prices, section.Quotes);
    expect(await names("kumquat", { sectionId: section.Finance })).toEqual(["Prices for KUMQUAT jam.xlsx", "kumquat stand.jpg"]);
    // Linked to nothing: under no section.
    expect(await names("night", { sectionId: section.Finance })).toEqual([]);
    expect(await names("kumquat", { sectionId: section.Benefits })).toEqual([]);
    // A link that was taken off no longer counts.
    const view = (await asSystem((db) => loadDocument(db, ids.photo)))!;
    await takeOffDocument(kale, view.sections[0].linkId);
    expect(await names("kumquat", { sectionId: section.Quotes })).toEqual(["Prices for KUMQUAT jam.xlsx"]);
    await linkDocumentToSection(kale, ids.photo, section.Quotes);
    // A document linked to a subsection stays under the section above it after the subsection is archived.
    const crates = await createSection(kale, { parentId: section.Finance, title: "Crates" });
    await linkDocumentToSection(kale, ids.late, crates);
    expect(await names("night", { sectionId: section.Finance })).toEqual(["Kumquat night delivery.png"]);
    await archiveSection(kale, crates);
    expect(await names("night", { sectionId: section.Finance })).toEqual(["Kumquat night delivery.png"]);
  });

  it("the filters work together", async () => {
    expect(await names("kumquat", { sectionId: section.Finance, business: "coffee_shop", authorId: casey.id, to: "2026-11-05" })).toEqual(["kumquat stand.jpg"]);
    expect(await names("kumquat", { sectionId: section.Finance, business: "coffee_shop", authorId: casey.id, from: "2026-11-06" })).toEqual([]);
    expect(await names("kumquat", { sectionId: section.Finance, business: "garden_center", authorId: casey.id })).toEqual([]);
  });

  it("shows the newest 50 and says when there are more", async () => {
    await asSystem((db) =>
      db.insert(documents).values(
        Array.from({ length: MAX_PER_TYPE }, (_, i) => ({
          name: `Quince scan ${String(i + 1).padStart(2, "0")}.pdf`,
          kind: "pdf" as const,
          sizeBytes: 100 + i,
          storageKey: (i + 1).toString(16).padStart(32, "0"),
          createdBy: kale.id,
          createdAt: at(100 + i),
        })),
      ),
    );
    const exactly = await run("quince");
    expect([exactly.documents.length, exactly.moreDocuments]).toEqual([MAX_PER_TYPE, false]);
    expect(exactly.documents[0].name).toBe("Quince scan 50.pdf");
    expect(exactly.documents.at(-1)!.name).toBe("Quince scan 01.pdf");
    await upload(kale, "Quince scan 51.pdf", sampleFile.pdf("one more"), { now: at(200) });
    const more = await run("quince");
    expect([more.documents.length, more.moreDocuments]).toEqual([MAX_PER_TYPE, true]);
    expect([more.documents[0].name, more.documents.at(-1)!.name]).toEqual(["Quince scan 51.pdf", "Quince scan 02.pdf"]);
    // The other groups are as they were: nothing else is called "quince".
    expect(more).toMatchObject({ todos: [], quotes: [], notes: [], moreNotes: false, moreTodos: false });
    expect((await run("quince scan 07")).moreDocuments).toBe(false);
  });

  it("a search too short to search by finds no documents", async () => {
    expect(await run("k")).toMatchObject({ documents: [], moreDocuments: false });
    expect(await run("")).toMatchObject({ documents: [], moreDocuments: false });
  });
});
