import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { VendorForm } from "@/components/records/VendorForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { canEditRecord } from "@/lib/records";
import { loadVendor } from "@/lib/vendors";

export const metadata: Metadata = { title: "Edit vendor" };

/**
 * Changing a vendor. `canEditRecord` decides who gets the form: someone
 * who may manage records, for a vendor that has not been removed. Anyone
 * else is sent to the vendor's page. (The form's "Save changes" asks the
 * same before it has this page drawn again in place, see `redrawFormPage`.)
 *
 * The form is handed `seen`, the time the vendor was last changed as this
 * page read it. It sends that back with Save changes, which is how the
 * app notices that someone else changed the vendor in the meantime.
 */
export default async function EditVendorPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const vendor = await asUser(user.id, (tx) => loadVendor(tx, id));
  if (!vendor) notFound();
  if (!canEditRecord(user, vendor)) redirect(`/vendors/${vendor.id}`);

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={`/vendors/${vendor.id}`}>Back to the vendor</Link>
        </nav>
        <h1>Edit vendor</h1>
      </div>
      <VendorForm
        mode="edit"
        vendorId={vendor.id}
        seen={vendor.updatedAt.toISOString()}
        initial={{
          name: vendor.name,
          company: vendor.company,
          phone: vendor.phone,
          email: vendor.email,
          handles: vendor.handles,
          businessTag: vendor.businessTag,
          lastContacted: vendor.lastContacted,
          notes: vendor.notes,
        }}
      />
    </>
  );
}
