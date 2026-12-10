import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { ActionButton } from "@/components/decisions/ActionButton";
import { PaymentRow } from "@/components/records/PaymentRow";
import { ListCut, RecordList, RecordRow, RemovedFold } from "@/components/records/RecordList";
import { ADD_LABELS, DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import {
  PAYMENT_LABELS,
  RANGE_RUNS_BACKWARDS,
  dateRangeWords,
  listPayments,
  listRemovedPayments,
  paymentTitle,
  paymentTotals,
  readDateRange,
} from "@/lib/payments";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS, homeSection, loadRecordsHomes, removedLine } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { centralDateKey, formatDateKeyShort } from "@/lib/time";
import { restorePaymentAction } from "./actions";

export const metadata: Metadata = { title: RECORDS_KIND_LABELS.payments };

type Params = { [key: string]: string | string[] | undefined };

function one(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/**
 * The payments log, the newest payment date first, with the totals for
 * the chosen dates above it: four sums, Garden Center, Coffee Shop, Both
 * and All. The sums are worked out by the database over every payment in
 * those dates (`paymentTotals`), never from the rows on screen, and are
 * not narrowed by the business filter, which narrows the list only. The
 * filters live in the address. Owners add, and get a folded list of
 * removed payments at the foot; Advisors read, amounts included.
 */
export default async function PaymentsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const params = await searchParams;
  const today = centralDateKey();
  // Only a filter value that is real is kept. (A payment tagged Both shows under either business.)
  const wanted = one(params.business);
  const business = wanted === "garden_center" || wanted === "coffee_shop" ? wanted : null;
  const range = readDateRange(params.from, params.to);
  const filtering = business !== null || range.from !== null || range.to !== null;
  const canManage = can(user, "manage_records");
  const { list, totals, removed, home } = await asUser(user.id, async (tx) => ({
    list: await listPayments(tx, { business, from: range.from, to: range.to }),
    // The dates only: the sums are for both businesses whatever the list is narrowed to.
    totals: await paymentTotals(tx, { from: range.from, to: range.to }),
    // Only Owners can remove and restore, so only they see what was removed.
    removed: canManage ? await listRemovedPayments(tx) : [],
    // The manual section this list belongs to, while it is among the sections in use.
    home: homeSection(await loadRecordsHomes(tx), await loadTree(tx), "payments"),
  }));

  return (
    <>
      <div className="page-head">
        {home && (
          <nav className="crumbs" aria-label="Manual section">
            <Link href={`/sections/${home.id}`}>
              {home.number} {home.title}
            </Link>
          </nav>
        )}
        <h1>{RECORDS_KIND_LABELS.payments}</h1>
        <p className="meta">The newest payment date first.</p>
      </div>

      {canManage && (
        <div className="row">
          <Link className="btn btn-primary" href="/payments/new">
            {ADD_LABELS.payments}
          </Link>
        </div>
      )}

      {(list.rows.length > 0 || filtering) && (
        <details className="filters-plain" open={filtering}>
          <summary>Filters{filtering ? " (in use)" : ""}</summary>
          {/* A new set of filters (or Clear) starts the boxes again from what is in use. */}
          <Form key={`${business ?? "any"}-${range.from ?? ""}-${range.to ?? ""}`} action="/payments">
            <div className="filter-grid">
              <label className="field">
                <span>Business</span>
                <select className="select" name="business" defaultValue={business ?? ""}>
                  <option value="">Any</option>
                  <option value="garden_center">{BUSINESS_LABELS.garden_center}</option>
                  <option value="coffee_shop">{BUSINESS_LABELS.coffee_shop}</option>
                </select>
              </label>
              <label className="field">
                <span>From</span>
                <input className="input" type="date" name="from" defaultValue={range.from ?? ""} />
              </label>
              <label className="field">
                <span>To</span>
                <input className="input" type="date" name="to" defaultValue={range.to ?? ""} />
              </label>
            </div>
            <div className="row">
              <button type="submit" className="btn">
                Apply
              </button>
              <Link className="tap-link" href="/payments">
                Clear
              </Link>
            </div>
          </Form>
        </details>
      )}

      {range.backwards && <p className="notice payment-range-notice">{RANGE_RUNS_BACKWARDS}</p>}

      <section className="block payment-totals" aria-labelledby="payment-totals-heading">
        <h2 id="payment-totals-heading">Totals {dateRangeWords(range)}</h2>
        <dl className="totals">
          <div>
            <dt>{BUSINESS_LABELS.garden_center}</dt>
            <dd>{totals.gardenCenter}</dd>
          </div>
          <div>
            <dt>{BUSINESS_LABELS.coffee_shop}</dt>
            <dd>{totals.coffeeShop}</dd>
          </div>
          <div>
            <dt>{BUSINESS_LABELS.both}</dt>
            <dd>{totals.both}</dd>
          </div>
          <div className="totals-all">
            <dt>All</dt>
            <dd>{totals.all}</dd>
          </div>
        </dl>
        <p className="muted small totals-note">
          {totals.count === 0
            ? "No payments in these dates."
            : `Over ${totals.count} ${totals.count === 1 ? "payment" : "payments"}.`}{" "}
          A payment marked Both is counted under Both, not under either business. All is the three added up.
          {business && " The Business filter narrows the list below, not these totals."}
        </p>
      </section>

      {list.rows.length === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          {filtering ? "No payments match these filters." : "No payments yet."}
        </p>
      ) : (
        <div style={{ marginTop: 16 }}>
          <RecordList label={RECORDS_KIND_LABELS.payments}>
            {list.rows.map((payment) => (
              <PaymentRow key={payment.id} payment={payment} today={today} />
            ))}
          </RecordList>
        </div>
      )}
      {list.more && (
        <ListCut
          shown={list.rows.length}
          rest="Use the filters to find the others. The totals above still count every payment in the chosen dates."
        />
      )}

      <RemovedFold count={removed.length} things="payments">
        <RecordList label="Removed payments">
          {removed.map((payment) => (
            <RecordRow
              key={payment.id}
              href={`/payments/${payment.id}`}
              title={paymentTitle(payment)}
              side={
                <ActionButton
                  label="Restore"
                  ariaLabel={`Restore the payment of ${paymentTitle(payment)}, paid on ${formatDateKeyShort(payment.paidOn, today)}`}
                  action={restorePaymentAction.bind(null, payment.id)}
                />
              }
            >
              <p className="muted small">
                {PAYMENT_LABELS.paidOn} {formatDateKeyShort(payment.paidOn, today)}
                {DOT}
                {removedLine(payment)}
              </p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
