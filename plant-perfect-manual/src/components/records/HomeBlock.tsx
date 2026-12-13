import Link from "next/link";
import type { HomeBlock as HomeBlockData } from "@/lib/home-blocks";
import { MilestoneRow } from "./MilestoneRow";
import { OrderRow } from "./OrderRow";
import { PaymentRow } from "./PaymentRow";
import { QuoteRow } from "./QuoteRow";
import { RecordList } from "./RecordList";
import { VendorRow } from "./VendorRow";
import { ADD_LABELS } from "./words";

type Props = {
  /** What `loadHomeBlock` handed back for this section. */
  block: HomeBlockData;
  /** The person may add records (an Owner): the list's add link is shown. */
  canManage: boolean;
  /** The US Central day (`centralDateKey()`). */
  today: string;
};

/** The rows of the block's list, each kind drawn with the row its own list uses. */
function rowsOf(block: HomeBlockData, today: string) {
  switch (block.kind) {
    case "vendors":
      return block.rows.map((vendor) => <VendorRow key={vendor.id} vendor={vendor} />);
    case "orders":
      return block.rows.map((order) => <OrderRow key={order.id} order={order} today={today} showStatus />);
    case "quotes":
      return block.rows.map((quote) => <QuoteRow key={quote.id} quote={quote} today={today} />);
    case "payments":
      return block.rows.map((payment) => <PaymentRow key={payment.id} payment={payment} today={today} />);
    case "timeline":
      // The milestones still to come, each with its status as a word.
      return block.rows.map((milestone) => <MilestoneRow key={milestone.id} milestone={milestone} today={today} />);
  }
}

/**
 * On the page of a manual section that is the home of a list (7.1 Vendor
 * Contacts for the vendors, 7.2 Order Deadlines for the order deadlines,
 * 8.2 Quotes for the quotes, 8.3 Payments Log for the payments, 10
 * Opening Timeline for the milestones still to come): the
 * list's name, its first rows, "Open the full list" and, for an Owner, the
 * link that adds one. It is drawn between Official and Discussion and
 * looks like neither: no box, no gray. It is drawn also when the list is
 * empty, so the first record can be added from here.
 *
 * Nothing in it may be a button named "Edit official" or "Save as
 * official" (the browser tests of Phase 3 find those by name on these
 * pages). Each later slice adds its list's rows here.
 */
export function HomeBlock({ block, canManage, today }: Props) {
  const addLabel = ADD_LABELS[block.kind];
  return (
    <section className="block records-home" aria-labelledby="records-heading">
      <div className="block-head">
        <h2 id="records-heading">{block.label}</h2>
        <div className="block-actions">
          <Link className="tap-link" href={block.path}>
            Open the full list
          </Link>
          {canManage && addLabel && (
            <Link className="tap-link" href={`${block.path}/new`}>
              {addLabel}
            </Link>
          )}
        </div>
      </div>
      {block.rows.length === 0 ? (
        <p className="muted">{block.emptyText}</p>
      ) : (
        <RecordList label={block.label}>{rowsOf(block, today)}</RecordList>
      )}
      {block.more && (
        <p className="muted small record-list-note">
          These are the first {block.rows.length}. The rest are in the full list.
        </p>
      )}
    </section>
  );
}
