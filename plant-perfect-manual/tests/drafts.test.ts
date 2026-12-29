import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearDraft,
  clearWordingTaken,
  commentDraftKey,
  newNoteDraftKey,
  newOrderNotesDraftKey,
  newProposalDraftKey,
  newQuoteNotesDraftKey,
  newTodoDescriptionDraftKey,
  newVendorNotesDraftKey,
  noteDraftKey,
  officialDraftKey,
  orderNotesDraftKey,
  proposalCommentDraftKey,
  proposalDraftKey,
  quoteNotesDraftKey,
  readDraft,
  readWordingTaken,
  todoDescriptionDraftKey,
  todoFromNoteDescriptionDraftKey,
  vendorNotesDraftKey,
  writeDraft,
  writeWordingTaken,
} from "@/lib/drafts";

/**
 * Text that is typed and not yet saved is kept in the browser, on that
 * device. A copy belongs to the person who typed it: on a shared computer
 * the next person to sign in must never be offered it as their own words.
 * So the signed-in person's id is part of every key the copies are kept under.
 */

const KALE = "11111111-1111-4111-8111-111111111111";
const CASEY = "22222222-2222-4222-8222-222222222222";
const THING = "33333333-3333-4333-8333-333333333333";

/** Every kind of copy the app keeps, for one person and one section, note, proposal or record. */
const keysFor = (owner: string, thing: string) => [
  officialDraftKey(owner, thing),
  newNoteDraftKey(owner),
  noteDraftKey(owner, thing),
  commentDraftKey(owner, thing),
  newProposalDraftKey(owner, thing),
  proposalDraftKey(owner, thing),
  proposalCommentDraftKey(owner, thing),
  newVendorNotesDraftKey(owner),
  vendorNotesDraftKey(owner, thing),
  newOrderNotesDraftKey(owner),
  orderNotesDraftKey(owner, thing),
  newQuoteNotesDraftKey(owner),
  quoteNotesDraftKey(owner, thing),
  newTodoDescriptionDraftKey(owner),
  todoFromNoteDescriptionDraftKey(owner, thing),
  todoDescriptionDraftKey(owner, thing),
];

/** The keys used before a copy knew whose it was. Copies under them are no longer offered to anyone. */
const OLD_KEYS = [
  `ppf:draft:official:${THING}`,
  "ppf:draft:note:new",
  `ppf:draft:note:${THING}`,
  `ppf:draft:comment:${THING}`,
  `ppf:draft:proposal:new:${THING}`,
  `ppf:draft:proposal:${THING}`,
  `ppf:draft:comment:proposal:${THING}`,
];

describe("where unsaved text is kept on a device", () => {
  it("every key names the person who typed it, right after the app's own prefix", () => {
    for (const key of keysFor(KALE, THING)) {
      expect(key.startsWith(`ppf:draft:${KALE}:`)).toBe(true);
    }
  });

  it("two people never share a key, whatever they are typing", () => {
    const kale = keysFor(KALE, THING);
    const casey = keysFor(CASEY, THING);
    expect(new Set([...kale, ...casey]).size).toBe(kale.length + casey.length);
    expect(kale.filter((key) => casey.includes(key))).toEqual([]);
  });

  it("one person's sixteen kinds of copy are kept apart, and are the same every time", () => {
    expect(new Set(keysFor(KALE, THING)).size).toBe(16);
    expect(keysFor(KALE, THING)).toEqual(keysFor(KALE, THING));
    expect(keysFor(KALE, THING)).toEqual([
      `ppf:draft:${KALE}:official:${THING}`,
      `ppf:draft:${KALE}:note:new`,
      `ppf:draft:${KALE}:note:${THING}`,
      `ppf:draft:${KALE}:comment:${THING}`,
      `ppf:draft:${KALE}:proposal:new:${THING}`,
      `ppf:draft:${KALE}:proposal:${THING}`,
      `ppf:draft:${KALE}:comment:proposal:${THING}`,
      `ppf:draft:${KALE}:vendor:new`,
      `ppf:draft:${KALE}:vendor:${THING}`,
      `ppf:draft:${KALE}:order:new`,
      `ppf:draft:${KALE}:order:${THING}`,
      `ppf:draft:${KALE}:quote:new`,
      `ppf:draft:${KALE}:quote:${THING}`,
      // A to-do's description: on the New to-do form, on the form that makes one from a note (per note), on its edit form.
      `ppf:draft:${KALE}:todo:new`,
      `ppf:draft:${KALE}:todo:new:note:${THING}`,
      `ppf:draft:${KALE}:todo:${THING}`,
    ]);
  });

  it("a copy kept under one of the old keys, which named no person, is not anybody's", () => {
    const now = [...keysFor(KALE, THING), ...keysFor(CASEY, THING)];
    for (const old of OLD_KEYS) expect(now).not.toContain(old);
  });
});

