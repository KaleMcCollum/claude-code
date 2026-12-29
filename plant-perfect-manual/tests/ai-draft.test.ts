import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { asSystem } from "@/db/client";
import { activityLog, aiActions, approvals, officialVersions, proposals } from "@/db/schema";
import { DRAFT_CANNOT_KEEP, DRAFT_FAILED, NOTHING_TO_DRAFT_FROM, draftOfficialWithAi, draftRefusal } from "@/lib/ai/draft";
import { aiActionFor } from "@/lib/ai/log";
import { AI_KEY_NOT_ACCEPTED } from "@/lib/ai/sort";
import { type Ai, AiUnavailable, type DraftInput } from "@/lib/ai/shapes";
import { undoAiAction } from "@/lib/ai/undo";
import { addNote, removeNote, sortNote } from "@/lib/notes";
import { saveOfficial } from "@/lib/official";
import type { Actor } from "@/lib/permissions";
import { activeApprovers, approveProposal, loadProposal, waitingOn } from "@/lib/proposals";
import { docToText } from "@/lib/richtext";
import { loadTree } from "@/lib/sections";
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

/** A note by `who`, filed by hand under the section called `title`. */
async function filed(who: Actor, title: string, text: string): Promise<string> {
  const { id } = await addNote(who, { body: doc(text) });
  await sortNote(who, id, await asSystem((db) => loadTree(db)), { sectionIds: [await sectionId(title)], businessTag: null, sorted: true });
  return id;
}

/** An AI whose draft is what the test says, remembering what it was sent. */
function draftingAi(answer: (input: DraftInput) => unknown) {
  const { ai } = countingAi();
  const sent: DraftInput[] = [];
  const drafting: Ai = {
    ...ai,
    async draftOfficial(input) {
      sent.push(input);
      return { json: await answer(input), model: "test" };
    },
  };
  return { ai: drafting, sent };
}

const versions = (section: string) => asSystem((db) => db.select().from(officialVersions).where(eq(officialVersions.sectionId, section)));

