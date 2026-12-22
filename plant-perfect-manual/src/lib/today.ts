import { and, eq, inArray, isNull } from "drizzle-orm";
import { type Queryable, asUser } from "@/db/client";
import { noteSections, notes, officialVersions } from "@/db/schema";
import { listMilestones } from "./milestones";
import { type NoteView, listUnsortedNotes } from "./notes";
import { listOrdersDue } from "./orders";
import type { Actor } from "./permissions";
import { type ProposalView, activeApprovers, listOneOwnerDecisions, listOpenProposals } from "./proposals";
import { listQuoteFollowUps } from "./quotes";
import { RECORDS_KIND_PATHS, UNASSIGNED_CHOICE, milestonePath } from "./record-fields";
import { type Assignee, LIST_SHOWN, aToZ, cutList, overdueWords } from "./records";
import { type RichDoc, isEmptyDoc } from "./richtext";
import { flattenTree, loadTree } from "./sections";
import { loadSettings } from "./settings";
import { addDays, centralDateKey, daysBetween, formatDateKeyShort } from "./time";
import { type TodoView, listTodosDue } from "./todos";

/**
 * How many days ahead "Coming up" on Today looks. A constant, like the 14
 * days a one-person decision stays listed (`SOLO_FLAG_DAYS`): not a setting.
 */
export const COMING_UP_DAYS = 14;

/**
 * The sentence that counts down to opening day, on Today and on the
 * timeline page. `days` is `TodayView.opening.days`: whole days from today
 * to the opening date (0 on the day, negative once it has passed).
 */
export function countdown(days: number): string {
  if (days > 1) return `${days} days until opening`;
  if (days === 1) return "1 day until opening";
  if (days === 0) return "Opening day is today";
  return days === -1 ? "Opened 1 day ago" : `Opened ${-days} days ago`;
}

export type StaleSection = {
  id: string;
  number: string;
  title: string;
  updatedAt: Date;
  /** Whole days since the last update. */
  daysAgo: number;
};

export type TodayView = {
  /** Today's date in US Central time, e.g. "2026-11-10". */
  todayKey: string;
  opening: {
    date: string;
    /** Days from today until the opening date (0 = today, negative = past). */
    days: number;
  };
  /** Open proposals, the one waiting longest first. */
  awaiting: ProposalView[];
  /** Approved by one person in the last 14 days (see listOneOwnerDecisions). */
  decidedAlone: ProposalView[];
  /** People who can approve, to say whose approval a proposal is waiting for. */
  approvers: { id: string; name: string }[];
  unsorted: { total: number; notes: NoteView[] };
  stale: { afterDays: number; sections: StaleSection[] };
  /**
   * The to-dos that are not done and due today or earlier, grouped by the
   * person they are given to. A to-do with no due date is not on Today.
   */
  todos: TodayTodos;
  /** What is overdue, and what comes up in the next 14 days: order deadlines, quotes to follow up, milestones. */
  comingUp: ComingUp;
};

/** One person's to-dos on Today. */
export type TodayTodoGroup = {
  /** The person, or null for the group of to-dos given to nobody (always the last group). */
  assignedTo: Assignee | null;
  /** The group's heading: the person's name, or "Unassigned". */
  heading: string;
  /** The longest overdue first, then what is due today (`todo.overdue` says which; put it in words with `overdueWords`). */
  todos: TodoView[];
};

export type TodayTodos = {
  /** How many to-dos are shown, over all groups. */
  count: number;
  /** One group per person who has something, A to Z, then "Unassigned". */
  groups: TodayTodoGroup[];
  /** True when there are more than are shown (the rest are on the To-do page). */
  more: boolean;
};

/** One row of "Coming up" on Today. */
export type ComingUpRow = {
  kind: "order" | "quote" | "milestone";
  /** The row's kind in words: "Order by", "Quote valid until", "Milestone". */
  kindWords: string;
  id: string;
  /** What it is: what is being ordered, the quote's project, the milestone's name. */
  title: string;
  /** For an order deadline and a quote: the vendor. */
  vendor: string | null;
  /** Where its record is: the order deadline's, the quote's or the milestone's own page. */
  href: string;
  /** The day the row stands at: the order-by date, the "Valid until" date, the milestone's date. */
  date: string;
  /** The date in words, "Dec 12" (with the year when it is not this year). */
  dateWords: string;
  /**
   * Set when the date has passed: "Overdue, was due Nov 3" for an order
   * deadline and a milestone, "No longer valid, was valid until Nov 3" for
   * a quote. Null for what is still ahead (or due today).
   */
  lateWords: string | null;
  /**
   * For an order deadline's row: the milestones tied to it, which are not
   * listed a second time ("(milestone: Plants ordered)"). Null when there
   * are none, and for every other kind of row.
   */
  milestoneWords: string | null;
};

