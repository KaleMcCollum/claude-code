import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { notes, sections, todos, users } from "@/db/schema";
import { aiLogData, logActivity } from "./activity";
import { type BusinessTag, parseBusinessTag } from "./business";
import { loadNote } from "./notes";
import { type Actor, AppError, assertCan, isAiActor } from "./permissions";
import {
  NAME_MAX,
  TODO_LABELS,
  TODO_PRIORITY_LABELS,
  TODO_STATUS_LABELS,
  type TodoOrder,
  type TodoPriority,
  type TodoShow,
  type TodoStatus,
  isTodoPriority,
  isTodoStatus,
} from "./record-fields";
import {
  type Assignee,
  FORM_UNREADABLE,
  LIST_SHOWN,
  type LinkedSection,
  NO_PERMISSION,
  type RecordHistory,
  type RecordList,
  STILL_ON_THIS_PAGE,
  aToZ,
  assigneeForRecord,
  cleanLine,
  cutList,
  goneSentence,
  goneWhileEditing,
  linkedSection,
  notAllowedByDatabase,
  overdueWords,
  parseAssigneePick,
  parseDay,
  parseSectionPick,
  parseSeen,
  personName,
  readLongText,
  recordHistory,
  removedSentence,
  removedWhileEditing,
  requireChanged,
  requireNotChangedSince,
  sameLongText,
  sectionForRecord,
} from "./records";
import type { RichDoc } from "./richtext";
import { type SectionNode, flattenTree, isUuid, loadTree } from "./sections";
import { formatDateKey, formatDateKeyShort } from "./time";

export {
  TODO_ADD_FROM_TODAY_PATH,
  TODO_LABELS,
  TODO_ORDERS,
  TODO_ORDER_LABELS,
  TODO_PRIORITIES,
  TODO_PRIORITY_LABELS,
  TODO_QUICK_DUE_LABEL,
  TODO_SHOWS,
  TODO_SHOW_LABELS,
  TODO_STATUSES,
  TODO_STATUS_LABELS,
  type TodoOrder,
  type TodoPriority,
  type TodoShow,
  type TodoStatus,
  isTodoOrder,
  isTodoPriority,
  isTodoShow,
  isTodoStatus,
  notePath,
  quickAddDue,
  todoFromNotePath,
  todoPath,
  todoPriorityWords,
} from "./record-fields";

/**
 * To-dos (Phase 4).
 *
 * A to-do says what has to be done, on one line. Everything else is
 * optional: a longer description, the person it is given to ("Assigned
 * to"), a due date, a priority (High, Normal, Low; Normal unless chosen),
 * a business, one linked manual section, and the Daily Log note it was
 * made from. Its status is Open, In progress or Done; who set the current
 * status and when is kept, and written by the database. A to-do marked
 * Done is not removed. "Overdue" is worked out, never stored: not Done,
 * and the due date has passed.
 *
 * The quick-add line of the To-do page sends a title and, if the person
 * likes, a due date; the rest is filled in afterwards on the to-do itself.
 *
 * Owners add, change, tick, set the status, remove and restore (the
 * `manage_records` permission); Advisors read. Removing is soft and can be
 * undone.
 */

/** How a to-do is called in a sentence to a person. */
const THING = "to-do";

/** The Daily Log note a to-do was made from, named ready to show. */
export type TodoSourceNote = {
  id: string;
  /** The Daily Log day the note is on, "2026-11-10" (with the id, where it stands: `notePath`). */
  logDate: string;
  /** "Note by Kale, Nov 10, 2026"; it ends in "(removed)" once the note has been removed. */
  label: string;
  /** The note has been removed since. The to-do keeps the link; show it without one. */
  removed: boolean;
};

