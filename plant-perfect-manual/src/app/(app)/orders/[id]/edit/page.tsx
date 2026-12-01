import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { OrderForm } from "@/components/records/OrderForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { loadOrder } from "@/lib/orders";
import { canEditRecord } from "@/lib/records";
import { centralDateKey } from "@/lib/time";
import { listVendorChoices } from "@/lib/vendors";

export const metadata: Metadata = { title: "Edit order deadline" };

/**
 * Changing an order deadline. `canEditRecord` decides who gets the form:
 * someone who may manage records, for a record that has not been removed.
 * Anyone else is sent to the record's page. (The form's "Save changes"
 * asks the same before it has this page drawn again in place, see
 * `redrawFormPage`.)
 *
 * The form is handed `seen`, the time the record was last changed as this
 * page read it, and the vendors there are now. A vendor that has been
 * removed since the order was made stays offered as the order's current
 * choice (its name then ends in "(removed)"), and saving leaves it.
 */
export default async function EditOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const data = await asUser(user.id, async (tx) => {
    const order = await loadOrder(tx, id, centralDateKey());
    return order ? { order, vendors: await listVendorChoices(tx) } : null;
  });
  if (!data) notFound();
  const { order, vendors } = data;
  if (!canEditRecord(user, order)) redirect(`/orders/${order.id}`);

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={`/orders/${order.id}`}>Back to the order deadline</Link>
        </nav>
        <h1>Edit order deadline</h1>
      </div>
      <OrderForm
        mode="edit"
        orderId={order.id}
        seen={order.updatedAt.toISOString()}
        vendors={vendors}
        currentVendor={{ id: order.vendor.id, label: order.vendor.label }}
        initial={{
          vendorId: order.vendor.id,
          what: order.what,
          dueDate: order.dueDate,
          status: order.status,
          businessTag: order.businessTag,
          notes: order.notes,
        }}
      />
    </>
  );
}
