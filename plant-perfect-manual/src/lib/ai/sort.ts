import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { type Queryable, type Tx, asUser, sqlState } from "@/db/client";
import { aiActions, notes, proposals, todos } from "@/db/schema";
import { BUSINESS_LABELS } from "../business";
import { fileNoteIn } from "../notes";
import { latestVersionRow } from "../official";
import { type Actor, type AiActor, AppError, aiActorFor, assertCan, can } from "../permissions";
import { createProposalIn, displayTitle, listOpenProposals } from "../proposals";
import { type RichDoc, type RichNode, isEmptyDoc } from "../richtext";
import { type SectionNode, findNode, flattenTree, isUuid, loadTree } from "../sections";
import { loadSettings } from "../settings";
import { addTodoIn } from "../todos";
import { listAssignable } from "../users";
import { AI_DEADLINES, aiFromEnvironment, askValidated, logAiFailure } from "./client";
import { type Ai, type AiFailure, AiUnavailable, type SortAnswer, type SortInput, validateSort } from "./shapes";

/**
 * Sorting a note with the AI (Phase 5).
 *
 * The AI never changes a note's words: nothing here writes a note's text.
 * It files the note under sections, may give it a business tag, may make
 * to-dos, and may make proposals (a new section, a decision), which wait
 * for people's approval like any other. Everything is written in the name
 * of the person the job runs for, through the same rule functions that
 * person's own presses go through, marked as the AI's, with one row in
 * `ai_actions` for each thing made so an Owner can undo it.
 *
 * A note is sent once. Its `sort` row is written for every answer that is
 * applied, also when no section was found, and the database allows one
 * such row per note.
 */

/** A note longer than this is not sent at all (never cut); a person sorts it. */
export const MAX_NOTE_CHARS = 20_000;
const OPEN_TODOS_SENT = 50;
const OPEN_PROPOSALS_SENT = 20;

export type SortOutcome =
  /** Filed under at least one section. */
  | "sorted"
  /** The AI's answer was applied and named no section to file it under: the note stays Unsorted. */
  | "no_section"
  /** Nothing was sent or nothing was applied: the note is removed, sorted already, was sent before, has no words, is too long, or was edited meanwhile. */
  | "left"
  /** AI is switched off, or there is no key. Nothing was sent. */
  | "off"
  /** The AI gave no usable answer, or applying it failed. The note stays Unsorted. */
  | "failed";

export type SortResult = { outcome: SortOutcome; failure?: AiFailure | "apply" };

type AiOptions = {
  /** For tests: the AI to ask in place of the one the environment provides. AI must still be on in Settings. */
  ai?: Ai;
  deadlineMs?: number;
};

/** What is read, in one short transaction, before anything is sent. */
async function readForSorting(
  tx: Tx,
  noteId: string,
): Promise<{ input: SortInput; readAt: Date } | null> {
  if (!isUuid(noteId)) return null;
  const [note] = await tx.select().from(notes).where(eq(notes.id, noteId));
  if (!note || note.removedAt || note.sortedAt) return null;
  const text = note.bodyText;
  if (text.trim() === "" || text.length > MAX_NOTE_CHARS) return null;
  const [sent] = await tx
    .select({ id: aiActions.id })
    .from(aiActions)
    .where(and(eq(aiActions.noteId, noteId), eq(aiActions.kind, "sort")));
  if (sent) return null;

  const tree = await loadTree(tx);
  const openTodos = await tx
    .select({ title: todos.title })
    .from(todos)
    .where(and(isNull(todos.removedAt), ne(todos.status, "done")))
    .orderBy(sql`${todos.dueDate} asc nulls last`, asc(todos.createdAt), asc(todos.id))
    .limit(OPEN_TODOS_SENT);
  const openProposals = (await listOpenProposals(tx))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, OPEN_PROPOSALS_SENT);
  return {
    readAt: note.updatedAt,
    input: {
      note: { text, written_by: note.createdBy, day: note.logDate },
      sections: flattenTree(tree).map((node) => ({ id: node.id, number: node.number, name: node.title, parent: node.parentId })),
      people: await listAssignable(tx),
      open_todos: openTodos.map((todo) => todo.title),
      open_proposals: openProposals.map((view) => displayTitle(view, tree)),
    },
  };
}

