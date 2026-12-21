import type { Metadata } from "next";
import Link from "next/link";
import { RichText } from "@/components/RichText";
import { AddressChoices } from "@/components/records/AddressChoices";
import { Fact, Facts } from "@/components/records/RecordFacts";
import { DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { attachmentsFor } from "@/lib/documents";
import {
  QUOTE_LABELS,
  QUOTE_ORDERS,
  QUOTE_ORDER_LABELS,
  QUOTE_STATUS_LABELS,
  type QuoteView,
  compareQuotes,
  compareWords,
  isQuoteOrder,
  quoteCompareOrderPath,
} from "@/lib/quotes";
import { NO_SECTION_CHOICE, RECORDS_KIND_LABELS } from "@/lib/records";
import { formatDateKey } from "@/lib/time";

export const metadata: Metadata = { title: "Compare quotes" };

type Params = { [key: string]: string | string[] | undefined };

/** How wide a quote's column is, in pixels, where there are more quotes than fit side by side. */
const COLUMN_WIDTH = 116;

/** A day, or the muted words for a date that was left empty. */
function day(value: string | null) {
  return value ? formatDateKey(value) : <span className="muted">Not filled in</span>;
}

/** The short facts, one row each: what the fact is called, and what it says for one quote. */
const ROWS: { name: string; says: (quote: QuoteView) => React.ReactNode }[] = [
  {
    name: QUOTE_LABELS.vendor,
    says: (quote) => <Link href={`/vendors/${quote.vendor.id}`}>{quote.vendor.label}</Link>,
  },
  { name: QUOTE_LABELS.amount, says: (quote) => quote.amount ?? <span className="muted">No amount yet</span> },
  { name: QUOTE_LABELS.receivedOn, says: (quote) => day(quote.receivedOn) },
  { name: QUOTE_LABELS.validUntil, says: (quote) => day(quote.validUntil) },
  { name: QUOTE_LABELS.workDate, says: (quote) => day(quote.workDate) },
  { name: QUOTE_LABELS.status, says: (quote) => QUOTE_STATUS_LABELS[quote.status] },
];

/**
 * The quotes for one project, side by side: one column per quote, the
 * lowest amount first (so the cheapest quote is the first column) or, when
 * the address says so, by date; and one row per short fact, with the fact's name
 * as a small line above its row (so no width is spent on a column of
 * names: three quotes fit on a phone). More than fit scroll inside the
 * table's own box, never the page. The long parts (business, linked
 * section, notes, files) follow below, quote by quote, each with a link to
 * the quote itself. Nothing can be changed here; everyone who can read may
 * open it.
 *
 * Which quotes are "for the same project" is decided by the rules
 * (`compareQuotes`): the same project text, capitals ignored.
 */
export default async function CompareQuotesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const { project, order: wantedOrder } = await searchParams;
  // (The address can hold anything; the rules read it.)
  const { comparison, files } = await asUser(user.id, async (tx) => {
    const compared = await compareQuotes(tx, project, { order: isQuoteOrder(wantedOrder) ? wantedOrder : null });
    return {
      comparison: compared,
      // The files added to each quote (the quote itself as a PDF, a photo of it).
      files: await attachmentsFor(
        tx,
        "quote",
        compared.quotes.map((quote) => quote.id),
      ),
    };
  });
  const quotes = comparison.quotes;
  const count = quotes.length;

  return (
    // (`record` lets a project name that is one long word wrap.)
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/quotes">{RECORDS_KIND_LABELS.quotes}</Link>
        </nav>
        <h1>{count > 0 ? comparison.project : "Compare quotes"}</h1>
        {count > 1 && <p className="meta">{compareWords(count, comparison.order)}</p>}
        {count === 1 && <p className="meta">This project has one quote, so there is nothing to compare it with yet.</p>}
      </header>

      {count === 0 ? (
        <p className="muted">
          There are no quotes for this project. They may have been removed, or the project given another name.
        </p>
      ) : (
        <>
          {count > 1 && (
            <AddressChoices
              label="Order of the quotes"
              groups={[
                {
                  name: "Order by",
                  choices: QUOTE_ORDERS.map((choice) => ({
                    text: QUOTE_ORDER_LABELS[choice],
                    href: quoteCompareOrderPath(comparison.project, choice),
                    current: choice === comparison.order,
                  })),
                },
              ]}
            />
          )}
          <div
            className="compare-box"
            role="region"
            aria-label="Quotes side by side"
            // With more quotes than fit, the box scrolls sideways: it must be reachable from the keyboard.
            tabIndex={count > 3 ? 0 : undefined}
          >
            {/* Up to three quotes share the width there is. From four on, each column keeps
                room for a date on one line, and the box scrolls where they no longer fit. */}
            <table className="compare" style={count > 3 ? { minWidth: `${count * COLUMN_WIDTH}px` } : undefined}>
              <tbody>
                {ROWS.map((row) => (
                  // (The name row and its values row belong together.)
                  <Rows key={row.name} name={row.name} quotes={quotes} says={row.says} />
                ))}
              </tbody>
            </table>
          </div>
          {comparison.more && (
            <p className="muted small record-list-note">
              This project has more quotes than are shown here. The first {count} are shown.
            </p>
          )}

          {quotes.map((quote) => (
            <section key={quote.id} className="block" aria-label={`The quote from ${quote.vendor.label}`}>
              <h2 className="compare-quote-name">
                {quote.vendor.label}
                {quote.amount && (
                  <>
                    {DOT}
                    {quote.amount}
                  </>
                )}
              </h2>
              <Facts>
                <Fact label={QUOTE_LABELS.businessTag}>{BUSINESS_LABELS[quote.businessTag]}</Fact>
                <Fact label={QUOTE_LABELS.section} empty={NO_SECTION_CHOICE}>
                  {quote.section &&
                    (quote.section.archived ? (
                      quote.section.label
                    ) : (
                      <Link href={`/sections/${quote.section.id}`}>{quote.section.label}</Link>
                    ))}
                </Fact>
                <Fact label={QUOTE_LABELS.notes}>{quote.notes && <RichText doc={quote.notes} />}</Fact>
                <Fact label="Files" empty="None">
                  {(files.get(quote.id) ?? []).length > 0 && (
                    <ul className="plain-list compare-files">
                      {(files.get(quote.id) ?? []).map((file) => (
                        <li key={file.linkId}>
                          <Link href={file.document.path}>{file.document.name}</Link>{" "}
                          <span className="muted small">
                            ({file.document.kindWords}, {file.document.sizeWords})
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Fact>
              </Facts>
              <p className="compare-open">
                {/* (Named after its vendor for screen readers: the same words repeat for every quote.) */}
                <Link
                  className="tap-link"
                  href={`/quotes/${quote.id}`}
                  aria-label={`Open this quote from ${quote.vendor.label}`}
                >
                  Open this quote
                </Link>
              </p>
            </section>
          ))}
        </>
      )}
    </article>
  );
}

/** One short fact: its name on a line of its own, then what each quote says, one cell per quote. */
function Rows({
  name,
  quotes,
  says,
}: {
  name: string;
  quotes: QuoteView[];
  says: (quote: QuoteView) => React.ReactNode;
}) {
  return (
    <>
      <tr className="compare-name">
        <th colSpan={quotes.length} scope="rowgroup">
          {/* Stays at the left edge while the quotes scroll sideways under it. */}
          <span>{name}</span>
        </th>
      </tr>
      <tr>
        {quotes.map((quote) => (
          <td key={quote.id}>{says(quote)}</td>
        ))}
      </tr>
    </>
  );
}
