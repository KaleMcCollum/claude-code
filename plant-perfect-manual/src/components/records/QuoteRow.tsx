import Link from "next/link";
import { BUSINESS_LABELS } from "@/lib/business";
import { QUOTE_LABELS, QUOTE_STATUS_LABELS, type QuoteView, quoteComparePath, quoteDateWords } from "@/lib/quotes";
import { formatDateKeyShort } from "@/lib/time";
import { RecordRow } from "./RecordList";
import { DOT } from "./words";

type Props = {
  quote: QuoteView;
  /** The US Central day (`centralDateKey()`), for "Dec 20" without the year. */
  today: string;
  /** Leave the vendor out (on that vendor's own page). */
  hideVendor?: boolean;
  /**
   * The box that changes the status right in the row, for an Owner on the
   * Quotes list. The row then leaves the status out of its words. Without
   * it the status is said as a word.
   */
  statusBox?: React.ReactNode;
};

/**
 * "Compare (3)": leads to the quotes for the same project, side by side.
 * Whoever draws it decides when: a row and a quote's page offer it when the
 * project has two or more quotes (`quote.sameProject`, counted by the rules).
 */
export function CompareLink({ quote }: { quote: Pick<QuoteView, "project" | "sameProject"> }) {
  return (
    <Link className="tap-link" href={quoteComparePath(quote.project)}>
      Compare ({quote.sameProject})
    </Link>
  );
}

/**
 * One quote in a list: the project, leading to the quote's page; who gave
 * it (a link to the vendor), the amount, the status as a plain word and
 * the business; then the day it stands at when quotes are in date order
 * (the date received, or the day it was added) and, when it has one, the
 * day it is valid until. Where the project has two or more quotes,
 * "Compare (n)" stands beside the row, after the status box when the row
 * has one.
 */
export function QuoteRow({ quote, today, hideVendor = false, statusBox }: Props) {
  const facts: React.ReactNode[] = [];
  if (!hideVendor) {
    facts.push(
      <Link key="vendor" href={`/vendors/${quote.vendor.id}`}>
        {quote.vendor.label}
      </Link>,
    );
  }
  facts.push(quote.amount ?? "No amount yet");
  if (!statusBox) facts.push(QUOTE_STATUS_LABELS[quote.status]);
  facts.push(BUSINESS_LABELS[quote.businessTag]);
  const compare = quote.sameProject >= 2 ? <CompareLink quote={quote} /> : null;
  return (
    <RecordRow
      href={`/quotes/${quote.id}`}
      title={quote.project}
      side={
        statusBox || compare ? (
          <>
            {statusBox}
            {compare}
          </>
        ) : undefined
      }
      sideClass={statusBox ? "quote-side" : undefined}
    >
      <p className="muted small">
        {facts.map((fact, index) => (
          // (The facts of one row never change places.)
          <span key={index}>
            {index > 0 && DOT}
            {fact}
          </span>
        ))}
      </p>
      <p className="muted small">
        {quoteDateWords(quote, today)}
        {quote.validUntil && (
          <>
            {DOT}
            {QUOTE_LABELS.validUntil} {formatDateKeyShort(quote.validUntil, today)}
          </>
        )}
      </p>
    </RecordRow>
  );
}
