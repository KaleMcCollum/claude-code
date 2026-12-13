import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/decisions/ActionButton";
import { AddressChoices } from "@/components/records/AddressChoices";
import { MilestoneRow, TiedTo, milestoneFacts, milestoneLook } from "@/components/records/MilestoneRow";
import { RecordList, RecordRow, RemovedFold } from "@/components/records/RecordList";
import { StatusSelect } from "@/components/records/StatusSelect";
import { ADD_LABELS, DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import {
  MILESTONE_STATUSES,
  MILESTONE_STATUS_LABELS,
  type MilestoneView,
  TIMELINE_VIEWS,
  TIMELINE_VIEW_LABELS,
  TIMELINE_WORDS,
  type TimelineEntry,
  type TimelineView,
  isTimelineView,
  listRemovedMilestones,
  loadTimeline,
  milestonePath,
} from "@/lib/milestones";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS, homeSection, loadRecordsHomes, removedLine } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { loadSettings } from "@/lib/settings";
import { centralDateKey, daysBetween, formatDateKey, formatDateKeyShort } from "@/lib/time";
import { countdown } from "@/lib/today";
import { restoreMilestoneAction, setMilestoneStatusAction } from "./actions";

export const metadata: Metadata = { title: RECORDS_KIND_LABELS.timeline };

type Params = { [key: string]: string | string[] | undefined };

const STATUS_OPTIONS = MILESTONE_STATUSES.map((status) => ({ value: status, text: MILESTONE_STATUS_LABELS[status] }));

/** The page's address for one of its two views. (The usual one is left out.) */
function viewHref(view: TimelineView): string {
  return view === TIMELINE_VIEWS[0] ? "/timeline" : `/timeline?view=${view}`;
}

/**
 * The opening timeline: the milestones on the way to opening day, in one
 * of two views chosen by plain links kept in the address.
 *
 *  - "By week" (the usual one): a plain heading per week ("Week of Nov 9",
 *    weeks from Monday, empty weeks left out), every milestone, past weeks
 *    included, and opening day in its week; milestones with no date last.
 *    An Owner changes the status of a milestone that has one of its own
 *    right in its row.
 *  - "Timeline": one light gray line from the earliest overdue milestone
 *    (or today) down to opening day or the last milestone, with a small
 *    mark and a line of text for each; "Today" and "Opening day" stand at
 *    their dates.
 *
 * What is done is gray, what is overdue says so in words, and only the
 * next milestone is teal: all of that comes from the rules
 * (`loadTimeline`). A tied milestone shows the date and status of its
 * record. Owners add, and get a folded list of removed milestones at the
 * foot; Advisors read.
 */
