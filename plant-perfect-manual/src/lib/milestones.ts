import { and, desc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { milestones, orderDeadlines, quotes, todos, users, vendors } from "@/db/schema";
import { logActivity } from "./activity";
import { type Actor, AppError, assertCan } from "./permissions";
import {
  MILESTONE_LABELS,
  MILESTONE_STATUS_LABELS,
  type MilestoneStatus,
  NAME_MAX,
  NOT_TIED_CHOICE,
  ORDER_STATUS_LABELS,
  type OrderStatus,
  QUOTE_STATUS_LABELS,
  type QuoteStatus,
  TIE_KINDS,
  TIE_KIND_GROUPS,
  TIE_KIND_WORDS,
  type TieKind,
  type TodoStatus,
  isMilestoneStatus,
  tieValue,
  tiedRecordPath,
} from "./record-fields";
import {
  type Assignee,
  FORM_UNREADABLE,
  LIST_SHOWN,
  NO_PERMISSION,
  type RecordHistory,
  type RecordList,
  aToZ,
  assigneeForRecord,
  cleanLine,
  cutList,
  goneSentence,
  goneWhileEditing,
  notAllowedByDatabase,
  overdueWords,
  parseAssigneePick,
  parseDay,
  parseSeen,
  personName,
  recordHistory,
  removedSentence,
  removedWhileEditing,
  requireChanged,
  requireNotChangedSince,
} from "./records";
import { isUuid } from "./sections";
import { formatDateKeyShort, mondayOf } from "./time";
import { vendorLabel } from "./vendors";

export {
  MILESTONE_HINTS,
  MILESTONE_LABELS,
  MILESTONE_STATUSES,
  MILESTONE_STATUS_LABELS,
  type MilestoneStatus,
  NOT_TIED_CHOICE,
  TIE_KINDS,
  TIE_KIND_GROUPS,
  TIE_KIND_WORDS,
  TIMELINE_VIEWS,
  TIMELINE_VIEW_LABELS,
  TIMELINE_WORDS,
  type TieKind,
  type TimelineView,
  isMilestoneStatus,
  isTimelineView,
  milestoneOnTimelinePath,
  milestonePath,
  tieValue,
  tiedRecordPath,
} from "./record-fields";

/**
 * The milestones of the opening timeline (Phase 4).
 *
 * A milestone has a name and the person it is given to. It can be tied to
 * ONE record: a to-do, an order deadline or a quote. That tie is its only
 * link to another record.
 *
 *  - Not tied: it has a date and a status of its own (Not started, In
 *    progress, Done). It is drawn as done when its status is Done.
 *  - Tied to a to-do: its date is the to-do's due date and its status the
 *    to-do's (an Open to-do reads "Not started"). Done when the to-do is.
 *  - Tied to an order deadline: the order-by date, and the order's status
 *    (Not started, Submitted, Confirmed). Done when the order is Confirmed.
 *  - Tied to a quote: the quote's work date and the quote's status
 *    (Requested, Received, Approved, Declined). It is never done by
 *    itself: once its date has passed it is drawn as past, and never as
 *    overdue.
 *
 * While it is tied it stores no date and no status (the database checks
 * that), so there is one record per fact: changing the quote's work date
 * moves the milestone. A tied milestone whose record has no date has "no
 * date yet" and is listed last. If the tied record is removed, the
 * milestone says so and shows no date.
 *
 * Opening day is not a milestone: the timeline names it at the date from
 * Settings (`loadTimeline`).
 *
 * Owners add, change, set the status, remove and restore (the
 * `manage_records` permission); Advisors read. Removing is soft and can be
 * undone.
 */

/** How a milestone is called in a sentence to a person. */
const THING = "milestone";

/** The record a milestone is tied to, named ready to show. */
export type MilestoneTie = {
  kind: TieKind;
  id: string;
  /** What the "Tied to" box of the form sends for this record ("quote:<id>"). Hand it to the box as its current choice. */
  value: string;
  /** How the kind is called in a sentence: "to-do", "order deadline", "quote". */
  kindWords: string;
  /**
   * The record's name: a to-do's title, `Spring annuals (Red River
   * Roasters)`, `Parking lot striping (Prairie Sign Works)`. It ends in
   * "(removed)" once the record has been removed.
   */
  label: string;
  /** Where the record's own page is. */
  path: string;
  /** The record has been removed. The milestone keeps the tie, and has no date. */
  removed: boolean;
};

/**
 * How the timeline draws a milestone:
 *  - `done`: gray;
 *  - `past`: tied to a quote, and the date has passed: gray, and never called overdue;
 *  - `overdue`: the date has passed and it is not done: never gray, and said in words (`lateWords`);
 *  - `ahead`: dated today or later, not done;
 *  - `no_date`: not done, and no date to go by (its record has none, or was removed).
 */
export type MilestoneState = "done" | "past" | "overdue" | "ahead" | "no_date";

export type MilestoneView = {
  id: string;
  name: string;
  /** The person it is given to, or null for "Unassigned". */
  assignedTo: Assignee | null;
  /** The record it is tied to, or null while it has its own date and status. */
  tie: MilestoneTie | null;
  /**
   * For a tied milestone, the sentence that says where its date and status
   * come from ("The date and status come from the quote ... Change them
   * there."), or that the record it is tied to has been removed.
   */
  tieWords: string | null;
  /**
   * The date the timeline shows, "2027-02-01": its own, or the tied
   * record's (the due date, the order-by date, the work date). Null when
   * there is none to show: the record has no date yet, or was removed.
   */
  date: string | null;
  /** The status in words, its own or the tied record's. Null when the tied record was removed. */
  statusWords: string | null;
  state: MilestoneState;
  /** "Overdue, was due Nov 3" while `state` is `overdue`; null otherwise. */
  lateWords: string | null;
  /** Its own date and status, for the boxes of its form. Both null while it is tied. */
  targetDate: string | null;
  status: MilestoneStatus | null;
  /**
   * For a tied milestone: what the form's date and status boxes start with
   * when the person unties it (the record's date, and the nearest of the
   * three statuses a milestone has). Null while it is not tied.
   */
  untieStart: { targetDate: string | null; status: MilestoneStatus } | null;
  /** Who set its own status and when (for a new one: who added it, and when). Both null while it is tied. */
  statusAt: Date | null;
  statusByName: string | null;
  /**
   * When it was last changed. An edit page hands this to its form, written
   * out with `toISOString()`, and the form sends it back as `seen`.
   */
  updatedAt: Date;
  /** Who added it and who last changed it, for the quiet line on its page. */
  history: RecordHistory;
  /** Set when it has been removed (it is then hidden from the timeline and from Today). */
  removedAt: Date | null;
  removedByName: string | null;
};

/** What the milestone form sends. Every value comes from a browser and is checked here. */
export type MilestoneInput = {
  name: unknown;
  /** A person's id, or empty for "Unassigned". */
  assignedTo: unknown;
  /** What the "Tied to" box sends: empty for nothing, or "todo:<id>", "order:<id>", "quote:<id>". */
  tiedTo: unknown;
  /** "2027-02-01". Read only while it is tied to nothing, and required then. */
  targetDate?: unknown;
  /** Read only while it is tied to nothing. Left out: a new one is Not started, and an edit leaves the status as it is. */
  status?: unknown;
};

// ------------------------------------------------------------------ readers

const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");
const statusSetter = alias(users, "status_setter");
const assignee = alias(users, "assignee");
const orderVendor = alias(vendors, "order_vendor");
const quoteVendor = alias(vendors, "quote_vendor");

const milestoneColumns = {
  id: milestones.id,
  name: milestones.name,
  targetDate: milestones.targetDate,
  status: milestones.status,
  statusAt: milestones.statusAt,
  statusByName: statusSetter.name,
  assignedToId: milestones.assignedTo,
  assignedToName: assignee.name,
  tiedTodoId: milestones.tiedTodoId,
  todoTitle: todos.title,
  todoDueDate: todos.dueDate,
  todoStatus: todos.status,
  todoRemovedAt: todos.removedAt,
  tiedOrderId: milestones.tiedOrderId,
  orderWhat: orderDeadlines.what,
  orderDueDate: orderDeadlines.dueDate,
  orderStatus: orderDeadlines.status,
  orderRemovedAt: orderDeadlines.removedAt,
  orderVendorName: orderVendor.name,
  orderVendorCompany: orderVendor.company,
  tiedQuoteId: milestones.tiedQuoteId,
  quoteProject: quotes.project,
  quoteWorkDate: quotes.workDate,
  quoteStatus: quotes.status,
  quoteRemovedAt: quotes.removedAt,
  quoteVendorName: quoteVendor.name,
  quoteVendorCompany: quoteVendor.company,
  createdAt: milestones.createdAt,
  createdBy: milestones.createdBy,
  createdByName: creator.name,
  updatedAt: milestones.updatedAt,
  updatedByName: changer.name,
  removedAt: milestones.removedAt,
  removedByName: remover.name,
};

type MilestoneRow = {
  id: string;
  name: string;
  targetDate: string | null;
  status: MilestoneStatus | null;
  statusAt: Date | null;
  statusByName: string | null;
  assignedToId: string | null;
  assignedToName: string | null;
  tiedTodoId: string | null;
  todoTitle: string | null;
  todoDueDate: string | null;
  todoStatus: TodoStatus | null;
  todoRemovedAt: Date | null;
  tiedOrderId: string | null;
  orderWhat: string | null;
  orderDueDate: string | null;
  orderStatus: OrderStatus | null;
  orderRemovedAt: Date | null;
  orderVendorName: string | null;
  orderVendorCompany: string | null;
  tiedQuoteId: string | null;
  quoteProject: string | null;
  quoteWorkDate: string | null;
  quoteStatus: QuoteStatus | null;
  quoteRemovedAt: Date | null;
  quoteVendorName: string | null;
  quoteVendorCompany: string | null;
  createdAt: Date;
  createdBy: string;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
  removedAt: Date | null;
  removedByName: string | null;
};

/**
 * Milestones joined with the record each is tied to (and that record's
 * vendor), the person each is given to, and who added, changed, removed
 * it and set its status.
 */
function selectMilestones(q: Queryable) {
  return q
    .select(milestoneColumns)
    .from(milestones)
    .innerJoin(creator, eq(creator.id, milestones.createdBy))
    .leftJoin(assignee, eq(assignee.id, milestones.assignedTo))
    .leftJoin(todos, eq(todos.id, milestones.tiedTodoId))
    .leftJoin(orderDeadlines, eq(orderDeadlines.id, milestones.tiedOrderId))
    .leftJoin(orderVendor, eq(orderVendor.id, orderDeadlines.vendorId))
    .leftJoin(quotes, eq(quotes.id, milestones.tiedQuoteId))
    .leftJoin(quoteVendor, eq(quoteVendor.id, quotes.vendorId))
    .leftJoin(changer, eq(changer.id, milestones.updatedBy))
    .leftJoin(remover, eq(remover.id, milestones.removedBy))
    .leftJoin(statusSetter, eq(statusSetter.id, milestones.statusBy));
}

/** A to-do's status in the words a milestone uses: an Open to-do is a milestone that is "Not started". */
const TODO_AS_MILESTONE: Record<TodoStatus, MilestoneStatus> = { open: "not_started", in_progress: "in_progress", done: "done" };
/** The nearest of a milestone's three statuses for an order deadline's (used only as a starting value when untying). */
const ORDER_AS_MILESTONE: Record<OrderStatus, MilestoneStatus> = { not_started: "not_started", submitted: "in_progress", confirmed: "done" };

/** A record's name inside a sentence or an activity line: `"Parking lot striping" (Prairie Sign Works)`. */
function quotedName(name: string, vendor: { name: string | null; company: string | null } | null): string {
  const by = vendor ? vendorLabel(vendor) : "";
  return by ? `"${name}" (${by})` : `"${name}"`;
}

/** What a milestone takes from the record it is tied to. */
type Tied = {
  tie: MilestoneTie;
  /** The record's name as a sentence quotes it. */
  quoted: string;
  date: string | null;
  statusWords: string;
  done: boolean;
  untieStatus: MilestoneStatus;
};

function tiedOf(row: MilestoneRow): Tied | null {
  const make = (
    kind: TieKind,
    id: string,
    name: string,
    vendor: { name: string | null; company: string | null } | null,
    removedAt: Date | null,
    rest: Pick<Tied, "date" | "statusWords" | "done" | "untieStatus">,
  ): Tied => {
    const by = vendor ? vendorLabel(vendor) : "";
    const label = by ? `${name} (${by})` : name;
    const removed = removedAt !== null;
    return {
      tie: {
        kind,
        id,
        value: tieValue(kind, id),
        kindWords: TIE_KIND_WORDS[kind],
        label: removed ? `${label} (removed)` : label,
        path: tiedRecordPath(kind, id),
        removed,
      },
      quoted: quotedName(name, vendor),
      ...rest,
    };
  };
  if (row.tiedTodoId && row.todoTitle !== null && row.todoStatus !== null) {
    const status = TODO_AS_MILESTONE[row.todoStatus];
    return make("todo", row.tiedTodoId, row.todoTitle, null, row.todoRemovedAt, {
      date: row.todoDueDate,
      statusWords: MILESTONE_STATUS_LABELS[status],
      done: row.todoStatus === "done",
      untieStatus: status,
    });
  }
  if (row.tiedOrderId && row.orderWhat !== null && row.orderStatus !== null) {
    return make("order", row.tiedOrderId, row.orderWhat, { name: row.orderVendorName, company: row.orderVendorCompany }, row.orderRemovedAt, {
      date: row.orderDueDate,
      statusWords: ORDER_STATUS_LABELS[row.orderStatus],
      done: row.orderStatus === "confirmed",
      untieStatus: ORDER_AS_MILESTONE[row.orderStatus],
    });
  }
  if (row.tiedQuoteId && row.quoteProject !== null && row.quoteStatus !== null) {
    return make("quote", row.tiedQuoteId, row.quoteProject, { name: row.quoteVendorName, company: row.quoteVendorCompany }, row.quoteRemovedAt, {
      date: row.quoteWorkDate,
      statusWords: QUOTE_STATUS_LABELS[row.quoteStatus],
      // A quote is never "done" for the timeline: its milestone turns into the past when its date has passed.
      done: false,
      untieStatus: "not_started",
    });
  }
  return null;
}

/** The sentence under a tied milestone: where its date and status come from, or that its record has been removed. */
function tieSentence(tied: Tied): string {
  if (tied.tie.removed) {
    return `It is tied to the ${tied.tie.kindWords} ${tied.quoted}, which has been removed, so it has no date.`;
  }
  return `The date and status come from the ${tied.tie.kindWords} ${tied.quoted}. Change them there.`;
}

function toView(row: MilestoneRow, today: string): MilestoneView {
  const tied = tiedOf(row);
  const gone = tied?.tie.removed ?? false;
  const date = tied ? (gone ? null : tied.date) : row.targetDate;
  const done = tied ? !gone && tied.done : row.status === "done";
  const state: MilestoneState = done
    ? "done"
    : date === null
      ? "no_date"
      : date >= today
        ? "ahead"
        : tied?.tie.kind === "quote"
          ? "past"
          : "overdue";
  return {
    id: row.id,
    name: row.name,
    assignedTo: row.assignedToId ? { id: row.assignedToId, name: row.assignedToName ?? "Someone" } : null,
    tie: tied?.tie ?? null,
    tieWords: tied ? tieSentence(tied) : null,
    date,
    statusWords: tied ? (gone ? null : tied.statusWords) : row.status ? MILESTONE_STATUS_LABELS[row.status] : null,
    state,
    lateWords: state === "overdue" && date ? overdueWords(date, today) : null,
    targetDate: row.targetDate,
    status: row.status,
    untieStart: tied ? { targetDate: gone ? null : tied.date, status: gone ? "not_started" : tied.untieStatus } : null,
    statusAt: row.statusAt,
    statusByName: row.statusByName,
    updatedAt: row.updatedAt,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

/** In date order, those with no date last; on the same day, in the order they were added. */
function byDate(a: { view: MilestoneView; row: MilestoneRow }, b: { view: MilestoneView; row: MilestoneRow }): number {
  if (a.view.date !== b.view.date) {
    if (a.view.date === null) return 1;
    if (b.view.date === null) return -1;
    return a.view.date < b.view.date ? -1 : 1;
  }
  return a.row.createdAt.getTime() - b.row.createdAt.getTime() || a.row.id.localeCompare(b.row.id);
}

/** A milestone that was found by search: what its row shows, and who added it when (for the filters). */
export type MilestoneFound = { view: MilestoneView; createdAt: Date; createdBy: string; createdByName: string | null };

/** Every milestone that is not removed, in date order (no date last), with what the filters of search ask about. */
export async function findMilestones(q: Queryable, today: string): Promise<MilestoneFound[]> {
  const rows = await selectMilestones(q).where(isNull(milestones.removedAt));
  return rows
    .map((row) => ({ view: toView(row, today), row }))
    .sort(byDate)
    .map(({ view, row }) => ({ view, createdAt: row.createdAt, createdBy: row.createdBy, createdByName: row.createdByName }));
}

/**
 * Every milestone that is not removed, in date order: past ones included,
 * those with no date last. `today` is the US Central day
 * (`centralDateKey()`), for saying what is overdue. Each milestone comes
 * with the date and the status words it shows (its own or its tied
 * record's), where those come from, and how it is drawn.
 */
export async function listMilestones(q: Queryable, today: string): Promise<MilestoneView[]> {
  return (await findMilestones(q, today)).map((found) => found.view);
}

/**
 * The milestones still to come, for the block on the timeline's home
 * section: what is overdue first, then what is ahead, each in date order,
 * then those that are not done and have no date. Milestones that are done
 * or past are left out. Stops at `limit` rows; `more` says there are more.
 */
export async function listMilestonesAhead(q: Queryable, today: string, limit: number = LIST_SHOWN): Promise<RecordList<MilestoneView>> {
  const open = (await listMilestones(q, today)).filter((milestone) => milestone.state !== "done" && milestone.state !== "past");
  return cutList(open.slice(0, limit + 1), limit);
}

/** The milestones tied to one record that are not removed, for that record's own page ("On the timeline"). */
export async function milestonesTiedTo(q: Queryable, kind: TieKind, recordId: string): Promise<{ id: string; name: string }[]> {
  if (!isUuid(recordId)) return [];
  const column = kind === "todo" ? milestones.tiedTodoId : kind === "order" ? milestones.tiedOrderId : milestones.tiedQuoteId;
  const rows = await q
    .select({ id: milestones.id, name: milestones.name, createdAt: milestones.createdAt })
    .from(milestones)
    .where(and(eq(column, recordId), isNull(milestones.removedAt)));
  return rows
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
    .map(({ id, name }) => ({ id, name }));
}

/** Removed milestones, the most recently removed first, for the "Removed (n)" fold. */
export async function listRemovedMilestones(q: Queryable, today: string, limit: number = LIST_SHOWN): Promise<MilestoneView[]> {
  const rows = await selectMilestones(q)
    .where(isNotNull(milestones.removedAt))
    .orderBy(desc(milestones.removedAt), desc(milestones.id))
    .limit(limit);
  return rows.map((row) => toView(row, today));
}

/** One milestone, whether or not it has been removed (check `removedAt`). */
export async function loadMilestone(q: Queryable, milestoneId: string, today: string): Promise<MilestoneView | null> {
  if (!isUuid(milestoneId)) return null;
  const [row] = await selectMilestones(q).where(eq(milestones.id, milestoneId));
  return row ? toView(row, today) : null;
}

// ------------------------------------------------- the two views of the timeline

/** One thing on the timeline: a milestone, or one of the two days it names that are not milestones. */
export type TimelineEntry =
  | { kind: "milestone"; date: string; milestone: MilestoneView }
  | { kind: "today"; date: string }
  | { kind: "opening"; date: string };

/** One week of the "By week" view. */
export type TimelineWeek = {
  /** The Monday the week starts on, "2026-11-09". */
  monday: string;
  /** "Week of Nov 9" (with the year when it is not this year). */
  heading: string;
  /** The week today is in. */
  thisWeek: boolean;
  /** The week's milestones in date order, and opening day when it is in this week. Never empty. */
  entries: TimelineEntry[];
};

export type Timeline = {
  /** How many milestones there are (not removed). */
  count: number;
  /**
   * "By week": every milestone that has a date, past weeks included, under
   * the Monday of its week; weeks with nothing in them are left out.
   * Opening day stands in its week, after that day's milestones.
   */
  weeks: TimelineWeek[];
  /**
   * "Timeline": one line of entries in date order. It starts at the
   * earliest milestone that is overdue, or at today when nothing is
   * overdue, and runs to opening day or the last milestone, whichever is
   * later. "Today" and "Opening day" are named at their dates (opening day
   * only when it is not before the start of the line).
   */
  line: TimelineEntry[];
  /** How many dated milestones stand before the start of the line (done or past ones): they are in "By week" only. */
  beforeLine: number;
  /** The milestones with no date, for the end of both views. */
  noDate: MilestoneView[];
  /** The next milestone: the first one dated today or later that is not done. The only one drawn in teal. */
  nextId: string | null;
  /** True when there are more dated milestones than a view shows. */
  more: boolean;
};

/** Where one entry stands among others on the same day: "Today" first, then the milestones, then "Opening day". */
const ENTRY_RANK: Record<TimelineEntry["kind"], number> = { today: 0, milestone: 1, opening: 2 };

/**
 * Everything the timeline page shows, for both of its views. `today` is
 * the US Central day (`centralDateKey()`); `openingDate` comes from
 * Settings (opening day is not a stored milestone). Each view stops at
 * `limit` milestones.
 */
export async function loadTimeline(q: Queryable, today: string, openingDate: string, limit: number = LIST_SHOWN): Promise<Timeline> {
  const all = await listMilestones(q, today);
  const dated = all.filter((milestone) => milestone.date !== null);
  const entryOf = (milestone: MilestoneView): TimelineEntry => ({ kind: "milestone", date: milestone.date ?? "", milestone });
  const inOrder = (entries: TimelineEntry[]) =>
    // (A stable sort: milestones on the same day stay in the order they were added.)
    [...entries].sort((a, b) => (a.date === b.date ? ENTRY_RANK[a.kind] - ENTRY_RANK[b.kind] : a.date < b.date ? -1 : 1));

  // By week.
  const weeks = new Map<string, TimelineEntry[]>();
  for (const entry of inOrder([...dated.slice(0, limit).map(entryOf), { kind: "opening", date: openingDate }])) {
    const monday = mondayOf(entry.date);
    weeks.set(monday, [...(weeks.get(monday) ?? []), entry]);
  }

  // The line.
  const firstOverdue = dated.find((milestone) => milestone.state === "overdue")?.date ?? today;
  const start = firstOverdue < today ? firstOverdue : today;
  const onLine = dated.filter((milestone) => (milestone.date ?? "") >= start);
  const line: TimelineEntry[] = [...onLine.slice(0, limit).map(entryOf), { kind: "today", date: today }];
  if (openingDate >= start) line.push({ kind: "opening", date: openingDate });

  return {
    count: all.length,
    weeks: [...weeks.entries()].map(([monday, entries]) => ({
      monday,
      heading: `Week of ${formatDateKeyShort(monday, today)}`,
      thisWeek: monday === mondayOf(today),
      entries,
    })),
    line: inOrder(line),
    beforeLine: dated.length - onLine.length,
    noDate: all.filter((milestone) => milestone.date === null),
    nextId: dated.find((milestone) => milestone.state === "ahead")?.id ?? null,
    more: dated.length > limit,
  };
}

// --------------------------------------------------- what a milestone can be tied to

/** One group of the "Tied to" box of the milestone form. */
export type TieChoiceGroup = {
  kind: TieKind;
  /** The group's heading: "To-dos", "Order deadlines", "Quotes". */
  heading: string;
  choices: { value: string; label: string }[];
};

/**
 * What the "Tied to" box of the milestone form offers besides its first
 * line (`NOT_TIED_CHOICE`): the to-dos that are not done, the order
 * deadlines that are not Confirmed and the quotes that are not Declined,
 * each group A to Z; removed records are left out. (The list is kept to
 * what is still ahead so that it stays short. A form whose milestone is
 * already tied to something else shows that record as its current choice
 * from the milestone itself, `milestone.tie`, not from this list.)
 */
export async function listTieChoices(q: Queryable): Promise<TieChoiceGroup[]> {
  const todoRows = await q
    .select({ id: todos.id, name: todos.title })
    .from(todos)
    .where(and(isNull(todos.removedAt), ne(todos.status, "done")));
  const orderRows = await q
    .select({ id: orderDeadlines.id, name: orderDeadlines.what, vendorName: vendors.name, vendorCompany: vendors.company })
    .from(orderDeadlines)
    .innerJoin(vendors, eq(vendors.id, orderDeadlines.vendorId))
    .where(and(isNull(orderDeadlines.removedAt), ne(orderDeadlines.status, "confirmed")));
  const quoteRows = await q
    .select({ id: quotes.id, name: quotes.project, vendorName: vendors.name, vendorCompany: vendors.company })
    .from(quotes)
    .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
    .where(and(isNull(quotes.removedAt), ne(quotes.status, "declined")));
  const group = (kind: TieKind, rows: { id: string; name: string; vendorName?: string | null; vendorCompany?: string | null }[]): TieChoiceGroup => ({
    kind,
    heading: TIE_KIND_GROUPS[kind],
    choices: rows
      .map((row) => {
        const by = vendorLabel({ name: row.vendorName ?? null, company: row.vendorCompany ?? null });
        return { id: row.id, value: tieValue(kind, row.id), label: by ? `${row.name} (${by})` : row.name };
      })
      .sort((a, b) => aToZ.compare(a.label, b.label) || a.id.localeCompare(b.id))
      .map(({ value, label }) => ({ value, label })),
  });
  return [group("todo", todoRows), group("order", orderRows), group("quote", quoteRows)];
}

// ------------------------------------------------------------------- checks

type TiePick = { kind: TieKind; id: string };

/** Read the "Tied to" box: empty for nothing, or a kind and a record's id ("quote:<id>"). Nothing is looked up here. */
function parseTie(value: unknown): TiePick | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new AppError(FORM_UNREADABLE);
  const [kind, id, ...more] = value.split(":");
  if (more.length > 0 || !(TIE_KINDS as readonly string[]).includes(kind) || !id || !isUuid(id)) throw new AppError(FORM_UNREADABLE);
  return { kind: kind as TieKind, id };
}

/** The tie a stored milestone has, if any. */
function tieOfRow(row: { tiedTodoId: string | null; tiedOrderId: string | null; tiedQuoteId: string | null }): TiePick | null {
  if (row.tiedTodoId) return { kind: "todo", id: row.tiedTodoId };
  if (row.tiedOrderId) return { kind: "order", id: row.tiedOrderId };
  if (row.tiedQuoteId) return { kind: "quote", id: row.tiedQuoteId };
  return null;
}

const sameTie = (a: TiePick | null, b: TiePick | null) => (a === null || b === null ? a === b : a.kind === b.kind && a.id === b.id);

/** The three columns of a tie, as they are stored: at most one is set. */
const tieColumns = (tie: TiePick | null) => ({
  tiedTodoId: tie?.kind === "todo" ? tie.id : null,
  tiedOrderId: tie?.kind === "order" ? tie.id : null,
  tiedQuoteId: tie?.kind === "quote" ? tie.id : null,
});

/** A record by kind and id, as a sentence names it, and whether it has been removed. Null when it is not there. */
async function tiedRecord(tx: Tx, pick: TiePick): Promise<{ quoted: string; removed: boolean } | null> {
  if (pick.kind === "todo") {
    const [row] = await tx.select({ name: todos.title, removedAt: todos.removedAt }).from(todos).where(eq(todos.id, pick.id));
    return row ? { quoted: quotedName(row.name, null), removed: row.removedAt !== null } : null;
  }
  if (pick.kind === "order") {
    const [row] = await tx
      .select({ name: orderDeadlines.what, removedAt: orderDeadlines.removedAt, vendorName: vendors.name, vendorCompany: vendors.company })
      .from(orderDeadlines)
      .innerJoin(vendors, eq(vendors.id, orderDeadlines.vendorId))
      .where(eq(orderDeadlines.id, pick.id));
    return row ? { quoted: quotedName(row.name, { name: row.vendorName, company: row.vendorCompany }), removed: row.removedAt !== null } : null;
  }
  const [row] = await tx
    .select({ name: quotes.project, removedAt: quotes.removedAt, vendorName: vendors.name, vendorCompany: vendors.company })
    .from(quotes)
    .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
    .where(eq(quotes.id, pick.id));
  return row ? { quoted: quotedName(row.name, { name: row.vendorName, company: row.vendorCompany }), removed: row.removedAt !== null } : null;
}

/**
 * The record a milestone being saved will be tied to, inside that
 * milestone's transaction, as a sentence names it.
 *  - A tie that has not changed (`current`) is always kept, also when
 *    that record has been removed since.
 *  - Any other pick must be a record that is there and has not been
 *    removed. (It may be done already: the milestone is then drawn as done.)
 */
async function tieForMilestone(tx: Tx, pick: TiePick, options: { current?: TiePick | null } = {}): Promise<string> {
  const record = await tiedRecord(tx, pick);
  const words = TIE_KIND_WORDS[pick.kind];
  if (!record) throw new AppError(`That ${words} could not be found. Choose another record, or "${NOT_TIED_CHOICE}".`);
  if (record.removed && !sameTie(pick, options.current ?? null)) {
    throw new AppError(
      `The ${words} ${record.quoted} has been removed, so a milestone can't be tied to it. Choose another record, or "${NOT_TIED_CHOICE}".`,
    );
  }
  return record.quoted;
}

const isLeftOut = (value: unknown) => value === undefined || value === null || value === "";

/** Read a status coming from a form or a button. */
function parseStatus(value: unknown): MilestoneStatus {
  if (isMilestoneStatus(value)) return value;
  throw new AppError(
    `Choose ${MILESTONE_STATUS_LABELS.not_started}, ${MILESTONE_STATUS_LABELS.in_progress} or ${MILESTONE_STATUS_LABELS.done}.`,
  );
}

/**
 * Read and check everything the milestone form sent. Nothing is saved
 * here. While "Tied to" names a record, the form offers no date and no
 * status box, and whatever arrives in their place is not read.
 */
function readMilestone(input: MilestoneInput) {
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  const name = cleanLine(input.name, { label: MILESTONE_LABELS.name, max: NAME_MAX, required: true });
  const assignedTo = parseAssigneePick(input.assignedTo);
  const tie = parseTie(input.tiedTo);
  if (tie) return { name, assignedTo, tie, targetDate: null, status: undefined };
  return {
    name,
    assignedTo,
    tie,
    targetDate: parseDay(input.targetDate, MILESTONE_LABELS.targetDate, { required: true }),
    status: isLeftOut(input.status) ? undefined : parseStatus(input.status),
  };
}

/**
 * The milestone row, or a plain-English error if it is missing (or
 * removed). For buttons, not for the edit form.
 *
 * With `lock` the row is held until the press is done, so that two presses
 * on the same milestone at the same moment go one after the other: the
 * second then sees what the first one did (the status asks for it).
 */
async function requireMilestone(tx: Tx, milestoneId: string, options: { allowRemoved?: boolean; lock?: boolean } = {}) {
  if (!isUuid(milestoneId)) throw new AppError(goneSentence(THING));
  const found = tx.select().from(milestones).where(eq(milestones.id, milestoneId));
  const [row] = await (options.lock ? found.for("update") : found);
  if (!row) {
    if (options.lock) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: milestones.id }).from(milestones).where(eq(milestones.id, milestoneId));
      if (there) throw new AppError(NO_PERMISSION);
    }
    throw new AppError(goneSentence(THING));
  }
  if (row.removedAt && !options.allowRemoved) throw new AppError(removedSentence(THING));
  return row;
}