/**
 * Sort one note with the AI, for `actor` (who needs `write_notes`). Never
 * throws for anything the AI or the service does: the answer says what
 * happened, and whatever happens the note's words are untouched.
 */
export async function sortNoteWithAi(actor: Actor, noteId: string, options: AiOptions = {}): Promise<SortResult> {
  assertCan(actor, "write_notes");
  const read = await asUser(actor.id, async (tx) => {
    if (!(await loadSettings(tx)).aiOn) return "off" as const;
    return readForSorting(tx, noteId);
  });
  if (read === "off") return { outcome: "off" };
  const ai = options.ai ?? aiFromEnvironment();
  if (!ai) return { outcome: "off" };
  if (!read) return { outcome: "left" };

  // No transaction is open while the service is asked.
  let answer: { value: SortAnswer; model: string };
  try {
    answer = await askValidated(
      options.deadlineMs ?? AI_DEADLINES.sortNote,
      (signal) => ai.sortNote(read.input, signal),
      (json) => validateSort(json, read.input),
    );
  } catch (error) {
    return { outcome: "failed", failure: error instanceof AiUnavailable ? error.reason : "service" };
  }

  try {
    return {
      outcome: await asUser(actor.id, (tx) => applySort(tx, actor, noteId, read.readAt, answer.value, answer.model)),
    };
  } catch (error) {
    // Everything of this note was rolled back. (Only the kind of error is logged: its text could hold a title.)
    console.error(`AI sorting could not be saved (${sqlState(error) ?? (error instanceof Error ? error.name : "error")}).`);
    return { outcome: "failed", failure: "apply" };
  }
}

