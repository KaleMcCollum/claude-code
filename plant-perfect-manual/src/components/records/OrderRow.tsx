import Link from "next/link";
import { BUSINESS_LABELS } from "@/lib/business";
import { ORDER_STATUS_LABELS, type OrderView } from "@/lib/orders";
import { overdueWords } from "@/lib/records";
import { formatDateKeyShort } from "@/lib/time";
import { RecordRow } from "./RecordList";
import { DOT } from "./words";

type Props = {
  order: OrderView;
  /** The US Central day (`centralDateKey()`), for "Nov 3" without the year and for what is overdue. */
  today: string;
  /** Say the status as a word in the row. Leave out where the row has the box that changes it. */
  showStatus?: boolean;
  /** Leave the vendor out (on that vendor's own page). */
  hideVendor?: boolean;
  /** What can be changed right in the row: the status box, for an Owner. */
  side?: React.ReactNode;
};

/**
 * One order deadline in a list: what is being ordered, leading to its
 * page; when it has to be ordered by, or, in words that stand out without
 * colour, that it is overdue; and the vendor, as a link to the vendor.
 */
export function OrderRow({ order, today, showStatus = false, hideVendor = false, side }: Props) {
  const facts: React.ReactNode[] = [];
  if (!order.overdue) facts.push(`Order by ${formatDateKeyShort(order.dueDate, today)}`);
  if (!hideVendor) {
    facts.push(
      <Link key="vendor" href={`/vendors/${order.vendor.id}`}>
        {order.vendor.label}
      </Link>,
    );
  }
  if (showStatus) facts.push(ORDER_STATUS_LABELS[order.status]);
  if (order.businessTag) facts.push(BUSINESS_LABELS[order.businessTag]);
  return (
    <RecordRow href={`/orders/${order.id}`} title={order.what} side={side}>
      {order.overdue && <p className="record-flag">{overdueWords(order.dueDate, today)}</p>}
      {facts.length > 0 && (
        <p className="muted small">
          {facts.map((fact, index) => (
            // (The facts of one row never change places.)
            <span key={index}>
              {index > 0 && DOT}
              {fact}
            </span>
          ))}
        </p>
      )}
    </RecordRow>
  );
}