// ------------------------------------------------------------------ changes

/**
 * Add a milestone. Tied to a record, it stores no date and no status of
 * its own; tied to nothing, it needs a date, and starts Not started unless
 * the form says otherwise.
 * (`now` exists for tests; the database checks that it is the real time.)
 */
export async function addMilestone(actor: Actor, input: MilestoneInput & { now?: Date }): Promise<{ id: string }> {
  assertCan(actor, "manage_records");
  const milestone = readMilestone(input);
  const now = input.now ?? new Date();
  return asUser(actor.id, async (tx) => {
    const assignedTo = await assigneeForRecord(tx, milestone.assignedTo);
    const tiedTo = milestone.tie ? await tieForMilestone(tx, milestone.tie) : null;
    const status = milestone.tie ? null : (milestone.status ?? "not_started");
    const [created] = await tx
      .insert(milestones)
      .values({
        name: milestone.name,
        assignedTo,
        ...tieColumns(milestone.tie),
        targetDate: milestone.targetDate,
        status,
        createdAt: now,
        createdBy: actor.id,
        updatedAt: now,
        updatedBy: actor.id,
      })
      .returning({ id: milestones.id })
      .catch(notAllowedByDatabase);
    await logActivity(tx, actor.id, {
      action: "milestone.added",
      entityType: "milestone",
      entityId: created.id,
      summary:
        `Added the milestone "${milestone.name}"` +
        (milestone.tie && tiedTo
          ? `, tied to the ${TIE_KIND_WORDS[milestone.tie.kind]} ${tiedTo}`
          : status && status !== "not_started"
            ? `, already ${MILESTONE_STATUS_LABELS[status]}`
            : ""),
      data: { assignedTo, tiedTo: milestone.tie, targetDate: milestone.targetDate, status },
    });
    return { id: created.id };
  });
}

