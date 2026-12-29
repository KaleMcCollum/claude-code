import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { asSystem } from "@/db/client";
import { activityLog, aiActions, notes } from "@/db/schema";
import { aiAvailable, aiFromEnvironment, getAi } from "@/lib/ai/client";
import { FakeAi } from "@/lib/ai/fake";
import { sortAfterSave, sortBatchWords, sortNoteWithAi, sortUnsortedWithAi } from "@/lib/ai/sort";
import { addNote } from "@/lib/notes";
import { type Actor, AppError } from "@/lib/permissions";
import { DEFAULT_SETTINGS, loadSettings, saveAiSettings } from "@/lib/settings";
import { countingAi, doc, setAi } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * With AI switched off, or with no key, nothing is ever sent anywhere and
 * everything else works exactly as before: notes simply stay unsorted.
 */

let kale: Actor;
beforeAll(async () => {
  kale = await actorFor("kale@example.com");
});
beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.AI_FAKE;
  globalThis.__ppfRealAi = undefined;
});
afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.AI_FAKE;
  vi.unstubAllGlobals();
});

const noteRow = async (id: string) => (await asSystem((db) => db.select().from(notes).where(eq(notes.id, id))))[0];
const everyAction = () => asSystem((db) => db.select().from(aiActions));
/** `after()` as the tests see it: the work is kept and run when the test says so. */
function scheduler() {
  const kept: (() => Promise<void>)[] = [];
  return { schedule: (work: () => Promise<void>) => void kept.push(work), kept };
}

describe("AI switched off (as the app starts out)", () => {
  it("is off until an Owner turns it on", async () => {
    expect([DEFAULT_SETTINGS.aiOn, DEFAULT_SETTINGS.aiSortAuto]).toEqual([false, true]);
    expect(await asSystem((db) => loadSettings(db))).toMatchObject({ aiOn: false, aiSortAuto: true });
  });

  it("sends nothing on save, on the button or for one note, even with a key or the stand-in there", async () => {
    process.env.AI_FAKE = "1";
    process.env.ANTHROPIC_API_KEY = "made-up-and-never-used";
    const reaches = vi.fn(() => Promise.reject(new Error("no network in tests")));
    vi.stubGlobal("fetch", reaches);
    const counting = countingAi();
    const saved = await addNote(kale, { body: doc("Budget for the heaters") });
    expect(Object.keys(saved).sort()).toEqual(["id", "logDate"]);

    const later = scheduler();
    expect(await sortAfterSave(kale, saved.id, later.schedule, { ai: counting.ai })).toBe(false);
    expect(later.kept).toEqual([]);
    expect(await sortNoteWithAi(kale, saved.id, { ai: counting.ai })).toEqual({ outcome: "off" });
    const batch = await sortUnsortedWithAi(kale, { ai: counting.ai });
    expect(batch).toEqual({ off: true, sorted: 0, notSorted: 0, waiting: 0, failure: null });
    expect(sortBatchWords(batch)).toBe("AI is switched off, so nothing was sorted. The notes are still here.");
    expect(await asSystem((db) => getAi(db))).toBeNull();
    expect(await asSystem((db) => aiAvailable(db))).toBe(false);

    expect(counting.calls()).toBe(0);
    expect(reaches).not.toHaveBeenCalled();
    expect(globalThis.__ppfRealAi).toBeUndefined();
    expect((await noteRow(saved.id)).sortedAt).toBeNull();
    expect(await everyAction()).toEqual([]);
  });
});

describe("AI switched on, with no key and no stand-in", () => {
  it("sends nothing and leaves notes unsorted", async () => {
    await setAi(kale, true);
    const reaches = vi.fn(() => Promise.reject(new Error("no network in tests")));
    vi.stubGlobal("fetch", reaches);
    const saved = await addNote(kale, { body: doc("Budget for the umbrellas") });
    const later = scheduler();
    expect(await sortAfterSave(kale, saved.id, later.schedule)).toBe(false);
    expect(later.kept).toEqual([]);
    expect(await sortNoteWithAi(kale, saved.id)).toEqual({ outcome: "off" });
    expect((await sortUnsortedWithAi(kale)).off).toBe(true);
    expect([aiFromEnvironment(), await asSystem((db) => getAi(db)), await asSystem((db) => aiAvailable(db))]).toEqual([null, null, false]);
    expect(reaches).not.toHaveBeenCalled();
    expect((await noteRow(saved.id)).sortedAt).toBeNull();
    expect(await everyAction()).toEqual([]);
  });

  it("uses the stand-in once AI_FAKE=1 is set, and still never the network", async () => {
    process.env.AI_FAKE = "1";
    const reaches = vi.fn(() => Promise.reject(new Error("no network in tests")));
    vi.stubGlobal("fetch", reaches);
    expect(await asSystem((db) => getAi(db))).toBeInstanceOf(FakeAi);
    expect(await asSystem((db) => aiAvailable(db))).toBe(true);
    const saved = await addNote(kale, { body: doc("Budget for the awning") });
    expect((await sortNoteWithAi(kale, saved.id)).outcome).toBe("sorted");
    expect(reaches).not.toHaveBeenCalled();
  });
});

describe("the two AI settings", () => {
  it("are changed by an Owner, each change logged in plain words, and nothing is logged when nothing changed", async () => {
    const lines = async () =>
      (await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.action, "setting.changed")))).map((row) => row.summary);
    await saveAiSettings(kale, { aiOn: false, aiSortAuto: true });
    const before = await lines();
    expect(await saveAiSettings(kale, { aiOn: true, aiSortAuto: false })).toEqual({ changed: true });
    expect(await asSystem((db) => loadSettings(db))).toMatchObject({ aiOn: true, aiSortAuto: false });
    expect((await lines()).slice(before.length).sort()).toEqual([
      "Set AI sorting to: only when someone presses Sort with AI",
      "Turned AI on",
    ]);
    expect(await saveAiSettings(kale, { aiOn: true, aiSortAuto: false })).toEqual({ changed: false });
    expect(await lines()).toHaveLength(before.length + 2);
    // The other settings are untouched by it.
    expect(await asSystem((db) => loadSettings(db))).toMatchObject({ openingDate: DEFAULT_SETTINGS.openingDate, staleDays: DEFAULT_SETTINGS.staleDays });
  });

  it("with sorting set to by hand, saving a note sends nothing; the button still works", async () => {
    process.env.AI_FAKE = "1";
    await saveAiSettings(kale, { aiOn: true, aiSortAuto: false });
    const counting = countingAi();
    const saved = await addNote(kale, { body: doc("Budget for the benches") });
    const later = scheduler();
    expect(await sortAfterSave(kale, saved.id, later.schedule, { ai: counting.ai })).toBe(false);
    expect(later.kept).toEqual([]);
    expect(counting.calls()).toBe(0);
    expect((await sortNoteWithAi(kale, saved.id, { ai: counting.ai })).outcome).toBe("sorted");
  });

  it("take only yes or no, and are not for an Advisor", async () => {
    await expect(saveAiSettings(kale, { aiOn: "yes", aiSortAuto: true })).rejects.toThrow(AppError);
    await expect(saveAiSettings(kale, { aiOn: true, aiSortAuto: undefined })).rejects.toThrow(AppError);
    const karen = await insertUser("Karen", "karen@example.com", "advisor");
    const before = await asSystem((db) => loadSettings(db));
    await expect(saveAiSettings(karen, { aiOn: !before.aiOn, aiSortAuto: true })).rejects.toThrow(AppError);
    expect(await asSystem((db) => loadSettings(db))).toEqual(before);
  });
});
