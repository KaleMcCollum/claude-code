import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { recordDocument, removeDocument } from "@/lib/documents";
import { editHandbook, loadHandbook, removeHandbook } from "@/lib/handbooks";
import { saveOfficial } from "@/lib/official";
import type { Actor } from "@/lib/permissions";
import { EMPTY_DOC } from "@/lib/richtext";
import { LOGO_NOT_A_PICTURE, LOGO_NOT_FOUND, loadExportLogo, loadSettings } from "@/lib/settings";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { addPicture, docOf, p, sectionId, tinyPicture } from "./helpers/export";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

/**
 * What the handbook form and the Exports block of Settings send (Phase 6).
 *
 * The handbook form holds what was typed and the chosen parts in the open
 * page, so it makes the two promises of the record forms
 * (tests/record-forms.test.ts): no refusal of it says "reload", and a
 * refused press has the form's page drawn again in place, but never where
 * the page would no longer show the form.
 *
 * The framework's "draw this page again" is stood in for by a counter, as
 * are the signed-in person and the refresh after a successful change.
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
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor, getBaseUrl: async () => "http://localhost:3111" }));

const { addHandbookAction, editHandbookAction, removeHandbookAction, restoreHandbookAction } = await import("@/app/(app)/export/handbook/actions");
const { saveExportFileTypeAction, saveExportLogoAction } = await import("@/app/settings/actions");

withTestDatabase();
withTestFiles();

const NO_PERMISSION = "You don't have permission to do that.";
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let wages: string;
let hiring: string;
let benefits: string;

const view = async (id: string) => (await asSystem((db) => loadHandbook(db, id)))!;
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();

/** Press a button of the form: the answer, and whether the page was drawn again. A refusal never says "reload". */
async function press<T extends { ok: boolean; error?: string }>(work: () => Promise<T>): Promise<{ result: T; redrawn: boolean }> {
  redraws.count = 0;
  const result = await work();
  if (!result.ok) expect(result.error).not.toMatch(/reload/i);
  return { result, redrawn: redraws.count > 0 };
}

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  [wages, hiring, benefits] = await Promise.all(["Wages", "Hiring", "Benefits"].map(sectionId));
  await saveOfficial(kale, wages, docOf(p("Marker ACTION-WAGES")));
  await saveOfficial(kale, hiring, docOf(p("Marker ACTION-HIRING")));
});
beforeEach(() => {
  signedIn.actor = kale;
});

