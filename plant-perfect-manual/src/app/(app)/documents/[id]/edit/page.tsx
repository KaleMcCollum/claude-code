import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { DocumentForm } from "@/components/records/DocumentForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { loadDocument } from "@/lib/documents";
import { can } from "@/lib/permissions";
import { canEditRecord } from "@/lib/records";

export const metadata: Metadata = { title: "Edit document" };

/**
 * Changing a document: its name and its business. `canEditRecord` decides
 * who gets the form: someone who may manage records, for a document that
 * has not been removed. Anyone else is sent to the document's page. (The
 * form's "Save changes" asks the same before it has this page drawn again
 * in place, see `redrawFormPage`.)
 *
 * The form is handed `seen`, the time the document was last changed as
 * this page read it. It sends that back with Save changes, which is how
 * the app notices that someone else changed the document in the meantime.
 */
export default async function EditDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const document = await asUser(user.id, (tx) => loadDocument(tx, id));
  // (A removed document's page is for people who may manage records only.)
  if (!document || (document.removedAt && !can(user, "manage_records"))) notFound();
  if (!canEditRecord(user, document)) redirect(document.path);

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={document.path}>Back to the document</Link>
        </nav>
        <h1>Edit document</h1>
      </div>
      <DocumentForm
        documentId={document.id}
        seen={document.updatedAt.toISOString()}
        initial={{ name: document.name, businessTag: document.businessTag }}
      />
    </>
  );
}
