import { asc, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog, documentLinks } from "@/db/schema";
import {
  CHOOSE_A_DOCUMENT,
  DECIDED_KEEPS_FILES,
  DOCUMENT_CANNOT_BE_CHOSEN,
  RECORD_NOT_READ,
  linkDocumentToRecord,
  listAttachments,
  listDocumentChoices,
  loadDocument,
  recordDocument,
  removeDocument,
  restoreDocument,
  takeOffDocument,
} from "@/lib/documents";
import { addNote, removeNote } from "@/lib/notes";
import { addPayment, removePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { approveProposal, createProposal } from "@/lib/proposals";
import { addQuote, removeQuote, restoreQuote } from "@/lib/quotes";
import type { RichDoc } from "@/lib/richtext";
import { flattenTree, loadTree } from "@/lib/sections";
import { changeUserRole } from "@/lib/users";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

/**
 * A document that is already in the library, put on a note, a quote, a
 * payment or a proposal ("Choose from Documents"): the rule, the reader
 * that fills the box of documents, and the action a screen calls.
 * The files, vendors and amounts are made up.
 *
 * (For the action, the signed-in person is stood in for, as in
 * tests/document-forms.test.ts. Everything else is the real thing.)
 */
const signedIn: { actor: Actor | null } = { actor: null };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, refresh: () => {} }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));
const { linkDocumentToRecordAction } = await import("@/app/(app)/documents/actions");

withTestDatabase();
withTestFiles();

const doc = (text: string): RichDoc => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const view = async (id: string) => (await asSystem((db) => loadDocument(db, id)))!;
const linksOf = (id: string) =>
  asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)).orderBy(asc(documentLinks.createdAt), asc(documentLinks.id)));
const lines = async (id: string) =>
  (await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)))).map((entry) => entry.summary);
const filesOn = async (kind: "note" | "quote" | "payment" | "proposal", id: string) =>
  (await asSystem((db) => listAttachments(db, kind, id))).map((file) => file.document.name);
const choices = async (kind: "note" | "quote" | "payment" | "proposal", id: string) =>
  (await asSystem((db) => listDocumentChoices(db, kind, id))).map((choice) => choice.label);
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";
const DENIED = "You don't have permission to do that.";
/** A time in the past, a number of minutes after noon on November 2, 2026 (US Central: the same day). */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 18, minutes));

let kale: Actor;
let casey: Actor;
let karen: Actor;
let vendorId: string;
let quoteId: string;
let paymentId: string;
let noteId: string;
let proposalId: string;

