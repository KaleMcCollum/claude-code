import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { activityLog, documentLinks, documents, sections } from "@/db/schema";
import {
  ATTACH_KIND_WORDS,
  CHOOSE_A_SECTION,
  DECIDED_KEEPS_FILES,
  DOCUMENT_LIST_SORT,
  type DocumentFilters,
  FILE_NOT_ARRIVED,
  FILE_NOT_READ,
  SECTION_CANNOT_BE_LINKED,
  attachmentsFor,
  editDocument,
  linkDocumentToSection,
  listAttachments,
  documentUseWords,
  listDocuments,
  listDocumentsOfSection,
  listRemovedDocuments,
  loadDocument,
  loadStoredDocument,
  recordDocument,
  removeDocument,
  renameDocument,
  restoreDocument,
  startUpload,
  takeOffDocument,
} from "@/lib/documents";
import { FILES_NOT_SET_UP, FILE_IS_EMPTY, isStorageKey, newStorageKey } from "@/lib/files";
import { addNote, removeNote, restoreNote, sortNote } from "@/lib/notes";
import { addPayment, removePayment, restorePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { approveProposal, createProposal, declineProposal, withdrawProposal } from "@/lib/proposals";
import { addQuote, removeQuote, restoreQuote } from "@/lib/quotes";
import {
  ATTACH_KINDS,
  CHOOSE_SECTION_CHOICE,
  DOCUMENTS_PATH,
  DOCUMENT_FACT_LABELS,
  DOCUMENT_LABELS,
  DOCUMENT_SORTS,
  DOCUMENT_SORT_LABELS,
  DOCUMENT_SORT_WORDS,
  MAX_FILE_BYTES,
  documentDownloadPath,
  documentFilePath,
  documentPath,
  isAttachKind,
  isDocumentSort,
} from "@/lib/record-fields";
import { FORM_UNREADABLE, historyLine, removedLine } from "@/lib/records";
import type { RichDoc } from "@/lib/richtext";
import { archiveSection, createSection, flattenTree, loadTree, restoreSection } from "@/lib/sections";
import { changeUserRole } from "@/lib/users";
import { addVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { bytesOf, sampleFile, storeFile, streamOf, testStore, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * The documents library. The files, vendors and amounts are made up.
 */

const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const view = async (id: string) => (await asSystem((db) => loadDocument(db, id)))!;
/** What an edit page hands its form: the time the record was last changed. */
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const row = async (id: string) => (await asSystem((db) => db.select().from(documents).where(eq(documents.id, id))))[0];
const linksOf = (id: string) =>
  asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)).orderBy(asc(documentLinks.createdAt), asc(documentLinks.id)));
const logOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
const lines = async (id: string) => (await logOf(id)).map((entry) => entry.summary);
/** The names in the library, with the filters given. */
const shown = async (filters: DocumentFilters = {}, limit?: number) => (await asSystem((db) => listDocuments(db, filters, limit))).rows.map((document) => document.name);
const count = async () => (await asSystem((db) => db.select({ id: documents.id }).from(documents))).length;
/** A moment, so that two changes never carry the same time. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
/** A time in the past, a number of minutes after noon on November 2, 2026 (so that "newest first" is known). */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 18, minutes));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";
const DENIED = "You don't have permission to do that.";
const folder = () => process.env.FILES_DIR as string;
/** 9,000 bytes of the letter "a", with one byte that no text holds at this place. */
const longText = (zeroAt: number) => {
  const bytes = new Uint8Array(9000).fill(0x61);
  bytes[zeroAt] = 0;
  return bytes;
};

let kale: Actor;
let casey: Actor;
let karen: Actor;
let signage: string;
let wages: string;
let finance: string;
let quotesSection: string;
let vendorId: string;
let quoteId: string;
let paymentId: string;
let typedPaymentId: string;
let noteId: string;
let proposalId: string;

/** Send a made-up file the way an upload does and record it: the two steps of an upload, without the browser. */
async function upload(
  name: string,
  bytes: Uint8Array = sampleFile.pdf(name),
  extra: { businessTag?: unknown; attachTo?: unknown; now?: Date; by?: Actor } = {},
): Promise<string> {
  const { by, ...rest } = extra;
  const key = await storeFile(bytes);
  return (await recordDocument(by ?? kale, { key, name, ...rest })).id;
}

