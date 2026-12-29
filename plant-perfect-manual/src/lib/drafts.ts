import { useMemo, useSyncExternalStore } from "react";
import type { RichDoc } from "./richtext";

/**
 * Unsaved text is kept in the browser while someone types, so nothing is
 * lost if a phone closes the page. It stays on that device only and is
 * cleared as soon as the text is saved or discarded.
 *
 * A copy belongs to the person who typed it. The signed-in person's id is
 * part of every key (`owner` below; the browser-side pieces get it from
 * `useDraftOwner`), so on a shared computer or tablet the next person to
 * sign in is never offered someone else's words as their own, and each
 * person's copies are still there when they sign in again. Nothing is
 * cleared at sign-out: that would lose typed words.
 */
export type Draft = {
  doc: RichDoc;
  at: number;
  /**
   * What the text was typed against: an id that changes whenever the saved
   * text it started from changes (for official text, the official version;
   * null when there was no saved text yet). Left out for notes and comments,
   * and missing in copies written before this was recorded.
   */
  base?: string | null;
};

const CHANGE_EVENT = "ppf-draft-change";

/** Every key: whose copy it is, then what it is a copy of. */
function draftKey(owner: string, what: string): string {
  return `ppf:draft:${owner}:${what}`;
}

export function officialDraftKey(owner: string, sectionId: string): string {
  return draftKey(owner, `official:${sectionId}`);
}

/**
 * The note being typed but not saved yet. One per person and device,
 * whatever the day: a note started late at night is still there in the morning.
 */
export function newNoteDraftKey(owner: string): string {
  return draftKey(owner, "note:new");
}

/** Unsaved changes to the wording of an existing note. */
export function noteDraftKey(owner: string, noteId: string): string {
  return draftKey(owner, `note:${noteId}`);
}

/**
 * A wording suggestion of the AI that the note's author is changing before
 * saving it (Phase 5, "Change it first"). Kept apart from their own unsaved
 * edit of the note: text picked up from here is saved as "wording suggested
 * by AI".
 */
export function noteWordingDraftKey(owner: string, noteId: string): string {
  return draftKey(owner, `note-wording:${noteId}`);
}

/** An unsaved comment on a note. */
export function commentDraftKey(owner: string, noteId: string): string {
  return draftKey(owner, `comment:${noteId}`);
}

/** The proposed official text of a new proposal for a section, not sent yet. */
export function newProposalDraftKey(owner: string, sectionId: string): string {
  return draftKey(owner, `proposal:new:${sectionId}`);
}

/** Unsaved changes to the proposed text of an existing proposal. */
export function proposalDraftKey(owner: string, proposalId: string): string {
  return draftKey(owner, `proposal:${proposalId}`);
}

/** An unsaved comment on a proposal. */
export function proposalCommentDraftKey(owner: string, proposalId: string): string {
  return draftKey(owner, `comment:proposal:${proposalId}`);
}

// Operations records (Phase 4). The long text of a record's form (a
// vendor's notes, an order deadline's notes, a quote's notes, a to-do's
// description) is kept like any other typed text; the one-line boxes of
// the form are not. (A payment and a milestone have no long text, and the
// quick-add line of the To-do page has none either.)

/** The notes of a vendor that is being added, not saved yet. */
export function newVendorNotesDraftKey(owner: string): string {
  return draftKey(owner, "vendor:new");
}

/** Unsaved changes to a vendor's notes. */
export function vendorNotesDraftKey(owner: string, vendorId: string): string {
  return draftKey(owner, `vendor:${vendorId}`);
}

/** The notes of an order deadline that is being added, not saved yet. */
export function newOrderNotesDraftKey(owner: string): string {
  return draftKey(owner, "order:new");
}

/** Unsaved changes to an order deadline's notes. */
export function orderNotesDraftKey(owner: string, orderId: string): string {
  return draftKey(owner, `order:${orderId}`);
}

/** The notes of a quote that is being added, not saved yet. */
export function newQuoteNotesDraftKey(owner: string): string {
  return draftKey(owner, "quote:new");
}

