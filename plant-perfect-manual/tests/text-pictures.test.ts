import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { comments, documents, noteRevisions, notes, officialVersions, proposals, roles, sections, todos, vendors } from "@/db/schema";
import { loadDocument, recordDocument, removeDocument, restoreDocument } from "@/lib/documents";
import { addComment, addNote, editNote, removeNote, restoreNote } from "@/lib/notes";
import { listVersions, loadOfficial, restoreVersion, saveOfficial } from "@/lib/official";
import { type Actor, AppError, PERMISSIONS } from "@/lib/permissions";
import { addProposalComment, approveProposal, createProposal, declineProposal, editProposal, loadProposal, withdrawProposal } from "@/lib/proposals";
import { PICTURE_INPUT_ACCEPT, documentIdOfFileAddress, isTextPictureKind, notAPictureForText } from "@/lib/record-fields";
import { type RichDoc, type RichNode, docToText, pictureIds } from "@/lib/richtext";
import { search } from "@/lib/search";
import { archiveSection, flattenTree, loadTree } from "@/lib/sections";
import { STAYS_IN_DOCUMENTS, shownInTextSentence, textUsesOf } from "@/lib/text-picture-uses";
import {
  NO_PERMISSION_FOR_PICTURES,
  PICTURE_IS_ANOTHER_KIND,
  PICTURE_NOT_IN_DOCUMENTS,
  PICTURE_WAS_REMOVED,
  checkPictures,
} from "@/lib/text-pictures";
import { formatDateKey } from "@/lib/time";
import { loadToday } from "@/lib/today";
import { addTodo } from "@/lib/todos";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * Pictures inside text: what a save checks, which texts show a document,
 * and that such a document stays in Documents. Everything is made up.
 */

const para = (text: string): RichNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const pic = (documentId: string): RichNode => ({ type: "picture", attrs: { documentId } });
const docOf = (...content: RichNode[]): RichDoc => ({ type: "doc", content });
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";
/** The sentence a rule refuses with. */
const refusal = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "not refused",
    (error: unknown) => (error instanceof AppError ? error.message : `not a sentence for a person: ${String(error)}`),
  );
/** Give Al's role the permission to manage records for a moment, as if Al had been an Owner then. */
async function whileAlManagesRecords<T>(work: (al: Actor) => Promise<T>): Promise<T> {
  const set = (permissions: string[]) => asSystem((db) => db.update(roles).set({ permissions }).where(eq(roles.key, "almost")));
  await set([...PERMISSIONS]);
  try {
    return await work(await actorFor("al@example.com"));
  } finally {
    await set(PERMISSIONS.filter((permission) => permission !== "manage_records"));
  }
}

let kale: Actor;
let casey: Actor;
let karen: Actor;
/** Everything an Owner may do except manage records: a role made here, which no shipped role is. */
let al: Actor;
let wages: string;
let hiring: string;
let signage: string;

async function upload(name: string, bytes: Uint8Array = sampleFile.png(), by: Actor = kale): Promise<string> {
  return (await recordDocument(by, { key: await storeFile(bytes), name })).id;
}
const uses = async (id: string, options: { removedNotes?: boolean } = {}) =>
  (await asSystem((db) => textUsesOf(db, id, options))).map((use) => `${use.live ? "live" : "past"} ${use.kind}: ${use.label} -> ${use.href}`);
const stored = async (id: string) => (await asSystem((db) => db.select().from(documents).where(eq(documents.id, id))))[0];
const noteBody = async (id: string) => (await asSystem((db) => db.select().from(notes).where(eq(notes.id, id))))[0];
const currentVersion = async (sectionId: string) => (await asSystem((db) => loadOfficial(db, sectionId)))?.id ?? null;
/** A section as it is numbered and named right now: "2.2 Hiring". */
const nameOf = async (sectionId: string) => {
  const node = flattenTree(await asSystem((db) => loadTree(db))).find((section) => section.id === sectionId)!;
  return `${node.number} ${node.title}`;
};
const today = () => formatDateKey(noteDay);
let noteDay = "";

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  await asSystem((db) =>
    db.insert(roles).values({ key: "almost", name: "Almost an Owner", permissions: PERMISSIONS.filter((permission) => permission !== "manage_records") }),
  );
  al = await insertUser("Al", "al@example.com", "almost");
  const all = await asSystem((db) => db.select().from(sections));
  wages = all.find((section) => section.title === "Wages")!.id;
  hiring = all.find((section) => section.title === "Hiring")!.id;
  signage = all.find((section) => section.title === "Signage")!.id;
});