const newProposal = (title: string, sectionId: string = wages) => createProposal(kale, { kind: "decision", sectionId, title, proposedOfficial: doc(`${title}.`) });

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  const tree = flattenTree(await asSystem((db) => loadTree(db)));
  signage = tree.find((node) => node.title === "Signage")!.id;
  wages = tree.find((node) => node.title === "Wages")!.id;
  finance = tree.find((node) => node.title === "Finance")!.id;
  quotesSection = tree.find((node) => node.title === "Quotes")!.id;
  vendorId = (await addVendor(kale, { name: "", company: "Prairie Sign Works", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
  quoteId = (
    await addQuote(kale, { project: "Front sign", vendorId, amount: "4200.50", receivedOn: "", validUntil: "", workDate: "", businessTag: "garden_center", sectionId: "" })
  ).id;
  paymentId = (
    await addPayment(kale, { paidOn: "2026-11-28", vendorId, amount: "1200", method: "check", purpose: "Half up front", businessTag: "coffee_shop", quoteId: "" })
  ).id;
  typedPaymentId = (
    await addPayment(kale, { paidOn: "2026-11-29", vendorId: "typed", paidTo: "County permit office", amount: "85.50", method: "card", purpose: "Sign permit", businessTag: "both", quoteId: "" })
  ).id;
  noteId = (await addNote(kale, { body: doc("The sign shop sent its permit"), now: new Date("2026-11-20T18:00:00Z") })).id;
  proposalId = await newProposal("Sign rules");
});

describe("the documents library", () => {
  let ids: Record<string, string>;

  beforeAll(async () => {
    ids = {
      permit: await upload("Sign permit.pdf", sampleFile.pdf(), { businessTag: "garden_center", now: at(1) }),
      banner: await upload("banner proof.png", sampleFile.png(), { businessTag: "coffee_shop", now: at(2), by: casey }),
      lease: await upload("Lease.docx", sampleFile.zip(), { businessTag: "both", now: at(3) }),
      budget: await upload("Budget.xlsx", sampleFile.zip("a budget"), { now: at(4), by: casey }),
      orders: await upload("orders.csv", sampleFile.csv(), { now: at(5) }),
      notes: await upload("Notes for the sign shop.txt", sampleFile.text(), { businessTag: "garden_center", now: at(6), by: casey }),
      photo: await upload("IMG_0012.jpg", sampleFile.jpeg(), { now: at(7) }),
    };
    await linkDocumentToSection(kale, ids.permit, signage);
    await linkDocumentToSection(kale, ids.banner, quotesSection);
    await linkDocumentToSection(kale, ids.lease, quotesSection);
    await linkDocumentToSection(kale, ids.lease, signage);
    await linkDocumentToSection(kale, ids.orders, finance);
    await linkDocumentToSection(kale, ids.photo, wages);
  });

  it("is in order of name, A to Z, unless another order is chosen", async () => {
    const aToZ = ["banner proof.png", "Budget.xlsx", "IMG_0012.jpg", "Lease.docx", "Notes for the sign shop.txt", "orders.csv", "Sign permit.pdf"];
    expect(await shown()).toEqual(aToZ);
    expect(await shown({ sort: "name" })).toEqual(aToZ);
    expect(await shown({ sort: null })).toEqual(aToZ);
    expect(DOCUMENT_LIST_SORT).toBe("name");
    expect(await shown({ sort: "name_desc" })).toEqual([...aToZ].reverse());
    // Two with the same name (a phone names every scan alike): the newest first, in either order of names.
    const older = await upload("IMG_0012.jpg", sampleFile.jpeg("an older scan"), { now: at(0) });
    const idsOf = async (sort: "name" | "name_desc") => (await asSystem((db) => listDocuments(db, { sort, search: "img_0012" }))).rows.map((document) => document.id);
    expect([await idsOf("name"), await idsOf("name_desc")]).toEqual([
      [ids.photo, older],
      [ids.photo, older],
    ]);
    await removeDocument(kale, older);
  });

  it("by date added is the newest first", async () => {
    expect(await shown({ sort: "date" })).toEqual(["IMG_0012.jpg", "Notes for the sign shop.txt", "orders.csv", "Budget.xlsx", "Lease.docx", "banner proof.png", "Sign permit.pdf"]);
  });

  it("by type is by the plain word for the type, then by name", async () => {
    expect((await asSystem((db) => listDocuments(db, { sort: "type" }))).rows.map((document) => `${document.kindWords}: ${document.name}`)).toEqual([
      "CSV: orders.csv",
      "Excel: Budget.xlsx",
      "PDF: Sign permit.pdf",
      "Photo: banner proof.png",
      "Photo: IMG_0012.jpg",
      "Text: Notes for the sign shop.txt",
      "Word: Lease.docx",
    ]);
  });

  it("by section is by the first linked section in the order of the manual; a section no longer in use after those, documents linked to none last", async () => {
    const bySection = async () =>
      (await asSystem((db) => listDocuments(db, { sort: "section" }))).rows.map((document) => `${document.sections.map((section) => section.label).join(" + ") || "-"}: ${document.name}`);
    expect(await bySection()).toEqual([
      "2.1 Wages: IMG_0012.jpg",
      "5.2 Signage + 8.2 Quotes: Lease.docx",
      "5.2 Signage: Sign permit.pdf",
      "8 Finance: orders.csv",
      "8.2 Quotes: banner proof.png",
      "-: Budget.xlsx",
      "-: Notes for the sign shop.txt",
    ]);
    // A section added at the end of the manual, linked, then archived: its document stands after every section in use.
    const storage = await createSection(kale, { parentId: null, title: "Storage" });
    await linkDocumentToSection(kale, ids.budget, storage);
    expect((await bySection()).slice(4)).toEqual(["8.2 Quotes: banner proof.png", "11 Storage: Budget.xlsx", "-: Notes for the sign shop.txt"]);
    await archiveSection(kale, storage);
    expect((await bySection()).slice(4)).toEqual(["8.2 Quotes: banner proof.png", "Storage (archived): Budget.xlsx", "-: Notes for the sign shop.txt"]);
    // A document in an archived section and in one in use stands at the one in use.
    await linkDocumentToSection(kale, ids.budget, wages);
    expect((await bySection()).slice(0, 2)).toEqual(["2.1 Wages + Storage (archived): Budget.xlsx", "2.1 Wages: IMG_0012.jpg"]);
    const [wagesLink] = (await view(ids.budget)).sections;
    await takeOffDocument(kale, wagesLink.linkId);
    const [storageLink] = (await view(ids.budget)).sections;
    await takeOffDocument(kale, storageLink.linkId);
    expect((await bySection()).slice(5)).toEqual(["-: Budget.xlsx", "-: Notes for the sign shop.txt"]);
    // A document on a record but in no section is linked to none. One in a section no longer in use stands before it, whatever their names.
    await asUser(kale.id, (tx) => tx.insert(documentLinks).values({ documentId: ids.budget, createdBy: kale.id, quoteId }));
    await restoreSection(kale, storage);
    await linkDocumentToSection(kale, ids.notes, storage);
    await archiveSection(kale, storage);
    expect((await bySection()).slice(5)).toEqual(["Storage (archived): Notes for the sign shop.txt", "-: Budget.xlsx"]);
    await takeOffDocument(kale, (await view(ids.notes)).sections[0].linkId);
    await takeOffDocument(kale, (await view(ids.budget)).records[0].linkId);
    expect((await bySection()).slice(5)).toEqual(["-: Budget.xlsx", "-: Notes for the sign shop.txt"]);
  });

  it("by who uploaded it is by that person's name, then by the document's name", async () => {
    expect((await asSystem((db) => listDocuments(db, { sort: "uploader" }))).rows.map((document) => `${document.uploadedByName}: ${document.name}`)).toEqual([
      "Casey: banner proof.png",
      "Casey: Budget.xlsx",
      "Casey: Notes for the sign shop.txt",
      "Kale: IMG_0012.jpg",
      "Kale: Lease.docx",
      "Kale: orders.csv",
      "Kale: Sign permit.pdf",
    ]);
  });

  it("the business filter also shows what is tagged Both, and leaves out what has no business", async () => {
    expect(await shown({ business: "garden_center" })).toEqual(["Lease.docx", "Notes for the sign shop.txt", "Sign permit.pdf"]);
    expect(await shown({ business: "coffee_shop" })).toEqual(["banner proof.png", "Lease.docx"]);
    expect(await shown({ business: "both" })).toEqual(["Lease.docx"]);
    expect(await shown({ business: null })).toHaveLength(7);
  });

  it("the section filter shows what is linked to that section or to one under it", async () => {
    expect(await shown({ sectionId: finance })).toEqual(["banner proof.png", "Lease.docx", "orders.csv"]);
    expect(await shown({ sectionId: quotesSection })).toEqual(["banner proof.png", "Lease.docx"]);
    expect(await shown({ sectionId: signage })).toEqual(["Lease.docx", "Sign permit.pdf"]);
    // A section nothing is linked to, a section that is not there, and text that is no section at all.
    const empty = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Benefits")!.id;
    expect(await shown({ sectionId: empty })).toEqual([]);
    expect(await shown({ sectionId: NO_SUCH_ID })).toEqual([]);
    expect(await shown({ sectionId: "not-a-section" })).toEqual([]);
    // A link that was taken off no longer counts.
    const extra = await upload("Taken off again.pdf");
    await linkDocumentToSection(kale, extra, signage);
    expect(await shown({ sectionId: signage })).toEqual(["Lease.docx", "Sign permit.pdf", "Taken off again.pdf"]);
    await takeOffDocument(kale, (await view(extra)).sections[0].linkId);
    expect(await shown({ sectionId: signage })).toEqual(["Lease.docx", "Sign permit.pdf"]);
    await removeDocument(kale, extra);
  });

  it("a document linked to a subsection stays under the section above it after the subsection is archived", async () => {
    const shelves = await createSection(kale, { parentId: finance, title: "Receipts" });
    const receipt = await upload("Till receipt.jpg", sampleFile.jpeg("a receipt"));
    await linkDocumentToSection(kale, receipt, shelves);
    expect(await shown({ sectionId: finance })).toContain("Till receipt.jpg");
    await archiveSection(kale, shelves);
    expect(await shown({ sectionId: finance })).toContain("Till receipt.jpg");
    expect(await shown({ sectionId: shelves })).toEqual([]);
    await removeDocument(kale, receipt);
  });

  it("the search box finds by name: every word must be in it, capitals ignored", async () => {
    expect(await shown({ search: "sign" })).toEqual(["Notes for the sign shop.txt", "Sign permit.pdf"]);
    expect(await shown({ search: "SIGN perm" })).toEqual(["Sign permit.pdf"]);
    expect(await shown({ search: "  permit   sign  " })).toEqual(["Sign permit.pdf"]);
    expect(await shown({ search: ".docx" })).toEqual(["Lease.docx"]);
    expect(await shown({ search: "img_00" })).toEqual(["IMG_0012.jpg"]);
    expect(await shown({ search: "nothing like this" })).toEqual([]);
    // Too short to search by, or empty: the whole library.
    expect(await shown({ search: "s" })).toHaveLength(7);
    expect(await shown({ search: "" })).toHaveLength(7);
    expect(await shown({ search: null })).toHaveLength(7);
    // The type and the uploader's name are not searched, only the name.
    expect(await shown({ search: "photo" })).toEqual([]);
    expect(await shown({ search: "casey" })).toEqual([]);
  });

  it("order, filters and search work together", async () => {
    expect(await shown({ search: "sign", business: "garden_center", sort: "date" })).toEqual(["Notes for the sign shop.txt", "Sign permit.pdf"]);
    expect(await shown({ search: "sign", sectionId: signage })).toEqual(["Sign permit.pdf"]);
    expect(await shown({ business: "coffee_shop", sectionId: signage })).toEqual(["Lease.docx"]);
    expect(await shown({ business: "coffee_shop", sectionId: finance, sort: "name_desc" })).toEqual(["Lease.docx", "banner proof.png"]);
  });

  it("stops at its limit and says there are more", async () => {
    const some = await asSystem((db) => listDocuments(db, {}, 3));
    expect(some.rows.map((document) => document.name)).toEqual(["banner proof.png", "Budget.xlsx", "IMG_0012.jpg"]);
    expect(some.more).toBe(true);
    const exactly = await asSystem((db) => listDocuments(db, {}, 7));
    expect([exactly.rows.length, exactly.more]).toEqual([7, false]);
    const latest = await asSystem((db) => listDocuments(db, { sort: "date" }, 2));
    expect([latest.rows.map((document) => document.name), latest.more]).toEqual([["IMG_0012.jpg", "Notes for the sign shop.txt"], true]);
    // The filters come before the limit, and so does the search.
    const narrowed = await asSystem((db) => listDocuments(db, { search: "sign" }, 1));
    expect([narrowed.rows.map((document) => document.name), narrowed.more]).toEqual([["Notes for the sign shop.txt"], true]);
  });

  it("each row says everything a list shows, ready to show", async () => {
    const [lease] = (await asSystem((db) => listDocuments(db, { search: "lease" }))).rows;
    expect(lease).toMatchObject({
      id: ids.lease,
      name: "Lease.docx",
      kind: "word",
      kindWords: "Word",
      viewable: false,
      sizeBytes: sampleFile.zip().length,
      sizeWords: `${sampleFile.zip().length} bytes`,
      businessTag: "both",
      uploadedByName: "Kale",
      uploadedAt: at(3),
      uploadedOn: "2026-11-02",
      records: [],
      path: `/documents/${ids.lease}`,
      filePath: `/documents/${ids.lease}/file`,
      downloadPath: `/documents/${ids.lease}/file?download=1`,
      removedAt: null,
      removedByName: null,
    });
    expect(lease.sections.map((section) => [section.label, section.id, section.archived])).toEqual([
      ["5.2 Signage", signage, false],
      ["8.2 Quotes", quotesSection, false],
    ]);
    expect(historyLine(lease.history)).toBe("Added by Kale, Nov 2, 2026");
    const [photo] = (await asSystem((db) => listDocuments(db, { search: "img_" }))).rows;
    expect(photo).toMatchObject({ kind: "jpeg", kindWords: "Photo", viewable: true, businessTag: null });
    // An Advisor reads the library like anyone who can read.
    expect((await asUser(karen.id, (tx) => listDocuments(tx))).rows).toHaveLength(7);
    // The day it was added is the US Central day: half past nine in the evening there is already the next day elsewhere.
    const late = await upload("Late evening.pdf", sampleFile.pdf("late evening"), { now: new Date("2026-11-03T03:30:00Z") });
    expect((await view(late)).uploadedOn).toBe("2026-11-02");
    await removeDocument(kale, late);
  });

  it("a removed document is not in it, under any order or filter, and comes back when restored", async () => {
    await removeDocument(casey, ids.lease);
    for (const sort of DOCUMENT_SORTS) expect(await shown({ sort }), sort).not.toContain("Lease.docx");
    expect(await shown({ business: "both" })).toEqual([]);
    expect(await shown({ sectionId: signage })).toEqual(["Sign permit.pdf"]);
    expect(await shown({ search: "lease" })).toEqual([]);
    const removed = await asSystem((db) => listRemovedDocuments(db));
    expect(removed.map((document) => [document.name, document.removedByName])).toContainEqual(["Lease.docx", "Casey"]);
    expect(removedLine(removed.find((document) => document.id === ids.lease)!)).toMatch(/^Removed by Casey, /);
    await restoreDocument(kale, ids.lease);
    expect(await shown({ sectionId: signage })).toEqual(["Lease.docx", "Sign permit.pdf"]);
    expect((await asSystem((db) => listRemovedDocuments(db))).map((document) => document.name)).not.toContain("Lease.docx");
  });

  it("the removed ones are listed with the most recently removed first, up to a limit", async () => {
    const first = await upload("Removed first.pdf");
    const second = await upload("Removed second.pdf");
    await removeDocument(kale, first);
    await tick();
    await removeDocument(kale, second);
    const names = (await asSystem((db) => listRemovedDocuments(db))).map((document) => document.name);
    expect(names.slice(0, 2)).toEqual(["Removed second.pdf", "Removed first.pdf"]);
    expect((await asSystem((db) => listRemovedDocuments(db, 1))).map((document) => document.name)).toEqual(["Removed second.pdf"]);
  });

  it("the documents of one section are those linked to that very section, A to Z, without the removed ones", async () => {
    const of = async (sectionId: string, limit?: number) => asSystem((db) => listDocumentsOfSection(db, sectionId, limit));
    expect((await of(signage)).rows.map((document) => document.name)).toEqual(["Lease.docx", "Sign permit.pdf"]);
    expect((await of(quotesSection)).rows.map((document) => document.name)).toEqual(["banner proof.png", "Lease.docx"]);
    // Not those of the sections under it.
    expect((await of(finance)).rows.map((document) => document.name)).toEqual(["orders.csv"]);
    expect(await of(NO_SUCH_ID)).toEqual({ rows: [], more: false });
    expect(await of("not-a-section")).toEqual({ rows: [], more: false });
    const cut = await of(signage, 1);
    expect([cut.rows.map((document) => document.name), cut.more]).toEqual([["Lease.docx"], true]);
    await removeDocument(kale, ids.permit);
    expect((await of(signage)).rows.map((document) => document.name)).toEqual(["Lease.docx"]);
    await restoreDocument(kale, ids.permit);
    expect((await of(signage)).rows.map((document) => document.name)).toEqual(["Lease.docx", "Sign permit.pdf"]);
    // A view like any other: the section's row knows the other sections of the document too.
    expect((await of(signage)).rows[0].sections.map((section) => section.label)).toEqual(["5.2 Signage", "8.2 Quotes"]);
  });
});

describe("starting an upload", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("makes the name the bytes are kept under and says where the browser sends them", async () => {
    const start = await startUpload(kale);
    expect(isStorageKey(start.key)).toBe(true);
    expect(start).toEqual({ key: start.key, url: `/documents/upload?key=${start.key}`, method: "PUT", headers: {}, maxBytes: 26_214_400 });
    expect((await startUpload(kale)).key).not.toBe(start.key);
    // The store was told the most this one file may hold.
    expect(JSON.parse(await readFile(path.join(folder(), `${start.key}.upload`), "utf8"))).toEqual({ maxBytes: 26_214_400 });
    // The store is ready for exactly that file, and nothing is in the library yet.
    const before = await count();
    expect(await testStore().receive(start.key, streamOf(sampleFile.pdf()), null)).toEqual({ size: sampleFile.pdf().length });
    expect(await count()).toBe(before);
  });

  it("is for people who may manage records", async () => {
    await expect(startUpload(karen)).rejects.toThrow(DENIED);
    await expect(startUpload(casey)).resolves.toMatchObject({ method: "PUT" });
  });

  it("refuses in plain words where no place to keep files has been set up", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("FILES_DIR", "");
    await expect(startUpload(kale)).rejects.toThrow(FILES_NOT_SET_UP);
    await expect(recordDocument(kale, { key: newStorageKey(), name: "Plan.pdf" })).rejects.toThrow(FILES_NOT_SET_UP);
  });
});

