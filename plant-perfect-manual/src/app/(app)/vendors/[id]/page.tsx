import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { RichText } from "@/components/RichText";
import { ActionButton } from "@/components/decisions/ActionButton";
import { OrderRow } from "@/components/records/OrderRow";
import { PaymentRow } from "@/components/records/PaymentRow";
import { QuoteRow } from "@/components/records/QuoteRow";
import { Fact, Facts, HistoryLine } from "@/components/records/RecordFacts";
import { ListCut, RecordList } from "@/components/records/RecordList";
import { RemoveButton } from "@/components/records/RemoveButton";
import { VendorEmail, VendorPhone } from "@/components/records/VendorRow";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { listOrdersOfVendor } from "@/lib/orders";
import { listPaymentsOfVendor } from "@/lib/payments";
import { can } from "@/lib/permissions";
import { listQuotesOfVendor } from "@/lib/quotes";
import { RECORDS_KIND_LABELS, canEditRecord, historyLine, removedLine } from "@/lib/records";
import { centralDateKey, formatDateKey } from "@/lib/time";
import { VENDOR_LABELS, loadVendor } from "@/lib/vendors";
import { removeVendorAction, restoreVendorAction } from "../actions";

type PageProps = { params: Promise<{ id: string }> };

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  const today = centralDateKey();
  return asUser(user.id, async (tx) => {
    const vendor = await loadVendor(tx, id);
    if (!vendor) return null;
    return {
      user,
      today,
      vendor,
      quotes: await listQuotesOfVendor(tx, vendor.id),
      orders: await listOrdersOfVendor(tx, vendor.id, today),
      payments: await listPaymentsOfVendor(tx, vendor.id),
    };
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? data.vendor.label : "Vendor not found" };
}

/**
 * One vendor: its eight fields, who added it and who last changed it, and
 * what points at it: its quotes, its order deadlines and the payments made
 * to it, each kind in a part of its own and only when there is one. Owners
 * get Edit and Remove; a removed vendor's page still opens (records keep
 * their link to it), says that it was removed, and offers Restore to Owners.
 */
export default async function VendorPage({ params }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, today, vendor, quotes, orders, payments } = data;
  const canManage = can(user, "manage_records");
  const removed = removedLine(vendor, "time");

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/vendors">{RECORDS_KIND_LABELS.vendors}</Link>
        </nav>
        <h1>{vendor.label}</h1>
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>
            {removed}. This vendor is hidden from the list and can no longer be chosen on a form.
            Nothing was deleted.
          </p>
          {canManage && <ActionButton label="Restore" action={restoreVendorAction.bind(null, vendor.id)} />}
        </div>
      )}

      <Facts>
        <Fact label={VENDOR_LABELS.name}>{vendor.name}</Fact>
        <Fact label={VENDOR_LABELS.company}>{vendor.company}</Fact>
        <Fact label={VENDOR_LABELS.phone}>{vendor.phone && <VendorPhone vendor={vendor} />}</Fact>
        <Fact label={VENDOR_LABELS.email}>{vendor.email && <VendorEmail vendor={vendor} />}</Fact>
        <Fact label={VENDOR_LABELS.handles}>{vendor.handles}</Fact>
        <Fact label={VENDOR_LABELS.businessTag} empty="None">
          {vendor.businessTag && BUSINESS_LABELS[vendor.businessTag]}
        </Fact>
        <Fact label={VENDOR_LABELS.lastContacted}>
          {vendor.lastContacted && formatDateKey(vendor.lastContacted)}
        </Fact>
        <Fact label={VENDOR_LABELS.notes}>{vendor.notes && <RichText doc={vendor.notes} />}</Fact>
      </Facts>
      <HistoryLine lines={[historyLine(vendor.history)]} />

      {canEditRecord(user, vendor) && (
        <div className="actions record-actions">
          <Link className="btn" href={`/vendors/${vendor.id}/edit`}>
            Edit
          </Link>
          <RemoveButton
            question="Remove this vendor? It is hidden, not deleted, and can be restored from the list of vendors. What was recorded with this vendor still names it, with (removed) after the name."
            yes="Remove vendor"
            action={removeVendorAction.bind(null, vendor.id)}
          />
        </div>
      )}

      {quotes.rows.length > 0 && (
        <section className="block" aria-labelledby="vendor-quotes-heading">
          <div className="block-head">
            <h2 id="vendor-quotes-heading">
              {RECORDS_KIND_LABELS.quotes} ({quotes.rows.length}
              {quotes.more ? "+" : ""})
            </h2>
          </div>
          <RecordList label={`${RECORDS_KIND_LABELS.quotes} of this vendor`}>
            {quotes.rows.map((quote) => (
              <QuoteRow key={quote.id} quote={quote} today={today} hideVendor />
            ))}
          </RecordList>
          {quotes.more && <ListCut shown={quotes.rows.length} rest="Older ones are not shown." />}
        </section>
      )}

      {orders.length > 0 && (
        <section className="block" aria-labelledby="vendor-orders-heading">
          <div className="block-head">
            <h2 id="vendor-orders-heading">
              {RECORDS_KIND_LABELS.orders} ({orders.length})
            </h2>
          </div>
          <RecordList label={`${RECORDS_KIND_LABELS.orders} of this vendor`}>
            {orders.map((order) => (
              <OrderRow key={order.id} order={order} today={today} showStatus hideVendor />
            ))}
          </RecordList>
        </section>
      )}

      {payments.rows.length > 0 && (
        <section className="block" aria-labelledby="vendor-payments-heading">
          <div className="block-head">
            <h2 id="vendor-payments-heading">
              {RECORDS_KIND_LABELS.payments} ({payments.rows.length}
              {payments.more ? "+" : ""})
            </h2>
          </div>
          <RecordList label={`${RECORDS_KIND_LABELS.payments} to this vendor`}>
            {payments.rows.map((payment) => (
              <PaymentRow key={payment.id} payment={payment} today={today} />
            ))}
          </RecordList>
          {payments.more && <ListCut shown={payments.rows.length} rest="Older ones are not shown." />}
        </section>
      )}
    </article>
  );
}