describe("what the words say", () => {
  it("the kinds, the file input and the sentences", () => {
    expect(["jpeg", "png", "webp"].every((kind) => isTextPictureKind(kind as "jpeg"))).toBe(true);
    expect(["pdf", "heic", "word", "excel", "csv", "text"].some((kind) => isTextPictureKind(kind as "pdf"))).toBe(false);
    expect(PICTURE_INPUT_ACCEPT).toBe("image/jpeg,image/png,image/webp");
    expect(notAPictureForText("plan.pdf")).toBe(
      '"plan.pdf" cannot be shown inside text, so it was not added. Choose a photo or a screenshot. Any other file can be added with Upload in Documents.',
    );
    for (const sentence of [NO_PERMISSION_FOR_PICTURES, PICTURE_NOT_IN_DOCUMENTS, PICTURE_WAS_REMOVED, PICTURE_IS_ANOTHER_KIND, STAYS_IN_DOCUMENTS, notAPictureForText("a")]) {
      expect(sentence).not.toMatch(/reload/i);
      expect(sentence).not.toMatch(/jpe?g|png|webp|heic/i);
    }
  });

  it("only the app's own address of a document's file names a document", () => {
    const id = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
    const here = "https://manual.example";
    expect(documentIdOfFileAddress(`/documents/${id}/file`, here)).toBe(id);
    expect(documentIdOfFileAddress(`${here}/documents/${id.toUpperCase()}/file`, here)).toBe(id);
    for (const address of [
      `https://elsewhere.example/documents/${id}/file`,
      `http://manual.example/documents/${id}/file`,
      `${here}/documents/${id}/file?download=1`,
      `${here}/documents/${id}/file#x`,
      `${here}/documents/${id}`,
      `${here}/documents/${id}/file/`,
      `${here}/x/documents/${id}/file`,
      `${here}/documents/not-an-id/file`,
      `data:image/png;base64,AAAA`,
      `blob:${here}/${id}`,
      "",
    ]) {
      expect(documentIdOfFileAddress(address, here)).toBeNull();
    }
  });
});

describe("a file chosen as a picture for a text", () => {
  it("is kept when it is one of the three kinds, with no link and no business", async () => {
    for (const [name, bytes] of [
      ["a.jpg", sampleFile.jpeg()],
      ["a.png", sampleFile.png()],
      ["a.webp", sampleFile.webp()],
    ] as const) {
      const { id } = await recordDocument(kale, { key: await storeFile(bytes), name, forText: true });
      const row = await stored(id);
      expect(row.name).toBe(name);
      expect(row.businessTag).toBeNull();
      expect(await uses(id)).toEqual([]);
    }
  });

  it("is refused in a sentence when it is anything else, and nothing is written", async () => {
    const before = (await asSystem((db) => db.select({ id: documents.id }).from(documents))).length;
    for (const [name, bytes] of [
      ["plan.pdf", sampleFile.pdf()],
      ["photo.heic", sampleFile.heic()],
      ["notes.txt", sampleFile.text()],
      // A text file that calls itself a picture.
      ["really.png", sampleFile.pdf()],
    ] as const) {
      const key = await storeFile(bytes);
      expect(await refusal(recordDocument(kale, { key, name, forText: true }))).toBe(notAPictureForText(name));
      // The same file is still welcome in the library.
      if (name !== "photo.heic") {
        const again = await storeFile(bytes);
        await recordDocument(kale, { key: again, name });
      }
    }
    expect((await asSystem((db) => db.select({ id: documents.id }).from(documents))).length).toBe(before + 3);
  });

  it("only `true` asks for it", async () => {
    const key = await storeFile(sampleFile.pdf());
    await recordDocument(kale, { key, name: "kept.pdf", forText: "yes" });
    expect((await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).length).toBe(1);
  });

  it("an Advisor uploads nothing", async () => {
    const key = await storeFile(sampleFile.png());
    expect(await refusal(recordDocument(karen, { key, name: "a.png", forText: true }))).toBe("You don't have permission to do that.");
  });
});