describe("recording a file that was sent", () => {
  it("writes the document down with what the store says about the file, and one line in the activity log", async () => {
    const bytes = sampleFile.pdf("the county's permit");
    const key = await storeFile(bytes);
    const { id } = await recordDocument(casey, { key, name: "County permit.pdf" });
    expect(await row(id)).toMatchObject({
      name: "County permit.pdf",
      kind: "pdf",
      sizeBytes: bytes.length,
      storageKey: key,
      businessTag: null,
      createdBy: casey.id,
      updatedBy: casey.id,
      removedAt: null,
    });
    expect(Math.abs((await row(id)).createdAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await linksOf(id)).toEqual([]);
    const log = await logOf(id);
    expect(log.map((entry) => [entry.action, entry.entityType, entry.userId, entry.summary])).toEqual([
      ["document.added", "document", casey.id, 'Added the document "County permit.pdf"'],
    ]);
    expect(log[0].data).toEqual({ kind: "pdf", sizeBytes: bytes.length, businessTag: null, attachedTo: null });
    expect(await view(id)).toMatchObject({ name: "County permit.pdf", kindWords: "PDF", viewable: true, uploadedByName: "Casey", sections: [], records: [] });
    // The bytes are where the document says, untouched.
    expect(await bytesOf(await testStore().open(key))).toEqual(bytes);
  });

  it("the kind comes from the file's first bytes, never from its name or from anything else that was sent", async () => {
    const asPdf = await upload("Really a photo.pdf", sampleFile.jpeg());
    expect(await row(asPdf)).toMatchObject({ name: "Really a photo.pdf", kind: "jpeg" });
    const sent = { key: await storeFile(sampleFile.png()), name: "Shop front", kind: "pdf", sizeBytes: 5, size: 5, type: "application/pdf", storageKey: newStorageKey() };
    const { id } = await recordDocument(kale, sent);
    expect(await row(id)).toMatchObject({ kind: "png", sizeBytes: sampleFile.png().length, storageKey: sent.key });
    expect((await row(await upload("Old budget.xls", sampleFile.ole()))).kind).toBe("excel");
    expect((await row(await upload("Old lease.doc", sampleFile.ole()))).kind).toBe("word");
    expect((await row(await upload("Shop.webp", sampleFile.webp()))).kind).toBe("webp");
    expect((await row(await upload("IMG_0044.HEIC", sampleFile.heic()))).kind).toBe("heic");
    expect((await row(await upload("Call list.txt", sampleFile.text()))).kind).toBe("text");
    // "Plain text" is decided on the first 8,000 bytes: a byte that no text holds is found up to there, and not after.
    expect((await row(await upload("Long list.txt", longText(8000)))).kind).toBe("text");
    // Only the start of a long file is read back, so the last letter read may be cut in two: it is text all the same.
    const cutLetter = new Uint8Array(9001).fill(0x61);
    cutLetter.set([0xc3, 0xa9], 7999);
    expect((await row(await upload("Long menu.txt", cutLetter))).kind).toBe("text");
  });

  it("refuses what the library does not keep, in words that name the file, and writes nothing down", async () => {
    const before = await count();
    const refused = async (name: string, bytes: Uint8Array) => {
      const key = await storeFile(bytes);
      const outcome = await recordDocument(kale, { key, name }).then(
        () => "(it was kept)",
        (error: Error) => error.message,
      );
      // The file stays where it was sent, with no document pointing at it.
      expect(await testStore().size(key)).toBe(bytes.length);
      expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toEqual([]);
      return outcome;
    };
    expect(await refused("page.html", sampleFile.html())).toBe(
      '"page.html" is not a kind of file the app keeps, so it was not kept. It keeps PDFs, photos (JPEG, PNG, WebP or HEIC), Word and Excel files, CSV files and plain text files.',
    );
    expect(await refused("drawing.svg", sampleFile.svg())).toMatch(/^"drawing.svg" is not a kind of file the app keeps/);
    expect(await refused("photo.png", sampleFile.svg())).toMatch(/^"photo.png" is not a kind of file the app keeps/);
    expect(await refused("Archive.zip", sampleFile.zip())).toMatch(/^"Archive.zip" is not a kind of file the app keeps/);
    expect(await refused("Lease.docx", sampleFile.html())).toBe(
      '"Lease.docx" is named like a Word or Excel file, but it is not one inside, so it was not kept. Open it and save it again as a Word or Excel file, or as a PDF, then choose it again.',
    );
    expect(await refused("Orders.csv", new Uint8Array([0x61, 0x00, 0x62]))).toBe(
      '"Orders.csv" could not be read as plain text, so it was not kept. Save it again as plain text (UTF-8) or as a PDF, then choose it again.',
    );
    expect(await refused("Long list.txt", longText(7999))).toMatch(/^"Long list.txt" could not be read as plain text/);
    expect(await count()).toBe(before);
  });

  it("refuses a file that never arrived, an empty one and one over 25 MB, whatever the browser said", async () => {
    const before = await count();
    // Started, but no bytes were sent.
    const { key: started } = await startUpload(kale);
    await expect(recordDocument(kale, { key: started, name: "Plan.pdf" })).rejects.toThrow(FILE_NOT_ARRIVED);
    await expect(recordDocument(kale, { key: newStorageKey(), name: "Plan.pdf" })).rejects.toThrow(FILE_NOT_ARRIVED);
    expect(FILE_NOT_ARRIVED).toBe("That file did not arrive, so nothing was saved. Choose it again.");
    // (The store never takes these two itself; they are put there by hand, as another kind of store might hold them.)
    const empty = newStorageKey();
    await writeFile(path.join(folder(), empty), new Uint8Array(0));
    await expect(recordDocument(kale, { key: empty, name: "Empty.txt" })).rejects.toThrow(FILE_IS_EMPTY);
    const huge = newStorageKey();
    const bytes = new Uint8Array(MAX_FILE_BYTES + 1);
    bytes.set(sampleFile.pdf());
    await writeFile(path.join(folder(), huge), bytes);
    await expect(recordDocument(kale, { key: huge, name: "Huge plan.pdf" })).rejects.toThrow(
      '"Huge plan.pdf" is larger than 25 MB, which is the most the app keeps in one file. Nothing was saved.',
    );
    // Exactly 25 MB is kept.
    const most = newStorageKey();
    await writeFile(path.join(folder(), most), bytes.subarray(0, MAX_FILE_BYTES));
    const { id } = await recordDocument(kale, { key: most, name: "Largest plan.pdf" });
    expect(await view(id)).toMatchObject({ sizeBytes: 26_214_400, sizeWords: "25 MB" });
    expect(await count()).toBe(before + 1);
    await removeDocument(kale, id);
  });

  it("refuses what cannot be read as a file that was sent", async () => {
    const key = await storeFile(sampleFile.pdf());
    for (const wrong of ["", "abc", "../../etc/passwd", key.toUpperCase().replace(/[0-9]/g, "A"), `${key}0`, 12, null, undefined, { key }]) {
      await expect(recordDocument(kale, { key: wrong, name: "Plan.pdf" }), String(wrong)).rejects.toThrow(FILE_NOT_READ);
    }
    await expect(recordDocument(kale, null as never)).rejects.toThrow(FILE_NOT_READ);
    await expect(recordDocument(kale, "a file" as never)).rejects.toThrow(FILE_NOT_READ);
    expect(FILE_NOT_READ).toBe("That file could not be read, so nothing was saved. Choose it again.");
    for (const attachTo of ["the quote", 7, { kind: "quote" }, { kind: "quote", id: "not-an-id" }, { kind: "quote", id: 7 }, { kind: "vendor", id: vendorId }, { kind: "section", id: signage }, { id: quoteId }, [quoteId]]) {
      await expect(recordDocument(kale, { key, name: "Plan.pdf", attachTo }), JSON.stringify(attachTo)).rejects.toThrow(FILE_NOT_READ);
    }
    await expect(recordDocument(kale, { key, name: "Plan.pdf", businessTag: "bakery" })).rejects.toThrow("Choose Garden Center, Coffee Shop or Both.");
    expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toEqual([]);
    // Nothing chosen to add it to is the library itself.
    for (const attachTo of [null, undefined, ""]) {
      const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf(String(attachTo))), name: "Plan.pdf", attachTo });
      expect(await linksOf(id)).toEqual([]);
      await removeDocument(kale, id);
    }
  });

  it("its name is the file's own name on one line; an empty one or one too long is refused in words about the file", async () => {
    const tab = String.fromCodePoint(0x0009);
    const lineBreak = String.fromCodePoint(0x000a);
    const id = await upload(`  Sign${tab}permit${lineBreak}  final .pdf `);
    expect((await row(id)).name).toBe("Sign permit final .pdf");
    const typed = `O'Brien & Sons / caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x1f331)}.pdf`;
    expect((await row(await upload(typed))).name).toBe(typed);
    expect((await row(await upload(`${"x".repeat(156)}.pdf`))).name).toHaveLength(160);
    const key = await storeFile(sampleFile.pdf());
    await expect(recordDocument(kale, { key, name: `${"x".repeat(157)}.pdf` })).rejects.toThrow(
      "The name of that file is longer than 160 characters, so it was not kept. Give the file a shorter name on your device, then choose it again.",
    );
    await expect(recordDocument(kale, { key, name: "   " })).rejects.toThrow('Fill in "Name" before saving.');
    await expect(recordDocument(kale, { key, name: undefined })).rejects.toThrow('Fill in "Name" before saving.');
    await expect(recordDocument(kale, { key, name: 12 })).rejects.toThrow(FORM_UNREADABLE);
    expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toEqual([]);
  });

  it("the same press arriving twice saves one document, once", async () => {
    const key = await storeFile(sampleFile.pdf("sent twice"));
    const first = await recordDocument(kale, { key, name: "Sent twice.pdf", attachTo: { kind: "quote", id: quoteId } });
    const second = await recordDocument(kale, { key, name: "Sent twice.pdf", attachTo: { kind: "quote", id: quoteId } });
    // Whatever the second press says, the first one stands.
    const third = await recordDocument(casey, { key, name: "Another name.pdf", businessTag: "both", attachTo: { kind: "payment", id: paymentId } });
    expect([second.id, third.id]).toEqual([first.id, first.id]);
    expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toHaveLength(1);
    expect(await row(first.id)).toMatchObject({ name: "Sent twice.pdf", businessTag: "garden_center", createdBy: kale.id });
    expect((await linksOf(first.id)).map((link) => [link.quoteId, link.paymentId])).toEqual([[quoteId, null]]);
    expect(await lines(first.id)).toEqual(['Added the document "Sent twice.pdf" to the quote "Front sign" (Prairie Sign Works)']);
    await removeDocument(kale, first.id);

    // The press arrives again after the record it was added on has been removed: the answer is still the document that was saved.
    const fleeting = (await addQuote(kale, { project: "Fleeting quote", vendorId, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" })).id;
    const sent = { key: await storeFile(sampleFile.pdf("sent again later")), name: "Sent again.pdf", attachTo: { kind: "quote", id: fleeting } };
    const saved = await recordDocument(kale, sent);
    await removeQuote(kale, fleeting);
    expect(await recordDocument(kale, sent)).toEqual(saved);
    expect(await lines(saved.id)).toHaveLength(1);
    await removeDocument(kale, saved.id);
  });

  it("is for people who may manage records, and the database has the last word", async () => {
    const key = await storeFile(sampleFile.pdf("not for an Advisor"));
    await expect(recordDocument(karen, { key, name: "Sneaky.pdf" })).rejects.toThrow(DENIED);
    await expect(recordDocument(karen, { key: "nonsense", name: "" })).rejects.toThrow(DENIED);
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(recordDocument(casey, { key, name: "Sneaky.pdf" })).rejects.toThrow(DENIED);
      await expect(recordDocument(casey, { key, name: "Sneaky.pdf", attachTo: { kind: "quote", id: quoteId } })).rejects.toThrow(DENIED);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toEqual([]);
    expect(await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.summary, 'Added the document "Sneaky.pdf"')))).toEqual([]);
  });
});