export type TodoView = {
  id: string;
  /** What has to be done. */
  title: string;
  description: RichDoc | null;
  /** The person it is given to, or null for "Unassigned". Someone removed or made an Advisor since keeps it. */
  assignedTo: Assignee | null;
  /** A calendar day a person typed, "2026-12-01", or null. */
  dueDate: string | null;
  status: TodoStatus;
  /** Who set the current status and when (for a new one: who added it, and when). */
  statusAt: Date | null;
  statusByName: string | null;
  /** Not Done, and the due date has passed. Say it in words (`overdueWords`). */
  overdue: boolean;
  priority: TodoPriority;
  businessTag: BusinessTag | null;
  /** The manual section it is linked to, if any. An archived one keeps the link and is named "(archived)". */
  section: LinkedSection | null;
  /** The Daily Log note it was made from, if any. */
  sourceNote: TodoSourceNote | null;
  /** True when the AI made it (Phase 5; always false until then). */
  byAi: boolean;
  /**
   * When it was last changed. An edit page hands this to its form, written
   * out with `toISOString()`, and the form sends it back as `seen`.
   */
  updatedAt: Date;
  /** Who added it and who last changed it, for the quiet line on its page. */
  history: RecordHistory;
  /** Set when it has been removed (it is then hidden from lists, pickers and Today). */
  removedAt: Date | null;
  removedByName: string | null;
};

/**
 * What a to-do form sends. Every value comes from a browser and is checked
 * here. The quick-add line sends `title` and `dueDate` only; the full form
 * (a new to-do, the edit page) sends every box.
 */
export type TodoInput = {
  title: unknown;
  /** The editor's document, or null for none. Left out altogether: an edit keeps the description as it is. */
  description?: unknown;
  /** A person's id, or empty for "Unassigned". */
  assignedTo?: unknown;
  /** "2026-12-01", or empty. */
  dueDate?: unknown;
  /** Left out: a new one is Open, and an edit leaves the status as it is. */
  status?: unknown;
  /** Left out: a new one is Normal, and an edit leaves the priority as it is. */
  priority?: unknown;
  /** A business tag, or empty for none. */
  businessTag?: unknown;
  /** A manual section's id, or empty for none. */
  sectionId?: unknown;
};

/** A to-do made from a note, for the line under that note wherever the note shows. */
export type NoteTodoLine = {
  id: string;
  title: string;
  status: TodoStatus;
  /** The status in words, small: "open", "in progress", "done". */
  statusWords: string;
  /** True when the AI made it (Phase 5): the line then carries the plain mark "AI". */
  byAi: boolean;
};

/** What the form that makes a to-do from a note starts with. */
export type TodoStart = {
  sourceNote: TodoSourceNote;
  /** The note's business, if it has one. */
  businessTag: BusinessTag | null;
  /** The section the note is filed under, when it is filed under exactly one section in use. */
  section: { id: string; label: string } | null;
};

// ------------------------------------------------------------------ readers

const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");
const statusSetter = alias(users, "status_setter");
const assignee = alias(users, "assignee");
const noteAuthor = alias(users, "note_author");

const todoColumns = {
  id: todos.id,
  title: todos.title,
  description: todos.description,
  assignedToId: todos.assignedTo,
  assignedToName: assignee.name,
  dueDate: todos.dueDate,
  status: todos.status,
  statusAt: todos.statusAt,
  statusByName: statusSetter.name,
  priority: todos.priority,
  businessTag: todos.businessTag,
  sectionId: todos.sectionId,
  sectionTitle: sections.title,
  sourceNoteId: todos.sourceNoteId,
  noteLogDate: notes.logDate,
  noteAuthorName: noteAuthor.name,
  noteRemovedAt: notes.removedAt,
  byAi: todos.byAi,
  createdAt: todos.createdAt,
  createdByName: creator.name,
  updatedAt: todos.updatedAt,
  updatedByName: changer.name,
  removedAt: todos.removedAt,
  removedByName: remover.name,
};

type TodoRow = {
  id: string;
  title: string;
  description: unknown;
  assignedToId: string | null;
  assignedToName: string | null;
  dueDate: string | null;
  status: TodoStatus;
  statusAt: Date | null;
  statusByName: string | null;
  priority: TodoPriority;
  businessTag: BusinessTag | null;
  sectionId: string | null;
  sectionTitle: string | null;
  sourceNoteId: string | null;
  noteLogDate: string | null;
  noteAuthorName: string | null;
  noteRemovedAt: Date | null;
  byAi: boolean;
  createdAt: Date;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
  removedAt: Date | null;
  removedByName: string | null;
};

/**
 * To-dos joined with the person each is given to, its section, the note it
 * was made from, and who added, changed, removed it and set the status.
 */