describe("the check every save makes", () => {
  const check = (actor: Actor, doc: RichDoc, already: (RichDoc | null)[] = []) => asUser(actor.id, (tx) => checkPictures(tx, actor, doc, already));

  it("a text without pictures asks nothing, of anyone", async () => {
    await check(karen, docOf(para("words")));
    await check(al, docOf(para("words")));
  });

  it("a new picture has to be in Documents, not removed, and a picture; told in that order after the permission", async () => {
    const good = await upload("good.png");
    const removed = await upload("removed.png");
    await removeDocument(kale, removed);
    const pdf = await upload("plan.pdf", sampleFile.pdf());
    await check(kale, docOf(para("x"), pic(good)));
    expect(await refusal(check(kale, docOf(pic(good), pic(NO_SUCH_ID))))).toBe(PICTURE_NOT_IN_DOCUMENTS);
    expect(await refusal(check(kale, docOf(pic(good), pic(removed))))).toBe(PICTURE_WAS_REMOVED);
    expect(await refusal(check(kale, docOf(pic(good), pic(pdf))))).toBe(PICTURE_IS_ANOTHER_KIND);
    // Missing before removed before another kind.
    expect(await refusal(check(kale, docOf(pic(pdf), pic(removed), pic(NO_SUCH_ID))))).toBe(PICTURE_NOT_IN_DOCUMENTS);
    expect(await refusal(check(kale, docOf(pic(pdf), pic(removed))))).toBe(PICTURE_WAS_REMOVED);
    // Without the permission that is said first, whatever else is wrong.
    for (const who of [karen, al]) {
      expect(await refusal(check(who, docOf(pic(good))))).toBe(NO_PERMISSION_FOR_PICTURES);
      expect(await refusal(check(who, docOf(pic(NO_SUCH_ID))))).toBe(NO_PERMISSION_FOR_PICTURES);
      expect(await refusal(check(who, docOf(pic(removed))))).toBe(NO_PERMISSION_FOR_PICTURES);
    }
    await restoreDocument(kale, removed);
    await check(kale, docOf(pic(removed)));
  });

  it("a picture the text already shows is kept with no question, by anyone; another one is new", async () => {
    const there = await upload("there.png");
    const other = await upload("other.png");
    const was = docOf(para("x"), pic(there));
    await check(al, docOf(para("x changed"), pic(there)), [was]);
    await check(al, docOf(pic(there)), [null, was]);
    await check(karen, docOf(pic(there.toUpperCase())), [was]);
    expect(await refusal(check(al, docOf(pic(there), pic(other)), [was]))).toBe(NO_PERMISSION_FOR_PICTURES);
    expect(await refusal(check(al, docOf(pic(there)), [null]))).toBe(NO_PERMISSION_FOR_PICTURES);
    expect(await refusal(check(kale, docOf(pic(there), pic(NO_SUCH_ID)), [was]))).toBe(PICTURE_NOT_IN_DOCUMENTS);
  });
});