describe("a file added on a record", () => {
  it("is saved with its link, and the activity log says what it was added to", async () => {
    const onNote = await upload("Permit photo.jpg", sampleFile.jpeg(), { attachTo: { kind: "note", id: noteId } });
    const onQuote = await upload("Quote from the sign shop.pdf", sampleFile.pdf("q"), { attachTo: { kind: "quote", id: quoteId }, by: casey });
    const onPayment = await upload("Receipt.png", sampleFile.png(), { attachTo: { kind: "payment", id: paymentId } });
    const onTyped = await upload("Permit receipt.pdf", sampleFile.pdf("p"), { attachTo: { kind: "payment", id: typedPaymentId } });
    const onProposal = await upload("Wage survey.xlsx", sampleFile.zip("survey"), { attachTo: { kind: "proposal", id: proposalId } });
    expect((await linksOf(onNote)).map((link) => [link.noteId, link.quoteId, link.paymentId, link.proposalId, link.sectionId, link.createdBy, link.removedAt])).toEqual([
      [noteId, null, null, null, null, kale.id, null],
    ]);
    expect((await linksOf(onQuote))[0]).toMatchObject({ quoteId, noteId: null, createdBy: casey.id });
    expect((await linksOf(onPayment))[0]).toMatchObject({ paymentId });
    expect((await linksOf(onProposal))[0]).toMatchObject({ proposalId });
    expect(await lines(onNote)).toEqual(['Added the document "Permit photo.jpg" to a note from Nov 20, 2026']);
    expect(await lines(onQuote)).toEqual(['Added the document "Quote from the sign shop.pdf" to the quote "Front sign" (Prairie Sign Works)']);
    expect(await lines(onPayment)).toEqual(['Added the document "Receipt.png" to the payment of $1,200.00 to Prairie Sign Works']);
    expect(await lines(onTyped)).toEqual(['Added the document "Permit receipt.pdf" to the payment of $85.50 to County permit office']);
    expect(await lines(onProposal)).toEqual(['Added the document "Wage survey.xlsx" to the proposal: Sign rules']);
    expect((await logOf(onQuote))[0].data).toMatchObject({ kind: "pdf", businessTag: "garden_center", attachedTo: { kind: "quote", id: quoteId } });
    // The link carries the same time as the document.
    const timed = await upload("Timed.pdf", sampleFile.pdf("t"), { attachTo: { kind: "quote", id: quoteId }, now: at(30) });
    expect((await row(timed)).createdAt).toEqual(at(30));
    expect((await linksOf(timed))[0].createdAt).toEqual(at(30));
    await removeDocument(kale, timed);
  });

  it("starts with that record's business, unless a business was sent with it", async () => {
    const tagOf = async (attachTo: unknown, sent: { businessTag?: unknown } = {}) => (await row(await upload("Tagged.pdf", sampleFile.pdf(JSON.stringify([attachTo, sent])), { attachTo, ...sent }))).businessTag;
    expect(await tagOf({ kind: "quote", id: quoteId })).toBe("garden_center");
    expect(await tagOf({ kind: "payment", id: paymentId })).toBe("coffee_shop");
    expect(await tagOf({ kind: "payment", id: typedPaymentId })).toBe("both");
    // The note and the proposal of these tests have no business.
    expect(await tagOf({ kind: "note", id: noteId })).toBeNull();
    expect(await tagOf({ kind: "proposal", id: proposalId })).toBeNull();
    const tagged = await createProposal(kale, { kind: "decision", sectionId: signage, title: "Coffee sign", businessTag: "coffee_shop", proposedOfficial: doc("A sign for the coffee shop.") });
    expect(await tagOf({ kind: "proposal", id: tagged })).toBe("coffee_shop");
    // A note that has been given a business hands it on too.
    const taggedNote = (await addNote(kale, { body: doc("The coffee machine quote arrived.") })).id;
    await sortNote(kale, taggedNote, await asSystem((db) => loadTree(db)), { sectionIds: [], businessTag: "both", sorted: false });
    expect(await tagOf({ kind: "note", id: taggedNote })).toBe("both");
    // Sent with the file, a business (or none) is taken as sent.
    expect(await tagOf({ kind: "quote", id: quoteId }, { businessTag: "both" })).toBe("both");
    expect(await tagOf({ kind: "quote", id: quoteId }, { businessTag: "" })).toBeNull();
    expect(await tagOf({ kind: "quote", id: quoteId }, { businessTag: null })).toBeNull();
    // In the library a file starts with none.
    expect(await tagOf(undefined)).toBeNull();
    expect(await tagOf(undefined, { businessTag: "coffee_shop" })).toBe("coffee_shop");
  });

  it("cannot be added to a record that is not there, or that was removed: nothing is saved", async () => {
    const key = await storeFile(sampleFile.pdf("no home"));
    const refused = (attachTo: unknown) => recordDocument(kale, { key, name: "No home.pdf", attachTo });
    await expect(refused({ kind: "note", id: NO_SUCH_ID })).rejects.toThrow("That note could not be found. Reload the page and try again.");
    await expect(refused({ kind: "quote", id: NO_SUCH_ID })).rejects.toThrow("That quote could not be found. Reload the page and try again.");
    await expect(refused({ kind: "payment", id: NO_SUCH_ID })).rejects.toThrow("That payment could not be found. Reload the page and try again.");
    await expect(refused({ kind: "proposal", id: NO_SUCH_ID })).rejects.toThrow("That proposal could not be found. Reload the page and try again.");
    // An id of the wrong kind of record is no such record.
    await expect(refused({ kind: "quote", id: paymentId })).rejects.toThrow("That quote could not be found. Reload the page and try again.");
    await expect(refused({ kind: "payment", id: quoteId })).rejects.toThrow("That payment could not be found. Reload the page and try again.");

    const gone = {
      note: (await addNote(kale, { body: doc("Removed note") })).id,
      quote: (await addQuote(kale, { project: "Removed quote", vendorId, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" })).id,
      payment: (await addPayment(kale, { paidOn: "2026-11-28", vendorId, amount: "5", method: "cash", purpose: "", businessTag: "both", quoteId: "" })).id,
    };
    await removeNote(kale, gone.note);
    await removeQuote(kale, gone.quote);
    await removePayment(kale, gone.payment);
    await expect(refused({ kind: "note", id: gone.note })).rejects.toThrow("That note was removed. Restore it first.");
    await expect(refused({ kind: "quote", id: gone.quote })).rejects.toThrow("That quote was removed. Restore it first.");
    await expect(refused({ kind: "payment", id: gone.payment })).rejects.toThrow("That payment was removed. Restore it first.");
    expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toEqual([]);
    expect(await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.action, "document.added")).orderBy(asc(activityLog.id)))).not.toContainEqual(
      expect.objectContaining({ summary: expect.stringContaining("No home.pdf") }),
    );
    // Restored, the record takes the file after all (the same file: nothing was used up by the refusals).
    await restoreQuote(kale, gone.quote);
    const { id } = await refused({ kind: "quote", id: gone.quote });
    expect(await lines(id)).toEqual(['Added the document "No home.pdf" to the quote "Removed quote" (Prairie Sign Works)']);
  });

  it("can be added to a proposal in any state, a decided one included", async () => {
    const seen = { revision: 1 };
    const approved = await newProposal("Approved wage rules", signage);
    await approveProposal(casey, approved, seen);
    const declined = await newProposal("Declined wage rules");
    await declineProposal(casey, declined, "");
    const withdrawn = await newProposal("Withdrawn wage rules");
    await withdrawProposal(kale, withdrawn);
    for (const [id, title] of [
      [approved, "Approved wage rules"],
      [declined, "Declined wage rules"],
      [withdrawn, "Withdrawn wage rules"],
    ]) {
      const added = await upload(`Paper for ${title}.pdf`, sampleFile.pdf(title), { attachTo: { kind: "proposal", id } });
      expect(await lines(added)).toEqual([`Added the document "Paper for ${title}.pdf" to the proposal: ${title}`]);
    }
  });
});