function selectTodos(q: Queryable) {
  return q
    .select(todoColumns)
    .from(todos)
    .innerJoin(creator, eq(creator.id, todos.createdBy))
    .leftJoin(assignee, eq(assignee.id, todos.assignedTo))
    .leftJoin(sections, eq(sections.id, todos.sectionId))
    .leftJoin(notes, eq(notes.id, todos.sourceNoteId))
    .leftJoin(noteAuthor, eq(noteAuthor.id, notes.createdBy))
    .leftJoin(changer, eq(changer.id, todos.updatedBy))
    .leftJoin(remover, eq(remover.id, todos.removedBy))
    .leftJoin(statusSetter, eq(statusSetter.id, todos.statusBy));
}

/** Not Done, and the due date has passed. (A to-do with no due date is never overdue.) */
export function isOverdue(todo: { status: TodoStatus; dueDate: string | null }, today: string): boolean {
  return todo.status !== "done" && todo.dueDate !== null && todo.dueDate < today;
}

/** How the note a to-do was made from is named: "Note by Kale, Nov 10, 2026", with "(removed)" once it has been. */
export function sourceNoteLabel(note: { authorName: string | null; logDate: string; removed: boolean }): string {
  const label = `Note${note.authorName ? ` by ${note.authorName}` : ""}, ${formatDateKey(note.logDate)}`;
  return note.removed ? `${label} (removed)` : label;
}

/**
 * The words a list shows for a to-do's due date: "Overdue, was due Nov 3"
 * (not done, and the day has passed), "Due today", "Due Dec 3", or nothing
 * for a to-do with no due date. `today` is the US Central day.
 */
export function todoDueWords(todo: Pick<TodoView, "dueDate" | "overdue">, today: string): string | null {
  if (todo.dueDate === null) return null;
  if (todo.overdue) return overdueWords(todo.dueDate, today);
  return todo.dueDate === today ? "Due today" : `Due ${formatDateKeyShort(todo.dueDate, today)}`;
}

