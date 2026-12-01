import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { VendorForm } from "@/components/records/VendorForm";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS } from "@/lib/records";

export const metadata: Metadata = { title: "New vendor" };

/**
 * Adding a vendor. Only someone who may manage records (an Owner) gets the
 * form; anyone else is sent to the list. (The form's button asks the same
 * before it has this page drawn again in place: `newFormStillShown` in the
 * vendor actions.)
 */
export default async function NewVendorPage() {
  const user = await requireUser();
  if (!can(user, "manage_records")) redirect("/vendors");

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/vendors">{RECORDS_KIND_LABELS.vendors}</Link>
        </nav>
        <h1>New vendor</h1>
      </div>
      <VendorForm mode="new" />
    </>
  );
}