describe("notes and comments", () => {
  it("a note with a picture is saved as typed, its plain copy holds the words only", async () => {
    const photo = await upload("shelf.png");
    const body = docOf(para("The new shelf  is up."), pic(photo), para("Looks good"));
    const { id, logDate } = await addNote(kale, { body });
    noteDay = logDate;
    const row = await noteBody(id);
    expect(row.body).toEqual(body);
    expect(row.bodyText).toBe("The new shelf  is up.\nLooks good");
    expect(await uses(photo)).toEqual([`live note: Note by Kale, ${today()} -> /daily-log/${logDate}#note-${id}`]);
  });

  it("a note that is one picture is a note; one with a picture that is not in Documents is not saved", async () => {
    const photo = await upload("only.png");
    const { id } = await addNote(kale, { body: docOf(pic(photo)) });
    expect((await noteBody(id)).bodyText).toBe("");
    expect(await refusal(addNote(kale, { body: docOf({ type: "paragraph" }) }))).toBe("Write something before saving the note.");
    const count = async () => (await asSystem((db) => db.select({ id: notes.id }).from(notes))).length;
    const before = await count();
    expect(await refusal(addNote(kale, { body: docOf(para("x"), pic(NO_SUCH_ID)) }))).toBe(PICTURE_NOT_IN_DOCUMENTS);
    expect(await refusal(addNote(al, { body: docOf(para("x"), pic(photo)) }))).toBe(NO_PERMISSION_FOR_PICTURES);
    expect(await count()).toBe(before);
  });

  it("editing: a picture already there is kept by its author whoever they are, a new one is checked, and the earlier wording still counts", async () => {
    const first = await upload("first.png");
    const second = await upload("second.png");
    // Al's note got its picture while Al could still manage records.
    const { id, logDate } = await whileAlManagesRecords((owner) => addNote(owner, { body: docOf(para("by Al"), pic(first)) }));
    await editNote(al, id, docOf(para("by Al, reworded"), pic(first)));
    expect(pictureIds((await noteBody(id)).body as RichDoc)).toEqual([first]);
    expect(await refusal(editNote(al, id, docOf(para("by Al"), pic(first), pic(second))))).toBe(NO_PERMISSION_FOR_PICTURES);
    // Al takes it out: the note no longer shows it, an earlier wording does.
    await editNote(al, id, docOf(para("by Al, no picture")));
    expect((await asSystem((db) => db.select().from(noteRevisions).where(eq(noteRevisions.noteId, id)))).length).toBeGreaterThan(0);
    expect(await uses(first)).toEqual([`past note: Note by Al, ${formatDateKey(logDate)}, an earlier wording -> /daily-log/${logDate}#note-${id}`]);
    expect(await refusal(removeDocument(kale, first))).toBe(
      `This picture is shown in text (Note by Al, ${formatDateKey(logDate)}, an earlier wording), so it stays in Documents. A picture can be removed once no text, and no earlier version of a text, shows it.`,
    );
    // Putting it back is adding it.
    expect(await refusal(editNote(al, id, docOf(para("by Al"), pic(first))))).toBe(NO_PERMISSION_FOR_PICTURES);
  });

  it("comments, on a note and on a proposal: an Owner's picture is kept, an Advisor's is refused, words alone are fine", async () => {
    const photo = await upload("comment.png");
    const { id: noteId, logDate } = await addNote(kale, { body: docOf(para("a note to comment on")) });
    const commentId = await addComment(casey, noteId, docOf(para("see"), pic(photo)));
    const [saved] = await asSystem((db) => db.select().from(comments).where(eq(comments.id, commentId)));
    expect(saved.body).toEqual(docOf(para("see"), pic(photo)));
    expect(saved.bodyText).toBe("see");
    expect(await refusal(addComment(karen, noteId, docOf(para("mine"), pic(photo))))).toBe(NO_PERMISSION_FOR_PICTURES);
    await addComment(karen, noteId, docOf(para("words only")));
    expect(await refusal(addComment(casey, noteId, docOf(pic(NO_SUCH_ID))))).toBe(PICTURE_NOT_IN_DOCUMENTS);
    // A comment that is one picture is a comment.
    await addComment(casey, noteId, docOf(pic(photo)));

    const proposalId = await createProposal(kale, { kind: "decision", sectionId: hiring, title: "Hire for spring", proposedOfficial: docOf(para("Hire two people.")) });
    await addProposalComment(casey, proposalId, docOf(para("like this"), pic(photo)));
    expect(await refusal(addProposalComment(karen, proposalId, docOf(pic(photo))))).toBe(NO_PERMISSION_FOR_PICTURES);
    expect(await refusal(addProposalComment(casey, proposalId, docOf({ type: "paragraph" })))).toBe("Write something before saving the comment.");
    const note = `note by Kale, ${formatDateKey(logDate)}`;
    expect(await uses(photo)).toEqual([
      `live comment: Comment by Casey on the ${note} -> /daily-log/${logDate}#note-${noteId}`,
      `live comment: Comment by Casey on the ${note} -> /daily-log/${logDate}#note-${noteId}`,
      `live comment: Comment by Casey on the proposal: Hire for spring -> /proposals/${proposalId}`,
    ]);
  });

  it("a removed note still counts, last, and is left out for someone who is not shown removed notes", async () => {
    const photo = await upload("gone-note.png");
    const { id, logDate } = await addNote(kale, { body: docOf(para("to be removed"), pic(photo)) });
    await addComment(casey, id, docOf(para("on it"), pic(photo)));
    await removeNote(kale, id);
    const day = formatDateKey(logDate);
    expect(await uses(photo)).toEqual([
      `past note: Note by Kale, ${day} (removed) -> /daily-log/${logDate}#note-${id}`,
      `past comment: Comment by Casey on the note by Kale, ${day} (removed) -> /daily-log/${logDate}#note-${id}`,
    ]);
    expect(await uses(photo, { removedNotes: false })).toEqual([]);
    expect(await refusal(removeDocument(kale, photo))).toContain(`(Note by Kale, ${day} (removed) and 1 more)`);
    expect((await asSystem((db) => loadDocument(db, photo)))!.textUses).toHaveLength(2);
    expect((await asSystem((db) => loadDocument(db, photo, { removedNotes: false })))!.textUses).toEqual([]);
    await restoreNote(kale, id);
    expect((await uses(photo)).every((line) => line.startsWith("live "))).toBe(true);
  });
});

