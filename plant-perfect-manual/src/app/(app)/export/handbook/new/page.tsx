import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { HandbookForm } from "@/components/export/HandbookForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { HANDBOOK_LABELS, HANDBOOK_TITLE_START, listPartChoices } from "@/lib/handbooks";
import { can } from "@/lib/permissions";
import { partOptions } from "../parts";

export const metadata: Metadata = { title: "New handbook" };

/**
 * A new handbook: its title and which sections it has, in which order.
 * Owners only; anyone else is sent to the Export page. (The form's button
 * asks the same before it has this page drawn again in place.)
 */
export default async function NewHandbookPage() {
  const user = await requireUser();
  if (!can(user, "handbook")) redirect("/export");
  const choices = await asUser(user.id, (tx) => listPartChoices(tx));

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/export/handbook">Employee handbook</Link>
        </nav>
        <h1>New handbook</h1>
      </div>
      <HandbookForm
        mode="new"
        labels={HANDBOOK_LABELS}
        initial={{ title: HANDBOOK_TITLE_START, subtitle: "", sectionIds: [] }}
        options={partOptions(choices)}
        gone={[]}
      />
    </>
  );
}
