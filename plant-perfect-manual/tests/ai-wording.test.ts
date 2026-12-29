import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { asSystem } from "@/db/client";
import { activityLog, aiActions, noteRevisions, notes, proposals } from "@/db/schema";
import { AI_KEY_NOT_ACCEPTED } from "@/lib/ai/sort";
import { type Ai, AiUnavailable, type WordingInput } from "@/lib/ai/shapes";
import { WORDING_CANNOT_KEEP, WORDING_FAILED, WORDING_NOTHING, canSuggestWordingFor, suggestNoteWording, suggestTextWording } from "@/lib/ai/wording";
import { addNote, editNote } from "@/lib/notes";
import type { Actor } from "@/lib/permissions";
import { createProposal, editProposal, loadProposal } from "@/lib/proposals";
import { type RichDoc, docToText, hasTextStyle } from "@/lib/richtext";
import { countingAi, doc, sectionId, setAi } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

let kale: Actor;
let casey: Actor;
beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  await setAi(kale, true);
});

const noteRow = async (id: string) => (await asSystem((db) => db.select().from(notes).where(eq(notes.id, id))))[0];
const revisionsOf = (id: string) => asSystem((db) => db.select().from(noteRevisions).where(eq(noteRevisions.noteId, id)));
const everything = async () =>
  JSON.stringify(await asSystem(async (db) => [await db.select().from(notes), await db.select().from(proposals), await db.select().from(aiActions), await db.select().from(activityLog)]));

function wordingAi(answer: (input: WordingInput) => unknown) {
  const { ai } = countingAi();
  const sent: WordingInput[] = [];
  const wording: Ai = {
    ...ai,
    async suggestWording(input) {
      sent.push(input);
      return { json: await answer(input), model: "test" };
    },
  };
  return { ai: wording, sent };
}

const WITH_PICTURE_LINK: RichDoc = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Price list", marks: [{ type: "link", attrs: { href: "https://example.com/prices" } }] }] }],
};

describe("Suggest wording on a note", () => {
  it("hands back a suggestion and saves nothing by asking", async () => {
    const body: RichDoc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Watering" }] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "the ferns  twice a week" }] }] }] },
      ],
    };
    const { id } = await addNote(kale, { body });
    const before = await everything();
    const { suggestion } = await suggestNoteWording(kale, id, { ai: countingAi().ai });
    expect(docToText(suggestion)).toBe("Watering (reworded)\nthe ferns  twice a week");
    expect(suggestion.content.map((node) => node.type)).toEqual(["heading", "bulletList"]);
    expect(await everything()).toBe(before);
  });

  it("is for the author only, and not for a text it cannot carry", async () => {
    const { id } = await addNote(kale, { body: doc("Tills close at six") });
    const counting = countingAi();
    await expect(suggestNoteWording(casey, id, { ai: counting.ai })).rejects.toThrow("Only the person who wrote a note");
    const advisor = await insertUser("Dana", "dana@example.com", "advisor");
    await expect(suggestNoteWording(advisor, id, { ai: counting.ai })).rejects.toThrow("You don't have permission");
    const linked = await addNote(kale, { body: WITH_PICTURE_LINK });
    await expect(suggestNoteWording(kale, linked.id, { ai: counting.ai })).rejects.toThrow(WORDING_CANNOT_KEEP);
    expect(counting.calls()).toBe(0);
    expect(canSuggestWordingFor(WITH_PICTURE_LINK)).toBe(false);
    expect(canSuggestWordingFor(doc("Tills close at six"))).toBe(true);
  });

  it("taking it is the author's own edit: the earlier wording is kept and the note is marked for good", async () => {
    const original = doc("Tills close at six");
    const { id } = await addNote(kale, { body: original });
    const { suggestion } = await suggestNoteWording(kale, id, { ai: countingAi().ai });
    // Nobody else can take it for them.
    await expect(editNote(casey, id, suggestion, { wordingByAi: true })).rejects.toThrow("Only the person who wrote a note");
    expect(await editNote(kale, id, suggestion, { wordingByAi: true })).toEqual({ changed: true });

    const row = await noteRow(id);
    expect([row.bodyText, row.wordingByAi, row.updatedBy]).toEqual(["Tills close at six (reworded)", true, kale.id]);
    expect(row.editedAt).not.toBeNull();
    const kept = await revisionsOf(id);
    expect(kept.map((revision) => docToText(revision.body as RichDoc))).toEqual(["Tills close at six"]);
    const lines = await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)));
    expect(lines.at(-1)?.summary.endsWith(", with wording suggested by AI")).toBe(true);
    expect(await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.noteId, id)))).toEqual([]);

    // A later edit of their own keeps the mark.
    await editNote(kale, id, doc("Tills close at half past six"));
    expect((await noteRow(id)).wordingByAi).toBe(true);
    // An ordinary edit never sets it, and the mark is not set where no wording changed.
    const plain = await addNote(kale, { body: doc("Order soil") });
    expect(await editNote(kale, plain.id, doc("Order soil"), { wordingByAi: true })).toEqual({ changed: false });
    await editNote(kale, plain.id, doc("Order more soil"));
    expect((await noteRow(plain.id)).wordingByAi).toBe(false);
  });

  it("answers in a plain sentence when the AI fails, and the note is untouched", async () => {
    const { id } = await addNote(kale, { body: doc("Tills close at six") });
    const before = await everything();
    const same = wordingAi((input) => ({ text: input.text }));
    await expect(suggestNoteWording(kale, id, { ai: same.ai })).rejects.toThrow(WORDING_FAILED);
    expect(same.sent).toHaveLength(2);
    const down = wordingAi(() => {
      throw new AiUnavailable("timeout");
    });
    await expect(suggestNoteWording(kale, id, { ai: down.ai })).rejects.toThrow(WORDING_FAILED);
    const key = wordingAi(() => {
      throw new AiUnavailable("key");
    });
    await expect(suggestNoteWording(kale, id, { ai: key.ai })).rejects.toThrow(AI_KEY_NOT_ACCEPTED);
    expect(await everything()).toBe(before);
  });
});

