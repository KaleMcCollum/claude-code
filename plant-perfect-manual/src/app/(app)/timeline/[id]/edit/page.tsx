import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { MilestoneForm } from "@/components/records/MilestoneForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { listTieChoices, loadMilestone, milestonePath } from "@/lib/milestones";
import { canEditRecord } from "@/lib/records";
import { centralDateKey } from "@/lib/time";
import { listAssignable } from "@/lib/users";

export const metadata: Metadata = { title: "Edit milestone" };

/**
 * Changing a milestone. `canEditRecord` decides who gets the form: someone
 * who may manage records, for a milestone that has not been removed.
 * Anyone else is sent to the milestone's page. (The form's "Save changes"
 * asks the same before it has this page drawn again in place, see
 * `redrawFormPage`.)
 *
 * The form is handed `seen`, the time the milestone was last changed as
 * this page read it, and the people and records there are now. The record
 * it is tied to stays offered as its current choice also when that record
 * is done or was removed since, and saving leaves it. For a tied milestone
 * the date and status boxes start, should the person untie it, from the
 * record's own (`untieStart`).
 */
export default async function EditMilestonePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const data = await asUser(user.id, async (tx) => {
    const milestone = await loadMilestone(tx, id, centralDateKey());
    return milestone ? { milestone, people: await listAssignable(tx), ties: await listTieChoices(tx) } : null;
  });
  if (!data) notFound();
  const { milestone, people, ties } = data;
  if (!canEditRecord(user, milestone)) redirect(milestonePath(milestone.id));

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={milestonePath(milestone.id)}>Back to the milestone</Link>
        </nav>
        <h1>Edit milestone</h1>
      </div>
      <MilestoneForm
        mode="edit"
        milestoneId={milestone.id}
        seen={milestone.updatedAt.toISOString()}
        people={people.map((person) => ({ id: person.id, label: person.name }))}
        currentPerson={milestone.assignedTo ? { id: milestone.assignedTo.id, label: milestone.assignedTo.name } : null}
        ties={ties}
        currentTie={milestone.tie ? { value: milestone.tie.value, label: milestone.tie.label, words: milestone.tieWords } : null}
        initial={{
          name: milestone.name,
          assignedTo: milestone.assignedTo?.id ?? null,
          tiedTo: milestone.tie?.value ?? "",
          targetDate: milestone.targetDate ?? milestone.untieStart?.targetDate ?? null,
          status: milestone.status ?? milestone.untieStart?.status,
        }}
      />
    </>
  );
}
