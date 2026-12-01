import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { OrderForm } from "@/components/records/OrderForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS } from "@/lib/records";
import { listVendorChoices } from "@/lib/vendors";

export const metadata: Metadata = { title: "New order deadline" };

/**
 * Adding an order deadline. Only someone who may manage records (an
 * Owner) gets the form; anyone else is sent to the list. (The form's
 * button asks the same before it has this page drawn again in place:
 * `newFormStillShown` in the order actions.)
 *
 * The form is handed the vendors there are right now. When a press is
 * refused this page is drawn again, so the vendor box always shows the
 * vendors as they are, while the form keeps everything typed.
 */
export default async function NewOrderPage() {
  const user = await requireUser();
  if (!can(user, "manage_records")) redirect("/orders");
  const vendors = await asUser(user.id, (tx) => listVendorChoices(tx));

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/orders">{RECORDS_KIND_LABELS.orders}</Link>
        </nav>
        <h1>New order deadline</h1>
      </div>
      <OrderForm mode="new" vendors={vendors} />
    </>
  );
}