describe("Suggest wording while AI is off", () => {
  it("sends nothing, for a note and for the proposal form", async () => {
    const { id } = await addNote(kale, { body: doc("Tills close at six") });
    const counting = countingAi();
    await setAi(kale, false);
    try {
      await expect(suggestNoteWording(kale, id, { ai: counting.ai })).rejects.toThrow("AI is switched off");
      await expect(suggestTextWording(kale, doc("Signs are green"), null, { ai: counting.ai })).rejects.toThrow("AI is switched off");
    } finally {
      await setAi(kale, true);
    }
    expect(counting.calls()).toBe(0);
  });
});

describe("Suggest wording in the proposal form", () => {
  it("sends the typed text and the section's name, and saves nothing", async () => {
    const section = await sectionId("Signage");
    const before = await everything();
    const wording = wordingAi((input) => ({ text: input.text.map((block) => ({ ...block, text: block.text.toUpperCase() })) }));
    const { suggestion } = await suggestTextWording(kale, doc("signs are green"), section, { ai: wording.ai });
    expect(docToText(suggestion)).toBe("SIGNS ARE GREEN");
    expect(wording.sent[0].section?.endsWith(" Signage")).toBe(true);
    expect(await everything()).toBe(before);
    await expect(suggestTextWording(kale, doc(""), section, { ai: wording.ai })).rejects.toThrow(WORDING_NOTHING);
    await expect(suggestTextWording(kale, WITH_PICTURE_LINK, section, { ai: wording.ai })).rejects.toThrow(WORDING_CANNOT_KEEP);
    const advisor = await actorFor("dana@example.com");
    await expect(suggestTextWording(advisor, doc("signs are green"), section, { ai: wording.ai })).rejects.toThrow("You don't have permission");
    expect(wording.sent).toHaveLength(1);
  });

  it("a proposal sent with a suggestion in it is the person's own, approved by them, and marked", async () => {
    const section = await sectionId("Signage");
    const id = await createProposal(kale, { kind: "official_text", sectionId: section, title: "Sign colours", proposedOfficial: doc("Signs are green."), aiAssisted: true });
    const view = (await asSystem((db) => loadProposal(db, id)))!;
    expect([view.byAi, view.wordingByAi, view.approvals.map((approval) => approval.userId)]).toEqual([false, true, [kale.id]]);
    const [line] = await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)));
    expect(line.summary).toBe("Proposed: Sign colours (with wording suggested by AI)");
    expect(await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.proposalId, id)))).toEqual([]);

    const plain = await createProposal(kale, { kind: "official_text", sectionId: await sectionId("Budget"), title: "Budget words", proposedOfficial: doc("The budget is yearly.") });
    expect((await asSystem((db) => loadProposal(db, plain)))!.wordingByAi).toBe(false);
    // Saved again with nothing changed: no mark. With a suggestion taken into the text: marked, once and for good.
    await editProposal(kale, plain, { kind: "official_text", sectionId: await sectionId("Budget"), title: "Budget words", proposedOfficial: doc("The budget is yearly."), aiAssisted: true });
    expect((await asSystem((db) => loadProposal(db, plain)))!.wordingByAi).toBe(false);
    await editProposal(kale, plain, { kind: "official_text", sectionId: await sectionId("Budget"), title: "Budget words", proposedOfficial: doc("The budget is set once a year."), aiAssisted: true });
    await editProposal(kale, plain, { kind: "official_text", sectionId: await sectionId("Budget"), title: "Budget words", proposedOfficial: doc("The budget is set each year.") });
    const after = (await asSystem((db) => loadProposal(db, plain)))!;
    expect([after.wordingByAi, after.revision]).toEqual([true, 3]);
  });

  it("keeps the person's own words from before with the proposal, once, and only together with the mark", async () => {
    const section = await sectionId("Hiring");
    const mine = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "we  pay vendors  in 30 days", marks: [{ type: "bold" }] }] }] };
    const send = (title: string, text: string, more: Record<string, unknown>) =>
      createProposal(kale, { kind: "official_text", sectionId: section, title, proposedOfficial: doc(text), ...more });
    const original = async (id: string) => {
      const view = (await asSystem((db) => loadProposal(db, id)))!;
      return [view.wordingByAi, view.wordingOriginal];
    };

    // Kept exactly as typed, spaces and bold included.
    const taken = await send("Paying vendors", "Vendors are paid within 30 days.", { aiAssisted: true, wordingOriginal: mine });
    expect(await original(taken)).toEqual([true, mine]);
    // Without the mark there is no original, whatever is sent; and one that cannot be read or is empty is none.
    expect(await original(await send("Paying vendors, plain", "Vendors are paid in 31 days.", { wordingOriginal: mine }))).toEqual([false, null]);
    expect(await original(await send("Paying vendors, unreadable", "Vendors are paid in 32 days.", { aiAssisted: true, wordingOriginal: "words" }))).toEqual([true, null]);
    expect(await original(await send("Paying vendors, empty", "Vendors are paid in 33 days.", { aiAssisted: true, wordingOriginal: doc("") }))).toEqual([true, null]);

    // An edit that takes a suggestion keeps the original with the mark; a later one never replaces it.
    const later = await send("Paying vendors, later", "we pay in 34 days", {});
    const edit = (text: string, more: Record<string, unknown>) =>
      editProposal(kale, later, { kind: "official_text", sectionId: section, title: "Paying vendors, later", proposedOfficial: doc(text), ...more });
    await edit("Vendors are paid within 34 days.", { aiAssisted: true, wordingOriginal: doc("we pay in 34 days") });
    expect(await original(later)).toEqual([true, doc("we pay in 34 days")]);
    await edit("Vendors are paid within 35 days.", { aiAssisted: true, wordingOriginal: doc("something else") });
    expect(await original(later)).toEqual([true, doc("we pay in 34 days")]);
  });

  it("knows a text with bold, italics or underlining, which a suggestion does not carry", () => {
    const styled = (mark: string) => ({ type: "doc" as const, content: [{ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: mark }] }] }] }] }] });
    expect(["bold", "italic", "underline", "link"].map((mark) => hasTextStyle(styled(mark)))).toEqual([true, true, true, false]);
    expect(hasTextStyle(doc("plain words"))).toBe(false);
  });
});
