import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { toSectionOptions } from "@/components/notes/data";
import { QuoteForm } from "@/components/records/QuoteForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { listProjectNames, loadQuote } from "@/lib/quotes";
import { canEditRecord } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { listVendorChoices } from "@/lib/vendors";

export const metadata: Metadata = { title: "Edit quote" };

/**
 * Changing a quote. `canEditRecord` decides who gets the form: someone who
 * may manage records, for a quote that has not been removed. Anyone else
 * is sent to the quote's page. (The form's "Save changes" asks the same
 * before it has this page drawn again in place, see `redrawFormPage`.)
 *
 * The form is handed `seen`, the time the quote was last changed as this
 * page read it, and the vendors, sections and project names there are now.
 * A vendor that has been removed since the quote was made, and a section
 * that has been archived since, stay offered as the quote's current choice
 * (named "(removed)" and "(archived)" by the rules), and saving leaves them.
 */
export default async function EditQuotePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const data = await asUser(user.id, async (tx) => {
    const quote = await loadQuote(tx, id);
    if (!quote) return null;
    return {
      quote,
      vendors: await listVendorChoices(tx),
      sections: toSectionOptions(await loadTree(tx)),
      projects: await listProjectNames(tx),
    };
  });
  if (!data) notFound();
  const { quote, vendors, sections, projects } = data;
  if (!canEditRecord(user, quote)) redirect(`/quotes/${quote.id}`);

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={`/quotes/${quote.id}`}>Back to the quote</Link>
        </nav>
        <h1>Edit quote</h1>
      </div>
      <QuoteForm
        mode="edit"
        quoteId={quote.id}
        seen={quote.updatedAt.toISOString()}
        vendors={vendors}
        currentVendor={{ id: quote.vendor.id, label: quote.vendor.label }}
        sections={sections}
        currentSection={quote.section ? { id: quote.section.id, label: quote.section.label } : null}
        projects={projects}
        initial={{
          project: quote.project,
          vendorId: quote.vendor.id,
          amount: quote.amount ?? "",
          receivedOn: quote.receivedOn,
          validUntil: quote.validUntil,
          workDate: quote.workDate,
          status: quote.status,
          businessTag: quote.businessTag,
          sectionId: quote.section?.id ?? "",
          notes: quote.notes,
        }}
      />
    </>
  );
}
