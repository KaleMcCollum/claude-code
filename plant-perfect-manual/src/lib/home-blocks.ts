import type { Queryable } from "@/db/client";
import { type OrderView, listConfirmedOrders, listOrders } from "./orders";
import { type PaymentView, listPayments } from "./payments";
import { type QuoteView, listQuotes } from "./quotes";
import { HOME_BLOCK_SHOWN, RECORDS_KIND_LABELS, RECORDS_KIND_PATHS, loadRecordsHomes } from "./records";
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
 * Each slice of Phase 4 adds its lists here: vendors and order deadlines
 * first, then quotes and payments; the timeline follows. Until a list is
 * built, its home section draws nothing (`loadHomeBlock` hands back null).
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
  | (BlockBase & { kind: "payments"; rows: PaymentView[] });

/**
 * The block for this section's page, or null when the section is not the
 * home of a list (or of one that is not built yet). `today` is the US
 * Central day (`centralDateKey()`), for saying what is overdue.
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
  return null;
}