function toView(row: TodoRow, tree: SectionNode[], today: string): TodoView {
  const noteRemoved = row.noteRemovedAt !== null;
  return {
    id: row.id,
    title: row.title,
    description: (row.description as RichDoc | null) ?? null,
    assignedTo: row.assignedToId ? { id: row.assignedToId, name: row.assignedToName ?? "Someone" } : null,
    dueDate: row.dueDate,
    status: row.status,
    statusAt: row.statusAt,
    statusByName: row.statusByName,
    overdue: isOverdue(row, today),
    priority: row.priority,
    businessTag: row.businessTag,
    section: linkedSection(tree, row.sectionId, row.sectionTitle),
    sourceNote:
      row.sourceNoteId && row.noteLogDate
        ? {
            id: row.sourceNoteId,
            logDate: row.noteLogDate,
            label: sourceNoteLabel({ authorName: row.noteAuthorName, logDate: row.noteLogDate, removed: noteRemoved }),
            removed: noteRemoved,
          }
        : null,
    byAi: row.byAi,
    updatedAt: row.updatedAt,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

/** High before Normal before Low: what breaks a tie between two to-dos due on the same day. */
const PRIORITY_RANK: Record<TodoPriority, number> = { high: 0, normal: 1, low: 2 };

type Sortable = Pick<TodoRow, "id" | "dueDate" | "priority" | "createdAt">;

/**
 * By due date, the soonest first and those with no date last; on the same
 * day by priority, then in the order they were added. Worked out here and
 * not by the database, so that it is the same on every database the app
 * runs on (and the same rule under each of the three orderings).
 */
export function byDueDate(a: Sortable, b: Sortable): number {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  return (
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    a.id.localeCompare(b.id)
  );
}

/** People A to Z, then "Unassigned"; within one person, by due date. */
function byAssignee(a: TodoRow, b: TodoRow): number {
  if (a.assignedToId !== b.assignedToId) {
    if (a.assignedToId === null) return 1;
    if (b.assignedToId === null) return -1;
    const names = aToZ.compare(a.assignedToName ?? "", b.assignedToName ?? "") || a.assignedToId.localeCompare(b.assignedToId);
    if (names !== 0) return names;
  }
  return byDueDate(a, b);
}

/**
 * Sections in the order of the manual, then sections that are no longer in
 * use (A to Z by their stored names), then to-dos with no section; within
 * one section, by due date.
 */
function bySection(tree: SectionNode[]) {
  const place = new Map(flattenTree(tree).map((node, index) => [node.id, index]));
  return (a: TodoRow, b: TodoRow): number => {
    if (a.sectionId !== b.sectionId) {
      if (a.sectionId === null) return 1;
      if (b.sectionId === null) return -1;
      const [placeA, placeB] = [place.get(a.sectionId), place.get(b.sectionId)];
      if (placeA !== undefined && placeB !== undefined) return placeA - placeB;
      if (placeA !== undefined) return -1;
      if (placeB !== undefined) return 1;
      const names = aToZ.compare(a.sectionTitle ?? "", b.sectionTitle ?? "") || a.sectionId.localeCompare(b.sectionId);
      if (names !== 0) return names;
    }
    return byDueDate(a, b);
  };
}

export type TodoFilters = {
  /** Due date (the usual one), Assigned to, or Section. */
  order?: TodoOrder | null;
  /** Not done (the usual one), Open, In progress, Done, or All. */
  show?: TodoShow | null;
};

/**
 * The to-dos of the To-do page. Removed ones are left out. `today` is the
 * US Central day (`centralDateKey()`), for saying what is overdue. Stops at
 * `limit` rows; `more` says there are more.
 *
 *  - Ordered by due date (no date last), by the person assigned (A to Z,
 *    then "Unassigned") or by linked section (in the order of the manual,
 *    then to-dos with no section); within a person or a section, by due
 *    date. To-dos due on the same day stand High, Normal, Low.
 *  - Showing those that are not done (Open and In progress), one status,
 *    or all.
 */
export async function listTodos(
  q: Queryable,
  today: string,
  filters: TodoFilters = {},
  limit: number = LIST_SHOWN,
): Promise<RecordList<TodoView>> {
  const tree = await loadTree(q);
  const show = filters.show ?? "not_done";
  const rows = await selectTodos(q).where(
    and(
      isNull(todos.removedAt),
      show === "all" ? undefined : show === "not_done" ? ne(todos.status, "done") : eq(todos.status, show),
    ),
  );
  const order = filters.order ?? "due";
  rows.sort(order === "assigned" ? byAssignee : order === "section" ? bySection(tree) : byDueDate);
  return cutList(
    rows.slice(0, limit + 1).map((row) => toView(row, tree, today)),
    limit,
  );
}

/**
 * The to-dos linked to one manual section that are not done, by due date
 * (for "Linked records" on the section's page). Removed ones are left out.
 */
export async function listTodosOfSection(
  q: Queryable,
  sectionId: string,
  today: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<TodoView>> {
  if (!isUuid(sectionId)) return { rows: [], more: false };
  const tree = await loadTree(q);
  const rows = await selectTodos(q).where(and(eq(todos.sectionId, sectionId), isNull(todos.removedAt), ne(todos.status, "done")));
  rows.sort(byDueDate);
  return cutList(
    rows.slice(0, limit + 1).map((row) => toView(row, tree, today)),
    limit,
  );
}

/**
 * The to-dos that belong on Today: not Done, and due today or earlier (a
 * to-do with no due date is not on Today), the longest overdue first.
 * Removed ones are left out. (`src/lib/today.ts` groups them by person.)
 */
export async function listTodosDue(q: Queryable, today: string, limit: number = LIST_SHOWN): Promise<RecordList<TodoView>> {
  const tree = await loadTree(q);
  const rows = await selectTodos(q).where(and(isNull(todos.removedAt), ne(todos.status, "done"), lte(todos.dueDate, today)));
  rows.sort(byDueDate);
  return cutList(
    rows.slice(0, limit + 1).map((row) => toView(row, tree, today)),
    limit,
  );
}

/**
 * The to-dos made from each of these notes, oldest first, for the line
 * under a note wherever the note shows. Removed to-dos are left out; a
 * to-do that is Done is listed, with its status.
 */
export async function todosForNotes(q: Queryable, noteIds: string[]): Promise<Map<string, NoteTodoLine[]>> {
  const result = new Map<string, NoteTodoLine[]>();
  const ids = noteIds.filter(isUuid);
  if (ids.length === 0) return result;
  const rows = await q
    .select({ noteId: todos.sourceNoteId, id: todos.id, title: todos.title, status: todos.status, byAi: todos.byAi })
    .from(todos)
    .where(and(inArray(todos.sourceNoteId, ids), isNull(todos.removedAt)))
    .orderBy(asc(todos.createdAt), asc(todos.id));
  for (const { noteId, id, title, status, byAi } of rows) {
    if (!noteId) continue;
    result.set(noteId, [...(result.get(noteId) ?? []), { id, title, status, statusWords: TODO_STATUS_LABELS[status].toLowerCase(), byAi }]);
  }
  return result;
}

/**
 * What the form that makes a to-do from this note starts with: the note as
 * its source, the note's business, and the note's section when it is filed
 * under exactly one section in use. Null when the note is not there or has
 * been removed: a to-do cannot be made from it (the page shows no form).
 */
export async function todoStartFromNote(q: Queryable, noteId: unknown): Promise<TodoStart | null> {
  // (An address can hold anything. `loadNote` answers null for text that is no id.)
  if (typeof noteId !== "string") return null;
  const note = await loadNote(q, await loadTree(q), noteId);
  if (!note || note.removedAt) return null;
  const inUse = note.sections.filter((section) => section.number !== null);
  return {
    sourceNote: {
      id: note.id,
      logDate: note.logDate,
      label: sourceNoteLabel({ authorName: note.authorName, logDate: note.logDate, removed: false }),
      removed: false,
    },
    businessTag: note.businessTag,
    section: inUse.length === 1 ? { id: inUse[0].id, label: `${inUse[0].number} ${inUse[0].title}` } : null,
  };
}

/** Removed to-dos, the most recently removed first, for the "Removed (n)" fold. */
export async function listRemovedTodos(q: Queryable, today: string, limit: number = LIST_SHOWN): Promise<TodoView[]> {
  const tree = await loadTree(q);
  const rows = await selectTodos(q)
    .where(isNotNull(todos.removedAt))
    .orderBy(desc(todos.removedAt), desc(todos.id))
    .limit(limit);
  return rows.map((row) => toView(row, tree, today));
}

/** One to-do, whether or not it has been removed (check `removedAt`). */
export async function loadTodo(q: Queryable, todoId: string, today: string): Promise<TodoView | null> {
  if (!isUuid(todoId)) return null;
  const [row] = await selectTodos(q).where(eq(todos.id, todoId));
  return row ? toView(row, await loadTree(q), today) : null;
}

// ------------------------------------------------------------------- checks

const isLeftOut = (value: unknown) => value === undefined || value === null || value === "";

/** Read a status coming from a form or a button. */
function parseStatus(value: unknown): TodoStatus {
  if (isTodoStatus(value)) return value;
  throw new AppError(`Choose ${TODO_STATUS_LABELS.open}, ${TODO_STATUS_LABELS.in_progress} or ${TODO_STATUS_LABELS.done}.`);
}

function parsePriority(value: unknown): TodoPriority {
  if (isTodoPriority(value)) return value;
  throw new AppError(
    `Choose a priority: ${TODO_PRIORITY_LABELS.high}, ${TODO_PRIORITY_LABELS.normal} or ${TODO_PRIORITY_LABELS.low}.`,
  );
}

/** Read and check everything a to-do form sent. Nothing is saved here. */
function readTodo(input: TodoInput) {
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  return {
    title: cleanLine(input.title, { label: TODO_LABELS.title, max: NAME_MAX, required: true }),
    description: readLongText(input.description),
    assignedTo: parseAssigneePick(input.assignedTo),
    dueDate: parseDay(input.dueDate, TODO_LABELS.dueDate),
    status: isLeftOut(input.status) ? undefined : parseStatus(input.status),
    priority: isLeftOut(input.priority) ? undefined : parsePriority(input.priority),
    businessTag: parseBusinessTag(input.businessTag),
    sectionId: parseSectionPick(input.sectionId),
  };
}

/**
 * The note a new to-do is being made from could not be used: it is not
 * there, or it has been removed since the form was opened. (The form has
 * no box for the note, so there is nothing to choose again; the to-do can
 * be added from the To-do page.)
 */
export const SOURCE_NOTE_GONE = `The note this to-do was being made from can no longer be found (it may have been removed), so nothing was saved. ${STILL_ON_THIS_PAGE}`;

/** Read the note a new to-do is made from: a note's id, or nothing. Nothing is looked up here. */
function parseSourceNote(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(SOURCE_NOTE_GONE);
  return value;
}

/**
 * The to-do row, or a plain-English error if it is missing (or removed).
 * For buttons, not for the edit form.
 *
 * With `lock` the row is held until the press is done, so that two presses
 * on the same to-do at the same moment go one after the other: the second
 * then sees what the first one did. (The tick and the status ask for it:
 * two people ticking the same box at once is one change, recorded once.)
 */
async function requireTodo(tx: Tx, todoId: string, options: { allowRemoved?: boolean; lock?: boolean } = {}) {
  if (!isUuid(todoId)) throw new AppError(goneSentence(THING));
  const found = tx.select().from(todos).where(eq(todos.id, todoId));
  const [row] = await (options.lock ? found.for("update") : found);
  if (!row) {
    if (options.lock) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: todos.id }).from(todos).where(eq(todos.id, todoId));
      if (there) throw new AppError(NO_PERMISSION);
    }
    throw new AppError(goneSentence(THING));
  }
  if (row.removedAt && !options.allowRemoved) throw new AppError(removedSentence(THING));
  return row;
}