async function upload(name: string, bytes: Uint8Array = sampleFile.pdf(name), extra: { attachTo?: unknown; businessTag?: unknown; now?: Date } = {}): Promise<string> {
  return (await recordDocument(kale, { key: await storeFile(bytes), name, ...extra })).id;
}

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  const wages = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Wages")!.id;
  vendorId = (await addVendor(kale, { name: "", company: "Prairie Sign Works", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
  quoteId = (await addQuote(kale, { project: "Front sign", vendorId, amount: "4200.50", receivedOn: "", validUntil: "", workDate: "", businessTag: "garden_center", sectionId: "" })).id;
  paymentId = (await addPayment(kale, { paidOn: "2026-11-28", vendorId, amount: "1200", method: "check", purpose: "Half up front", businessTag: "coffee_shop", quoteId: "" })).id;
  noteId = (await addNote(kale, { body: doc("The sign shop sent its quote"), now: new Date("2026-11-20T18:00:00Z") })).id;
  proposalId = await createProposal(kale, { kind: "decision", sectionId: wages, title: "Sign rules", proposedOfficial: doc("Sign rules.") });
});
beforeEach(() => {
  signedIn.actor = kale;
});

describe("putting a document from the library on a record", () => {
  it("adds one link and no second document, on a note, a quote, a payment and a proposal, and says so in the activity log", async () => {
    const id = await upload("Sign shop quote.pdf", sampleFile.pdf("one paper"), { businessTag: "both" });
    const before = (await asSystem((db) => listDocumentChoices(db, "quote", NO_SUCH_ID))).length;
    await linkDocumentToRecord(casey, id, { kind: "quote", id: quoteId });
    await linkDocumentToRecord(kale, id, { kind: "payment", id: paymentId });
    await linkDocumentToRecord(kale, id, { kind: "note", id: noteId });
    await linkDocumentToRecord(kale, id, { kind: "proposal", id: proposalId });
    expect((await linksOf(id)).map((link) => [link.quoteId, link.paymentId, link.noteId, link.proposalId, link.sectionId, link.createdBy, link.removedAt])).toEqual([
      [quoteId, null, null, null, null, casey.id, null],
      [null, paymentId, null, null, null, kale.id, null],
      [null, null, noteId, null, null, kale.id, null],
      [null, null, null, proposalId, null, kale.id, null],
    ]);
    // One paper, one document: the library has no more documents than before.
    expect((await asSystem((db) => listDocumentChoices(db, "quote", NO_SUCH_ID))).length).toBe(before);
    expect(await filesOn("quote", quoteId)).toEqual(["Sign shop quote.pdf"]);
    expect(await filesOn("payment", paymentId)).toEqual(["Sign shop quote.pdf"]);
    expect(await filesOn("note", noteId)).toEqual(["Sign shop quote.pdf"]);
    expect(await filesOn("proposal", proposalId)).toEqual(["Sign shop quote.pdf"]);
    expect((await asSystem((db) => listAttachments(db, "quote", quoteId)))[0]).toMatchObject({ addedByName: "Casey", canTakeOff: true });
    // The document's page says where it is used; its business is its own and stays.
    expect((await view(id)).records.map((use) => [use.kindWords, use.label])).toEqual([
      ["Quote", "Front sign (Prairie Sign Works)"],
      ["Payment", "$1,200.00 to Prairie Sign Works"],
      ["Note", "Note by Kale, Nov 20, 2026"],
      ["Proposal", "Sign rules"],
    ]);
    expect((await view(id)).businessTag).toBe("both");
    expect(await lines(id)).toEqual([
      'Added the document "Sign shop quote.pdf"',
      'Linked the document "Sign shop quote.pdf" to the quote "Front sign" (Prairie Sign Works)',
      'Linked the document "Sign shop quote.pdf" to the payment of $1,200.00 to Prairie Sign Works',
      'Linked the document "Sign shop quote.pdf" to a note from Nov 20, 2026',
      'Linked the document "Sign shop quote.pdf" to the proposal: Sign rules',
    ]);
    const [, logged] = await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
    expect(logged).toMatchObject({ action: "document.linked", userId: casey.id, data: { attachedTo: { kind: "quote", id: quoteId } } });
  });

  it("a document that is on the record already stays as it is: no second link, no second line", async () => {
    const id = await upload("Already there.pdf", sampleFile.pdf("already"), { attachTo: { kind: "quote", id: quoteId } });
    await linkDocumentToRecord(casey, id, { kind: "quote", id: quoteId });
    await linkDocumentToRecord(kale, id, { kind: "quote", id: quoteId });
    expect(await linksOf(id)).toHaveLength(1);
    expect(await lines(id)).toEqual(['Added the document "Already there.pdf" to the quote "Front sign" (Prairie Sign Works)']);
  });

  it("a file that was taken off is put back with a new link; the one that was taken off stays as it was", async () => {
    const id = await upload("Receipt.png", sampleFile.png(), { attachTo: { kind: "payment", id: paymentId } });
    const [first] = (await view(id)).records;
    await takeOffDocument(casey, first.linkId);
    expect(await filesOn("payment", paymentId)).not.toContain("Receipt.png");
    await linkDocumentToRecord(kale, id, { kind: "payment", id: paymentId });
    expect(await filesOn("payment", paymentId)).toContain("Receipt.png");
    const links = await linksOf(id);
    expect(links.map((link) => [link.paymentId, link.removedBy, link.createdBy])).toEqual([
      [paymentId, casey.id, kale.id],
      [paymentId, null, kale.id],
    ]);
    expect(links[1].id).not.toBe(first.linkId);
    expect((await lines(id)).slice(1)).toEqual([
      'Took the document "Receipt.png" off the payment of $1,200.00 to Prairie Sign Works',
      'Linked the document "Receipt.png" to the payment of $1,200.00 to Prairie Sign Works',
    ]);
  });

  it("needs a record that is there and not removed; a proposal takes a file in any state and then keeps it", async () => {
    const id = await upload("Needs a record.pdf");
    const refused = (attachTo: unknown) => linkDocumentToRecord(kale, id, attachTo);
    await expect(refused({ kind: "note", id: NO_SUCH_ID })).rejects.toThrow("That note could not be found. Reload the page and try again.");
    await expect(refused({ kind: "quote", id: NO_SUCH_ID })).rejects.toThrow("That quote could not be found. Reload the page and try again.");
    await expect(refused({ kind: "payment", id: NO_SUCH_ID })).rejects.toThrow("That payment could not be found. Reload the page and try again.");
    await expect(refused({ kind: "proposal", id: NO_SUCH_ID })).rejects.toThrow("That proposal could not be found. Reload the page and try again.");
    // An id of the wrong kind of record is no such record.
    await expect(refused({ kind: "quote", id: paymentId })).rejects.toThrow("That quote could not be found. Reload the page and try again.");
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
    // What it is put on has to be readable: a kind of record and an id.
    for (const unreadable of [null, undefined, "", "quote", quoteId, { kind: "section", id: quoteId }, { kind: "quote" }, { kind: "quote", id: "not-an-id" }, { id: quoteId }, [quoteId]]) {
      await expect(refused(unreadable), JSON.stringify(unreadable)).rejects.toThrow(RECORD_NOT_READ);
    }
    expect(await linksOf(id)).toEqual([]);
    expect(await lines(id)).toEqual(['Added the document "Needs a record.pdf"']);
    // Restored, the quote takes it.
    await restoreQuote(kale, gone.quote);
    await refused({ kind: "quote", id: gone.quote });
    expect((await lines(id)).at(-1)).toBe('Linked the document "Needs a record.pdf" to the quote "Removed quote" (Prairie Sign Works)');
    // A decided proposal takes a paper as an upload there does, and keeps it.
    const signage = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Signage")!.id;
    const decided = await createProposal(kale, { kind: "decision", sectionId: signage, title: "Approved sign rules", proposedOfficial: doc("Approved sign rules.") });
    await approveProposal(casey, decided, { revision: 1 });
    await refused({ kind: "proposal", id: decided });
    const use = (await view(id)).records.find((record) => record.label === "Approved sign rules")!;
    expect(use.canTakeOff).toBe(false);
    await expect(takeOffDocument(kale, use.linkId)).rejects.toThrow(DECIDED_KEEPS_FILES);
  });

  it("needs a document that is chosen, is there and is not removed", async () => {
    const target = { kind: "quote", id: quoteId };
    for (const nothing of ["", null, undefined]) await expect(linkDocumentToRecord(kale, nothing, target)).rejects.toThrow(CHOOSE_A_DOCUMENT);
    for (const wrong of [NO_SUCH_ID, "not-an-id", 12, { id: NO_SUCH_ID }, quoteId]) {
      await expect(linkDocumentToRecord(kale, wrong, target), JSON.stringify(wrong)).rejects.toThrow(DOCUMENT_CANNOT_BE_CHOSEN);
    }
    const id = await upload("Thrown out.pdf");
    await removeDocument(kale, id);
    await expect(linkDocumentToRecord(kale, id, target)).rejects.toThrow(DOCUMENT_CANNOT_BE_CHOSEN);
    expect(await linksOf(id)).toEqual([]);
    await restoreDocument(kale, id);
    await linkDocumentToRecord(kale, id, target);
    expect(await linksOf(id)).toHaveLength(1);
    expect(CHOOSE_A_DOCUMENT).toBe("Choose a document to add.");
    expect(DOCUMENT_CANNOT_BE_CHOSEN).toBe("That document can no longer be chosen (it may have been removed). Choose another document.");
  });

  it("is for people who may manage records: the app asks first, and the database has the last word", async () => {
    const id = await upload("Owners only.pdf");
    const target = { kind: "quote", id: quoteId };
    await expect(linkDocumentToRecord(karen, id, target)).rejects.toThrow(DENIED);
    // Told so before anything else is looked at.
    await expect(linkDocumentToRecord(karen, "", null)).rejects.toThrow(DENIED);
    const withoutIt = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "manage_records") };
    await expect(linkDocumentToRecord(withoutIt, id, target)).rejects.toThrow(DENIED);
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(linkDocumentToRecord(casey, id, target)).rejects.toThrow(DENIED);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await linksOf(id)).toEqual([]);
    expect(await lines(id)).toEqual(['Added the document "Owners only.pdf"']);
  });
});

