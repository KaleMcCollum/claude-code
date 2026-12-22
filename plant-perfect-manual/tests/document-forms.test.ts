import { asc, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog, documentLinks, documents } from "@/db/schema";
import { loadDocument, removeDocument, renameDocument } from "@/lib/documents";
import { isStorageKey } from "@/lib/files";
import type { Actor } from "@/lib/permissions";
import { addQuote } from "@/lib/quotes";
import { flattenTree, loadTree } from "@/lib/sections";
import { changeUserRole } from "@/lib/users";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withRealTimeOnly, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, streamOf, testStore, withTestFiles } from "./helpers/files";

/**
 * What the screens of the documents library send, and what they are
 * answered with: the two steps of an upload, the buttons of a document's
 * page, and its Edit form.
 *
 * The Edit form holds typed fields in the open page, so it makes the two
 * promises every record form makes (see tests/record-forms.test.ts): no
 * refusal of it says "reload", and a refused press has its page drawn
 * again in place, unless the page would no longer show the form.
 *
 * The framework's "draw this page again" is stood in for by a counter
 * here, as are the signed-in person and the refresh after a successful
 * change. Everything else is the real thing, database and files included.
 */
const signedIn: { actor: Actor | null } = { actor: null };
const redraws = { count: 0 };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: () => {},
  refresh: () => {
    redraws.count += 1;
  },
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));

const {
  editDocumentAction,
  linkDocumentToSectionAction,
  recordDocumentAction,
  removeDocumentAction,
  renameDocumentAction,
  restoreDocumentAction,
  startUploadAction,
  takeOffDocumentAction,
} = await import("@/app/(app)/documents/actions");

withTestDatabase();
withTestFiles();

const view = async (id: string) => (await asSystem((db) => loadDocument(db, id)))!;
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const lines = async (id: string) =>
  (await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)))).map((entry) => entry.summary);
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

/**
 * Run one press of the Edit form's button; hand back the answer and
 * whether the page was drawn again. Whatever the press is refused with, it
 * must not ask for a reload.
 */
async function press<T extends { ok: boolean; error?: string }>(work: () => Promise<T>): Promise<{ result: T; redrawn: boolean }> {
  redraws.count = 0;
  const result = await work();
  if (!result.ok) expect(result.error).not.toMatch(/reload/i);
  return { result, redrawn: redraws.count > 0 };
}

const SIGNED_OUT =
  "You have been signed out, so this was not saved. To keep what you typed, leave this page open, sign in again in a new browser tab, then come back to this page and press the button again.";
const FORM_UNREADABLE = "That could not be read, so nothing was saved. What you typed is still on this page: press the button again.";
const STILL_HERE = "What you typed is still on this page: copy it if you want to keep it.";
const NO_PERMISSION = "You don't have permission to do that.";
const FILE_NOT_READ = "That file could not be read, so nothing was saved. Choose it again.";
const GONE = "That document could not be found. Reload the page and try again.";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let signage: string;
let quoteId: string;