/** The activity line for a status: `Marked the to-do "Call the electrician" done`, `Set the to-do "..." to In progress`. */
function statusLine(title: string, status: TodoStatus): string {
  return status === "done" ? `Marked the to-do "${title}" done` : `Set the to-do "${title}" to ${TODO_STATUS_LABELS[status]}`;
}

// ------------------------------------------------------------------ changes

/**
 * Add a to-do: from the quick-add line (a title and, if the person likes,
 * a due date), from the full form, or from a Daily Log note
 * (`sourceNoteId`: the to-do keeps that note as where it came from; the
 * note must be there and not removed). Left out, it starts Open, of Normal
 * priority and Unassigned.
 * (`now` exists for tests; the database checks that it is the real time.)
 */
export async function addTodo(
  actor: Actor,
  input: TodoInput & { sourceNoteId?: unknown; now?: Date },
): Promise<{ id: string }> {
  assertCan(actor, "manage_records");
  const read = readNewTodo(input);
  return asUser(actor.id, (tx) => insertTodo(tx, actor, read, input.now ?? new Date()));
}

/**
 * `addTodo` inside a transaction that is already open (Phase 5: the AI's
 * to-dos are added in the same transaction as everything else it made from
 * a note, and a second handle inside a transaction waits forever on the
 * embedded database). The same checks, in the same order.
 *
 * With the AI as actor (`AiActor`, never reachable from a form) the to-do
 * is marked as made by the AI and its activity line is worded as the AI's;
 * `aiActionId` is the AI action it belongs to.
 */