describe("Draft with AI", () => {
  it("makes an open proposal in the presser's name, marked as the AI's, with nobody's approval, and leaves the official text alone", async () => {
    const section = await sectionId("Signage");
    const first = await filed(kale, "Signage", "The sign by the road gets new letters in spring");
    const second = await filed(casey, "Signage", "Order the letters from the same shop as last time");
    const before = await versions(section);

    const { proposalId } = await draftOfficialWithAi(kale, section, { ai: countingAi().ai });

    const view = (await asSystem((db) => loadProposal(db, proposalId)))!;
    expect([view.status, view.type, view.byAi, view.wordingByAi, view.proposedById]).toEqual(["open", "official_text", true, false, kale.id]);
    expect(view.approvals).toEqual([]);
    expect(await asSystem((db) => db.select().from(approvals).where(eq(approvals.proposalId, proposalId)))).toEqual([]);
    // The newest note first, each as its own paragraph.
    expect(docToText(view.proposedOfficial!)).toBe("Order the letters from the same shop as last time\nThe sign by the road gets new letters in spring");
    expect(await versions(section)).toEqual(before);
    // Both Owners still have to approve, the one who pressed included.
    const waiting = waitingOn(view, await asSystem((db) => activeApprovers(db)));
    expect(waiting?.step).toBe("approve");
    expect([...(waiting?.ids ?? [])].sort()).toEqual([kale.id, casey.id].sort());

    const action = (await asSystem((db) => aiActionFor(db, { proposalId })))!;
    expect([action.kind, action.noteId, action.forName]).toEqual(["proposal", null, "Kale"]);
    const [row] = await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.id, action.id)));
    expect([row.sectionId, row.model, row.createdBy]).toEqual([section, "fake", kale.id]);
    const [line] = await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, proposalId)));
    expect(line.summary.startsWith("AI proposed: ")).toBe(true);
    expect(line.data).toMatchObject({ ai: true, aiActionId: action.id, noteId: null, noteIds: [second, first] });

    // One Owner's approval is not enough; the second makes it official.
    expect((await approveProposal(kale, proposalId, { revision: 1, currentVersionId: before.at(-1)?.id ?? null })).approved).toBe(false);
    expect((await approveProposal(casey, proposalId, { revision: 1, currentVersionId: before.at(-1)?.id ?? null })).approved).toBe(true);
    expect((await versions(section)).length).toBe(before.length + 1);
  });

  it("sends the section, the official text as blocks and whole notes only, never a removed note", async () => {
    const section = await sectionId("Budget");
    await saveOfficial(kale, section, doc("Heaters come out of the spring budget."), { baseVersionId: null });
    await filed(kale, "Budget", "Two heaters for the patio");
    const gone = await filed(kale, "Budget", "A note that was taken back");
    await removeNote(kale, gone);
    await filed(casey, "Budget", "x".repeat(29_990));
    const drafting = draftingAi(() => ({ title: "Heaters", official_text: [{ kind: "paragraph", text: "Two heaters." }], why: "" }));

    const { proposalId } = await draftOfficialWithAi(casey, section, { ai: drafting.ai });

    expect(drafting.sent).toHaveLength(1);
    const input = drafting.sent[0];
    expect(input.section.name).toBe("Budget");
    expect(input.official_text).toEqual([{ kind: "paragraph", text: "Heaters come out of the spring budget." }]);
    // The long note fits; the older one would go past the limit and is left out whole.
    expect(input.discussion.map((note) => [note.text.length, note.written_by])).toEqual([[29_990, "Casey"]]);
    expect(JSON.stringify(input)).not.toContain("taken back");
    expect(JSON.stringify(input)).not.toContain("@");
    const view = (await asSystem((db) => loadProposal(db, proposalId)))!;
    expect([view.description, view.proposedById, view.byAi]).toEqual([null, casey.id, true]);
  });

  it("refuses in words when there is nothing to draft from, or the official text holds what a draft cannot keep", async () => {
    const empty = await sectionId("Hiring");
    const counting = countingAi();
    await expect(draftOfficialWithAi(kale, empty, { ai: counting.ai })).rejects.toThrow(NOTHING_TO_DRAFT_FROM);

    const linked = await sectionId("Wages");
    await saveOfficial(
      kale,
      linked,
      { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "See the sheet", marks: [{ type: "link", attrs: { href: "https://example.com/sheet" } }] }] }] },
      { baseVersionId: null },
    );
    await filed(kale, "Wages", "Wages go up in May");
    await expect(draftOfficialWithAi(kale, linked, { ai: counting.ai })).rejects.toThrow(DRAFT_CANNOT_KEEP);
    expect(counting.calls()).toBe(0);
    expect(draftRefusal(null, 0)).toBe(NOTHING_TO_DRAFT_FROM);
    expect(draftRefusal(null, 1)).toBeNull();
  });

  it("changes nothing when the AI fails, answers badly twice, or the key is refused", async () => {
    const section = await sectionId("Benefits");
    await filed(kale, "Benefits", "Green aprons for everyone");
    const count = async () => (await asSystem((db) => db.select({ id: proposals.id }).from(proposals))).length;
    const before = await count();
    const bad = draftingAi(() => ({ title: "", official_text: "no" }));
    await expect(draftOfficialWithAi(kale, section, { ai: bad.ai })).rejects.toThrow(DRAFT_FAILED);
    expect(bad.sent).toHaveLength(2);
    const down = draftingAi(() => {
      throw new AiUnavailable("connection");
    });
    await expect(draftOfficialWithAi(kale, section, { ai: down.ai })).rejects.toThrow(DRAFT_FAILED);
    const key = draftingAi(() => {
      throw new AiUnavailable("key");
    });
    await expect(draftOfficialWithAi(kale, section, { ai: key.ai })).rejects.toThrow(AI_KEY_NOT_ACCEPTED);
    expect(await count()).toBe(before);
  });

  it("refuses the draft when the official text changed while the AI was writing", async () => {
    const section = await sectionId("Scheduling");
    await filed(kale, "Scheduling", "Staff park behind the greenhouse");
    const meanwhile = draftingAi(async () => {
      await saveOfficial(casey, section, doc("Customers park in front."), { baseVersionId: null });
      return { title: "Parking", official_text: [{ kind: "paragraph", text: "Staff park behind the greenhouse." }], why: "From the note." };
    });
    await expect(draftOfficialWithAi(kale, section, { ai: meanwhile.ai })).rejects.toThrow(/official text/i);
    expect(await asSystem((db) => db.select().from(proposals).where(eq(proposals.sectionId, section)))).toHaveLength(1);
    expect(await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.sectionId, section)))).toEqual([]);
  });

  it("drops a draft that arrives after AI was switched off", async () => {
    const section = await sectionId("Scheduling");
    await filed(kale, "Scheduling", "The till is counted at closing");
    const before = (await asSystem((db) => db.select().from(proposals))).length;
    const meanwhile = draftingAi(async () => {
      await setAi(kale, false);
      return { title: "Closing", official_text: [{ kind: "paragraph", text: "The till is counted at closing." }], why: "From the note." };
    });
    try {
      await expect(draftOfficialWithAi(kale, section, { ai: meanwhile.ai })).rejects.toThrow("AI is switched off");
    } finally {
      await setAi(kale, true);
    }
    expect(meanwhile.sent).toHaveLength(1);
    expect((await asSystem((db) => db.select().from(proposals))).length).toBe(before);
  });

  it("is refused to an Advisor, and sends nothing while AI is off", async () => {
    const section = await sectionId("Signage");
    const advisor = await insertUser("Dana", "dana@example.com", "advisor");
    const counting = countingAi();
    await expect(draftOfficialWithAi(advisor, section, { ai: counting.ai })).rejects.toThrow("You don't have permission");
    await setAi(kale, false);
    try {
      await expect(draftOfficialWithAi(kale, section, { ai: counting.ai })).rejects.toThrow("AI is switched off");
    } finally {
      await setAi(kale, true);
    }
    expect(counting.calls()).toBe(0);
  });

  it("can be undone by an Owner while nobody has approved it", async () => {
    const section = await sectionId("Signage");
    await filed(kale, "Signage", "A new sign for the coffee window");
    const { proposalId } = await draftOfficialWithAi(kale, section, { ai: countingAi().ai });
    const action = (await asSystem((db) => aiActionFor(db, { proposalId })))!;
    const undone = await undoAiAction(casey, action.id);
    expect(undone).toEqual({ done: true, words: "Undone. The proposal was declined." });
    expect((await asSystem((db) => loadProposal(db, proposalId)))!.status).toBe("declined");
  });
});
