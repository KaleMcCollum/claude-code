import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { RichText } from "@/components/RichText";
import { ActionButton } from "@/components/decisions/ActionButton";
import { PaymentRow } from "@/components/records/PaymentRow";
import { CompareLink } from "@/components/records/QuoteRow";
import { OnTimeline } from "@/components/records/OnTimeline";
import { Fact, Facts, HistoryLine } from "@/components/records/RecordFacts";
import { RecordFiles } from "@/components/records/RecordFiles";
import { ListCut, RecordList } from "@/components/records/RecordList";
import { RemoveButton } from "@/components/records/RemoveButton";
import { StatusSelect } from "@/components/records/StatusSelect";
import { toAttachedFiles } from "@/components/records/attached";
import { ADD_LABELS } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { listAttachments, listDocumentChoices } from "@/lib/documents";
import { milestonesTiedTo } from "@/lib/milestones";
import { listPaymentsOfQuote } from "@/lib/payments";
import { can } from "@/lib/permissions";
import { QUOTE_LABELS, QUOTE_STATUSES, QUOTE_STATUS_LABELS, loadQuote } from "@/lib/quotes";
import {
  NO_SECTION_CHOICE,
  RECORDS_KIND_LABELS,
  canEditRecord,
  historyLine,
  removedLine,
  statusSetLine,
} from "@/lib/records";
import { centralDateKey, formatDateKey } from "@/lib/time";
import { removeQuoteAction, restoreQuoteAction, setQuoteStatusAction } from "../actions";

type PageProps = { params: Promise<{ id: string }> };

const STATUS_OPTIONS = QUOTE_STATUSES.map((status) => ({ value: status, text: QUOTE_STATUS_LABELS[status] }));

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  return asUser(user.id, async (tx) => {
    const quote = await loadQuote(tx, id);
    if (!quote) return null;
    return {
      user,
      quote,
      payments: await listPaymentsOfQuote(tx, quote.id),
      // The milestones of the timeline that are tied to it stand at its work date.
      milestones: await milestonesTiedTo(tx, "quote", quote.id),
      // The files that were added to it (the quote itself as a PDF, a photo of it).
      files: toAttachedFiles(await listAttachments(tx, "quote", quote.id)),
      // What "Choose from Documents" offers, for someone who may add files to it.
      choices: canEditRecord(user, quote) ? await listDocumentChoices(tx, "quote", quote.id) : [],
    };
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? data.quote.project : "Quote not found" };
}

/**
 * One quote: what project it is for, who gave it (a link to the vendor),
 * the amount, its three dates, its status, the business, the manual
 * section it is linked to and its notes; who added and last changed it and
 * who set its status; then its files; then the payments made for it, and
 * what they add up to. An Owner sets the status right here (a plain word:
 * "Approved" is no approval of official text), and gets Edit, Remove, "Add
 * payment" and "Add file". A removed quote still opens, says that it was
 * removed, and offers Restore to Owners.
 */
export default async function QuotePage({ params }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, quote, payments, milestones, files, choices } = data;
  const today = centralDateKey();
  const canManage = can(user, "manage_records");
  const canChange = canEditRecord(user, quote);
  const removed = removedLine(quote, "time");

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/quotes">{RECORDS_KIND_LABELS.quotes}</Link>
        </nav>
        <h1>{quote.project}</h1>
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>
            {removed}. This quote is hidden from the list and can no longer be chosen on a payment. Nothing
            was deleted.
          </p>
          {canManage && <ActionButton label="Restore" action={restoreQuoteAction.bind(null, quote.id)} />}
        </div>
      )}

      {quote.sameProject >= 2 && (
        <p className="record-compare">
          There are {quote.sameProject} quotes for this project. <CompareLink quote={quote} />
        </p>
      )}

      <Facts>
        <Fact label={QUOTE_LABELS.vendor}>
          <Link href={`/vendors/${quote.vendor.id}`}>{quote.vendor.label}</Link>
        </Fact>
        <Fact label={QUOTE_LABELS.amount}>{quote.amount}</Fact>
        <Fact label={QUOTE_LABELS.receivedOn}>{quote.receivedOn && formatDateKey(quote.receivedOn)}</Fact>
        <Fact label={QUOTE_LABELS.validUntil}>{quote.validUntil && formatDateKey(quote.validUntil)}</Fact>
        <Fact label={QUOTE_LABELS.workDate}>{quote.workDate && formatDateKey(quote.workDate)}</Fact>
        <Fact label={QUOTE_LABELS.status}>
          {canChange ? (
            <StatusSelect
              label={QUOTE_LABELS.status}
              value={quote.status}
              options={STATUS_OPTIONS}
              action={setQuoteStatusAction.bind(null, quote.id)}
            />
          ) : (
            QUOTE_STATUS_LABELS[quote.status]
          )}
        </Fact>
        <Fact label={QUOTE_LABELS.businessTag}>{BUSINESS_LABELS[quote.businessTag]}</Fact>
        <Fact label={QUOTE_LABELS.section} empty={NO_SECTION_CHOICE}>
          {quote.section &&
            // A section that is no longer in use is named, without a link.
            (quote.section.archived ? (
              quote.section.label
            ) : (
              <Link href={`/sections/${quote.section.id}`}>{quote.section.label}</Link>
            ))}
        </Fact>
        <Fact label={QUOTE_LABELS.notes}>{quote.notes && <RichText doc={quote.notes} />}</Fact>
        <OnTimeline milestones={milestones} />
      </Facts>
      <HistoryLine lines={[historyLine(quote.history), statusSetLine(quote, quote.history)]} />

      {canChange && (
        <div className="actions record-actions">
          <Link className="btn" href={`/quotes/${quote.id}/edit`}>
            Edit
          </Link>
          <RemoveButton
            question="Remove this quote? It is hidden, not deleted, and can be restored from the list of quotes. Payments made for it still name it, with (removed) after the name."
            yes="Remove quote"
            action={removeQuoteAction.bind(null, quote.id)}
          />
        </div>
      )}

      {/* The files stand before the payments: "Add file" then stays where it is however many payments there are. */}
      <RecordFiles
        kind="quote"
        recordId={quote.id}
        files={files}
        canAdd={canChange}
        canTakeOff={canChange}
        choices={choices}
      />

      <section className="block" aria-labelledby="quote-payments-heading">
        <div className="block-head">
          <h2 id="quote-payments-heading">
            {RECORDS_KIND_LABELS.payments} ({payments.count})
          </h2>
          {canChange && (
            <div className="block-actions">
              <Link className="tap-link" href={`/payments/new?quote=${quote.id}`}>
                {ADD_LABELS.payments}
              </Link>
            </div>
          )}
        </div>
        {payments.count === 0 ? (
          <p className="muted">No payments have been recorded for this quote.</p>
        ) : (
          <>
            <RecordList label={`${RECORDS_KIND_LABELS.payments} for this quote`}>
              {payments.rows.map((payment) => (
                <PaymentRow key={payment.id} payment={payment} today={today} hideQuote />
              ))}
            </RecordList>
            {payments.more && (
              <ListCut shown={payments.rows.length} rest="The total below counts every payment for this quote." />
            )}
            {/* Worked out by the database over every payment for this quote, not from the rows above. */}
            <p className="record-sum">
              Total paid for this quote: <strong>{payments.total}</strong>
            </p>
          </>
        )}
      </section>
    </article>
  );
}
