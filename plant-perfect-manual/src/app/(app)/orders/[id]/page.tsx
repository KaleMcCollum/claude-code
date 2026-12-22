import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { RichText } from "@/components/RichText";
import { ActionButton } from "@/components/decisions/ActionButton";
import { OnTimeline } from "@/components/records/OnTimeline";
import { Fact, Facts, HistoryLine } from "@/components/records/RecordFacts";
import { RemoveButton } from "@/components/records/RemoveButton";
import { StatusSelect } from "@/components/records/StatusSelect";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { milestonesTiedTo } from "@/lib/milestones";
import { ORDER_LABELS, ORDER_STATUSES, ORDER_STATUS_LABELS, loadOrder } from "@/lib/orders";
import { can } from "@/lib/permissions";
import {
  RECORDS_KIND_LABELS,
  canEditRecord,
  historyLine,
  overdueWords,
  removedLine,
  statusSetLine,
} from "@/lib/records";
import { centralDateKey, formatDateKey } from "@/lib/time";
import { removeOrderAction, restoreOrderAction, setOrderStatusAction } from "../actions";

type PageProps = { params: Promise<{ id: string }> };

const STATUS_OPTIONS = ORDER_STATUSES.map((status) => ({ value: status, text: ORDER_STATUS_LABELS[status] }));

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  const today = centralDateKey();
  return asUser(user.id, async (tx) => {
    const order = await loadOrder(tx, id, today);
    // The milestones of the timeline that are tied to it take their date and status from it.
    return order ? { user, today, order, milestones: await milestonesTiedTo(tx, "order", order.id) } : null;
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? data.order.what : "Order deadline not found" };
}

/**
 * One order deadline: what is being ordered, from which vendor (a link to
 * the vendor), by when, its status, and who added and last changed it. An
 * Owner changes the status right here and gets Edit and Remove. A removed
 * one still opens, says that it was removed, and offers Restore to Owners.
 */
export default async function OrderPage({ params }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, today, order, milestones } = data;
  const canManage = can(user, "manage_records");
  const canChange = canEditRecord(user, order);
  const removed = removedLine(order, "time");

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/orders">{RECORDS_KIND_LABELS.orders}</Link>
        </nav>
        <h1>{order.what}</h1>
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>{removed}. This order deadline is hidden from the list. Nothing was deleted.</p>
          {canManage && <ActionButton label="Restore" action={restoreOrderAction.bind(null, order.id)} />}
        </div>
      )}

      {order.overdue && <p className="record-flag record-head-flag">{overdueWords(order.dueDate, today)}</p>}

      <Facts>
        <Fact label={ORDER_LABELS.vendor}>
          <Link href={`/vendors/${order.vendor.id}`}>{order.vendor.label}</Link>
        </Fact>
        <Fact label={ORDER_LABELS.dueDate}>{formatDateKey(order.dueDate)}</Fact>
        <Fact label={ORDER_LABELS.status}>
          {canChange ? (
            <StatusSelect
              label={ORDER_LABELS.status}
              value={order.status}
              options={STATUS_OPTIONS}
              action={setOrderStatusAction.bind(null, order.id)}
            />
          ) : (
            ORDER_STATUS_LABELS[order.status]
          )}
        </Fact>
        <Fact label={ORDER_LABELS.businessTag} empty="None">
          {order.businessTag && BUSINESS_LABELS[order.businessTag]}
        </Fact>
        <Fact label={ORDER_LABELS.notes}>{order.notes && <RichText doc={order.notes} />}</Fact>
        <OnTimeline milestones={milestones} />
      </Facts>
      <HistoryLine lines={[historyLine(order.history), statusSetLine(order, order.history)]} />

      {canChange && (
        <div className="actions record-actions">
          <Link className="btn" href={`/orders/${order.id}/edit`}>
            Edit
          </Link>
          <RemoveButton
            question="Remove this order deadline? It is hidden, not deleted, and can be restored from the list of order deadlines."
            yes="Remove order deadline"
            action={removeOrderAction.bind(null, order.id)}
          />
        </div>
      )}
    </article>
  );
}
