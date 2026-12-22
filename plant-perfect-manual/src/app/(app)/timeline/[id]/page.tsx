import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ActionButton } from "@/components/decisions/ActionButton";
import { Fact, Facts, HistoryLine } from "@/components/records/RecordFacts";
import { RemoveButton } from "@/components/records/RemoveButton";
import { StatusSelect } from "@/components/records/StatusSelect";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import {
  MILESTONE_LABELS,
  MILESTONE_STATUSES,
  MILESTONE_STATUS_LABELS,
  TIMELINE_WORDS,
  loadMilestone,
  milestonePath,
} from "@/lib/milestones";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS, canEditRecord, historyLine, removedLine, statusSetLine } from "@/lib/records";
import { UNASSIGNED_CHOICE } from "@/lib/record-fields";
import { centralDateKey, formatDateKey } from "@/lib/time";
import { removeMilestoneAction, restoreMilestoneAction, setMilestoneStatusAction } from "../actions";

type PageProps = { params: Promise<{ id: string }> };

const STATUS_OPTIONS = MILESTONE_STATUSES.map((status) => ({ value: status, text: MILESTONE_STATUS_LABELS[status] }));

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  const milestone = await asUser(user.id, (tx) => loadMilestone(tx, id, centralDateKey()));
  return milestone ? { user, milestone } : null;
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? data.milestone.name : "Milestone not found" };
}

/**
 * One milestone of the opening timeline: its date, its status, the record
 * it is tied to and who it is given to. A tied milestone shows the date
 * and the status of its record, says where they come from, and links to
 * that record, where they are changed. An Owner sets the status of a
 * milestone that has one of its own right here, and gets Edit and Remove.
 * A removed one still opens, says so, and offers Restore to Owners.
 */
export default async function MilestonePage({ params }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, milestone } = data;
  const canManage = can(user, "manage_records");
  const canChange = canEditRecord(user, milestone);
  const removed = removedLine(milestone, "time");

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/timeline">{RECORDS_KIND_LABELS.timeline}</Link>
        </nav>
        <h1>{milestone.name}</h1>
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>{removed}. This milestone is hidden from the timeline and from Today. Nothing was deleted.</p>
          {canManage && <ActionButton label="Restore" action={restoreMilestoneAction.bind(null, milestone.id)} />}
        </div>
      )}

      {milestone.lateWords && <p className="record-flag record-head-flag">{milestone.lateWords}</p>}

      <Facts>
        <Fact label={MILESTONE_LABELS.targetDate} empty={TIMELINE_WORDS.noDate}>
          {milestone.date && formatDateKey(milestone.date)}
        </Fact>
        <Fact label={MILESTONE_LABELS.status} empty="None">
          {canChange && milestone.status ? (
            <StatusSelect
              label={MILESTONE_LABELS.status}
              value={milestone.status}
              options={STATUS_OPTIONS}
              action={setMilestoneStatusAction.bind(null, milestone.id)}
            />
          ) : (
            milestone.statusWords
          )}
        </Fact>
        <Fact label={MILESTONE_LABELS.tiedTo} empty="Nothing">
          {milestone.tie && (
            <>
              <Link href={milestone.tie.path}>{milestone.tie.label}</Link>
              {/* Where the date and the status above come from, or that the record was removed. */}
              <span className="milestone-tie-words muted small">{milestone.tieWords}</span>
            </>
          )}
        </Fact>
        <Fact label={MILESTONE_LABELS.assignedTo} empty={UNASSIGNED_CHOICE}>
          {milestone.assignedTo?.name}
        </Fact>
      </Facts>
      <HistoryLine lines={[historyLine(milestone.history), statusSetLine(milestone, milestone.history)]} />

      {canChange && (
        <div className="actions record-actions">
          <Link className="btn" href={`${milestonePath(milestone.id)}/edit`}>
            Edit
          </Link>
          <RemoveButton
            question="Remove this milestone? It is hidden, not deleted, and can be restored from the timeline. What it is tied to, if anything, is not touched."
            yes="Remove milestone"
            action={removeMilestoneAction.bind(null, milestone.id)}
          />
        </div>
      )}
    </article>
  );
}
