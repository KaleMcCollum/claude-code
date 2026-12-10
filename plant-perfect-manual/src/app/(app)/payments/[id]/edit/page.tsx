import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PaymentForm } from "@/components/records/PaymentForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { PAID_TO_TYPED, loadPayment } from "@/lib/payments";
import { listQuoteChoices } from "@/lib/quotes";
import { canEditRecord } from "@/lib/records";
import { listVendorChoices } from "@/lib/vendors";

export const metadata: Metadata = { title: "Edit payment" };

/**
 * Changing a payment. `canEditRecord` decides who gets the form: someone
 * who may manage records, for a payment that has not been removed. Anyone
 * else is sent to the payment's page. (The form's "Save changes" asks the
 * same before it has this page drawn again in place, see `redrawFormPage`.)
 *
 * The form is handed `seen`, the time the payment was last changed as this
 * page read it, and the vendors and quotes there are now. A vendor or a
 * quote that has been removed since the payment was made stays offered as
 * the payment's current choice (its name then ends in "(removed)"), and
 * saving leaves it.
 */
export default async function EditPaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const data = await asUser(user.id, async (tx) => {
    const payment = await loadPayment(tx, id);
    return payment ? { payment, vendors: await listVendorChoices(tx), quotes: await listQuoteChoices(tx) } : null;
  });
  if (!data) notFound();
  const { payment, vendors, quotes } = data;
  if (!canEditRecord(user, payment)) redirect(`/payments/${payment.id}`);
  const { paidTo } = payment;

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={`/payments/${payment.id}`}>Back to the payment</Link>
        </nav>
        <h1>Edit payment</h1>
      </div>
      <PaymentForm
        mode="edit"
        paymentId={payment.id}
        seen={payment.updatedAt.toISOString()}
        vendors={vendors}
        currentVendor={paidTo.kind === "vendor" ? { id: paidTo.id, label: paidTo.label } : null}
        quotes={quotes}
        currentQuote={payment.quote ? { id: payment.quote.id, label: payment.quote.label } : null}
        initial={{
          paidOn: payment.paidOn,
          paidTo: paidTo.kind === "vendor" ? paidTo.id : PAID_TO_TYPED,
          typedName: paidTo.kind === "typed" ? paidTo.label : "",
          amount: payment.amount,
          method: payment.method,
          purpose: payment.purpose,
          businessTag: payment.businessTag,
          quoteId: payment.quote?.id ?? "",
        }}
      />
    </>
  );
}