describe("official text and proposals", () => {
  it("official text with a picture: saved, edited, kept in every version, and restored with it", async () => {
    const one = await upload("one.png");
    const two = await upload("two.jpg", sampleFile.jpeg());
    // The first official text of a section can be one picture.
    expect(await saveOfficial(kale, signage, docOf(pic(one)))).toEqual({ changed: true, version: 1 });
    expect((await asSystem((db) => db.select().from(officialVersions).where(eq(officialVersions.sectionId, signage))))[0].contentText).toBe("");
    // An empty first text is still nothing to save.
    expect(await saveOfficial(kale, hiring, docOf({ type: "paragraph" }))).toEqual({ changed: false, version: null });
    expect(await uses(one)).toEqual([`live official: Official text of 5.2 Signage -> /sections/${signage}`]);

    await saveOfficial(kale, signage, docOf(para("Pylon sign."), pic(two)));
    expect(await uses(one)).toEqual([`past official: 5.2 Signage, version 1 -> /sections/${signage}/history`]);
    expect(await uses(two)).toEqual([`live official: Official text of 5.2 Signage -> /sections/${signage}`]);
    // What is in use right now comes first, whatever kind of text it is.
    const later = await addNote(kale, { body: docOf(pic(one)) });
    expect(await uses(one)).toEqual([
      `live note: Note by Kale, ${formatDateKey(later.logDate)} -> /daily-log/${later.logDate}#note-${later.id}`,
      `past official: 5.2 Signage, version 1 -> /sections/${signage}/history`,
    ]);
    await removeNote(kale, later.id);
    const versions = await asSystem((db) => listVersions(db, signage));
    expect(versions.map((version) => pictureIds(version.content))).toEqual([[two], [one]]);

    // Neither can be removed: one is shown now, the other by an earlier version.
    expect(await refusal(removeDocument(kale, two))).toBe(shownInTextSentence([{ kind: "official", label: "Official text of 5.2 Signage", href: "", live: true }]));
    expect(await refusal(removeDocument(casey, one))).toContain("(5.2 Signage, version 1 and 1 more)");
    expect((await stored(one)).removedAt).toBeNull();

    // Restoring version 1 brings its picture back as version 3.
    const v1 = versions.find((version) => version.version === 1)!;
    expect(await restoreVersion(kale, signage, v1.id, { currentVersionId: versions[0].id })).toEqual({ version: 3 });
    expect(pictureIds((await asSystem((db) => loadOfficial(db, signage)))!.content)).toEqual([one]);
    expect(await uses(one, { removedNotes: false })).toEqual([`live official: Official text of 5.2 Signage -> /sections/${signage}`]);
    expect(await uses(two)).toEqual([`past official: 5.2 Signage, version 2 -> /sections/${signage}/history`]);
  });

  it("official text refuses a picture that is not in Documents, was removed, or is added without the permission", async () => {
    const good = await upload("good-official.png");
    const removed = await upload("removed-official.png");
    await removeDocument(kale, removed);
    const before = await currentVersion(wages);
    expect(await refusal(saveOfficial(kale, wages, docOf(para("w"), pic(NO_SUCH_ID))))).toBe(PICTURE_NOT_IN_DOCUMENTS);
    expect(await refusal(saveOfficial(kale, wages, docOf(para("w"), pic(removed))))).toBe(PICTURE_WAS_REMOVED);
    expect(await refusal(saveOfficial(al, wages, docOf(para("w"), pic(good))))).toBe(NO_PERMISSION_FOR_PICTURES);
    expect(await currentVersion(wages)).toBe(before);
    // Al may change the words around a picture that is there, and restore a version with one.
    await saveOfficial(kale, wages, docOf(para("Wages."), pic(good)));
    await saveOfficial(al, wages, docOf(para("Wages, reworded by Al."), pic(good)));
    await saveOfficial(al, wages, docOf(para("Wages, picture taken out by Al.")));
    const versions = await asSystem((db) => listVersions(db, wages));
    const withPicture = versions.find((version) => pictureIds(version.content).length > 0)!;
    // Bringing a picture back is adding one.
    expect(await refusal(restoreVersion(al, wages, withPicture.id, { currentVersionId: versions[0].id }))).toBe(NO_PERMISSION_FOR_PICTURES);
    await restoreVersion(kale, wages, withPicture.id, { currentVersionId: versions[0].id });
  });

  it("a proposal with a picture: proposed, changed, approved, and the picture is in the official text", async () => {
    const first = await upload("proposal-first.png");
    const second = await upload("proposal-second.webp", sampleFile.webp());
    const base = await currentVersion(hiring);
    const id = await createProposal(kale, { kind: "decision", sectionId: hiring, title: "Where to post jobs", proposedOfficial: docOf(para("Post at the door."), pic(first)) });
    let view = (await asSystem((db) => loadProposal(db, id)))!;
    expect(view.proposedOfficial).toEqual(docOf(para("Post at the door."), pic(first)));
    const [row] = await asSystem((db) => db.select().from(proposals).where(eq(proposals.id, id)));
    expect(row.proposedOfficialText).toBe("Post at the door.");
    expect(await uses(first)).toEqual([`live proposal: Proposal: Where to post jobs -> /proposals/${id}`]);

    // Its proposer swaps the picture; the old one is no longer shown anywhere and can be removed.
    await editProposal(kale, id, { kind: "decision", sectionId: hiring, title: "Where to post jobs", proposedOfficial: docOf(para("Post at the door."), pic(second)) });
    expect(await uses(first)).toEqual([]);
    await removeDocument(kale, first);
    expect((await stored(first)).removedAt).not.toBeNull();
    // Putting the removed one back is refused, and nothing is changed.
    expect(
      await refusal(editProposal(kale, id, { kind: "decision", sectionId: hiring, title: "Where to post jobs", proposedOfficial: docOf(para("Post at the door."), pic(first)) })),
    ).toBe(PICTURE_WAS_REMOVED);
    view = (await asSystem((db) => loadProposal(db, id)))!;
    expect(pictureIds(view.proposedOfficial)).toEqual([second]);

    await approveProposal(casey, id, { revision: view.revision, currentVersionId: base });
    expect(pictureIds((await asSystem((db) => loadOfficial(db, hiring)))!.content)).toEqual([second]);
    expect(await uses(second)).toEqual([
      `live official: Official text of ${await nameOf(hiring)} -> /sections/${hiring}`,
      `live proposal: Proposal: Where to post jobs -> /proposals/${id}`,
    ]);
    expect(await refusal(removeDocument(kale, second))).toContain(`(Official text of ${await nameOf(hiring)} and 1 more)`);
  });

  it("someone without the permission may propose a change that keeps the picture the official text shows, not one that adds another", async () => {
    const other = await upload("another.png");
    const official = (await asSystem((db) => loadOfficial(db, hiring)))!;
    const [shown] = pictureIds(official.content);
    const id = await createProposal(al, { kind: "decision", sectionId: hiring, title: "Reword hiring", proposedOfficial: docOf(para("Post at the door and online."), pic(shown)) });
    expect(
      await refusal(createProposal(al, { kind: "decision", sectionId: hiring, title: "Add a picture", proposedOfficial: docOf(para("Post."), pic(shown), pic(other)) })),
    ).toBe(NO_PERMISSION_FOR_PICTURES);
    // On an edit, what the proposal itself already shows is kept too.
    await whileAlManagesRecords((owner) =>
      editProposal(owner, id, { kind: "decision", sectionId: hiring, title: "Reword hiring", proposedOfficial: docOf(para("Post at the door and online."), pic(shown), pic(other)) }),
    );
    await editProposal(al, id, { kind: "decision", sectionId: hiring, title: "Reword hiring", proposedOfficial: docOf(para("Post online."), pic(other)) });
    expect(pictureIds((await asSystem((db) => loadProposal(db, id)))!.proposedOfficial)).toEqual([other]);
    await withdrawProposal(al, id);
    expect(await uses(other)).toEqual([`past proposal: Proposal: Reword hiring -> /proposals/${id}`]);
    expect(await refusal(removeDocument(kale, other))).toContain("(Proposal: Reword hiring)");
  });

  it("a declined proposal still counts; a section that was archived is named as everywhere", async () => {
    const photo = await upload("declined.png");
    const all = await asSystem((db) => db.select().from(sections));
    const annuals = all.find((section) => section.title === "Annuals")!.id;
    const id = await createProposal(kale, { kind: "decision", sectionId: annuals, title: "Order early", proposedOfficial: docOf(pic(photo)) });
    await declineProposal(casey, id, "");
    await saveOfficial(kale, annuals, docOf(para("Annuals."), pic(photo)));
    await archiveSection(kale, annuals);
    expect(await uses(photo)).toEqual([
      `past official: Official text of Annuals (archived) -> /sections/${annuals}`,
      `past proposal: Proposal: Order early -> /proposals/${id}`,
    ]);
    expect(await refusal(removeDocument(kale, photo))).toContain("(Official text of Annuals (archived) and 1 more)");
  });

  it("the more-than-30 sentence stops a save of every kind before anything is looked up", async () => {
    const many = docOf(...Array.from({ length: 31 }, (_, n) => pic(`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`)));
    const sentence = "That text has more than 30 pictures. Take some out, then save again.";
    expect(await refusal(addNote(kale, { body: many }))).toBe(sentence);
    expect(await refusal(saveOfficial(kale, wages, many))).toBe(sentence);
    expect(await refusal(createProposal(kale, { kind: "decision", sectionId: wages, title: "Many", proposedOfficial: many }))).toBe(sentence);
  });
});

