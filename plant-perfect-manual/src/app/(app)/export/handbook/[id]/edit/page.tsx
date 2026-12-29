import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { HandbookForm } from "@/components/export/HandbookForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { HANDBOOK_LABELS, listPartChoices, loadHandbook } from "@/lib/handbooks";
import { can } from "@/lib/permissions";
import { goneParts, partOptions } from "../../parts";

export const metadata: Metadata = { title: "Edit handbook" };

/**
 * Changing a saved handbook. Owners only, and not for one that was
 * removed (restore it first): anyone else is sent on. The form is handed
 * `seen`, the time the handbook was last changed as this page read it; it
 * sends that back with Save, which is how the app notices that someone
 * else changed the handbook in the meantime.
 */
export default async function EditHandbookPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!can(user, "handbook")) redirect("/export");
  const { id } = await params;
  const { handbook, choices } = await asUser(user.id, async (tx) => ({ handbook: await loadHandbook(tx, id), choices: await listPartChoices(tx) }));
  if (!handbook) notFound();
  if (handbook.removedAt) redirect(`/export/handbook/${handbook.id}`);

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={`/export/handbook/${handbook.id}`}>Back to the handbook</Link>
        </nav>
        <h1>Edit handbook</h1>
      </div>
      <HandbookForm
        mode="edit"
        handbookId={handbook.id}
        seen={handbook.updatedAt.toISOString()}
        labels={HANDBOOK_LABELS}
        initial={{ title: handbook.title, subtitle: handbook.subtitle ?? "", sectionIds: handbook.parts.map((part) => part.sectionId) }}
        options={partOptions(choices)}
        gone={goneParts(handbook.parts)}
      />
    </>
  );
}