describe("the handbook form", () => {
  it("saves a new handbook and hands back its id; a refused press is said in place and the page is drawn again", async () => {
    const added = await press(() => addHandbookAction({ title: "Made-up handbook", subtitle: "", sectionIds: [hiring, wages] }));
    expect(added.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(added.redrawn).toBe(false);
    const id = (added.result as { data: { id: string } }).data.id;
    expect((await view(id)).parts.map((part) => part.title)).toEqual(["Hiring", "Wages"]);

    for (const [form, error] of [
      [{ title: " ", sectionIds: [wages] }, 'Fill in "Title" before saving.'],
      [{ title: "Made-up", sectionIds: [] }, "Add at least one part before saving."],
      [{ title: "Made-up", sectionIds: [benefits] }, '"2.2 Benefits" has no official text right now, so it can\'t be a part. Take it out of the parts, then save again.'],
      [{ title: "Made-up", sectionIds: "x" }, "That could not be read, so nothing was saved. What you typed is still on this page: press the button again."],
      ["not a form", "That could not be read, so nothing was saved. What you typed is still on this page: press the button again."],
      [null, "That could not be read, so nothing was saved. What you typed is still on this page: press the button again."],
    ] as const) {
      const refused = await press(() => addHandbookAction(form));
      expect(refused.result, JSON.stringify(form)).toEqual({ ok: false, error });
      expect(refused.redrawn).toBe(true);
    }
  });

  it("notices someone else's change; the redrawn page hands over the newer time and the same press goes through", async () => {
    const { result } = await press(() => addHandbookAction({ title: "Made-up shared", sectionIds: [wages] }));
    const id = (result as { data: { id: string } }).data.id;
    const opened = await seenOf(id);
    await editHandbook(casey, id, { title: "Made-up shared", sectionIds: [wages, hiring] }, opened);
    const form = { title: "Made-up mine", subtitle: "", sectionIds: [wages] };
    const stale = await press(() => editHandbookAction(id, form, opened));
    expect(stale.result).toEqual({
      ok: false,
      error: "Casey changed this handbook while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    });
    expect(stale.redrawn).toBe(true);
    const again = await press(async () => editHandbookAction(id, form, await seenOf(id)));
    expect(again.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await press(async () => editHandbookAction(id, form, await seenOf(id)))).toMatchObject({ result: { ok: true, message: "No changes to save." } });

    // A part lost its official text while the form was open: said, redrawn, nothing saved.
    const scheduling = await sectionId("Scheduling");
    await saveOfficial(kale, scheduling, docOf(p("Marker ACTION-SOON-EMPTY")));
    const before = await view(id);
    await saveOfficial(kale, scheduling, EMPTY_DOC);
    const emptied = await press(async () => editHandbookAction(id, { title: "Made-up mine", sectionIds: [wages, scheduling] }, await seenOf(id)));
    expect(emptied.result).toMatchObject({ ok: false, error: expect.stringContaining("has no official text right now") });
    expect(emptied.redrawn).toBe(true);
    expect((await view(id)).parts).toEqual(before.parts);

    // Someone who is not an Owner (any more): refused, and the page, which would send them away, is left as it is.
    signedIn.actor = karen;
    const advisor = await press(async () => editHandbookAction(id, form, await seenOf(id)));
    expect(advisor).toEqual({ result: { ok: false, error: NO_PERMISSION }, redrawn: false });
  });

  it("is not drawn again where its page would no longer show it: removed meanwhile, not there, not an Owner, signed out", async () => {
    const { result } = await press(() => addHandbookAction({ title: "Made-up going", sectionIds: [wages] }));
    const id = (result as { data: { id: string } }).data.id;
    const opened = await seenOf(id);
    const form = { title: "Made-up changed", sectionIds: [wages] };
    await removeHandbook(casey, id);
    const removed = await press(() => editHandbookAction(id, form, opened));
    expect(removed.result).toMatchObject({ ok: false, error: expect.stringMatching(/^Casey removed this handbook while you had it open, so nothing was saved\./) });
    expect(removed.redrawn).toBe(false);
    for (const missing of [NO_SUCH_ID, "not-an-id", undefined, 7]) {
      const gone = await press(() => editHandbookAction(missing, form, opened));
      expect(gone.result).toMatchObject({ ok: false, error: expect.stringMatching(/^That handbook could not be found, so nothing was saved\./) });
      expect(gone.redrawn).toBe(false);
    }

    signedIn.actor = karen;
    expect(await press(() => addHandbookAction(form))).toEqual({ result: { ok: false, error: NO_PERMISSION }, redrawn: false });
    expect(await press(() => editHandbookAction(id, form, opened))).toEqual({ result: { ok: false, error: NO_PERMISSION }, redrawn: false });
    expect(await removeHandbookAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await restoreHandbookAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    expect((await view(id)).removedAt).not.toBeNull();

    signedIn.actor = null;
    const out = await press(() => addHandbookAction(form));
    expect(out.result).toMatchObject({ ok: false, error: expect.stringMatching(/^You have been signed out/) });
    expect(out.redrawn).toBe(false);
  });

  it("Remove and Restore take only a handbook there is", async () => {
    const { result } = await press(() => addHandbookAction({ title: "Made-up kept", sectionIds: [wages] }));
    const id = (result as { data: { id: string } }).data.id;
    expect(await removeHandbookAction(id)).toEqual({ ok: true });
    expect((await view(id)).removedAt).not.toBeNull();
    expect(await restoreHandbookAction(id)).toEqual({ ok: true });
    expect((await view(id)).removedAt).toBeNull();
    for (const missing of [NO_SUCH_ID, "x", null, { id }]) {
      expect(await removeHandbookAction(missing)).toEqual({ ok: false, error: "That handbook could not be found. Reload the page and try again." });
      expect(await restoreHandbookAction(missing)).toEqual({ ok: false, error: "That handbook could not be found. Reload the page and try again." });
    }
  });
});

describe("the Exports block of Settings", () => {
  it("saves the file type and the logo one at a time, each keeping the other", async () => {
    expect(await saveExportFileTypeAction("pdf")).toEqual({ ok: true, message: "Saved." });
    expect(await saveExportFileTypeAction("pdf")).toEqual({ ok: true, message: "No changes to save." });
    const logo = await addPicture(kale, "Made-up logo.png", await tinyPicture("png"));
    expect(await saveExportLogoAction(logo)).toEqual({ ok: true, message: "Saved." });
    expect(await asSystem((db) => loadSettings(db))).toMatchObject({ exportFileType: "pdf", exportLogoDocumentId: logo });
    expect(await saveExportFileTypeAction("word")).toEqual({ ok: true, message: "Saved." });
    expect(await asSystem((db) => loadSettings(db))).toMatchObject({ exportFileType: "word", exportLogoDocumentId: logo });

    // The chosen picture is removed from Documents later: the file type can still be saved, and the choice stays as it is.
    await removeDocument(kale, logo);
    expect(await saveExportFileTypeAction("pdf")).toEqual({ ok: true, message: "Saved." });
    expect(await asSystem((db) => loadExportLogo(db))).toEqual({ chosen: true, picture: null });
    expect(await saveExportLogoAction(null)).toEqual({ ok: true, message: "Saved." });
    expect(await asSystem((db) => loadSettings(db))).toMatchObject({ exportFileType: "pdf", exportLogoDocumentId: null });
  });

  it("refuses what is not a file type or not a picture in Documents, an Advisor, and someone signed out", async () => {
    const before = await asSystem((db) => loadSettings(db));
    const unreadable = { ok: false, error: "The export choices could not be read, so nothing was saved. Reload the page and try again." };
    for (const value of ["html", "", undefined, null, 7, ["word"]]) expect(await saveExportFileTypeAction(value), String(value)).toEqual(unreadable);
    for (const value of ["not-an-id", "", undefined, 7, { id: NO_SUCH_ID }]) expect(await saveExportLogoAction(value), String(value)).toEqual(unreadable);
    expect(await saveExportLogoAction(NO_SUCH_ID)).toEqual({ ok: false, error: LOGO_NOT_FOUND });
    const paper = await recordDocument(kale, { key: await storeFile(sampleFile.pdf()), name: "Made-up paper.pdf" });
    expect(await saveExportLogoAction(paper.id)).toEqual({ ok: false, error: LOGO_NOT_A_PICTURE });

    signedIn.actor = karen;
    expect(await saveExportFileTypeAction("word")).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await saveExportLogoAction(null)).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = null;
    expect(await saveExportFileTypeAction("word")).toMatchObject({ ok: false, error: expect.stringMatching(/^You have been signed out/) });
    expect(await asSystem((db) => loadSettings(db))).toEqual(before);
  });
});