export type ComingUp = {
  /** How many days ahead it looks (`COMING_UP_DAYS`). */
  days: number;
  /** One list in date order: what is overdue first. */
  rows: ComingUpRow[];
  /** True when there are more than are shown. */
  more: boolean;
};

/** What each kind of row under "Coming up" is called. */
export const COMING_UP_KIND_WORDS: Record<ComingUpRow["kind"], string> = {
  order: "Order by",
  quote: "Quote valid until",
  milestone: "Milestone",
};

/**
 * The to-dos for Today: not Done and due today or earlier, in one group
 * per person who has something (A to Z), then the ones given to nobody.
 */
export async function loadTodayTodos(q: Queryable, todayKey: string, limit: number = LIST_SHOWN): Promise<TodayTodos> {
  const { rows, more } = await listTodosDue(q, todayKey, limit);
  const groups = new Map<string, TodayTodoGroup>();
  for (const todo of rows) {
    const key = todo.assignedTo?.id ?? "";
    const group = groups.get(key) ?? { assignedTo: todo.assignedTo, heading: todo.assignedTo?.name ?? UNASSIGNED_CHOICE, todos: [] };
    group.todos.push(todo);
    groups.set(key, group);
  }
  const inOrder = [...groups.values()].sort((a, b) => {
    if (a.assignedTo === null || b.assignedTo === null) return Number(a.assignedTo === null) - Number(b.assignedTo === null);
    return aToZ.compare(a.assignedTo.name, b.assignedTo.name) || a.assignedTo.id.localeCompare(b.assignedTo.id);
  });
  return { count: rows.length, groups: inOrder, more };
}

/**
 * "Coming up" on Today: the next 14 days, plus what is overdue.
 *  - Order deadlines that are Not started.
 *  - Quotes to follow up: Requested or Received, with a "Valid until"
 *    date in the next 14 days or already passed. (A quote with no such
 *    date never shows here.)
 *  - Milestones that are not done. A milestone tied to a quote is never
 *    overdue: it leaves this list when its date has passed.
 * One list in date order. A milestone tied to an order deadline that is
 * itself in the list is not shown a second time: the order's row names it.
 * (A milestone tied to a quote always has its own row, at the quote's
 * work date; the quote's row stands at its "Valid until" date.)
 */
export async function loadComingUp(q: Queryable, todayKey: string, limit: number = LIST_SHOWN): Promise<ComingUp> {
  const until = addDays(todayKey, COMING_UP_DAYS);
  const dateWords = (date: string) => formatDateKeyShort(date, todayKey);
  const orders = await listOrdersDue(q, todayKey, until, limit);
  const quotes = await listQuoteFollowUps(q, until, limit);
  const milestones = (await listMilestones(q, todayKey)).filter(
    (milestone) => milestone.date !== null && milestone.date <= until && (milestone.state === "overdue" || milestone.state === "ahead"),
  );

  const rows: ComingUpRow[] = [];
  const orderRows = new Map<string, { row: ComingUpRow; milestones: string[] }>();
  for (const order of orders.rows) {
    const row: ComingUpRow = {
      kind: "order",
      kindWords: COMING_UP_KIND_WORDS.order,
      id: order.id,
      title: order.what,
      vendor: order.vendor.label,
      href: `${RECORDS_KIND_PATHS.orders}/${order.id}`,
      date: order.dueDate,
      dateWords: dateWords(order.dueDate),
      lateWords: order.overdue ? overdueWords(order.dueDate, todayKey) : null,
      milestoneWords: null,
    };
    orderRows.set(order.id, { row, milestones: [] });
    rows.push(row);
  }
  for (const quote of quotes.rows) {
    if (!quote.validUntil) continue;
    rows.push({
      kind: "quote",
      kindWords: COMING_UP_KIND_WORDS.quote,
      id: quote.id,
      title: quote.project,
      vendor: quote.vendor.label,
      href: `${RECORDS_KIND_PATHS.quotes}/${quote.id}`,
      date: quote.validUntil,
      dateWords: dateWords(quote.validUntil),
      lateWords: quote.validUntil < todayKey ? `No longer valid, was valid until ${dateWords(quote.validUntil)}` : null,
      milestoneWords: null,
    });
  }
  for (const milestone of milestones) {
    if (!milestone.date) continue;
    const itsOrder = milestone.tie?.kind === "order" ? orderRows.get(milestone.tie.id) : undefined;
    if (itsOrder) {
      // The order deadline is in the list, at the same date: its row names the milestone.
      itsOrder.milestones.push(milestone.name);
      itsOrder.row.milestoneWords = `(milestone: ${itsOrder.milestones.join(", ")})`;
      continue;
    }
    rows.push({
      kind: "milestone",
      kindWords: COMING_UP_KIND_WORDS.milestone,
      id: milestone.id,
      title: milestone.name,
      vendor: null,
      href: milestonePath(milestone.id),
      date: milestone.date,
      dateWords: dateWords(milestone.date),
      lateWords: milestone.lateWords,
      milestoneWords: null,
    });
  }
  // In date order. (The sort keeps rows of the same day in the order they were put in above: order
  // deadlines, then quotes, then milestones, each kind in the order its own list gave.)
  rows.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  const shown = cutList(rows, limit);
  return { days: COMING_UP_DAYS, rows: shown.rows, more: shown.more || orders.more || quotes.more };
}