function paragraph(text: string): RichNode {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

/**
 * One output of the AI in a step of its own (a savepoint): a refusal from
 * the existing rules (a section archived a moment ago, a person who may
 * write notes but not manage records or propose) drops that one output and
 * keeps the rest. The AI never gets a person more than they may do.
 */
async function tryStep(tx: Tx, step: (inner: Tx) => Promise<void>): Promise<void> {
  try {
    await tx.transaction(step);
  } catch (error) {
    if (error instanceof AppError) return;
    // What the database refuses to this person (no permission, a row level
    // rule) is the same case. Anything else is a real failure.
    const code = sqlState(error);
    if (code === "42501" || code === "23514") return;
    throw error;
  }
}

/**
 * Apply a checked answer, in one transaction of the person the job runs
 * for. The note is held first; everything is dropped quietly when it was
 * removed, sorted, sent before or edited since its text was read.
 */
async function applySort(
  tx: Tx,
  person: Actor,
  noteId: string,
  readAt: Date,
  answer: SortAnswer,
  model: string,
): Promise<SortOutcome> {
  const [note] = await tx.select().from(notes).where(eq(notes.id, noteId)).for("update");
  if (!note || note.removedAt || note.sortedAt || note.updatedAt.getTime() !== readAt.getTime()) return "left";
  // Switched off while the AI was thinking: off means off, so the answer is dropped.
  if (!(await loadSettings(tx)).aiOn) return "left";
  const [sent] = await tx
    .select({ id: aiActions.id })
    .from(aiActions)
    .where(and(eq(aiActions.noteId, noteId), eq(aiActions.kind, "sort")));
  if (sent) return "left";

  const ai: AiActor = aiActorFor(person);
  const now = new Date();
  const tree = await loadTree(tx);
  const action = async (
    id: string,
    row: Pick<typeof aiActions.$inferInsert, "kind" | "todoId" | "proposalId" | "detail" | "summary">,
    on: Tx = tx,
  ) => {
    await on.insert(aiActions).values({ id, noteId, model, createdAt: now, createdBy: person.id, ...row });
  };

  // 1. File.
  const sortId = randomUUID();
  const filing = await fileNoteIn(tx, ai, note, tree, {
    sectionIds: answer.sections,
    businessTag: answer.business,
    aiActionId: sortId,
    now,
  });
  await action(sortId, {
    kind: "sort",
    detail: { linkIds: filing.linkIds, tagSet: filing.tagSet },
    summary:
      filing.filed.length === 0
        ? "Found no section for this note"
        : `Filed under ${filing.filed.map((node) => `${node.number} ${node.title}`).join(", ")}` +
          (filing.tagSet ? ` and tagged ${BUSINESS_LABELS[filing.tagSet]}` : ""),
  });
  const businessTag = note.businessTag ?? filing.tagSet;

  // 2. To-dos.
  const sameTitle = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const openTitles = (
    await tx
      .select({ title: todos.title })
      .from(todos)
      .where(and(isNull(todos.removedAt), ne(todos.status, "done")))
  ).map((row) => row.title);
  for (const todo of answer.todos) {
    if (openTitles.some((title) => sameTitle(title, todo.title))) continue;
    await tryStep(tx, async (inner) => {
      const id = randomUUID();
      const made = await addTodoIn(
        inner,
        ai,
        {
          title: todo.title,
          assignedTo: todo.assigned_to ?? "",
          dueDate: todo.due_date ?? "",
          businessTag: businessTag ?? "",
          sectionId: todo.section ?? filing.filed[0]?.id ?? "",
          sourceNoteId: noteId,
          now,
        },
        { aiActionId: id },
      );
      await action(id, { kind: "todo", todoId: made.id, detail: {}, summary: `Made the to-do "${todo.title}"` }, inner);
      openTitles.push(todo.title);
    });
  }

  // 3. A new section, as a proposal.
  if (answer.new_section && !(await alreadyThereOrProposed(tx, tree, answer.new_section))) {
    const wanted = answer.new_section;
    await tryStep(tx, async (inner) => {
      const id = randomUUID();
      const proposalId = await createProposalIn(
        inner,
        ai,
        { kind: "structure", change: { action: "add", parentId: wanted.parent, title: wanted.title }, noteIds: [noteId] },
        { now, aiActionId: id },
      );
      await action(id, { kind: "proposal", proposalId, detail: {}, summary: `Proposed a new section "${wanted.title}"` }, inner);
    });
  }

  // 4. A decision, as a proposal: the section's official text as it is, plus one line.
  if (answer.decision) {
    const decision = answer.decision;
    await tryStep(tx, async (inner) => {
      const current = await latestVersionRow(inner, decision.section);
      const official = (current?.content as RichDoc | undefined) ?? null;
      if (await sameLineProposed(inner, decision.section, decision.line)) return;
      const proposedOfficial: RichDoc = {
        type: "doc",
        // The existing official text is carried over untouched; the model never re-types it.
        content: [...(official && !isEmptyDoc(official) ? official.content : []), paragraph(decision.line)],
      };
      const id = randomUUID();
      const proposalId = await createProposalIn(
        inner,
        ai,
        {
          kind: "decision",
          sectionId: decision.section,
          title: decision.title,
          businessTag: businessTag ?? "",
          proposedOfficial,
          baseVersionId: current?.id ?? null,
          noteIds: [noteId],
        },
        { now, aiActionId: id },
      );
      await action(id, { kind: "proposal", proposalId, detail: {}, summary: `Proposed a decision: ${decision.title}` }, inner);
    });
  }

  return filing.filed.length > 0 ? "sorted" : "no_section";
}

/** The sections already have that name under that parent, or an open proposal already adds it. */
async function alreadyThereOrProposed(
  tx: Tx,
  tree: SectionNode[],
  wanted: { parent: string | null; title: string },
): Promise<boolean> {
  const same = (title: string) => title.toLowerCase() === wanted.title.toLowerCase();
  const siblings = wanted.parent ? (findNode(tree, wanted.parent)?.children ?? []) : tree;
  if (siblings.some((node) => same(node.title))) return true;
  const open = await tx
    .select({ sectionId: proposals.sectionId, change: proposals.structureChange })
    .from(proposals)
    .where(and(eq(proposals.status, "open"), eq(proposals.type, "structure")));
  return open.some((row) => {
    const change = row.change as { action?: unknown; title?: unknown } | null;
    return row.sectionId === wanted.parent && change?.action === "add" && typeof change.title === "string" && same(change.title);
  });
}

/** An open proposal for that section already ends in the same line. */
async function sameLineProposed(tx: Tx, sectionId: string, line: string): Promise<boolean> {
  const open = await tx
    .select({ text: proposals.proposedOfficialText })
    .from(proposals)
    .where(and(eq(proposals.status, "open"), eq(proposals.sectionId, sectionId), ne(proposals.type, "structure")));
  return open.some((row) => (row.text ?? "").trimEnd().endsWith(line));
}

// --------------------------------------------------------- when a note is saved

/**
 * Called by the action that saves a new note, after the note is saved. When
 * AI is on, set to sort on save, and there is an AI to ask, it hands the
 * sorting to `schedule` (Next.js's `after`: it runs once the answer to the
 * save has been sent) and says true. The save never waits for the sorting
 * and can never fail because of it: whatever goes wrong here or there is
 * swallowed, with one line in the server's log that holds no text.
 */
export async function sortAfterSave(
  actor: Actor,
  noteId: string,
  schedule: (work: () => Promise<void>) => void,
  options: AiOptions = {},
): Promise<boolean> {
  try {
    if (!can(actor, "write_notes")) return false;
    const settings = await asUser(actor.id, (tx) => loadSettings(tx));
    if (!settings.aiOn || !settings.aiSortAuto) return false;
    const ai = options.ai ?? aiFromEnvironment();
    if (!ai) return false;
    schedule(async () => {
      try {
        const result = await sortNoteWithAi(actor, noteId, { ...options, ai });
        if (result.outcome === "failed") logAiFailure("sorting", result.failure ?? "service");
      } catch {
        logAiFailure("sorting", "service");
      }
    });
    return true;
  } catch {
    logAiFailure("sorting", "service");
    return false;
  }
}

// ------------------------------------------------------------- Sort with AI

/** How many notes one press of "Sort with AI" takes, how many at a time, and when it stops starting new ones. */
export const SORT_BATCH = 10;
const SORT_AT_A_TIME = 5;
const SORT_STOP_STARTING_MS = 40_000;
/** One press never sends more than this many notes, however many of them the AI could not sort. */
const SORT_SENT_AT_MOST = SORT_BATCH * 3;
/** The service answered, and the answer could not be used for this note: the next note may fare better. */
const ABOUT_THE_NOTE: ReadonlySet<AiFailure | "apply"> = new Set(["refusal", "cut_off", "invalid", "apply"]);

/** The unsorted notes "Sort with AI" would take: not removed, not sent before, with words, not too long to send. */
function sendableNotes() {
  return and(
    isNull(notes.sortedAt),
    isNull(notes.removedAt),
    isNull(aiActions.id),
    // (A note with no words, or too long to send, is never sent: it waits for a person.)
    ne(notes.bodyText, ""),
    sql`char_length(${notes.bodyText}) <= ${MAX_NOTE_CHARS}`,
  );
}

/** How many notes a press of "Sort with AI" could still send. The button is drawn only while this is above zero. */
export async function countSendableNotes(q: Queryable): Promise<number> {
  const [row] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(notes)
    .leftJoin(aiActions, and(eq(aiActions.noteId, notes.id), eq(aiActions.kind, "sort")))
    .where(sendableNotes());
  return row?.n ?? 0;
}

export type SortBatchResult = {
  /** AI is switched off or there is no key: nothing was sent. */
  off: boolean;
  /** Notes filed under at least one section. */
  sorted: number;
  /** Notes that were looked at and are still Unsorted. */
  notSorted: number;
  /** Unsorted notes this press did not get to. */
  waiting: number;
  /** Set when not one note got a usable answer: why the last one failed. */
  failure: AiFailure | "apply" | null;
};

/**
 * "Sort with AI": the oldest unsorted notes that have not been sent before,
 * a few at a time, each as `sortNoteWithAi` does it, until `SORT_BATCH` of
 * them got an answer. (A note the AI could not sort leaves no trace, so it
 * is tried again at the next press; it no longer keeps newer notes waiting.)
 * No new note is started once 40 seconds have passed; what is left counts
 * as waiting. (`clock` exists for tests.)
 */
export async function sortUnsortedWithAi(
  actor: Actor,
  options: AiOptions & { clock?: () => number } = {},
): Promise<SortBatchResult> {
  assertCan(actor, "write_notes");
  const clock = options.clock ?? Date.now;
  const started = clock();
  const none: SortBatchResult = { off: true, sorted: 0, notSorted: 0, waiting: 0, failure: null };
  const waitingNotes = await asUser(actor.id, async (tx) => {
    if (!(await loadSettings(tx)).aiOn) return null;
    return tx
      .select({ id: notes.id })
      .from(notes)
      .leftJoin(aiActions, and(eq(aiActions.noteId, notes.id), eq(aiActions.kind, "sort")))
      .where(sendableNotes())
      .orderBy(asc(notes.createdAt), asc(notes.id));
  });
  const ai = options.ai ?? aiFromEnvironment();
  if (!waitingNotes || !ai) return none;

  const result: SortBatchResult = { off: false, sorted: 0, notSorted: 0, waiting: 0, failure: null };
  let lastFailure: SortBatchResult["failure"] = null;
  let answered = 0;
  let taken = 0;
  // A note the AI could not sort does not use up the press: the walk goes on
  // to newer notes until ten got an answer. It stops when the service itself
  // fails (the next note would fail the same way).
  let serviceFailed = false;
  while (
    !serviceFailed &&
    answered < SORT_BATCH &&
    taken < Math.min(waitingNotes.length, SORT_SENT_AT_MOST) &&
    clock() - started < SORT_STOP_STARTING_MS
  ) {
    const room = Math.min(SORT_AT_A_TIME, SORT_BATCH - answered, SORT_SENT_AT_MOST - taken);
    const group = waitingNotes.slice(taken, taken + room);
    taken += group.length;
    const outcomes = await Promise.all(group.map((note) => sortNoteWithAi(actor, note.id, { ...options, ai })));
    for (const one of outcomes) {
      if (one.outcome === "sorted") result.sorted += 1;
      else result.notSorted += 1;
      if (one.outcome === "failed") {
        lastFailure = one.failure ?? "service";
        if (!ABOUT_THE_NOTE.has(lastFailure)) serviceFailed = true;
      } else answered += 1;
    }
  }
  result.waiting = waitingNotes.length - taken;
  if (taken > 0 && answered === 0) result.failure = lastFailure;
  return result;
}

const notesWord = (count: number) => (count === 1 ? "1 note" : `${count} notes`);

/** The key was not accepted: said the same wherever an AI button answers. */
export const AI_KEY_NOT_ACCEPTED = "The AI key was not accepted, so nothing was done. The key is set in the hosting settings.";

/** What the button answers with, in plain words. */
export function sortBatchWords(result: SortBatchResult): string {
  if (result.off) return "AI is switched off, so nothing was sorted. The notes are still here.";
  if (result.failure === "key") return AI_KEY_NOT_ACCEPTED;
  if (result.failure && ABOUT_THE_NOTE.has(result.failure)) {
    return "The AI could not sort these notes. They are still here. Sort them by hand.";
  }
  if (result.failure) {
    return "The AI could not be reached, so nothing was sorted. The notes are still here. Try again later, or sort them by hand.";
  }
  if (result.sorted === 0 && result.notSorted === 0 && result.waiting === 0) {
    return "There is nothing left for the AI to sort. The notes still here need sorting by hand.";
  }
  const parts = [`Sorted ${notesWord(result.sorted)}.`];
  if (result.notSorted > 0) {
    parts.push(`${result.notSorted} could not be sorted and ${result.notSorted === 1 ? "is" : "are"} still here.`);
  }
  if (result.waiting > 0) {
    parts.push(`${result.waiting} more ${result.waiting === 1 ? "is" : "are"} waiting. Press Sort with AI again.`);
  }
  return parts.join(" ");
}