/**
 * A wording suggestion of the AI taken into the text of a proposal form:
 * that it was taken, and the words it replaced, are noted beside the kept
 * copy of the text, so a reload restores them together and the proposal is
 * still sent as "wording suggested by AI".
 */
describe("the AI's wording in a kept copy", () => {
  const words = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  /** A browser's storage, as far as the copies use it. `full`: every write is refused. */
  const browser = (full = false) => {
    const kept = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (full) throw new Error("full");
          kept.set(key, value);
        },
        removeItem: (key: string) => void kept.delete(key),
      },
      dispatchEvent: () => true,
    });
    return kept;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("is read back after a reload, with the person's own words", () => {
    browser();
    const key = newProposalDraftKey(KALE, THING);
    expect(readWordingTaken(key)).toBeNull();
    writeDraft(key, words("The AI's wording."), null);
    expect(writeWordingTaken(key, words("my own  words"))).toBe(true);
    expect(readWordingTaken(key)).toEqual({ original: words("my own  words") });
    // The copy of the text itself is untouched by it, and typing on keeps the note.
    expect(readDraft(key)?.doc).toEqual(words("The AI's wording."));
    writeDraft(key, words("The AI's wording, changed."), null);
    expect(readWordingTaken(key)).toEqual({ original: words("my own  words") });
  });

  it("belongs to one person's copy of one text", () => {
    browser();
    writeWordingTaken(newProposalDraftKey(KALE, THING), words("mine"));
    expect(readWordingTaken(newProposalDraftKey(CASEY, THING))).toBeNull();
    expect(readWordingTaken(proposalDraftKey(KALE, THING))).toBeNull();
    expect(readWordingTaken(newProposalDraftKey(KALE, KALE))).toBeNull();
  });

  it("goes when the copy is cleared (sent, or Start over), and when the person's words are put back", () => {
    browser();
    const key = proposalDraftKey(KALE, THING);
    writeDraft(key, words("The AI's wording."), null);
    writeWordingTaken(key, words("mine"));
    clearDraft(key);
    expect([readDraft(key), readWordingTaken(key)]).toEqual([null, null]);

    writeDraft(key, words("The AI's wording."), null);
    writeWordingTaken(key, words("mine"));
    clearWordingTaken(key);
    expect(readWordingTaken(key)).toBeNull();
    expect(readDraft(key)?.doc).toEqual(words("The AI's wording."));
  });

  it("says so when the device keeps nothing, and reads anything unreadable as nothing", () => {
    const kept = browser();
    const key = proposalDraftKey(KALE, THING);
    kept.set(`${key}:ai-wording`, "not json");
    expect(readWordingTaken(key)).toBeNull();
    kept.set(`${key}:ai-wording`, JSON.stringify({ original: "words" }));
    expect(readWordingTaken(key)).toBeNull();
    browser(true);
    expect(writeWordingTaken(key, words("mine"))).toBe(false);
  });
});