/**
 * Save the milestone's edit form. `seen` is the time it was last changed
 * when the form's page was drawn (`parseSeen`): if someone has changed it
 * since, the save is refused in a sentence that says who, and the same
 * press sent again (from the page as redrawn) replaces their changes.
 * Saving exactly what is stored changes nothing and is quietly accepted.
 *
 * Tying it to a record clears its own date and status; untying it (the
 * form then asks for a date and a status again) gives it its own. Tying,
 * untying and a change of its own status each get a line of their own in
 * the activity log.
 */
export async function editMilestone(
  actor: Actor,
  milestoneId: string,
  input: MilestoneInput,
  seen: unknown,
): Promise<{ changed: boolean }> {
  assertCan(actor, "manage_records");
  const milestone = readMilestone(input);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (!isUuid(milestoneId)) throw new AppError(goneWhileEditing(THING));
    // Locked, so that two saves of the same milestone go one after the other.
    const [row] = await tx.select().from(milestones).where(eq(milestones.id, milestoneId)).for("update");
    if (!row) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: milestones.id }).from(milestones).where(eq(milestones.id, milestoneId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const wasTied = tieOfRow(row);
    const tieChanged = !sameTie(wasTied, milestone.tie);
    // Its own status after this save: none while tied; otherwise what the form sent, or what it has, or Not started.
    const status = milestone.tie ? null : (milestone.status ?? row.status ?? "not_started");

    const changes: Record<string, unknown> = {};
    const words: string[] = [];
    if (row.name !== milestone.name) {
      changes.name = { from: row.name, to: milestone.name };
      words.push("name");
    }
    if (row.assignedTo !== milestone.assignedTo) {
      changes.assignedTo = { from: row.assignedTo, to: milestone.assignedTo };
      words.push("assigned to");
    }
    // (The date and the status that come or go with a tie are part of the line about the tie.)
    const ownBefore = wasTied === null && milestone.tie === null;
    if (ownBefore && row.targetDate !== milestone.targetDate) {
      changes.targetDate = { from: row.targetDate, to: milestone.targetDate };
      words.push("target date");
    }
    const statusChanged = ownBefore && status !== row.status;
    if (words.length === 0 && !tieChanged && !statusChanged) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);

    // A person and a tie that have not changed are kept, also when the
    // person is no longer offered or the record has been removed since.
    const assignedTo = await assigneeForRecord(tx, milestone.assignedTo, { current: row.assignedTo });
    const tiedTo = milestone.tie ? await tieForMilestone(tx, milestone.tie, { current: wasTied }) : null;
    requireChanged(
      await tx
        .update(milestones)
        .set({
          name: milestone.name,
          assignedTo,
          ...tieColumns(milestone.tie),
          targetDate: milestone.targetDate,
          status,
          updatedAt: new Date(),
          updatedBy: actor.id,
        })
        .where(eq(milestones.id, milestoneId))
        .returning({ id: milestones.id }),
    );
    if (words.length > 0) {
      await logActivity(tx, actor.id, {
        action: "milestone.changed",
        entityType: "milestone",
        entityId: milestoneId,
        summary: `Changed the milestone "${milestone.name}": ${words.join(", ")}`,
        data: { changes },
      });
    }
    if (tieChanged && milestone.tie && tiedTo) {
      await logActivity(tx, actor.id, {
        action: "milestone.tied",
        entityType: "milestone",
        entityId: milestoneId,
        summary: `Tied the milestone "${milestone.name}" to the ${TIE_KIND_WORDS[milestone.tie.kind]} ${tiedTo}`,
        // What it was tied to before, or the date and status of its own that the tie replaced.
        data: { from: wasTied, to: milestone.tie, ...(wasTied ? {} : { hadTargetDate: row.targetDate, hadStatus: row.status }) },
      });
    }
    if (tieChanged && !milestone.tie && wasTied) {
      const was = await tiedRecord(tx, wasTied);
      await logActivity(tx, actor.id, {
        action: "milestone.untied",
        entityType: "milestone",
        entityId: milestoneId,
        summary: `Untied the milestone "${milestone.name}" from the ${TIE_KIND_WORDS[wasTied.kind]}${was ? ` ${was.quoted}` : ""}`,
        data: { from: wasTied, targetDate: milestone.targetDate, status },
      });
    }
    if (statusChanged && status) {
      await logActivity(tx, actor.id, {
        action: "milestone.status_set",
        entityType: "milestone",
        entityId: milestoneId,
        summary: `Set the milestone "${milestone.name}" to ${MILESTONE_STATUS_LABELS[status]}`,
        data: { from: row.status, to: status },
      });
    }
    return { changed: true };
  });
}