describe("a document's page", () => {
  it("says where the document is used: its sections in the order of the manual, its records in the order it was added to them", async () => {
    const id = await upload("Used everywhere.pdf", sampleFile.pdf("used everywhere"), { attachTo: { kind: "quote", id: quoteId } });
    // (One file reaches one record when it is uploaded; the other links are made here as the database allows them, to see each named.)
    for (const subject of [{ noteId }, { paymentId }, { paymentId: typedPaymentId }, { proposalId }]) {
      await tick();
      await asUser(kale.id, (tx) => tx.insert(documentLinks).values({ documentId: id, createdBy: kale.id, ...subject }));
    }
    await linkDocumentToSection(kale, id, quotesSection);
    await linkDocumentToSection(kale, id, wages);
    const page = await view(id);
    expect(page.sections.map((section) => [section.label, section.id, section.archived])).toEqual([
      ["2.1 Wages", wages, false],
      ["8.2 Quotes", quotesSection, false],
    ]);
    expect(page.records.map((use) => [use.kindWords, use.label, use.href, use.removed, use.canTakeOff])).toEqual([
      ["Quote", "Front sign (Prairie Sign Works)", `/quotes/${quoteId}`, false, true],
      ["Note", "Note by Kale, Nov 20, 2026", `/daily-log/2026-11-20#note-${noteId}`, false, true],
      ["Payment", "$1,200.00 to Prairie Sign Works", `/payments/${paymentId}`, false, true],
      ["Payment", "$85.50 to County permit office", `/payments/${typedPaymentId}`, false, true],
      ["Proposal", "Sign rules", `/proposals/${proposalId}`, false, true],
    ]);
    expect(page.records.map((use) => [use.kind, use.id])).toEqual([
      ["quote", quoteId],
      ["note", noteId],
      ["payment", paymentId],
      ["payment", typedPaymentId],
      ["proposal", proposalId],
    ]);
    // Every use and every section carries the link that "Take off" ends.
    const links = await linksOf(id);
    expect([...page.records.map((use) => use.linkId), ...page.sections.map((section) => section.linkId)].sort()).toEqual(links.map((link) => link.id).sort());
    expect(ATTACH_KIND_WORDS).toEqual({ note: "Note", quote: "Quote", payment: "Payment", proposal: "Proposal" });
  });

  it("names a record that was removed, a vendor that was, and a section that was archived, and keeps every link", async () => {
    const quote = (await addQuote(kale, { project: "Awning", vendorId: "new", newVendor: "Tall Grass Awnings", amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" }));
    const payment = (await addPayment(kale, { paidOn: "2026-11-28", vendorId: quote.vendorId, amount: "300", method: "cash", purpose: "", businessTag: "both", quoteId: "" })).id;
    const note = (await addNote(kale, { body: doc("Awning ideas"), now: new Date("2026-11-21T18:00:00Z") })).id;
    const shed = await createSection(kale, { parentId: null, title: "Shed" });
    const id = await upload("Awning sketch.png", sampleFile.png("awning"), { attachTo: { kind: "quote", id: quote.id } });
    await asUser(kale.id, (tx) => tx.insert(documentLinks).values({ documentId: id, createdBy: kale.id, paymentId: payment }));
    await tick();
    await asUser(kale.id, (tx) => tx.insert(documentLinks).values({ documentId: id, createdBy: kale.id, noteId: note }));
    await linkDocumentToSection(kale, id, shed);
    await linkDocumentToSection(kale, id, signage);

    await removeVendor(kale, quote.vendorId);
    expect((await view(id)).records.map((use) => [use.label, use.removed])).toEqual([
      // (A quote is named with its vendor's plain name, as everywhere a quote is named; a payment says who was paid.)
      ["Awning (Tall Grass Awnings)", false],
      ["$300.00 to Tall Grass Awnings (removed)", false],
      ["Note by Kale, Nov 21, 2026", false],
    ]);
    await restoreVendor(kale, quote.vendorId);
    await removeQuote(kale, quote.id);
    await removePayment(kale, payment);
    await removeNote(kale, note);
    await archiveSection(kale, shed);
    // More sections that are no longer in use: they stand after the ones in use, A to Z.
    // (Five of them, so that no order the database happens to hand rows back in passes for A to Z.)
    for (const title of ["Yard", "Annex", "Kiln", "Barn", "Loft"]) {
      const extra = await createSection(kale, { parentId: null, title });
      await linkDocumentToSection(kale, id, extra);
      await archiveSection(kale, extra);
    }
    const page = await view(id);
    expect(page.records.map((use) => [use.label, use.removed, use.href])).toEqual([
      ["Awning (Tall Grass Awnings) (removed)", true, `/quotes/${quote.id}`],
      ["$300.00 to Tall Grass Awnings (removed)", true, `/payments/${payment}`],
      ["Note by Kale, Nov 21, 2026 (removed)", true, `/daily-log/2026-11-21#note-${note}`],
    ]);
    expect(page.sections.map((section) => [section.label, section.archived])).toEqual([
      ["5.2 Signage", false],
      ["Annex (archived)", true],
      ["Barn (archived)", true],
      ["Kiln (archived)", true],
      ["Loft (archived)", true],
      ["Shed (archived)", true],
      ["Yard (archived)", true],
    ]);
    // Restored, each is named plainly again.
    await restoreQuote(kale, quote.id);
    await restorePayment(kale, payment);
    await restoreNote(kale, note);
    await restoreSection(kale, shed);
    const again = await view(id);
    expect(again.records.map((use) => [use.label, use.removed])).toEqual([
      ["Awning (Tall Grass Awnings)", false],
      ["$300.00 to Tall Grass Awnings", false],
      ["Note by Kale, Nov 21, 2026", false],
    ]);
    expect(again.sections.map((section) => section.label)).toEqual(["5.2 Signage", "11 Shed", "Annex (archived)", "Barn (archived)", "Kiln (archived)", "Loft (archived)", "Yard (archived)"]);
    await archiveSection(kale, shed);
  });

  it("is there for a removed document too, and for nothing that is not a document", async () => {
    const id = await upload("Soon removed.pdf");
    await removeDocument(casey, id);
    expect(await view(id)).toMatchObject({ name: "Soon removed.pdf", removedByName: "Casey" });
    expect(await asSystem((db) => loadDocument(db, NO_SUCH_ID))).toBeNull();
    expect(await asSystem((db) => loadDocument(db, "not-an-id"))).toBeNull();
    // What the route that serves the file reads: where the bytes are, and whether it was removed.
    const stored = await asSystem((db) => loadStoredDocument(db, id));
    expect(stored).toMatchObject({ id, name: "Soon removed.pdf", kind: "pdf", sizeBytes: sampleFile.pdf("Soon removed.pdf").length, storageKey: (await row(id)).storageKey });
    expect(stored!.removedAt).not.toBeNull();
    expect(await asSystem((db) => loadStoredDocument(db, NO_SUCH_ID))).toBeNull();
    expect(await asSystem((db) => loadStoredDocument(db, "not-an-id"))).toBeNull();
  });
});

describe("the files on a record", () => {
  it("are listed in the order they were added, each with who added it and where it is", async () => {
    const quote = (await addQuote(kale, { project: "Patio heaters", vendorId, amount: "900", receivedOn: "", validUntil: "", workDate: "", businessTag: "coffee_shop", sectionId: "" })).id;
    const first = await upload("Heater quote.pdf", sampleFile.pdf("heater"), { attachTo: { kind: "quote", id: quote }, now: at(40) });
    const second = await upload("Heater photo.jpg", sampleFile.jpeg("heater"), { attachTo: { kind: "quote", id: quote }, now: at(41), by: casey });
    const third = await upload("Heater sizes.xlsx", sampleFile.zip("heater"), { attachTo: { kind: "quote", id: quote }, now: at(42) });
    const files = await asSystem((db) => listAttachments(db, "quote", quote));
    expect(files.map((file) => [file.document.name, file.document.kindWords, file.document.viewable, file.addedByName, file.addedAt, file.canTakeOff])).toEqual([
      ["Heater quote.pdf", "PDF", true, "Kale", at(40), true],
      ["Heater photo.jpg", "Photo", true, "Casey", at(41), true],
      ["Heater sizes.xlsx", "Excel", false, "Kale", at(42), true],
    ]);
    expect(files[0]).toEqual({
      linkId: (await linksOf(first))[0].id,
      document: {
        id: first,
        name: "Heater quote.pdf",
        kind: "pdf",
        kindWords: "PDF",
        viewable: true,
        sizeWords: `${sampleFile.pdf("heater").length} bytes`,
        path: `/documents/${first}`,
        filePath: `/documents/${first}/file`,
        downloadPath: `/documents/${first}/file?download=1`,
      },
      addedByName: "Kale",
      addedAt: at(40),
      canTakeOff: true,
    });
    // "Added here" is about the link, not about the document: who put this file on this record, and when.
    const [later] = await asSystem((db) => db.insert(documentLinks).values({ documentId: first, paymentId, createdBy: casey.id, createdAt: at(50) }).returning());
    const onPayment = (await asSystem((db) => listAttachments(db, "payment", paymentId))).find((file) => file.document.id === first);
    expect(onPayment).toMatchObject({ linkId: later.id, addedByName: "Casey", addedAt: at(50) });
    await takeOffDocument(kale, later.id);
    // A removed document disappears from the record and comes back when it is restored; one taken off is gone for good.
    await removeDocument(kale, second);
    expect((await asSystem((db) => listAttachments(db, "quote", quote))).map((file) => file.document.name)).toEqual(["Heater quote.pdf", "Heater sizes.xlsx"]);
    await restoreDocument(kale, second);
    await takeOffDocument(kale, (await linksOf(third))[0].id);
    expect((await asSystem((db) => listAttachments(db, "quote", quote))).map((file) => file.document.name)).toEqual(["Heater quote.pdf", "Heater photo.jpg"]);
    // An Advisor reads them like anyone who can read.
    expect(await asUser(karen.id, (tx) => listAttachments(tx, "quote", quote))).toHaveLength(2);
    // Nothing on a record with no files, on what is not there, or on an id of another kind of record.
    expect(await asSystem((db) => listAttachments(db, "payment", quote))).toEqual([]);
    expect(await asSystem((db) => listAttachments(db, "quote", NO_SUCH_ID))).toEqual([]);
    expect(await asSystem((db) => listAttachments(db, "quote", "not-an-id"))).toEqual([]);
  });

  it("are read for many records at once, by the record's id: the notes of a page, the quotes side by side", async () => {
    const quoteForm = { vendorId, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" };
    const [a, b, c] = [
      (await addQuote(kale, { ...quoteForm, project: "Gravel" })).id,
      (await addQuote(kale, { ...quoteForm, project: "Gravel" })).id,
      (await addQuote(kale, { ...quoteForm, project: "Gravel" })).id,
    ];
    await upload("Gravel one.pdf", sampleFile.pdf("g1"), { attachTo: { kind: "quote", id: a }, now: at(50) });
    await upload("Gravel two.pdf", sampleFile.pdf("g2"), { attachTo: { kind: "quote", id: a }, now: at(51) });
    await upload("Gravel three.pdf", sampleFile.pdf("g3"), { attachTo: { kind: "quote", id: c }, now: at(52) });
    const byQuote = await asSystem((db) => attachmentsFor(db, "quote", [a, b, c, a, NO_SUCH_ID, "not-an-id"]));
    expect([...byQuote.keys()].sort()).toEqual([a, c].sort());
    expect(byQuote.get(a)!.map((file) => file.document.name)).toEqual(["Gravel one.pdf", "Gravel two.pdf"]);
    expect(byQuote.get(c)!.map((file) => file.document.name)).toEqual(["Gravel three.pdf"]);
    expect(byQuote.get(b)).toBeUndefined();
    expect(await asSystem((db) => attachmentsFor(db, "quote", []))).toEqual(new Map());

    const [noteA, noteB] = [(await addNote(kale, { body: doc("Gravel came") })).id, (await addNote(kale, { body: doc("Gravel went") })).id];
    await upload("Delivery slip.jpg", sampleFile.jpeg("slip"), { attachTo: { kind: "note", id: noteA } });
    const byNote = await asSystem((db) => attachmentsFor(db, "note", [noteA, noteB]));
    expect([...byNote.entries()].map(([id, files]) => [id, files.map((file) => file.document.name)])).toEqual([[noteA, ["Delivery slip.jpg"]]]);
    // Each kind of record only finds what was added to that kind.
    expect(await asSystem((db) => attachmentsFor(db, "payment", [a, noteA]))).toEqual(new Map());
    expect(await asSystem((db) => attachmentsFor(db, "proposal", [a, noteA]))).toEqual(new Map());
  });

  it("on a proposal that has been decided, no file can be taken off any more", async () => {
    const open = await newProposal("Open break rules");
    const decided = await newProposal("Decided break rules", signage);
    await upload("Open paper.pdf", sampleFile.pdf("open"), { attachTo: { kind: "proposal", id: open } });
    await upload("Decided paper.pdf", sampleFile.pdf("decided"), { attachTo: { kind: "proposal", id: decided } });
    const both = async () => {
      const found = await asSystem((db) => attachmentsFor(db, "proposal", [open, decided]));
      return [open, decided].map((id) => (found.get(id) ?? []).map((file) => [file.document.name, file.canTakeOff]));
    };
    expect(await both()).toEqual([[["Open paper.pdf", true]], [["Decided paper.pdf", true]]]);
    await approveProposal(casey, decided, { revision: 1 });
    expect(await both()).toEqual([[["Open paper.pdf", true]], [["Decided paper.pdf", false]]]);
    expect((await asSystem((db) => listAttachments(db, "proposal", decided)))[0].canTakeOff).toBe(false);
  });
});

describe("renaming a document in its row", () => {
  it("changes the name and nothing else, and says so in the activity log", async () => {
    const id = await upload("IMG_0031.jpg", sampleFile.jpeg("renamed"), { businessTag: "both" });
    const before = await row(id);
    await tick();
    // (The answer carries the name as it is kept: one line, single spaces.)
    expect(await renameDocument(casey, id, "  Front   of the shop ")).toEqual({ changed: true, name: "Front of the shop" });
    const after = await row(id);
    expect(after).toMatchObject({ name: "Front of the shop", kind: "jpeg", sizeBytes: before.sizeBytes, storageKey: before.storageKey, businessTag: "both", createdBy: kale.id, updatedBy: casey.id });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    const log = await logOf(id);
    expect(log.map((entry) => [entry.action, entry.userId, entry.summary])).toEqual([
      ["document.added", kale.id, 'Added the document "IMG_0031.jpg"'],
      ["document.changed", casey.id, 'Renamed the document "IMG_0031.jpg" to "Front of the shop"'],
    ]);
    expect(log[1].data).toEqual({ changes: { name: { from: "IMG_0031.jpg", to: "Front of the shop" } } });
    expect(historyLine((await view(id)).history)).toMatch(/^Added by Kale, .* · Last changed by Casey, /);
    // Who uploaded it stays who uploaded it, whoever changes it later.
    expect((await view(id)).uploadedByName).toBe("Kale");
    // The same name again changes nothing and logs nothing; the last name wins, with no check of who changed it meanwhile.
    expect(await renameDocument(kale, id, " Front  of the shop")).toEqual({ changed: false, name: "Front of the shop" });
    expect(await renameDocument(kale, id, "Front of the shop, from the road")).toEqual({ changed: true, name: "Front of the shop, from the road" });
    expect(await lines(id)).toHaveLength(3);
    expect((await row(id)).updatedBy).toBe(kale.id);
  });

  it("needs a name on one line of at most 160 characters, a document that is there, and the permission", async () => {
    const id = await upload("Named.pdf", sampleFile.pdf("named"));
    await expect(renameDocument(kale, id, "")).rejects.toThrow('Fill in "Name" before saving.');
    await expect(renameDocument(kale, id, "   ")).rejects.toThrow('Fill in "Name" before saving.');
    await expect(renameDocument(kale, id, "x".repeat(161))).rejects.toThrow('"Name" can be up to 160 characters. This is 161.');
    await expect(renameDocument(kale, id, 12)).rejects.toThrow(FORM_UNREADABLE);
    expect(await renameDocument(kale, id, "x".repeat(160))).toEqual({ changed: true, name: "x".repeat(160) });
    await expect(renameDocument(karen, id, "Sneaky")).rejects.toThrow(DENIED);
    // The permission comes first: someone who may not rename learns nothing else, not even whether the document is there.
    await expect(renameDocument(karen, id, "")).rejects.toThrow(DENIED);
    await expect(renameDocument(karen, NO_SUCH_ID, "Sneaky")).rejects.toThrow(DENIED);
    await expect(renameDocument(kale, NO_SUCH_ID, "Plan")).rejects.toThrow("That document could not be found. Reload the page and try again.");
    await expect(renameDocument(kale, "not-an-id", "Plan")).rejects.toThrow("That document could not be found. Reload the page and try again.");
    await removeDocument(kale, id);
    await expect(renameDocument(kale, id, "Plan")).rejects.toThrow("That document was removed. Restore it first.");
    expect((await row(id)).name).toBe("x".repeat(160));
  });
});

describe("the Edit form of a document", () => {
  it("changes the name, the business or both, with one line in the activity log saying which", async () => {
    const id = await upload("Scan 4.pdf", sampleFile.pdf("edited"));
    expect(await editDocument(casey, id, { name: "Scan 4.pdf", businessTag: "coffee_shop" }, await seenOf(id))).toEqual({ changed: true });
    expect(await row(id)).toMatchObject({ name: "Scan 4.pdf", businessTag: "coffee_shop", updatedBy: casey.id });
    expect(await editDocument(kale, id, { name: "Espresso machine manual.pdf", businessTag: "coffee_shop" }, await seenOf(id))).toEqual({ changed: true });
    expect(await editDocument(kale, id, { name: " Espresso  machine manual ", businessTag: "" }, await seenOf(id))).toEqual({ changed: true });
    expect(await row(id)).toMatchObject({ name: "Espresso machine manual", businessTag: null, kind: "pdf", createdBy: kale.id });
    const log = await logOf(id);
    expect(log.map((entry) => [entry.action, entry.summary])).toEqual([
      ["document.added", 'Added the document "Scan 4.pdf"'],
      ["document.changed", 'Changed the document "Scan 4.pdf": business'],
      ["document.changed", 'Renamed the document "Scan 4.pdf" to "Espresso machine manual.pdf"'],
      ["document.changed", 'Renamed the document "Espresso machine manual.pdf" to "Espresso machine manual", and changed its business'],
    ]);
    expect(log.slice(1).map((entry) => entry.data)).toEqual([
      { changes: { businessTag: { from: null, to: "coffee_shop" } } },
      { changes: { name: { from: "Scan 4.pdf", to: "Espresso machine manual.pdf" } } },
      { changes: { name: { from: "Espresso machine manual.pdf", to: "Espresso machine manual" }, businessTag: { from: "coffee_shop", to: null } } },
    ]);
  });

  it("saving what is stored changes nothing, logs nothing, and is accepted even from a page opened long ago", async () => {
    const id = await upload("Unchanged.pdf", sampleFile.pdf("unchanged"), { businessTag: "both" });
    const opened = await seenOf(id);
    await tick();
    await renameDocument(casey, id, "Changed meanwhile.pdf");
    const before = await row(id);
    expect(await editDocument(kale, id, { name: "Changed meanwhile.pdf", businessTag: "both" }, opened)).toEqual({ changed: false });
    expect(await row(id)).toEqual(before);
    expect(await lines(id)).toHaveLength(2);
  });

  it("refuses a save from a page opened before someone else changed the document, says who, and the same press sent again goes through", async () => {
    const id = await upload("Two people.pdf", sampleFile.pdf("two people"));
    const opened = await seenOf(id);
    await tick();
    await renameDocument(casey, id, "Casey's name.pdf");
    await expect(editDocument(kale, id, { name: "Kale's name.pdf", businessTag: "" }, opened)).rejects.toThrow(
      "Casey changed this document while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    await expect(editDocument(casey, id, { name: "Casey's second name.pdf", businessTag: "" }, opened)).rejects.toThrow(
      "You changed this document somewhere else while you had it open here. Press Save again to replace those changes with what is in this form, or leave the page to keep them.",
    );
    expect((await row(id)).name).toBe("Casey's name.pdf");
    // The page is drawn again with the newer time, and the same press then goes through.
    expect(await editDocument(kale, id, { name: "Kale's name.pdf", businessTag: "" }, await seenOf(id))).toEqual({ changed: true });
    expect((await row(id)).name).toBe("Kale's name.pdf");
    // Linking and taking off are no changes of the document: a form opened before them still saves.
    const stillOpen = await seenOf(id);
    await linkDocumentToSection(casey, id, signage);
    await takeOffDocument(casey, (await view(id)).sections[0].linkId);
    expect(await editDocument(kale, id, { name: "Kale's name.pdf", businessTag: "both" }, stillOpen)).toEqual({ changed: true });
  });

  it("checks every box, the time it was sent with, the document and the permission", async () => {
    const id = await upload("Checked.pdf", sampleFile.pdf("checked"));
    const seen = await seenOf(id);
    await expect(editDocument(kale, id, { name: "", businessTag: "" }, seen)).rejects.toThrow('Fill in "Name" before saving.');
    await expect(editDocument(kale, id, { name: "x".repeat(161), businessTag: "" }, seen)).rejects.toThrow('"Name" can be up to 160 characters. This is 161.');
    await expect(editDocument(kale, id, { name: "Plan.pdf", businessTag: "bakery" }, seen)).rejects.toThrow("Choose Garden Center, Coffee Shop or Both.");
    await expect(editDocument(kale, id, null as never, seen)).rejects.toThrow(FORM_UNREADABLE);
    for (const wrong of [undefined, "", "yesterday", 12, "2026-11-02 18:00"]) {
      await expect(editDocument(kale, id, { name: "Plan.pdf", businessTag: "" }, wrong), String(wrong)).rejects.toThrow(FORM_UNREADABLE);
    }
    await expect(editDocument(karen, id, { name: "Sneaky.pdf", businessTag: "" }, seen)).rejects.toThrow(DENIED);
    // The permission comes first: someone who may not edit learns nothing else, not even whether the document is there.
    await expect(editDocument(karen, id, { name: "", businessTag: "bakery" }, "yesterday")).rejects.toThrow(DENIED);
    await expect(editDocument(karen, NO_SUCH_ID, { name: "Sneaky.pdf", businessTag: "" }, seen)).rejects.toThrow(DENIED);
    const GONE = "That document could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.";
    await expect(editDocument(kale, NO_SUCH_ID, { name: "Plan.pdf", businessTag: "" }, seen)).rejects.toThrow(GONE);
    await expect(editDocument(kale, "not-an-id", { name: "Plan.pdf", businessTag: "" }, seen)).rejects.toThrow(GONE);
    await removeDocument(casey, id);
    await expect(editDocument(kale, id, { name: "Plan.pdf", businessTag: "" }, seen)).rejects.toThrow(
      "Casey removed this document while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    expect(await row(id)).toMatchObject({ name: "Checked.pdf", businessTag: null });
    expect(await lines(id)).toEqual(['Added the document "Checked.pdf"', 'Removed the document "Checked.pdf"']);
  });
});

describe("linking a document to a section, and taking it off", () => {
  it("adds one more section each time, never the same one twice, and takes one off again", async () => {
    const id = await upload("Sign drawing.pdf", sampleFile.pdf("linked"));
    const before = await row(id);
    const sectionBefore = (await asSystem((db) => db.select().from(sections).where(eq(sections.id, signage))))[0];
    await linkDocumentToSection(casey, id, signage);
    await linkDocumentToSection(kale, id, signage);
    await linkDocumentToSection(kale, id, finance);
    expect((await view(id)).sections.map((section) => section.label)).toEqual(["5.2 Signage", "8 Finance"]);
    expect((await linksOf(id)).map((link) => [link.sectionId, link.createdBy, link.removedAt])).toEqual([
      [signage, casey.id, null],
      [finance, kale.id, null],
    ]);
    expect(await lines(id)).toEqual([
      'Added the document "Sign drawing.pdf"',
      'Linked the document "Sign drawing.pdf" to 5.2 Signage',
      'Linked the document "Sign drawing.pdf" to 8 Finance',
    ]);
    expect((await logOf(id))[1]).toMatchObject({ action: "document.linked", userId: casey.id, data: { sectionId: signage } });
    // Linking is no change of the document, and does not touch the section's "Last updated".
    expect(await row(id)).toEqual(before);
    expect((await asSystem((db) => db.select().from(sections).where(eq(sections.id, signage))))[0]).toEqual(sectionBefore);

    const [signageLink] = (await view(id)).sections;
    await takeOffDocument(casey, signageLink.linkId);
    expect((await view(id)).sections.map((section) => section.label)).toEqual(["8 Finance"]);
    const [off] = await linksOf(id);
    expect(off).toMatchObject({ id: signageLink.linkId, removedBy: casey.id });
    expect(Math.abs(off.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    // A second press changes nothing and logs nothing.
    await takeOffDocument(kale, signageLink.linkId);
    expect((await linksOf(id))[0]).toMatchObject({ removedBy: casey.id, removedAt: off.removedAt });
    expect((await lines(id)).slice(3)).toEqual(['Took the document "Sign drawing.pdf" off 5.2 Signage']);
    expect((await logOf(id))[3]).toMatchObject({ action: "document.taken_off", userId: casey.id, data: { linkId: signageLink.linkId, sectionId: signage, quoteId: null } });
    // Linked there again: a new row, the old one stays as it was.
    await linkDocumentToSection(kale, id, signage);
    expect((await linksOf(id)).map((link) => [link.sectionId, link.removedAt === null])).toEqual([
      [signage, false],
      [finance, true],
      [signage, true],
    ]);
    expect(await row(id)).toEqual(before);
  });

  it("needs a section that is in use, a document that is there and not removed, and the permission", async () => {
    const id = await upload("Not linked.pdf", sampleFile.pdf("not linked"));
    for (const nothing of ["", null, undefined]) await expect(linkDocumentToSection(kale, id, nothing)).rejects.toThrow(CHOOSE_A_SECTION);
    for (const wrong of ["not-a-section", 12, NO_SUCH_ID, {}]) await expect(linkDocumentToSection(kale, id, wrong), String(wrong)).rejects.toThrow(SECTION_CANNOT_BE_LINKED);
    const closed = await createSection(kale, { parentId: null, title: "Closed" });
    await archiveSection(kale, closed);
    await expect(linkDocumentToSection(kale, id, closed)).rejects.toThrow(SECTION_CANNOT_BE_LINKED);
    expect([CHOOSE_A_SECTION, SECTION_CANNOT_BE_LINKED]).toEqual([
      "Choose a section to link this document to.",
      "That section can no longer be chosen (it may have been archived). Choose another section.",
    ]);
    await expect(linkDocumentToSection(karen, id, signage)).rejects.toThrow(DENIED);
    // The permission comes first: someone who may not link learns nothing else, not even whether the document is there.
    await expect(linkDocumentToSection(karen, id, "")).rejects.toThrow(DENIED);
    await expect(linkDocumentToSection(karen, NO_SUCH_ID, signage)).rejects.toThrow(DENIED);
    await expect(linkDocumentToSection(kale, NO_SUCH_ID, signage)).rejects.toThrow("That document could not be found. Reload the page and try again.");
    await expect(linkDocumentToSection(kale, "not-an-id", signage)).rejects.toThrow("That document could not be found. Reload the page and try again.");
    expect(await linksOf(id)).toEqual([]);
    await removeDocument(kale, id);
    await expect(linkDocumentToSection(kale, id, signage)).rejects.toThrow("That document was removed. Restore it first.");
    expect(await linksOf(id)).toEqual([]);
    expect(await lines(id)).toEqual(['Added the document "Not linked.pdf"', 'Removed the document "Not linked.pdf"']);
  });

  it("a section that was archived after the link was made can still be taken off, by its stored name", async () => {
    const id = await upload("Old shed plan.pdf", sampleFile.pdf("old shed"));
    const shed = await createSection(kale, { parentId: null, title: "Old shed" });
    await linkDocumentToSection(kale, id, shed);
    await archiveSection(kale, shed);
    const [link] = (await view(id)).sections;
    expect(link).toMatchObject({ label: "Old shed (archived)", archived: true });
    await takeOffDocument(kale, link.linkId);
    expect((await view(id)).sections).toEqual([]);
    expect((await lines(id)).at(-1)).toBe('Took the document "Old shed plan.pdf" off Old shed (archived)');
  });
});

describe("taking a file off a record", () => {
  it("ends that one link, says what it was taken off, and leaves the document in the library", async () => {
    const taken: [string, { kind: string; id: string }, string][] = [
      ["Off a note.pdf", { kind: "note", id: noteId }, "a note from Nov 20, 2026"],
      ["Off a quote.pdf", { kind: "quote", id: quoteId }, 'the quote "Front sign" (Prairie Sign Works)'],
      ["Off a payment.pdf", { kind: "payment", id: paymentId }, "the payment of $1,200.00 to Prairie Sign Works"],
      ["Off a typed payment.pdf", { kind: "payment", id: typedPaymentId }, "the payment of $85.50 to County permit office"],
      ["Off a proposal.pdf", { kind: "proposal", id: proposalId }, "the proposal: Sign rules"],
    ];
    for (const [name, attachTo, words] of taken) {
      const id = await upload(name, sampleFile.pdf(name), { attachTo });
      const [use] = (await view(id)).records;
      expect(use.canTakeOff).toBe(true);
      await takeOffDocument(casey, use.linkId);
      expect((await view(id)).records).toEqual([]);
      expect((await linksOf(id))[0]).toMatchObject({ removedBy: casey.id });
      expect((await lines(id)).at(-1)).toBe(`Took the document "${name}" off ${words}`);
      expect(await shown({ search: name.slice(0, -4) })).toEqual([name]);
      expect(await asSystem((db) => listAttachments(db, attachTo.kind as "note", attachTo.id))).not.toContainEqual(expect.objectContaining({ document: expect.objectContaining({ id }) }));
      await removeDocument(kale, id);
    }
  });

  it("needs a link that is there, a document that is not removed, and the permission", async () => {
    const id = await upload("Kept on.pdf", sampleFile.pdf("kept on"), { attachTo: { kind: "quote", id: quoteId } });
    const [use] = (await view(id)).records;
    const GONE = "That link could not be found. Reload the page and try again.";
    for (const wrong of [NO_SUCH_ID, "not-an-id", "", null, undefined, 12, id]) await expect(takeOffDocument(kale, wrong), String(wrong)).rejects.toThrow(GONE);
    await expect(takeOffDocument(karen, use.linkId)).rejects.toThrow(DENIED);
    // The permission comes first: someone who may not take anything off learns nothing else.
    for (const wrong of [NO_SUCH_ID, "not-an-id", null]) await expect(takeOffDocument(karen, wrong), String(wrong)).rejects.toThrow(DENIED);
    await removeDocument(kale, id);
    await expect(takeOffDocument(kale, use.linkId)).rejects.toThrow("That document was removed. Restore it first.");
    await restoreDocument(kale, id);
    expect((await linksOf(id))[0].removedAt).toBeNull();
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(takeOffDocument(casey, use.linkId)).rejects.toThrow(DENIED);
      await expect(linkDocumentToSection(casey, id, signage)).rejects.toThrow(DENIED);
      await expect(renameDocument(casey, id, "Sneaky.pdf")).rejects.toThrow(DENIED);
      await expect(editDocument(casey, id, { name: "Sneaky.pdf", businessTag: "" }, await seenOf(id))).rejects.toThrow(DENIED);
      await expect(removeDocument(casey, id)).rejects.toThrow(DENIED);
      await removeDocument(kale, id);
      await expect(restoreDocument(casey, id)).rejects.toThrow(DENIED);
      await restoreDocument(kale, id);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await row(id)).toMatchObject({ name: "Kept on.pdf", removedAt: null });
    expect((await linksOf(id)).map((link) => [link.quoteId, link.sectionId, link.removedAt])).toEqual([[quoteId, null, null]]);
    expect((await logOf(id)).map((entry) => [entry.action, entry.userId])).toEqual([
      ["document.added", kale.id],
      ["document.removed", kale.id],
      ["document.restored", kale.id],
      ["document.removed", kale.id],
      ["document.restored", kale.id],
    ]);
  });

  it("a file stays on a proposal once it has been decided: approved, declined or withdrawn", async () => {
    const seen = { revision: 1 };
    const decide: [string, (id: string) => Promise<unknown>][] = [
      ["Approved", (id) => approveProposal(casey, id, seen)],
      ["Declined", (id) => declineProposal(casey, id, "Not now")],
      ["Withdrawn", (id) => withdrawProposal(kale, id)],
    ];
    for (const [how, press] of decide) {
      const proposal = await newProposal(`${how} sign hours`, how === "Approved" ? finance : wages);
      const stays = await upload(`${how} paper.pdf`, sampleFile.pdf(how), { attachTo: { kind: "proposal", id: proposal } });
      const comesOff = await upload(`${how} draft.pdf`, sampleFile.pdf(`${how} draft`), { attachTo: { kind: "proposal", id: proposal } });
      // While it is open, a file comes off like any other.
      await takeOffDocument(kale, (await view(comesOff)).records[0].linkId);
      await press(proposal);
      const [use] = (await view(stays)).records;
      expect([use.label, use.canTakeOff]).toEqual([`${how} sign hours`, false]);
      await expect(takeOffDocument(kale, use.linkId)).rejects.toThrow(DECIDED_KEEPS_FILES);
      await expect(takeOffDocument(casey, use.linkId)).rejects.toThrow(DECIDED_KEEPS_FILES);
      expect((await linksOf(stays))[0].removedAt).toBeNull();
      expect(await lines(stays)).toEqual([`Added the document "${how} paper.pdf" to the proposal: ${how} sign hours`]);
      // The document itself can still be renamed, and removed like any other (it then disappears from the proposal too).
      expect(await renameDocument(kale, stays, `${how} paper, signed.pdf`)).toEqual({ changed: true, name: `${how} paper, signed.pdf` });
    }
    expect(DECIDED_KEEPS_FILES).toBe("This proposal has been decided, so its files stay with it. A file can no longer be taken off.");
  });

  it("says the same when the proposal is decided in the very moment the file is taken off", async () => {
    const proposal = await newProposal("Decided at that moment");
    const id = await upload("At that moment.pdf", sampleFile.pdf("moment"), { attachTo: { kind: "proposal", id: proposal } });
    const [use] = (await view(id)).records;
    // The app's own check sees an open proposal; then the database refuses with its code for "decided".
    await asSystem((db) =>
      db.execute(sql`create function refuse_for_this_test() returns trigger language plpgsql as $$ begin raise exception 'Refused for a test' using errcode = TG_ARGV[0]; end $$`),
    );
    const refuseWith = async (code: "PPF05" | "P0001") => {
      await asSystem((db) =>
        db.execute(
          code === "PPF05"
            ? sql`create trigger a_test_refuse before update on document_links for each row execute function refuse_for_this_test('PPF05')`
            : sql`create trigger a_test_refuse before update on document_links for each row execute function refuse_for_this_test('P0001')`,
        ),
      );
      try {
        return await takeOffDocument(kale, use.linkId).then(
          () => "(it went through)",
          (error: Error) => `${error.name}: ${error.message}`,
        );
      } finally {
        await asSystem((db) => db.execute(sql`drop trigger a_test_refuse on document_links`));
      }
    };
    expect(await refuseWith("PPF05")).toBe(`AppError: ${DECIDED_KEEPS_FILES}`);
    // Anything else the database refuses is not dressed up as that.
    expect(await refuseWith("P0001")).toMatch(/^(?!AppError)/);
    await asSystem((db) => db.execute(sql`drop function refuse_for_this_test()`));
    expect((await linksOf(id))[0].removedAt).toBeNull();
    expect(await lines(id)).toHaveLength(1);
    await takeOffDocument(kale, use.linkId);
    expect((await linksOf(id))[0].removedAt).not.toBeNull();
  });
});

describe("removing a document", () => {
  it("hides it everywhere it was attached without deleting anything, and restoring brings all of it back", async () => {
    const id = await upload("Hidden when removed.pdf", sampleFile.pdf("hidden when removed"), { attachTo: { kind: "payment", id: paymentId }, businessTag: "both" });
    await linkDocumentToSection(kale, id, signage);
    const key = (await row(id)).storageKey;
    const onPayment = async () => (await asSystem((db) => listAttachments(db, "payment", paymentId))).map((file) => file.document.id);
    expect(await onPayment()).toContain(id);
    await tick();
    await removeDocument(casey, id);
    expect(await shown({ search: "hidden when" })).toEqual([]);
    expect(await onPayment()).not.toContain(id);
    expect((await asSystem((db) => listDocumentsOfSection(db, signage))).rows.map((document) => document.id)).not.toContain(id);
    const removed = await row(id);
    expect(removed).toMatchObject({ name: "Hidden when removed.pdf", removedBy: casey.id, updatedBy: casey.id, storageKey: key });
    expect(Math.abs(removed.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    // Nothing was taken away: the links are as they were, and the file is where it was.
    expect((await linksOf(id)).map((link) => link.removedAt)).toEqual([null, null]);
    expect(await testStore().size(key)).toBe(sampleFile.pdf("hidden when removed").length);
    expect(await view(id)).toMatchObject({ removedByName: "Casey", sections: [{ label: "5.2 Signage" }], records: [{ label: "$1,200.00 to Prairie Sign Works" }] });
    // A second press changes nothing.
    await removeDocument(kale, id);
    expect((await row(id)).removedBy).toBe(casey.id);

    await restoreDocument(kale, id);
    expect(await row(id)).toMatchObject({ removedAt: null, removedBy: null, updatedBy: kale.id });
    expect(await shown({ search: "hidden when" })).toEqual(["Hidden when removed.pdf"]);
    expect(await onPayment()).toContain(id);
    expect((await asSystem((db) => listDocumentsOfSection(db, signage))).rows.map((document) => document.id)).toContain(id);
    await restoreDocument(kale, id);
    expect((await logOf(id)).map((entry) => [entry.action, entry.userId, entry.summary])).toEqual([
      ["document.added", kale.id, 'Added the document "Hidden when removed.pdf" to the payment of $1,200.00 to Prairie Sign Works'],
      ["document.linked", kale.id, 'Linked the document "Hidden when removed.pdf" to 5.2 Signage'],
      ["document.removed", casey.id, 'Removed the document "Hidden when removed.pdf"'],
      ["document.restored", kale.id, 'Restored the document "Hidden when removed.pdf"'],
    ]);
  });

  it("needs a document that is there, and the permission", async () => {
    const id = await upload("Stays.pdf", sampleFile.pdf("stays"));
    for (const press of [removeDocument, restoreDocument]) {
      await expect(press(kale, NO_SUCH_ID)).rejects.toThrow("That document could not be found. Reload the page and try again.");
      await expect(press(kale, "not-an-id")).rejects.toThrow("That document could not be found. Reload the page and try again.");
      await expect(press(karen, id)).rejects.toThrow(DENIED);
      // The permission comes first: someone who may not do this does not learn whether the document is there.
      await expect(press(karen, NO_SUCH_ID)).rejects.toThrow(DENIED);
    }
    expect(await row(id)).toMatchObject({ removedAt: null });
    await removeDocument(kale, id);
    await expect(restoreDocument(karen, id)).rejects.toThrow(DENIED);
    expect((await row(id)).removedAt).not.toBeNull();
  });
});

describe("a change to a document that the database does not make", () => {
  it("is never recorded as made: not saved, not logged, and the person is told", async () => {
    const id = await upload("Not changed by the database.pdf", sampleFile.pdf("not changed"), { attachTo: { kind: "quote", id: quoteId } });
    const removed = await upload("Stays removed.pdf", sampleFile.pdf("stays removed"));
    await removeDocument(kale, removed);
    const [use] = (await view(id)).records;
    // A stand-in for the database leaving a row as it is without saying so (as it does for someone
    // whose permission went a moment ago): every change to a document or a link is quietly skipped.
    await asSystem((db) => db.execute(sql`create function skip_for_this_test() returns trigger language plpgsql as $$ begin return null; end $$`));
    await asSystem((db) => db.execute(sql`create trigger a_skip_for_this_test before update on documents for each row execute function skip_for_this_test()`));
    await asSystem((db) => db.execute(sql`create trigger a_skip_for_this_test before update on document_links for each row execute function skip_for_this_test()`));
    try {
      await expect(renameDocument(kale, id, "Renamed.pdf")).rejects.toThrow(DENIED);
      await expect(editDocument(kale, id, { name: "Renamed.pdf", businessTag: "both" }, await seenOf(id))).rejects.toThrow(DENIED);
      await expect(removeDocument(kale, id)).rejects.toThrow(DENIED);
      await expect(restoreDocument(kale, removed)).rejects.toThrow(DENIED);
      await expect(takeOffDocument(kale, use.linkId)).rejects.toThrow(DENIED);
    } finally {
      await asSystem((db) => db.execute(sql`drop trigger a_skip_for_this_test on documents`));
      await asSystem((db) => db.execute(sql`drop trigger a_skip_for_this_test on document_links`));
      await asSystem((db) => db.execute(sql`drop function skip_for_this_test()`));
    }
    expect(await view(id)).toMatchObject({ name: "Not changed by the database.pdf", businessTag: "garden_center", removedAt: null, records: [{ linkId: use.linkId }] });
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["document.added"]);
    expect((await logOf(removed)).map((entry) => entry.action)).toEqual(["document.added", "document.removed"]);
    // With the stand-in gone, the same changes go through.
    expect(await renameDocument(kale, id, "Renamed.pdf")).toEqual({ changed: true, name: "Renamed.pdf" });
    await takeOffDocument(kale, use.linkId);
    await removeDocument(kale, id);
  });
});

describe("what documents are called on screen", () => {
  it("the labels, the six orders, and what a file can be added to", () => {
    expect(DOCUMENT_LABELS).toEqual({ name: "Name", businessTag: "Business" });
    expect(DOCUMENT_FACT_LABELS).toEqual({ kind: "Type", size: "Size", uploadedBy: "Uploaded by", uploadedOn: "Date added", sections: "Linked sections", records: "Linked records" });
    expect(DOCUMENT_SORTS).toEqual(["name", "name_desc", "date", "type", "section", "uploader"]);
    expect(DOCUMENT_SORT_LABELS).toEqual({ name: "Name A to Z", name_desc: "Name Z to A", date: "Date added", type: "Type", section: "Section", uploader: "Uploaded by" });
    // The line under the library's heading, for each order.
    expect(DOCUMENT_SORT_WORDS).toEqual({
      name: "By name, A to Z.",
      name_desc: "By name, Z to A.",
      date: "By the date they were added, the newest first.",
      type: "By type, A to Z; documents of the same type by name.",
      section: "By linked section, in the order of the manual; documents linked to no section are last.",
      uploader: "By who uploaded them, A to Z; one person's documents by name.",
    });
    expect(DOCUMENT_SORTS.every(isDocumentSort)).toBe(true);
    for (const wrong of ["", "size", "NAME", null, undefined, 3, ["name"]]) expect(isDocumentSort(wrong), String(wrong)).toBe(false);
    expect(ATTACH_KINDS).toEqual(["note", "quote", "payment", "proposal"]);
    expect(ATTACH_KINDS.every(isAttachKind)).toBe(true);
    for (const wrong of ["", "section", "vendor", "todo", "Quote", null, undefined, 3]) expect(isAttachKind(wrong), String(wrong)).toBe(false);
    expect(CHOOSE_SECTION_CHOICE).toBe("Choose a section");
    // A record a document is on, in one line of a list: its kind, then its name. A note's name already says what it is.
    expect(documentUseWords({ kind: "quote", kindWords: "Quote", label: "Front sign (Prairie Sign Works)" })).toBe("Quote: Front sign (Prairie Sign Works)");
    expect(documentUseWords({ kind: "payment", kindWords: "Payment", label: "$1,200.00 to Northside Electric (removed)" })).toBe("Payment: $1,200.00 to Northside Electric (removed)");
    expect(documentUseWords({ kind: "proposal", kindWords: "Proposal", label: "Winter hours" })).toBe("Proposal: Winter hours");
    expect(documentUseWords({ kind: "note", kindWords: "Note", label: "Note by Kale, Nov 20, 2026" })).toBe("Note by Kale, Nov 20, 2026");
  });

  it("where the library, a document's page and its file are", () => {
    expect([DOCUMENTS_PATH, documentPath("abc"), documentFilePath("abc"), documentDownloadPath("abc")]).toEqual([
      "/documents",
      "/documents/abc",
      "/documents/abc/file",
      "/documents/abc/file?download=1",
    ]);
  });
});