export async function addTodoIn(
  tx: Tx,
  actor: Actor,
  input: TodoInput & { sourceNoteId?: unknown; now?: Date },
  options: { aiActionId?: string } = {},
): Promise<{ id: string }> {
  assertCan(actor, "manage_records");
  return insertTodo(tx, actor, readNewTodo(input), input.now ?? new Date(), options.aiActionId);
}

function readNewTodo(input: TodoInput & { sourceNoteId?: unknown }) {
  return { todo: readTodo(input), sourceNoteId: parseSourceNote(input.sourceNoteId) };
}

async function insertTodo(
  tx: Tx,
  actor: Actor,
  { todo, sourceNoteId }: ReturnType<typeof readNewTodo>,
  now: Date,
  aiActionId?: string,
): Promise<{ id: string }> {
  const byAi = isAiActor(actor);
  if (sourceNoteId) {
    const [note] = await tx.select({ removedAt: notes.removedAt }).from(notes).where(eq(notes.id, sourceNoteId));
    if (!note || note.removedAt) throw new AppError(SOURCE_NOTE_GONE);
  }
  const sectionId = await sectionForRecord(tx, todo.sectionId);
  const assignedTo = await assigneeForRecord(tx, todo.assignedTo);
  const status = todo.status ?? "open";
  const priority = todo.priority ?? "normal";
  const [created] = await tx
    .insert(todos)
    .values({
      title: todo.title,
      description: todo.description?.doc ?? null,
      descriptionText: todo.description?.text ?? "",
      assignedTo,
      dueDate: todo.dueDate,
      status,
      priority,
      businessTag: todo.businessTag,
      sectionId,
      sourceNoteId,
      byAi,
      createdAt: now,
      createdBy: actor.id,
      updatedAt: now,
      updatedBy: actor.id,
    })
    .returning({ id: todos.id })
    .catch(notAllowedByDatabase);
  await logActivity(tx, actor.id, {
    action: "todo.added",
    entityType: "todo",
    entityId: created.id,
    summary:
      `${byAi ? "AI added" : "Added"} the to-do "${todo.title}"` +
      (sourceNoteId ? " from a note" : "") +
      (status === "open" ? "" : `, already ${TODO_STATUS_LABELS[status]}`),
    data: {
      assignedTo,
      dueDate: todo.dueDate,
      status,
      priority,
      businessTag: todo.businessTag,
      sectionId,
      sourceNoteId,
      ...(byAi && aiActionId ? aiLogData({ actionId: aiActionId, noteId: sourceNoteId }) : {}),
    },
  });
  return { id: created.id };
}