/**
 * Set a milestone's own status, from the timeline or from its page. A
 * milestone that is tied has none of its own: the press is refused in a
 * sentence that says where the status comes from. There is no check for
 * someone else's change here: the last press wins, and a press that
 * changes nothing is quietly accepted. Who set the status and when is
 * written by the database.
 */
export async function setMilestoneStatus(actor: Actor, milestoneId: string, status: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  const wanted = parseStatus(status);
  await asUser(actor.id, async (tx) => {
    // (Locked: a milestone that is being tied in this very moment is then seen as tied.)
    const row = await requireMilestone(tx, milestoneId, { lock: true });
    const tie = tieOfRow(row);
    if (tie) {
      throw new AppError(`This milestone takes its status from the ${TIE_KIND_WORDS[tie.kind]} it is tied to. Change it there.`);
    }
    if (row.status === wanted) return;
    requireChanged(
      await tx
        .update(milestones)
        .set({ status: wanted, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(milestones.id, milestoneId))
        .returning({ id: milestones.id }),
    );
    await logActivity(tx, actor.id, {
      action: "milestone.status_set",
      entityType: "milestone",
      entityId: milestoneId,
      summary: `Set the milestone "${row.name}" to ${MILESTONE_STATUS_LABELS[wanted]}`,
      data: { from: row.status, to: wanted },
    });
  });
}

/** Remove a milestone (soft: it is hidden, and can be restored). A second press changes nothing. */
export async function removeMilestone(actor: Actor, milestoneId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireMilestone(tx, milestoneId, { allowRemoved: true, lock: true });
    if (row.removedAt) return;
    const now = new Date();
    requireChanged(
      await tx
        .update(milestones)
        .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
        .where(eq(milestones.id, milestoneId))
        .returning({ id: milestones.id }),
    );
    await logActivity(tx, actor.id, {
      action: "milestone.removed",
      entityType: "milestone",
      entityId: milestoneId,
      summary: `Removed the milestone "${row.name}"`,
    });
  });
}

/** Put a removed milestone back, with everything it had. A second press changes nothing. */
export async function restoreMilestone(actor: Actor, milestoneId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireMilestone(tx, milestoneId, { allowRemoved: true, lock: true });
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(milestones)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(milestones.id, milestoneId))
        .returning({ id: milestones.id }),
    );
    await logActivity(tx, actor.id, {
      action: "milestone.restored",
      entityType: "milestone",
      entityId: milestoneId,
      summary: `Restored the milestone "${row.name}"`,
    });
  });
}