/** Unsaved changes to a quote's notes. */
export function quoteNotesDraftKey(owner: string, quoteId: string): string {
  return draftKey(owner, `quote:${quoteId}`);
}

/** The description of a to-do that is being added on the New to-do form, not saved yet. */
export function newTodoDescriptionDraftKey(owner: string): string {
  return draftKey(owner, "todo:new");
}

/** The description of a to-do that is being made from a Daily Log note, not saved yet (one copy per note). */
export function todoFromNoteDescriptionDraftKey(owner: string, noteId: string): string {
  return draftKey(owner, `todo:new:note:${noteId}`);
}

/** Unsaved changes to a to-do's description. */
export function todoDescriptionDraftKey(owner: string, todoId: string): string {
  return draftKey(owner, `todo:${todoId}`);
}

export function readDraft(key: string): Draft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Draft;
    if (!value || value.doc?.type !== "doc" || typeof value.at !== "number") return null;
    const draft: Draft = { doc: value.doc, at: value.at };
    if (typeof value.base === "string" || value.base === null) draft.base = value.base;
    return draft;
  } catch {
    return null;
  }
}

/** Keep a copy. `base` says what the text was typed against (see `Draft`); leave it out where that is not tracked. */
export function writeDraft(key: string, doc: RichDoc, base?: string | null): void {
  try {
    const draft: Draft = base === undefined ? { doc, at: Date.now() } : { doc, at: Date.now(), base };
    window.localStorage.setItem(key, JSON.stringify(draft));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Storage full or blocked: typing still works, there is just no safety copy.
  }
}

export function clearDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
    // What was noted beside the copy goes with it.
    window.localStorage.removeItem(wordingTakenKey(key));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Nothing to clear.
  }
}

// A wording suggestion of the AI taken into the proposed text of a proposal
// form (Phase 5). That it was taken, and the person's own words it replaced,
// are noted beside the kept copy of that text, so a reload (or a phone that
// drops the page) restores them together: the proposal is then still sent
// as "wording suggested by AI", with the original to view. The note is
// cleared with the copy (`clearDraft`), and when the person puts their own
// words back.

/** What is noted beside a kept copy once the AI's wording is in it. */
export type WordingTaken = {
  /** The person's own words, as they stood before the first suggestion replaced them. */
  original: RichDoc;
};

function wordingTakenKey(draftKey: string): string {
  return `${draftKey}:ai-wording`;
}

function parseWordingTaken(raw: string | null): WordingTaken | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as WordingTaken;
    if (!value || value.original?.type !== "doc" || !Array.isArray(value.original.content)) return null;
    return { original: value.original };
  } catch {
    return null;
  }
}

export function readWordingTaken(draftKey: string): WordingTaken | null {
  try {
    return parseWordingTaken(window.localStorage.getItem(wordingTakenKey(draftKey)));
  } catch {
    return null;
  }
}

/** False when this device keeps nothing (storage full or blocked): the open form then has to remember it itself. */
export function writeWordingTaken(draftKey: string, original: RichDoc): boolean {
  try {
    const taken: WordingTaken = { original };
    window.localStorage.setItem(wordingTakenKey(draftKey), JSON.stringify(taken));
    window.dispatchEvent(new Event(CHANGE_EVENT));
    return true;
  } catch {
    return false;
  }
}

export function clearWordingTaken(draftKey: string): void {
  try {
    window.localStorage.removeItem(wordingTakenKey(draftKey));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Nothing to clear.
  }
}

/** What is noted beside the copy kept under `draftKey`, kept current; null when nothing is (or there is no key). */
export function useWordingTaken(draftKey: string | null): WordingTaken | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      if (draftKey === null) return null;
      try {
        return window.localStorage.getItem(wordingTakenKey(draftKey));
      } catch {
        return null;
      }
    },
    () => null,
  );
  return useMemo(() => parseWordingTaken(raw), [raw]);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/** True when this device holds unsaved text for `key`. */
export function useHasDraft(key: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        return window.localStorage.getItem(key) !== null;
      } catch {
        return false;
      }
    },
    () => false,
  );
}