/**
 * Save the to-do's edit form. `seen` is the time it was last changed when
 * the form's page was drawn (`parseSeen`): if someone has changed it
 * since (a tick counts), the save is refused in a sentence that says who,
 * and the same press sent again (from the page as redrawn) replaces their
 * changes. Saving exactly what is stored changes nothing and is quietly
 * accepted. A change of status gets a line of its own in the activity
 * log. The note a to-do was made from never changes.
 */
export async function editTodo(actor: Actor, todoId: string, input: TodoInput, seen: unknown): Promise<{ changed: boolean }> {
  assertCan(actor, "manage_records");
  const todo = readTodo(input);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (!isUuid(todoId)) throw new AppError(goneWhileEditing(THING));
    // Locked, so that two saves of the same to-do go one after the other.
    const [row] = await tx.select().from(todos).where(eq(todos.id, todoId)).for("update");
    if (!row) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: todos.id }).from(todos).where(eq(todos.id, todoId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const changes: Record<string, unknown> = {};
    const words: string[] = [];
    if (row.title !== todo.title) {
      changes.title = { from: row.title, to: todo.title };
      words.push("title");
    }
    const descriptionChanged = todo.description !== undefined && !sameLongText(row.description, todo.description.doc);
    if (descriptionChanged) {
      // (Long text never goes into the activity log.)
      changes.description = { changed: true };
      words.push("description");
    }
    if (row.assignedTo !== todo.assignedTo) {
      changes.assignedTo = { from: row.assignedTo, to: todo.assignedTo };
      words.push("assigned to");
    }
    if (row.dueDate !== todo.dueDate) {
      changes.dueDate = { from: row.dueDate, to: todo.dueDate };
      words.push("due date");
    }
    const priorityChanged = todo.priority !== undefined && todo.priority !== row.priority;
    if (priorityChanged) {
      changes.priority = { from: row.priority, to: todo.priority };
      words.push("priority");
    }
    if (row.businessTag !== todo.businessTag) {
      changes.businessTag = { from: row.businessTag, to: todo.businessTag };
      words.push("business");
    }
    if (row.sectionId !== todo.sectionId) {
      changes.sectionId = { from: row.sectionId, to: todo.sectionId };
      words.push("linked section");
    }
    const statusChanged = todo.status !== undefined && todo.status !== row.status;
    if (words.length === 0 && !statusChanged) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);

    // A section and a person that have not changed are kept, also when the
    // section has been archived or the person is no longer offered.
    const sectionId = await sectionForRecord(tx, todo.sectionId, { current: row.sectionId });
    const assignedTo = await assigneeForRecord(tx, todo.assignedTo, { current: row.assignedTo });
    requireChanged(
      await tx
        .update(todos)
        .set({
          title: todo.title,
          assignedTo,
          dueDate: todo.dueDate,
          businessTag: todo.businessTag,
          sectionId,
          ...(priorityChanged ? { priority: todo.priority } : {}),
          ...(statusChanged ? { status: todo.status } : {}),
          ...(descriptionChanged
            ? { description: todo.description?.doc ?? null, descriptionText: todo.description?.text ?? "" }
            : {}),
          updatedAt: new Date(),
          updatedBy: actor.id,
        })
        .where(eq(todos.id, todoId))
        .returning({ id: todos.id }),
    );
    if (words.length > 0) {
      await logActivity(tx, actor.id, {
        action: "todo.changed",
        entityType: "todo",
        entityId: todoId,
        summary: `Changed the to-do "${todo.title}": ${words.join(", ")}`,
        data: { changes },
      });
    }
    if (statusChanged && todo.status) {
      await logActivity(tx, actor.id, {
        action: "todo.status_set",
        entityType: "todo",
        entityId: todoId,
        summary: statusLine(todo.title, todo.status),
        data: { from: row.status, to: todo.status },
      });
    }
    return { changed: true };
  });
}