/**
 * Sections that have something in them: official text, or at least one note
 * filed in their Discussion. Only these can go stale. An empty section has
 * nothing to ask "are we still good with this?" about.
 */
async function sectionsWithContent(q: Queryable): Promise<Set<string>> {
  const withContent = new Set<string>();
  // The newest version of each section, found without its text: the full
  // text of every version of every section is never loaded for this page.
  const versions = await q
    .select({ id: officialVersions.id, sectionId: officialVersions.sectionId, version: officialVersions.version })
    .from(officialVersions);
  const latest = new Map<string, { id: string; version: number }>();
  for (const row of versions) {
    const seen = latest.get(row.sectionId);
    if (!seen || row.version > seen.version) latest.set(row.sectionId, row);
  }
  const newest = [...latest.values()].map((row) => row.id);
  // Asked of the text itself, not of its plain copy: official text that is
  // one picture has no words and is still something.
  const texts =
    newest.length > 0
      ? await q
          .select({ sectionId: officialVersions.sectionId, content: officialVersions.content })
          .from(officialVersions)
          .where(inArray(officialVersions.id, newest))
      : [];
  for (const row of texts) {
    if (!isEmptyDoc(row.content as RichDoc)) withContent.add(row.sectionId);
  }
  const filed = await q
    .selectDistinct({ sectionId: noteSections.sectionId })
    .from(noteSections)
    .innerJoin(notes, eq(notes.id, noteSections.noteId))
    .where(and(isNull(noteSections.removedAt), isNull(notes.removedAt)));
  for (const row of filed) withContent.add(row.sectionId);
  return withContent;
}

/**
 * Everything the Today page shows. Each part reads the live records
 * (to-dos, order deadlines, quotes, milestones, proposals, notes, sections,
 * settings); nothing is copied or stored for this page.
 */
export async function loadToday(actor: Actor, now: Date = new Date()): Promise<TodayView> {
  return asUser(actor.id, async (tx) => {
    const tree = await loadTree(tx);
    const settings = await loadSettings(tx);
    const todayKey = centralDateKey(now);

    // A section is stale when it has content and that section has not been
    // updated (official text saved, renamed, or a note filed in it) for the
    // set number of days. Archived sections are not in the tree at all.
    const hasContent = await sectionsWithContent(tx);
    const staleSections = flattenTree(tree)
      .filter((node) => hasContent.has(node.id))
      .map((node) => ({
        id: node.id,
        number: node.number,
        title: node.title,
        updatedAt: node.updatedAt,
        daysAgo: daysBetween(centralDateKey(node.updatedAt), todayKey),
      }))
      .filter((section) => section.daysAgo >= settings.staleDays)
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.number.localeCompare(b.number, "en", { numeric: true }));

    return {
      todayKey,
      opening: { date: settings.openingDate, days: daysBetween(todayKey, settings.openingDate) },
      awaiting: await listOpenProposals(tx),
      decidedAlone: await listOneOwnerDecisions(tx, now),
      approvers: await activeApprovers(tx),
      unsorted: await listUnsortedNotes(tx, tree, 10),
      stale: { afterDays: settings.staleDays, sections: staleSections },
      todos: await loadTodayTodos(tx, todayKey),
      comingUp: await loadComingUp(tx, todayKey),
    };
  });
}
