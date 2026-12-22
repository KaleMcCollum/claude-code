import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ActionButton } from "@/components/decisions/ActionButton";
import { Fact, Facts, HistoryLine } from "@/components/records/RecordFacts";
import { RecordFiles } from "@/components/records/RecordFiles";
import { RemoveButton } from "@/components/records/RemoveButton";
import { toAttachedFiles } from "@/components/records/attached";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { listAttachments, listDocumentChoices } from "@/lib/documents";
import { NO_QUOTE_CHOICE, PAYMENT_LABELS, PAYMENT_METHOD_LABELS, loadPayment, paymentTitle } from "@/lib/payments";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS, canEditRecord, historyLine, removedLine } from "@/lib/records";
import { formatDateKey } from "@/lib/time";
import { removePaymentAction, restorePaymentAction } from "../actions";

type PageProps = { params: Promise<{ id: string }> };

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  return asUser(user.id, async (tx) => {
    const payment = await loadPayment(tx, id);
    if (!payment) return null;
    // The files that were added to it (the receipt).
    return {
      user,
      payment,
      files: toAttachedFiles(await listAttachments(tx, "payment", payment.id)),
      // What "Choose from Documents" offers, for someone who may add files to it.
      choices: canEditRecord(user, payment) ? await listDocumentChoices(tx, "payment", payment.id) : [],
    };
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? `Payment of ${paymentTitle(data.payment)}` : "Payment not found" };
}

/**
 * One payment: the day it was paid, who was paid (a link to the vendor, or
 * the name that was typed for someone who is not a vendor), the amount,
 * how it was paid, what for, the business, and the quote it pays (a link
 * to the quote); then who added and last changed it, and its files (the
 * receipt). Owners get Edit, Remove and "Add file". A removed payment
 * still opens, says that it was removed and is no longer counted, and
 * offers Restore to Owners.
 */
export default async function PaymentPage({ params }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, payment, files, choices } = data;
  const canManage = can(user, "manage_records");
  const canChange = canEditRecord(user, payment);
  const removed = removedLine(payment, "time");

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/payments">{RECORDS_KIND_LABELS.payments}</Link>
        </nav>
        <h1>{paymentTitle(payment)}</h1>
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>
            {removed}. This payment is hidden from the list and is not counted in any total. Nothing was
            deleted.
          </p>
          {canManage && <ActionButton label="Restore" action={restorePaymentAction.bind(null, payment.id)} />}
        </div>
      )}

      <Facts>
        <Fact label={PAYMENT_LABELS.paidOn}>{formatDateKey(payment.paidOn)}</Fact>
        <Fact label={PAYMENT_LABELS.paidTo}>
          {payment.paidTo.kind === "vendor" ? (
            <Link href={`/vendors/${payment.paidTo.id}`}>{payment.paidTo.label}</Link>
          ) : (
            payment.paidTo.label
          )}
        </Fact>
        <Fact label={PAYMENT_LABELS.amount}>{payment.amount}</Fact>
        <Fact label={PAYMENT_LABELS.method}>{PAYMENT_METHOD_LABELS[payment.method]}</Fact>
        <Fact label={PAYMENT_LABELS.purpose}>{payment.purpose}</Fact>
        <Fact label={PAYMENT_LABELS.businessTag}>{BUSINESS_LABELS[payment.businessTag]}</Fact>
        <Fact label={PAYMENT_LABELS.quote} empty={NO_QUOTE_CHOICE}>
          {payment.quote && <Link href={`/quotes/${payment.quote.id}`}>{payment.quote.label}</Link>}
        </Fact>
      </Facts>
      <HistoryLine lines={[historyLine(payment.history)]} />

      {canChange && (
        <div className="actions record-actions">
          <Link className="btn" href={`/payments/${payment.id}/edit`}>
            Edit
          </Link>
          <RemoveButton
            question="Remove this payment? It is hidden, not deleted, and no longer counted in the totals. It can be restored from the list of payments."
            yes="Remove payment"
            action={removePaymentAction.bind(null, payment.id)}
          />
        </div>
      )}

      <RecordFiles
        kind="payment"
        recordId={payment.id}
        files={files}
        canAdd={canChange}
        canTakeOff={canChange}
        choices={choices}
      />
    </article>
  );
}
