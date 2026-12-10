import Link from "next/link";
import { BUSINESS_LABELS } from "@/lib/business";
import { PAYMENT_LABELS, PAYMENT_METHOD_LABELS, type PaymentView, paymentTitle } from "@/lib/payments";
import { formatDateKeyShort } from "@/lib/time";
import { RecordRow } from "./RecordList";
import { DOT } from "./words";

type Props = {
  payment: PaymentView;
  /** The US Central day (`centralDateKey()`), for "Dec 3" without the year. */
  today: string;
  /** Leave the quote out (on that quote's own page). */
  hideQuote?: boolean;
};

/**
 * One payment in a list: the amount and who was paid, leading to the
 * payment's page; the day it was paid, how, and for which business; what
 * it was for; and the quote it pays, as a link to the quote.
 */
export function PaymentRow({ payment, today, hideQuote = false }: Props) {
  return (
    <RecordRow href={`/payments/${payment.id}`} title={paymentTitle(payment)}>
      <p className="muted small">
        {PAYMENT_LABELS.paidOn} {formatDateKeyShort(payment.paidOn, today)}
        {DOT}
        {PAYMENT_METHOD_LABELS[payment.method]}
        {DOT}
        {BUSINESS_LABELS[payment.businessTag]}
      </p>
      {payment.purpose && <p className="small">{payment.purpose}</p>}
      {payment.quote && !hideQuote && (
        <p className="muted small">
          For the quote <Link href={`/quotes/${payment.quote.id}`}>{payment.quote.label}</Link>
        </p>
      )}
    </RecordRow>
  );
}