/** Write a new status on a to-do that was just read, with its line in the activity log. */
async function writeStatus(tx: Tx, actor: Actor, row: { id: string; title: string; status: TodoStatus }, wanted: TodoStatus) {
  requireChanged(
    await tx
      .update(todos)
      .set({ status: wanted, updatedAt: new Date(), updatedBy: actor.id })
      .where(eq(todos.id, row.id))
      .returning({ id: todos.id }),
  );
  await logActivity(tx, actor.id, {
    action: "todo.status_set",
    entityType: "todo",
    entityId: row.id,
    summary: statusLine(row.title, wanted),
    data: { from: row.status, to: wanted },
  });
}

/**
 * Set the status on the to-do's own page (this is where "In progress" is
 * chosen). There is no check for someone else's change here: the last
 * press wins, and a press that changes nothing is quietly accepted (also
 * when someone else pressed the same thing in the same moment: it is then
 * recorded once, in their name). Who set the status and when is written by
 * the database.
 */
export async function setTodoStatus(actor: Actor, todoId: string, status: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  const wanted = parseStatus(status);
  await asUser(actor.id, async (tx) => {
    const row = await requireTodo(tx, todoId, { lock: true });
    if (row.status === wanted) return;
    await writeStatus(tx, actor, row, wanted);
  });
}

/** A tick that is neither "done" nor "not done" (it can only come from a page that is not the app's). */
export const TICK_UNREADABLE = "That tick could not be read, so nothing was changed. Reload the page and try again.";

/**
 * The checkbox on a to-do's row, in the list and on Today: ticking sets
 * Done, unticking sets Open. A tick on a to-do that is already Done, and
 * an untick on one that is not Done (someone set it to In progress
 * meanwhile), change nothing and are quietly accepted: the box asks "done
 * or not", and the answer already holds. Two people ticking the same box
 * in the same moment is one change, recorded once.
 */
export async function tickTodo(actor: Actor, todoId: string, done: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  if (typeof done !== "boolean") throw new AppError(TICK_UNREADABLE);
  await asUser(actor.id, async (tx) => {
    const row = await requireTodo(tx, todoId, { lock: true });
    if ((row.status === "done") === done) return;
    await writeStatus(tx, actor, row, done ? "done" : "open");
  });
}

/** Remove a to-do (soft: it is hidden, and can be restored). A second press changes nothing. */
export async function removeTodo(actor: Actor, todoId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    await removeTodoIn(tx, actor, todoId);
  });
}

/**
 * `removeTodo` inside a transaction that is already open (Phase 5: Undo).
 * Says whether it removed the to-do (false: it was removed already).
 * `quiet` leaves the activity line to the caller, who then writes one line
 * for the whole of what it did.
 */
export async function removeTodoIn(tx: Tx, actor: Actor, todoId: string, options: { quiet?: boolean } = {}): Promise<boolean> {
  assertCan(actor, "manage_records");
  const row = await requireTodo(tx, todoId, { allowRemoved: true, lock: true });
  if (row.removedAt) return false;
  const now = new Date();
  requireChanged(
    await tx
      .update(todos)
      .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
      .where(eq(todos.id, todoId))
      .returning({ id: todos.id }),
  );
  if (!options.quiet) {
    await logActivity(tx, actor.id, {
      action: "todo.removed",
      entityType: "todo",
      entityId: todoId,
      summary: `Removed the to-do "${row.title}"`,
    });
  }
  return true;
}

/** Put a removed to-do back, with everything it had. A second press changes nothing. */
export async function restoreTodo(actor: Actor, todoId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireTodo(tx, todoId, { allowRemoved: true, lock: true });
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(todos)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(todos.id, todoId))
        .returning({ id: todos.id }),
    );
    await logActivity(tx, actor.id, {
      action: "todo.restored",
      entityType: "todo",
      entityId: todoId,
      summary: `Restored the to-do "${row.title}"`,
    });
  });
}