export default async function TimelinePage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const { view: wantedView } = await searchParams;
  const view: TimelineView = isTimelineView(wantedView) ? wantedView : TIMELINE_VIEWS[0];
  const today = centralDateKey();
  const canManage = can(user, "manage_records");
  const { timeline, openingDate, removed, home } = await asUser(user.id, async (tx) => {
    // Opening day is not a stored milestone: it stands at the date from Settings.
    const settings = await loadSettings(tx);
    return {
      timeline: await loadTimeline(tx, today, settings.openingDate),
      openingDate: settings.openingDate,
      // Only Owners can remove and restore, so only they see what was removed.
      removed: canManage ? await listRemovedMilestones(tx, today) : [],
      // The manual section this list belongs to, while it is among the sections in use.
      home: homeSection(await loadRecordsHomes(tx), await loadTree(tx), "timeline"),
    };
  });

  const row = (milestone: MilestoneView, id?: string) => (
    <MilestoneRow
      key={milestone.id}
      milestone={milestone}
      today={today}
      next={milestone.id === timeline.nextId}
      id={id}
      statusBox={
        // Only a milestone with a status of its own has a box: a tied one takes its status from its record.
        canManage &&
        milestone.status && (
          <StatusSelect
            label={`Status of ${milestone.name}`}
            value={milestone.status}
            options={STATUS_OPTIONS}
            action={setMilestoneStatusAction.bind(null, milestone.id)}
          />
        )
      }
    />
  );

  /** "Opening day" in its week, or on the line: a row of its own, which is not a milestone. */
  const namedDay = (entry: TimelineEntry) => (
    <li key={entry.kind} className="timeline-day">
      <div className="record-row-main">
        <p className="timeline-day-name">{entry.kind === "today" ? TIMELINE_WORDS.today : TIMELINE_WORDS.openingDay}</p>
        <p className="muted small">{formatDateKeyShort(entry.date, today)}</p>
      </div>
    </li>
  );

  return (
    <>
      <div className="page-head">
        {home && (
          <nav className="crumbs" aria-label="Manual section">
            <Link href={`/sections/${home.id}`}>
              {home.number} {home.title}
            </Link>
          </nav>
        )}
        <h1>{RECORDS_KIND_LABELS.timeline}</h1>
        <p className="meta">
          The milestones on the way to opening day. A milestone that is tied to a to-do, an order deadline or a
          quote takes its date and its status from that record.
        </p>
      </div>

      <p className="today-opening timeline-opening">
        {countdown(daysBetween(today, openingDate))} ({formatDateKey(openingDate)})
      </p>

      {canManage && (
        <div className="row">
          <Link className="btn btn-primary" href="/timeline/new">
            {ADD_LABELS.timeline}
          </Link>
        </div>
      )}

      {timeline.count === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          No milestones yet.
        </p>
      ) : (
        <>
          <AddressChoices
            label="View of the timeline"
            groups={[
              {
                name: "View",
                choices: TIMELINE_VIEWS.map((choice) => ({
                  text: TIMELINE_VIEW_LABELS[choice],
                  href: viewHref(choice),
                  current: choice === view,
                })),
              },
            ]}
          />

          {view === "weeks" ? (
            timeline.weeks.map((week) => (
              <section key={week.monday} className="timeline-week" aria-label={week.heading}>
                <h2 className="timeline-week-name">
                  {week.heading}
                  {week.thisWeek && <span className="muted"> (this week)</span>}
                </h2>
                <RecordList label={week.heading}>
                  {week.entries.map((entry) =>
                    entry.kind === "milestone" ? row(entry.milestone, `milestone-${entry.milestone.id}`) : namedDay(entry),
                  )}
                </RecordList>
              </section>
            ))
          ) : (
            <>
              {timeline.beforeLine > 0 && (
                <p className="muted small record-list-note">
                  {timeline.beforeLine === 1
                    ? "1 earlier milestone is not on this line. It is"
                    : `${timeline.beforeLine} earlier milestones are not on this line. They are`}{" "}
                  in <Link href={viewHref("weeks")}>{TIMELINE_VIEW_LABELS.weeks}</Link>.
                </p>
              )}
              <ol className="timeline-line" aria-label="Timeline">
                {timeline.line.map((entry) =>
                  entry.kind === "milestone" ? (
                    <li key={entry.milestone.id} className={milestoneLook(entry.milestone, entry.milestone.id === timeline.nextId)}>
                      <Link className="title" href={milestonePath(entry.milestone.id)}>
                        {entry.milestone.name}
                      </Link>
                      {entry.milestone.lateWords && <p className="record-flag">{entry.milestone.lateWords}</p>}
                      <p className="muted small">
                        {milestoneFacts(entry.milestone, today, entry.milestone.id === timeline.nextId).map((fact, index) => (
                          <span key={index}>
                            {index > 0 && DOT}
                            {fact}
                          </span>
                        ))}
                      </p>
                      <TiedTo milestone={entry.milestone} />
                    </li>
                  ) : (
                    <li key={entry.kind} className={entry.kind === "today" ? "timeline-day timeline-today" : "timeline-day"}>
                      <p className="timeline-day-name">
                        {entry.kind === "today" ? TIMELINE_WORDS.today : TIMELINE_WORDS.openingDay}
                      </p>
                      <p className="muted small">{formatDateKeyShort(entry.date, today)}</p>
                    </li>
                  ),
                )}
              </ol>
            </>
          )}

          {timeline.noDate.length > 0 && (
            <section className="timeline-week" aria-label={TIMELINE_WORDS.noDate}>
              <h2 className="timeline-week-name">{TIMELINE_WORDS.noDate}</h2>
              <RecordList label={TIMELINE_WORDS.noDate}>
                {timeline.noDate.map((milestone) => row(milestone, view === "weeks" ? `milestone-${milestone.id}` : undefined))}
              </RecordList>
            </section>
          )}
          {timeline.more && (
            <p className="muted small record-list-note">There are more milestones than are shown here. The later ones are left out.</p>
          )}
        </>
      )}

      <RemovedFold count={removed.length} things="milestones">
        <RecordList label="Removed milestones">
          {removed.map((milestone) => (
            <RecordRow
              key={milestone.id}
              href={milestonePath(milestone.id)}
              title={milestone.name}
              side={
                <ActionButton
                  label="Restore"
                  ariaLabel={`Restore ${milestone.name}`}
                  action={restoreMilestoneAction.bind(null, milestone.id)}
                />
              }
            >
              <p className="muted small">{removedLine(milestone)}</p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