describe("which texts show a document", () => {
  it("a typed word that is the id, or the node written out as words, is not a use", async () => {
    const photo = await upload("typed.png");
    await addNote(kale, { body: docOf(para(photo), para(`{"type":"picture","attrs":{"documentId":"${photo}"}}`)) });
    await addNote(kale, { body: docOf({ type: "paragraph", content: [{ type: "text", text: "link", marks: [{ type: "link", attrs: { href: `https://example.com/documents/${photo}/file` } }] }] }) });
    expect(await uses(photo)).toEqual([]);
    await removeDocument(kale, photo);
    expect((await stored(photo)).removedAt).not.toBeNull();
  });

  it("finds a picture however deep it stands: in a list, a checkbox line and a table", async () => {
    const [inList, inCheck, inTable] = [await upload("list.png"), await upload("check.png"), await upload("table.png")];
    const { id, logDate } = await addNote(kale, {
      body: docOf(
        { type: "bulletList", content: [{ type: "listItem", content: [para("a"), { type: "bulletList", content: [{ type: "listItem", content: [pic(inList)] }] }] }] },
        { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [pic(inCheck)] }] },
        { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [pic(inTable)] }] }] },
      ),
    });
    for (const photo of [inList, inCheck, inTable]) {
      expect(await uses(photo)).toEqual([`live note: Note by Kale, ${formatDateKey(logDate)} -> /daily-log/${logDate}#note-${id}`]);
    }
  });

  it("an id that is no id, and a document nothing shows, have no uses; the page's reader hands them over for a picture only", async () => {
    expect(await uses("nothing")).toEqual([]);
    expect(await uses(NO_SUCH_ID)).toEqual([]);
    const pdf = await upload("plan-for-page.pdf", sampleFile.pdf());
    expect((await asSystem((db) => loadDocument(db, pdf)))!.textUses).toEqual([]);
    const photo = await upload("page.png");
    const { id, logDate } = await addNote(kale, { body: docOf(pic(photo)) });
    // Read as the Advisor, through the database's own rules.
    const seen = (await asUser(karen.id, (tx) => loadDocument(tx, photo)))!;
    expect(seen.textUses).toEqual([{ kind: "note", label: `Note by Kale, ${formatDateKey(logDate)}`, href: `/daily-log/${logDate}#note-${id}`, live: true }]);
  });

  it("removing: refused while a text shows it, for a second press too; allowed once none does", async () => {
    const photo = await upload("draft.png");
    const base = await currentVersion(wages);
    const id = await createProposal(kale, { kind: "decision", sectionId: wages, title: "Draft with a picture", proposedOfficial: docOf(para("Draft."), pic(photo)) });
    expect(await refusal(removeDocument(kale, photo))).toBe(
      "This picture is shown in text (Proposal: Draft with a picture), so it stays in Documents. A picture can be removed once no text, and no earlier version of a text, shows it.",
    );
    expect(await refusal(removeDocument(casey, photo))).toContain("so it stays in Documents");
    expect(await refusal(removeDocument(karen, photo))).toBe("You don't have permission to do that.");
    await editProposal(kale, id, { kind: "decision", sectionId: wages, title: "Draft with a picture", proposedOfficial: docOf(para("Draft, no picture.")) }, { currentVersionId: base });
    await removeDocument(kale, photo);
    expect((await stored(photo)).removedAt).not.toBeNull();
  });
});

