import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { ActionButton } from "@/components/decisions/ActionButton";
import { AddressChoices } from "@/components/records/AddressChoices";
import { QuoteRow } from "@/components/records/QuoteRow";
import { ListCut, RecordList, RecordRow, RemovedFold } from "@/components/records/RecordList";
import { StatusSelect } from "@/components/records/StatusSelect";
import { ADD_LABELS, DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { can } from "@/lib/permissions";
import {
  QUOTE_LIST_ORDER,
  QUOTE_ORDERS,
  QUOTE_ORDER_LABELS,
  QUOTE_STATUSES,
  QUOTE_STATUS_LABELS,
  type QuoteOrder,
  isQuoteOrder,
  isQuoteStatus,
  listQuotes,
  listRemovedQuotes,
  quoteListWords,
} from "@/lib/quotes";
import { RECORDS_KIND_LABELS, homeSection, loadRecordsHomes, removedLine } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { centralDateKey } from "@/lib/time";
import { restoreQuoteAction, setQuoteStatusAction } from "./actions";

export const metadata: Metadata = { title: RECORDS_KIND_LABELS.quotes };

type Params = { [key: string]: string | string[] | undefined };

function one(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

const STATUS_OPTIONS = QUOTE_STATUSES.map((status) => ({ value: status, text: QUOTE_STATUS_LABELS[status] }));

/** The list's address with its order and its filters in it. (The usual order is left out.) */
function listHref(order: QuoteOrder, business: string | null, status: string | null): string {
  const query = new URLSearchParams();
  if (business) query.set("business", business);
  if (status) query.set("status", status);
  if (order !== QUOTE_LIST_ORDER) query.set("order", order);
  const text = query.toString();
  return `/quotes${text ? `?${text}` : ""}`;
}

/**
 * Quotes, by the date received (the newest first) or, when the address
 * says so, by price (the lowest amount first). Each row names the project,
 * who gave the quote, the amount, the business and its dates. A project
 * with two or more quotes has "Compare (n)" beside each of them. The
 * order and the business and status filters live in the address. An Owner
 * changes a status right in its row (choose, and it is saved: two taps on
 * a phone), adds, and gets a folded list of removed quotes at the foot;
 * Advisors read, amounts included, and see each status as a word.
 */
export default async function QuotesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const params = await searchParams;
  const today = centralDateKey();
  // Only a filter value that is real is kept. (A quote tagged Both shows under either business.)
  const wanted = one(params.business);
  const business = wanted === "garden_center" || wanted === "coffee_shop" ? wanted : null;
  const asked = one(params.status);
  const status = isQuoteStatus(asked) ? asked : null;
  const filtering = business !== null || status !== null;
  const wantedOrder = one(params.order);
  const order = isQuoteOrder(wantedOrder) ? wantedOrder : QUOTE_LIST_ORDER;
  const canManage = can(user, "manage_records");
  const { list, removed, home } = await asUser(user.id, async (tx) => ({
    list: await listQuotes(tx, { business, status, order }),
    // Only Owners can remove and restore, so only they see what was removed.
    removed: canManage ? await listRemovedQuotes(tx) : [],
    // The manual section this list belongs to, while it is among the sections in use.
    home: homeSection(await loadRecordsHomes(tx), await loadTree(tx), "quotes"),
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
        <h1>{RECORDS_KIND_LABELS.quotes}</h1>
        <p className="meta">
          {quoteListWords(order)}
          {/* The status boxes have no Save button of their own. */}
          {canManage && " Choosing another status in a row saves it right away."}
        </p>
      </div>

      {canManage && (
        <div className="row">
          <Link className="btn btn-primary" href="/quotes/new">
            {ADD_LABELS.quotes}
          </Link>
        </div>
      )}

      {(list.rows.length > 0 || filtering) && (
        <details className="filters-plain" open={filtering}>
          <summary>Filters{filtering ? " (in use)" : ""}</summary>
          {/* A new set of filters (or Clear) starts the boxes again from what is in use. */}
          <Form key={`${business ?? "any"}-${status ?? "any"}`} action="/quotes">
            {/* The filters keep the order the list is in. */}
            {order !== QUOTE_LIST_ORDER && <input type="hidden" name="order" value={order} />}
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
                <span>Status</span>
                <select className="select" name="status" defaultValue={status ?? ""}>
                  <option value="">Any</option>
                  {QUOTE_STATUSES.map((choice) => (
                    <option key={choice} value={choice}>
                      {QUOTE_STATUS_LABELS[choice]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row">
              <button type="submit" className="btn">
                Apply
              </button>
              <Link className="tap-link" href={listHref(order, null, null)}>
                Clear
              </Link>
            </div>
          </Form>
        </details>
      )}

      {list.rows.length > 0 && (
        <AddressChoices
          label="Order of the quotes"
          groups={[
            {
              name: "Order by",
              choices: QUOTE_ORDERS.map((choice) => ({
                text: QUOTE_ORDER_LABELS[choice],
                href: listHref(choice, business, status),
                current: choice === order,
              })),
            },
          ]}
        />
      )}

      {list.rows.length === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          {filtering ? "No quotes match these filters." : "No quotes yet."}
        </p>
      ) : (
        <div>
          <RecordList label={RECORDS_KIND_LABELS.quotes}>
            {list.rows.map((quote) => (
              <QuoteRow
                key={quote.id}
                quote={quote}
                today={today}
                statusBox={
                  canManage && (
                    <StatusSelect
                      // (Several quotes can be for one project: the vendor says which one this is.)
                      label={`Status of ${quote.project} (${quote.vendor.label})`}
                      value={quote.status}
                      options={STATUS_OPTIONS}
                      action={setQuoteStatusAction.bind(null, quote.id)}
                    />
                  )
                }
              />
            ))}
          </RecordList>
        </div>
      )}
      {list.more && <ListCut shown={list.rows.length} rest="Use the filters to find the others." />}

      <RemovedFold count={removed.length} things="quotes">
        <RecordList label="Removed quotes">
          {removed.map((quote) => (
            <RecordRow
              key={quote.id}
              href={`/quotes/${quote.id}`}
              title={quote.project}
              side={
                <ActionButton
                  label="Restore"
                  ariaLabel={`Restore ${quote.project} (${quote.vendor.label})`}
                  action={restoreQuoteAction.bind(null, quote.id)}
                />
              }
            >
              <p className="muted small">
                {quote.vendor.label}
                {DOT}
                {removedLine(quote)}
              </p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
