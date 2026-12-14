import type { Queryable } from "@/db/client";
import { type DocumentView, listDocumentsOfSection } from "./documents";
import { type MilestoneView, listMilestones, listMilestonesAhead } from "./milestones";
import { type OrderView, listConfirmedOrders, listOrders } from "./orders";
import { type PaymentView, listPayments } from "./payments";
import { type QuoteView, listQuotes, listQuotesOfSection } from "./quotes";
import { HOME_BLOCK_SHOWN, LIST_SHOWN, RECORDS_KIND_LABELS, RECORDS_KIND_PATHS, loadRecordsHomes } from "./records";
import { type TodoView, listTodosOfSection } from "./todos";
import { type VendorView, listVendors } from "./vendors";

/**
 * What a home section's page shows of its list (Phase 4).
 *
 * Five manual sections are the "home" of a list of operations records
 * (see `loadRecordsHomes`): 7.1 Vendor Contacts shows the vendors, 7.2
 * Order Deadlines the order deadlines, and so on. The section page draws
 * one block for it between Official and Discussion: the list's name, its
 * first rows (or one muted sentence when there are none), "Open the full
 * list" and, for an Owner, the list's add link. The block is drawn also
 * when the list is empty, so that the first record can be added from
 * there.
 *
 * All five lists have their block: vendors, order deadlines, quotes,
 * payments and the timeline (10 Opening Timeline shows the milestones
 * still to come).
 *
 * Any section, a home section or not, also shows the records that are
 * linked to it, under "Linked records": see `loadLinkedRecords` below.
 */

type BlockBase = {
  /** The list's name, for the block's heading: "Vendors". */
  label: string;
  /** Where "Open the full list" leads: "/vendors". */
  path: string;
  /** True when the list has more rows than the block shows. */
  more: boolean;
  /** The one muted sentence to show when `rows` is empty. */
  emptyText: string;
};

export type HomeBlock =
  | (BlockBase & { kind: "vendors"; rows: VendorView[] })
  | (BlockBase & { kind: "orders"; rows: OrderView[] })
  | (BlockBase & { kind: "quotes"; rows: QuoteView[] })
  | (BlockBase & { kind: "payments"; rows: PaymentView[] })
  | (BlockBase & { kind: "timeline"; rows: MilestoneView[] });

/**
 * The block for this section's page, or null when the section is not the
 * home of a list. `today` is the US Central day (`centralDateKey()`), for
 * saying what is overdue.
 */
export async function loadHomeBlock(q: Queryable, sectionId: string, today: string): Promise<HomeBlock | null> {
  const kind = (await loadRecordsHomes(q)).bySection.get(sectionId);
  if (kind === "vendors") {
    // A to Z, as on the vendors page.
    const { rows, more } = await listVendors(q, {}, HOME_BLOCK_SHOWN);
    return { kind, label: RECORDS_KIND_LABELS.vendors, path: RECORDS_KIND_PATHS.vendors, rows, more, emptyText: "No vendors yet." };
  }
  if (kind === "orders") {
    // What is not Confirmed yet, overdue first, as on the order deadlines page.
    const { rows, more } = await listOrders(q, today, HOME_BLOCK_SHOWN);
    const allConfirmed = rows.length === 0 && (await listConfirmedOrders(q, today, 1)).rows.length > 0;
    return {
      kind,
      label: RECORDS_KIND_LABELS.orders,
      path: RECORDS_KIND_PATHS.orders,
      rows,
      more,
      emptyText: allConfirmed
        ? "No order deadlines are waiting. The confirmed ones are in the full list."
        : "No order deadlines yet.",
    };
  }
  if (kind === "quotes") {
    // Newest first, as on the quotes page.
    const { rows, more } = await listQuotes(q, {}, HOME_BLOCK_SHOWN);
    return { kind, label: RECORDS_KIND_LABELS.quotes, path: RECORDS_KIND_PATHS.quotes, rows, more, emptyText: "No quotes yet." };
  }
  if (kind === "payments") {
    // The newest payment date first, as on the payments page. (The sums are on that page, not here.)
    const { rows, more } = await listPayments(q, {}, HOME_BLOCK_SHOWN);
    return { kind, label: RECORDS_KIND_LABELS.payments, path: RECORDS_KIND_PATHS.payments, rows, more, emptyText: "No payments yet." };
  }
  if (kind === "timeline") {
    // The milestones still to come: what is overdue first, then by date. (Opening day and the weeks are on the timeline page.)
    const { rows, more } = await listMilestonesAhead(q, today, HOME_BLOCK_SHOWN);
    const allBehind = rows.length === 0 && (await listMilestones(q, today)).length > 0;
    return {
      kind,
      label: RECORDS_KIND_LABELS.timeline,
      path: RECORDS_KIND_PATHS.timeline,
      rows,
      more,
      emptyText: allBehind ? "No milestones are still to come. The ones that are done are in the full list." : "No milestones yet.",
    };
  }
  return null;
}

// ------------------------------------------------------------ linked records

/**
 * The records linked to one manual section, for "Linked records" on that
 * section's page (between Official and Discussion, like a home block):
 * its to-dos that are not done, its quotes, and the documents of the
 * library that are linked to it.
 */
export type LinkedRecords = {
  /** The to-dos linked to this section that are not done, by due date. */
  todos: TodoView[];
  /** True when there are more to-dos than are shown. */
  moreTodos: boolean;
  /** The quotes linked to this section, newest first, whatever their status. */
  quotes: QuoteView[];
  moreQuotes: boolean;
  /** The documents linked to this section, A to Z by name. */
  documents: DocumentView[];
  moreDocuments: boolean;
};

/**
 * What is linked to this section, or null when nothing is: the page then
 * draws no "Linked records" at all. Only records linked to this very
 * section count, not those of the sections under it. Removed records are
 * left out. `today` is the US Central day (`centralDateKey()`).
 */
export async function loadLinkedRecords(
  q: Queryable,
  sectionId: string,
  today: string,
  limit: number = LIST_SHOWN,
): Promise<LinkedRecords | null> {
  const todos = await listTodosOfSection(q, sectionId, today, limit);
  const quotes = await listQuotesOfSection(q, sectionId, limit);
  const documents = await listDocumentsOfSection(q, sectionId, limit);
  if (todos.rows.length === 0 && quotes.rows.length === 0 && documents.rows.length === 0) return null;
  return {
    todos: todos.rows,
    moreTodos: todos.more,
    quotes: quotes.rows,
    moreQuotes: quotes.more,
    documents: documents.rows,
    moreDocuments: documents.more,
  };
}