describe("where there are no pictures", () => {
  it("the long text of a record, and a proposal's Why, drop a picture and keep the words", async () => {
    const photo = await upload("nowhere.png");
    const vendorId = await addVendor(kale, { name: "Picture Vendor", company: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "", notes: docOf(para("call first"), pic(photo)) });
    const [vendor] = await asSystem((db) => db.select().from(vendors).where(eq(vendors.id, typeof vendorId === "string" ? vendorId : (vendorId as { id: string }).id)));
    expect(vendor.notes).toEqual(docOf(para("call first")));
    const todoId = await addTodo(kale, { title: "A to-do with a pasted picture", description: docOf(pic(photo)) } as never);
    const [todo] = await asSystem((db) => db.select().from(todos).where(eq(todos.id, typeof todoId === "string" ? todoId : (todoId as { id: string }).id)));
    expect(todo.description).toBeNull();
    const id = await createProposal(kale, { kind: "decision", sectionId: wages, title: "Why with a picture", description: docOf(para("because"), pic(photo)), proposedOfficial: docOf(para("Something new entirely.")) });
    const [row] = await asSystem((db) => db.select().from(proposals).where(eq(proposals.id, id)));
    expect(row.description).toEqual(docOf(para("because")));
    expect(await uses(photo)).toEqual([]);
  });

  it("search finds no text for its picture, and a note that is one picture by no word at all", async () => {
    const photo = await upload("searchable-name.png");
    const alone = await addNote(kale, { body: docOf(pic(photo)) });
    const withWords = await addNote(kale, { body: docOf(para("zebra crossing"), pic(photo)) });
    await addComment(casey, alone.id, docOf(pic(photo)));
    await saveOfficial(kale, signage, docOf(para("Zebra sign."), pic(photo)));
    const tree = await asSystem((db) => loadTree(db));
    const find = (query: string) => asSystem((db) => search(db, tree, query));
    for (const query of ["picture", "Picture", photo, photo.slice(0, 8), "documentId"]) {
      const found = await find(query);
      expect(found.notes.filter((hit) => hit.noteId === alone.id || hit.noteId === withWords.id)).toEqual([]);
      expect(found.comments.filter((hit) => hit.noteId === alone.id)).toEqual([]);
      expect(found.official.filter((hit) => hit.sectionId === signage)).toEqual([]);
    }
    const zebra = await find("zebra");
    expect(zebra.notes.map((hit) => hit.excerpt)).toEqual(["zebra crossing"]);
    expect(zebra.official.map((hit) => hit.excerpt)).toEqual(["Zebra sign."]);
    // The document itself is found by its name, as any document is.
    expect((await find("searchable-name")).documents).toHaveLength(1);
  });

  it("Today: a section whose official text is one picture has something in it", async () => {
    const photo = await upload("stale.png");
    const all = await asSystem((db) => db.select().from(sections));
    const budget = all.find((section) => section.title === "Budget")!.id;
    const people = all.find((section) => section.title === "People")!.id;
    await saveOfficial(kale, budget, docOf(pic(photo)));
    const long = new Date(Date.now() - 300 * 86_400_000);
    await asSystem((db) => db.update(sections).set({ updatedAt: long }).where(eq(sections.id, budget)));
    await asSystem((db) => db.update(sections).set({ updatedAt: long }).where(eq(sections.id, people)));
    const titles = async () => (await loadToday(kale, new Date())).stale.sections.map((section) => section.title);
    expect(await titles()).toContain("Budget");
    expect(await titles()).not.toContain("People");
    // Only the newest version counts: emptied again, it has nothing in it.
    await saveOfficial(kale, budget, docOf({ type: "paragraph" }));
    await asSystem((db) => db.update(sections).set({ updatedAt: long }).where(eq(sections.id, budget)));
    expect(await titles()).not.toContain("Budget");
    expect((await asSystem((db) => db.select().from(officialVersions).where(eq(officialVersions.sectionId, budget)))).length).toBe(2);
    expect(flattenTree(await asSystem((db) => loadTree(db))).length).toBeGreaterThan(0);
    expect(docToText(docOf(pic(photo)))).toBe("");
  });
});