/** The two steps of an upload, as the piece in the browser does them, with the bytes put straight into the store in between. */
async function uploaded(name: string, bytes: Uint8Array = sampleFile.pdf(name), more: Record<string, unknown> = {}): Promise<string> {
  const start = await startUploadAction();
  if (!start.ok || !start.data) throw new Error("The upload could not be started.");
  await testStore().receive(start.data.key, streamOf(bytes), bytes.length);
  const recorded = await recordDocumentAction({ key: start.data.key, name, ...more });
  if (!recorded.ok || !recorded.data) throw new Error(`The file was not recorded: ${recorded.ok ? "" : recorded.error}`);
  return recorded.data.id;
}

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  signage = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Signage")!.id;
  const vendorId = (await addVendor(kale, { name: "", company: "Prairie Sign Works", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
  quoteId = (await addQuote(kale, { project: "Front sign", vendorId, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "coffee_shop", sectionId: "" })).id;
});
beforeEach(() => {
  signedIn.actor = kale;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the two steps of an upload", () => {
  it("the first hands out where to send one file; the second writes the document down and hands back its id", async () => {
    const start = await startUploadAction();
    expect(start).toEqual({
      ok: true,
      data: { key: expect.any(String), url: expect.stringMatching(/^\/documents\/upload\?key=[0-9a-f]{32}$/), method: "PUT", headers: {}, maxBytes: 26_214_400 },
    });
    if (!start.ok || !start.data) throw new Error("not started");
    expect(isStorageKey(start.data.key)).toBe(true);
    const bytes = sampleFile.jpeg("two steps");
    await testStore().receive(start.data.key, streamOf(bytes), bytes.length);
    const recorded = await recordDocumentAction({ key: start.data.key, name: "IMG_0101.jpg" });
    expect(recorded).toEqual({ ok: true, data: { id: expect.any(String) } });
    if (!recorded.ok || !recorded.data) throw new Error("not recorded");
    expect(await view(recorded.data.id)).toMatchObject({ name: "IMG_0101.jpg", kind: "jpeg", sizeBytes: bytes.length, businessTag: null, uploadedByName: "Kale", records: [] });
    // Under the real-time rule, as the app always runs.
    await withRealTimeOnly(async () => {
      const id = await uploaded("Real time.pdf");
      expect(Math.abs((await view(id)).uploadedAt.getTime() - Date.now())).toBeLessThan(60_000);
    });
  });

  it("a file added on a record's page carries what it was added to, and may carry a business", async () => {
    const onQuote = await uploaded("Quote scan.pdf", sampleFile.pdf("on a quote"), { attachTo: { kind: "quote", id: quoteId } });
    expect(await view(onQuote)).toMatchObject({ businessTag: "coffee_shop", records: [{ kind: "quote", id: quoteId, label: "Front sign (Prairie Sign Works)" }] });
    const tagged = await uploaded("Tagged scan.pdf", sampleFile.pdf("tagged"), { attachTo: { kind: "quote", id: quoteId }, businessTag: "both" });
    expect((await view(tagged)).businessTag).toBe("both");
    const untagged = await uploaded("Untagged scan.pdf", sampleFile.pdf("untagged"), { attachTo: { kind: "quote", id: quoteId }, businessTag: "" });
    expect((await view(untagged)).businessTag).toBeNull();
  });

  it("a file chosen as a picture for a text says so (`forText`): a picture is kept, anything else is refused in a sentence and nothing is written", async () => {
    const kept = await uploaded("Shelf.png", sampleFile.png("for a text"), { forText: true });
    expect(await view(kept)).toMatchObject({ name: "Shelf.png", kind: "png", records: [], textUses: [] });
    const before = (await asSystem((db) => db.select({ id: documents.id }).from(documents))).length;
    const key = await storeFile(sampleFile.pdf("not for a text"));
    expect(await recordDocumentAction({ key, name: "Plan.pdf", forText: true })).toEqual({
      ok: false,
      error: '"Plan.pdf" cannot be shown inside text, so it was not added. Choose a photo or a screenshot. Any other file can be added with Upload in Documents.',
    });
    expect((await asSystem((db) => db.select({ id: documents.id }).from(documents))).length).toBe(before);
    // Only the flag itself asks for it.
    expect((await recordDocumentAction({ key, name: "Plan.pdf", forText: "true" })).ok).toBe(true);
  });

  it("nothing else that is sent with the second step is read", async () => {
    const key = await storeFile(sampleFile.png("nothing else"));
    const recorded = await recordDocumentAction({ key, name: "Shop.png", kind: "pdf", sizeBytes: 1, storageKey: "elsewhere", createdBy: casey.id, now: "2020-01-01T00:00:00Z", removedAt: "2020-01-01" });
    if (!recorded.ok || !recorded.data) throw new Error("not recorded");
    const [row] = await asSystem((db) => db.select().from(documents).where(eq(documents.id, recorded.data!.id)));
    expect(row).toMatchObject({ kind: "png", sizeBytes: sampleFile.png("nothing else").length, storageKey: key, createdBy: kale.id, removedAt: null });
    expect(Math.abs(row.createdAt.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it("is refused in plain words: signed out, not allowed, or something that is no file that was sent", async () => {
    const key = await storeFile(sampleFile.pdf("refused"));
    signedIn.actor = null;
    expect(await startUploadAction()).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await recordDocumentAction({ key, name: "Plan.pdf" })).toEqual({ ok: false, error: SIGNED_OUT });
    signedIn.actor = karen;
    expect(await startUploadAction()).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await recordDocumentAction({ key, name: "Plan.pdf" })).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = kale;
    for (const wrong of [null, undefined, "a file", 7, [], [{ key, name: "Plan.pdf" }], {}, { name: "Plan.pdf" }, { key: "nonsense", name: "Plan.pdf" }]) {
      expect(await recordDocumentAction(wrong), JSON.stringify(wrong)).toEqual({ ok: false, error: FILE_NOT_READ });
    }
    expect(await recordDocumentAction({ key })).toEqual({ ok: false, error: 'Fill in "Name" before saving.' });
    expect(await recordDocumentAction({ key, name: "page.html", attachTo: { kind: "quote", id: NO_SUCH_ID } })).toEqual({
      ok: false,
      error: "That quote could not be found. Reload the page and try again.",
    });
    expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toEqual([]);
  });
});

describe("the buttons of the library and of a document's page", () => {
  it("rename in the row, link to a section, take off, remove and restore", async () => {
    const id = await uploaded("IMG_0202.jpg", sampleFile.jpeg("buttons"));
    // (The answer carries the name as it is kept, for the row it was typed in.)
    expect(await renameDocumentAction(id, "Back door")).toEqual({ ok: true, message: "Saved.", data: { name: "Back door" } });
    expect(await renameDocumentAction(id, " Back   door ")).toEqual({ ok: true, message: "No changes to save.", data: { name: "Back door" } });
    expect(await linkDocumentToSectionAction(id, signage)).toEqual({ ok: true });
    expect(await linkDocumentToSectionAction(id, signage)).toEqual({ ok: true });
    const [link] = (await view(id)).sections;
    expect(link.label).toBe("5.2 Signage");
    signedIn.actor = casey;
    expect(await takeOffDocumentAction(link.linkId)).toEqual({ ok: true });
    expect(await takeOffDocumentAction(link.linkId)).toEqual({ ok: true });
    expect((await view(id)).sections).toEqual([]);
    expect(await removeDocumentAction(id)).toEqual({ ok: true });
    expect(await view(id)).toMatchObject({ removedByName: "Casey" });
    expect(await restoreDocumentAction(id)).toEqual({ ok: true });
    expect((await view(id)).removedAt).toBeNull();
    expect(await lines(id)).toEqual([
      'Added the document "IMG_0202.jpg"',
      'Renamed the document "IMG_0202.jpg" to "Back door"',
      'Linked the document "Back door" to 5.2 Signage',
      'Took the document "Back door" off 5.2 Signage',
      'Removed the document "Back door"',
      'Restored the document "Back door"',
    ]);
  });

  it("are refused in plain words: signed out, not allowed, or pressed on something that is not there", async () => {
    const id = await uploaded("Buttons refused.pdf");
    await linkDocumentToSectionAction(id, signage);
    const [link] = (await view(id)).sections;
    const everyButton = (documentId: unknown, linkId: unknown) => [
      () => renameDocumentAction(documentId, "Sneaky"),
      () => linkDocumentToSectionAction(documentId, signage),
      () => takeOffDocumentAction(linkId),
      () => removeDocumentAction(documentId),
      () => restoreDocumentAction(documentId),
    ];
    for (const [who, error] of [
      [null, SIGNED_OUT],
      [karen, NO_PERMISSION],
    ] as const) {
      signedIn.actor = who;
      for (const pressed of everyButton(id, link.linkId)) expect(await pressed()).toEqual({ ok: false, error });
    }
    signedIn.actor = kale;
    for (const wrong of [NO_SUCH_ID, "not-an-id", "", null, undefined, 12, { id }, [id]]) {
      const [rename, linkTo, takeOff, remove, restore] = everyButton(wrong, wrong);
      for (const pressed of [rename, linkTo, remove, restore]) expect(await pressed(), JSON.stringify(wrong)).toEqual({ ok: false, error: GONE });
      expect(await takeOff(), JSON.stringify(wrong)).toEqual({ ok: false, error: "That link could not be found. Reload the page and try again." });
    }
    expect(await renameDocumentAction(id, "")).toEqual({ ok: false, error: 'Fill in "Name" before saving.' });
    expect(await linkDocumentToSectionAction(id, "")).toEqual({ ok: false, error: "Choose a section to link this document to." });
    expect(await linkDocumentToSectionAction(id, NO_SUCH_ID)).toEqual({
      ok: false,
      error: "That section can no longer be chosen (it may have been archived). Choose another section.",
    });
    expect(await view(id)).toMatchObject({ name: "Buttons refused.pdf", removedAt: null, sections: [{ label: "5.2 Signage" }] });
    expect(await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)))).toHaveLength(1);
  });
});

