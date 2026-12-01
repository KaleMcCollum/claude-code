import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/decisions/ActionButton";
import { OrderRow } from "@/components/records/OrderRow";
import { ListCut, RecordList, RecordRow, RecordsFold, RemovedFold } from "@/components/records/RecordList";
import { StatusSelect } from "@/components/records/StatusSelect";
import { ADD_LABELS, DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import {
  ORDER_STATUSES,
  ORDER_STATUS_LABELS,
  type OrderView,
  listConfirmedOrders,
  listOrders,
  listRemovedOrders,
} from "@/lib/orders";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS, homeSection, loadRecordsHomes, removedLine } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { centralDateKey } from "@/lib/time";
import { restoreOrderAction, setOrderStatusAction } from "./actions";

export const metadata: Metadata = { title: RECORDS_KIND_LABELS.orders };

const STATUS_OPTIONS = ORDER_STATUSES.map((status) => ({ value: status, text: ORDER_STATUS_LABELS[status] }));

/**
 * Order deadlines: what is not Confirmed yet, the overdue ones first
 * (Not started, and the date has passed) and named so in words, then the
 * rest, soonest first. The Confirmed ones are folded away under the list.
 * An Owner changes a status right in its row (choose, and it is saved: two
 * taps on a phone) and gets a folded list of removed ones at the foot;
 * Advisors read the status as a word.
 */
export default async function OrdersPage() {
  const user = await requireUser();
  const today = centralDateKey();
  const canManage = can(user, "manage_records");
  const { list, confirmed, removed, home } = await asUser(user.id, async (tx) => ({
    list: await listOrders(tx, today),
    confirmed: await listConfirmedOrders(tx, today),
    // Only Owners can remove and restore, so only they see what was removed.
    removed: canManage ? await listRemovedOrders(tx, today) : [],
    // The manual section this list belongs to, while it is among the sections in use.
    home: homeSection(await loadRecordsHomes(tx), await loadTree(tx), "orders"),
  }));

  const row = (order: OrderView) => (
    <OrderRow
      key={order.id}
      order={order}
      today={today}
      showStatus={!canManage}
      side={
        canManage && (
          <StatusSelect
            label={`Status of ${order.what}`}
            value={order.status}
            options={STATUS_OPTIONS}
            action={setOrderStatusAction.bind(null, order.id)}
          />
        )
      }
    />
  );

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
        <h1>{RECORDS_KIND_LABELS.orders}</h1>
        <p className="meta">
          What is not confirmed yet: overdue first, then soonest first.
          {/* The status boxes have no Save button of their own. */}
          {canManage && " Choosing another status in a row saves it right away."}
        </p>
      </div>

      {canManage && (
        <div className="row">
          <Link className="btn btn-primary" href="/orders/new">
            {ADD_LABELS.orders}
          </Link>
        </div>
      )}

      {list.rows.length === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          {confirmed.rows.length > 0
            ? "No order deadlines are waiting. The confirmed ones are below."
            : "No order deadlines yet."}
        </p>
      ) : (
        <div style={{ marginTop: 16 }}>
          <RecordList label={RECORDS_KIND_LABELS.orders}>{list.rows.map(row)}</RecordList>
        </div>
      )}
      {list.more && <ListCut shown={list.rows.length} rest="The ones with later dates are not shown." />}

      {confirmed.rows.length > 0 && (
        <RecordsFold summary={`Confirmed (${confirmed.rows.length}${confirmed.more ? "+" : ""})`}>
          <RecordList label="Confirmed order deadlines">{confirmed.rows.map(row)}</RecordList>
          {confirmed.more && <ListCut shown={confirmed.rows.length} rest="Older ones are not shown." />}
        </RecordsFold>
      )}

      <RemovedFold count={removed.length} things="order deadlines">
        <RecordList label="Removed order deadlines">
          {removed.map((order) => (
            <RecordRow
              key={order.id}
              href={`/orders/${order.id}`}
              title={order.what}
              side={
                <ActionButton
                  label="Restore"
                  ariaLabel={`Restore ${order.what}`}
                  action={restoreOrderAction.bind(null, order.id)}
                />
              }
            >
              <p className="muted small">
                {order.vendor.label}
                {DOT}
                {removedLine(order)}
              </p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
