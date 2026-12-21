import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PaymentForm } from "@/components/records/PaymentForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { newPaymentKey } from "@/lib/payments";
import { can } from "@/lib/permissions";
import { listQuoteChoices, loadQuote } from "@/lib/quotes";
import { RECORDS_KIND_LABELS } from "@/lib/records";
import { centralDateKey } from "@/lib/time";
import { listVendorChoices } from "@/lib/vendors";

export const metadata: Metadata = { title: "New payment" };

type Params = { [key: string]: string | string[] | undefined };

/**
 * Adding a payment. Only someone who may manage records (an Owner) gets
 * the form; anyone else is sent to the list. (The form's button asks the
 * same before it has this page drawn again in place: `newFormStillShown`
 * in the payment actions.)
 *
 * "Add payment" on a quote's page opens this page with that quote in the
 * address (`?quote=<id>`): the form then starts with the quote chosen,
 * with its vendor in "Paid to" (unless that vendor has been removed) and
 * with the quote's business. Each of them can be changed before saving.
 * "Paid on" starts at today (the US Central day).
 *
 * The form is handed the vendors and the quotes there are right now. When
 * a press is refused this page is drawn again, so those boxes always show
 * what there is, while the form keeps everything typed.
 *
 * The form is also handed a fresh key each time this page is drawn. It
 * sends the key back with "Add payment", and a press that arrives twice
 * (the first answer was lost on the way) is then one payment, not two.
 */
export default async function NewPaymentPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  if (!can(user, "manage_records")) redirect("/payments");
  const { quote: asked } = await searchParams;
  const { vendors, quotes, quote } = await asUser(user.id, async (tx) => {
    const forQuote = typeof asked === "string" ? await loadQuote(tx, asked) : null;
    return {
      vendors: await listVendorChoices(tx),
      quotes: await listQuoteChoices(tx),
      // A quote that is not there, or has been removed, starts nothing.
      quote: forQuote && !forQuote.removedAt ? forQuote : null,
    };
  });

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          {quote ? (
            <Link href={`/quotes/${quote.id}`}>Back to the quote</Link>
          ) : (
            <Link href="/payments">{RECORDS_KIND_LABELS.payments}</Link>
          )}
        </nav>
        <h1>New payment</h1>
      </div>
      <PaymentForm
        mode="new"
        addKey={newPaymentKey()}
        vendors={vendors}
        quotes={quotes}
        cancelHref={quote ? `/quotes/${quote.id}` : "/payments"}
        initial={{
          paidOn: centralDateKey(),
          ...(quote
            ? {
                quoteId: quote.id,
                paidTo: quote.vendor.removed ? "" : quote.vendor.id,
                businessTag: quote.businessTag,
              }
            : {}),
        }}
      />
    </>
  );
}