describe("the Edit form of a document", () => {
  it("saves the name and the business, and says when there was nothing to save", async () => {
    const id = await uploaded("Scan 12.pdf");
    const saved = await press(async () => editDocumentAction(id, { name: "Awning permit.pdf", businessTag: "garden_center" }, await seenOf(id)));
    expect(saved).toEqual({ result: { ok: true, message: "Saved.", data: { id } }, redrawn: false });
    expect(await view(id)).toMatchObject({ name: "Awning permit.pdf", businessTag: "garden_center" });
    const again = await press(async () => editDocumentAction(id, { name: "Awning permit.pdf", businessTag: "garden_center" }, await seenOf(id)));
    expect(again).toEqual({ result: { ok: true, message: "No changes to save.", data: { id } }, redrawn: false });
    // Only the two boxes are read: nothing else a browser sends reaches the document.
    await press(async () => editDocumentAction(id, { name: "Awning permit.pdf", businessTag: "", kind: "jpeg", sizeBytes: 3, storageKey: "elsewhere", removedAt: "2020-01-01" }, await seenOf(id)));
    expect(await view(id)).toMatchObject({ kind: "pdf", businessTag: null, removedAt: null, sizeBytes: sampleFile.pdf("Scan 12.pdf").length });
  });

  it("a refused press has the page drawn again in place, so that the same press sent again goes through", async () => {
    const id = await uploaded("Two people.pdf");
    const opened = await seenOf(id);
    await tick();
    await renameDocument(casey, id, "Casey's name.pdf");
    const refused = await press(() => editDocumentAction(id, { name: "Kale's name.pdf", businessTag: "" }, opened));
    expect(refused).toEqual({
      result: {
        ok: false,
        error: "Casey changed this document while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
      },
      redrawn: true,
    });
    // The page as redrawn hands the form the newer time.
    const second = await press(async () => editDocumentAction(id, { name: "Kale's name.pdf", businessTag: "" }, await seenOf(id)));
    expect(second.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    // A box that is refused: the page is drawn again as well (the form keeps what was typed).
    expect(await press(async () => editDocumentAction(id, { name: "", businessTag: "" }, await seenOf(id)))).toEqual({
      result: { ok: false, error: 'Fill in "Name" before saving.' },
      redrawn: true,
    });
  });

  it("the page is left as it is where it would no longer show the form", async () => {
    const id = await uploaded("Removed meanwhile.pdf");
    const opened = await seenOf(id);
    await removeDocument(casey, id);
    expect(await press(() => editDocumentAction(id, { name: "Too late.pdf", businessTag: "" }, opened))).toEqual({
      result: { ok: false, error: `Casey removed this document while you had it open, so nothing was saved. ${STILL_HERE}` },
      redrawn: false,
    });
    for (const wrong of [NO_SUCH_ID, "not-an-id", 12, null, { id }]) {
      expect(await press(() => editDocumentAction(wrong, { name: "Plan.pdf", businessTag: "" }, opened)), JSON.stringify(wrong)).toEqual({
        result: { ok: false, error: `That document could not be found, so nothing was saved. ${STILL_HERE}` },
        redrawn: false,
      });
    }
    const other = await uploaded("Not for an Advisor.pdf");
    signedIn.actor = karen;
    expect(await press(async () => editDocumentAction(other, { name: "Sneaky.pdf", businessTag: "" }, await seenOf(other)))).toEqual({
      result: { ok: false, error: NO_PERMISSION },
      redrawn: false,
    });
    signedIn.actor = null;
    expect(await press(async () => editDocumentAction(other, { name: "Sneaky.pdf", businessTag: "" }, await seenOf(other)))).toEqual({
      result: { ok: false, error: SIGNED_OUT },
      redrawn: false,
    });
  });

  it("no refusal of it asks for a reload: every way a press can be refused", async () => {
    const id = await uploaded("Walked through.pdf", sampleFile.pdf("walked through"), { businessTag: "both" });
    const half = String.fromCodePoint(0x1f331).slice(0, 1);
    const badForms = [
      null,
      [],
      "text",
      {},
      { name: "", businessTag: "" },
      { name: " \n\t ", businessTag: "" },
      { name: "x".repeat(161), businessTag: "" },
      { name: half, businessTag: "" },
      { name: 5, businessTag: "" },
      { name: ["Plan.pdf"], businessTag: "" },
      { businessTag: "both" },
      { name: "Plan.pdf", businessTag: "bakery" },
      { name: "Plan.pdf", businessTag: 3 },
    ];
    let refusals = 0;
    for (const form of badForms) {
      const { result, redrawn } = await press(async () => editDocumentAction(id, form, await seenOf(id)));
      expect([result.ok, redrawn], JSON.stringify(form)).toEqual([false, true]);
      refusals += 1;
    }
    // What is no form at all is said to be unreadable, not held against a box nobody was shown.
    for (const form of [null, [], "text"]) {
      expect((await press(async () => editDocumentAction(id, form, await seenOf(id)))).result, JSON.stringify(form)).toEqual({ ok: false, error: FORM_UNREADABLE });
    }
    // A time the form sends back that cannot be read.
    for (const seen of [undefined, null, "", "last Tuesday", 12, "2026-11-30"]) {
      expect((await press(() => editDocumentAction(id, { name: "Changed.pdf", businessTag: "both" }, seen))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
      refusals += 1;
    }
    // Someone who was an Owner when the page was drawn and is not any more.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      signedIn.actor = casey;
      expect(await press(async () => editDocumentAction(id, { name: "Changed.pdf", businessTag: "both" }, await seenOf(id)))).toEqual({
        result: { ok: false, error: NO_PERMISSION },
        redrawn: true,
      });
      refusals += 1;
    } finally {
      await changeUserRole(kale, casey.id, "owner");
      signedIn.actor = kale;
    }
    expect(refusals).toBe(badForms.length + 7);
    // Nothing was saved along the way.
    expect(await view(id)).toMatchObject({ name: "Walked through.pdf", businessTag: "both" });
    expect(await lines(id)).toEqual(['Added the document "Walked through.pdf"']);
  });
});
