import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { MilestoneForm } from "@/components/records/MilestoneForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { listTieChoices } from "@/lib/milestones";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS } from "@/lib/records";
import { listAssignable } from "@/lib/users";

export const metadata: Metadata = { title: "New milestone" };

/**
 * Adding a milestone to the opening timeline. Only someone who may manage
 * records (an Owner) gets the form; anyone else is sent to the timeline.
 * (The form's button asks the same before it has this page drawn again in
 * place: `newFormStillShown` in the timeline actions.)
 *
 * The form is handed the people and the records there are right now. When
 * a press is refused this page is drawn again, so both boxes always show
 * what can be chosen, while the form keeps everything typed.
 */
export default async function NewMilestonePage() {
  const user = await requireUser();
  if (!can(user, "manage_records")) redirect("/timeline");
  const { people, ties } = await asUser(user.id, async (tx) => ({
    people: await listAssignable(tx),
    ties: await listTieChoices(tx),
  }));

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/timeline">{RECORDS_KIND_LABELS.timeline}</Link>
        </nav>
        <h1>New milestone</h1>
      </div>
      <MilestoneForm mode="new" people={people.map((person) => ({ id: person.id, label: person.name }))} ties={ties} />
    </>
  );
}
