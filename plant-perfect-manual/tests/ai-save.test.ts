import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { asSystem } from "@/db/client";
import { aiActions, notes } from "@/db/schema";
import { sortAfterSave } from "@/lib/ai/sort";
import { AiUnavailable } from "@/lib/ai/shapes";
import { addNote } from "@/lib/notes";
import type { Actor } from "@/lib/permissions";
import { countingAi, doc, setAi } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Sorting on save runs after the save has been answered. The save never
 * waits for it and never fails because of it.
 */

let kale: Actor;
beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  await setAi(kale, true, true);
});
afterEach(() => vi.restoreAllMocks());

const noteRow = async (id: string) => (await asSystem((db) => db.select().from(notes).where(eq(notes.id, id))))[0];
function scheduler() {
  const kept: (() => Promise<void>)[] = [];
  return { schedule: (work: () => Promise<void>) => void kept.push(work), kept };
}

describe("when a note is saved with sorting on save turned on", () => {
  it("answers before anything is sent, and the sorting happens afterwards", async () => {
    const counting = countingAi();
    const saved = await addNote(kale, { body: doc("Budget for the planters") });
    const later = scheduler();
    expect(await sortAfterSave(kale, saved.id, later.schedule, { ai: counting.ai })).toBe(true);
    // The save has its answer; nothing was asked yet and the note is as saved.
    expect(counting.calls()).toBe(0);
    expect((await noteRow(saved.id)).sortedAt).toBeNull();
    expect(later.kept).toHaveLength(1);
    await later.kept[0]();
    expect(counting.calls()).toBe(1);
    const row = await noteRow(saved.id);
    expect([row.sortedByAi, row.sortedBy]).toEqual([true, kale.id]);
  });

  it("stays saved and unsorted, with no error for anyone, when the sorting fails in any way", async () => {
    const words = "Budget zebra-words for the trellis";
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    const failures: (() => unknown)[] = [
      () => {
        throw new AiUnavailable("connection");
      },
      () => {
        throw new Error(`something else entirely: ${words}`);
      },
      () => ({ sections: "not a list" }),
      () => Promise.reject(new TypeError("fetch failed")),
    ];
    for (const fail of failures) {
      const saved = await addNote(kale, { body: doc(words) });
      const later = scheduler();
      expect(await sortAfterSave(kale, saved.id, later.schedule, { ai: countingAi(fail).ai })).toBe(true);
      await expect(later.kept[0]()).resolves.toBeUndefined();
      const row = await noteRow(saved.id);
      expect([row.sortedAt, row.removedAt, row.bodyText]).toEqual([null, null, words]);
      expect(await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.noteId, saved.id)))).toEqual([]);
    }
    // One line each in the server's log, with the kind of failure and never the note's words.
    expect(printed).toHaveBeenCalledTimes(failures.length);
    expect(JSON.stringify(printed.mock.calls)).not.toContain("zebra-words");
    expect(printed.mock.calls[0][0]).toBe("AI sorting did not go through (connection).");
  });

  it("does not fail the save when the scheduling itself throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const saved = await addNote(kale, { body: doc("Budget for the gravel") });
    const broken = () => {
      throw new Error("after() is not available here");
    };
    expect(await sortAfterSave(kale, saved.id, broken, { ai: countingAi().ai })).toBe(false);
    expect((await noteRow(saved.id)).removedAt).toBeNull();
  });

  it("is never started for someone who may not write notes", async () => {
    const karen = await insertUser("Karen", "karen@example.com", "advisor");
    const saved = await addNote(kale, { body: doc("Budget for the fence") });
    const later = scheduler();
    const counting = countingAi();
    expect(await sortAfterSave(karen, saved.id, later.schedule, { ai: counting.ai })).toBe(false);
    expect([later.kept.length, counting.calls()]).toEqual([0, 0]);
  });
});