describe("the documents that can be chosen for a record", () => {
  it("are those of the library that are not removed and not on that record already, A to Z, each with its type and the day it was added", async () => {
    const paper = { kind: "quote" as const, id: (await addQuote(kale, { project: "Awning", vendorId, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" })).id };
    const mine = async () => (await choices(paper.kind, paper.id)).filter((label) => label.startsWith("zz "));
    const photo = await upload("zz awning photo.jpg", sampleFile.jpeg(), { now: at(1) });
    const offer = await upload("zz Awning offer.pdf", sampleFile.pdf("offer"), { now: at(2) });
    const sheet = await upload("zz awning sizes.xlsx", sampleFile.zip("sizes"), { now: at(3) });
    const twin = await upload("zz awning photo.jpg", sampleFile.jpeg("the second photo"), { now: at(4) });
    expect(await mine()).toEqual([
      "zz Awning offer.pdf (PDF, added Nov 2, 2026)",
      "zz awning photo.jpg (Photo, added Nov 2, 2026)",
      "zz awning photo.jpg (Photo, added Nov 2, 2026)",
      "zz awning sizes.xlsx (Excel, added Nov 2, 2026)",
    ]);
    const offered = await asSystem((db) => listDocumentChoices(db, paper.kind, paper.id));
    // Two files of one name: the one added later first, as in the library; each is its own choice.
    expect(offered.filter((choice) => choice.label.startsWith("zz awning photo")).map((choice) => choice.id)).toEqual([twin, photo]);
    // What is on the record is no longer offered for it, and still is for another record.
    await linkDocumentToRecord(kale, offer, paper);
    expect(await mine()).toHaveLength(3);
    expect((await choices("payment", paymentId)).filter((label) => label.startsWith("zz "))).toHaveLength(4);
    // Taken off, it is offered again.
    await takeOffDocument(kale, (await view(offer)).records[0].linkId);
    expect(await mine()).toHaveLength(4);
    // A removed document is not offered, and comes back when restored.
    await removeDocument(kale, sheet);
    expect(await mine()).not.toContain("zz awning sizes.xlsx (Excel, added Nov 2, 2026)");
    await restoreDocument(kale, sheet);
    expect(await mine()).toHaveLength(4);
    // An Advisor may read the list; an id that is none has no choices.
    expect(await asSystem((db) => listDocumentChoices(db, "quote", "not-an-id"))).toEqual([]);
  });
});

describe("the button that puts a chosen document on a record", () => {
  it("answers like every button: done, or refused in plain words", async () => {
    const id = await upload("By the button.pdf");
    const target = { kind: "payment", id: paymentId };
    expect(await linkDocumentToRecordAction(id, target)).toEqual({ ok: true });
    expect(await linkDocumentToRecordAction(id, target)).toEqual({ ok: true });
    expect(await linksOf(id)).toHaveLength(1);
    expect(await linkDocumentToRecordAction("", target)).toEqual({ ok: false, error: CHOOSE_A_DOCUMENT });
    expect(await linkDocumentToRecordAction(NO_SUCH_ID, target)).toEqual({ ok: false, error: DOCUMENT_CANNOT_BE_CHOSEN });
    expect(await linkDocumentToRecordAction(id, { kind: "payment" })).toEqual({ ok: false, error: RECORD_NOT_READ });
    signedIn.actor = karen;
    expect(await linkDocumentToRecordAction(id, { kind: "quote", id: quoteId })).toEqual({ ok: false, error: DENIED });
    signedIn.actor = null;
    expect(await linkDocumentToRecordAction(id, { kind: "quote", id: quoteId })).toMatchObject({ ok: false, error: expect.stringContaining("signed out") });
    expect(await linksOf(id)).toHaveLength(1);
  });
});
