import Link from "next/link";
import { type MilestoneView, TIMELINE_WORDS, milestonePath } from "@/lib/milestones";
import { formatDateKeyShort } from "@/lib/time";
import { RecordRow } from "./RecordList";
import { DOT } from "./words";

/**
 * How a milestone is drawn, by the state the rules give it: one that is
 * done, and one tied to a quote whose date has passed, in gray; the next
 * one in teal. Everything else is plain. (An overdue one is never gray: it
 * says so in words.)
 */
export function milestoneLook(milestone: MilestoneView, next: boolean): string | undefined {
  if (milestone.state === "done" || milestone.state === "past") return "milestone-behind";
  return next ? "milestone-next" : undefined;
}

/** The words of a milestone's row after its name: its date, its status, who it is given to. */
export function milestoneFacts(milestone: MilestoneView, today: string, next: boolean): string[] {
  const facts: string[] = [];
  if (next) facts.push("Next");
  // (An overdue one says its date in the line that stands out.)
  if (!milestone.lateWords) facts.push(milestone.date ? formatDateKeyShort(milestone.date, today) : TIMELINE_WORDS.noDate);
  if (milestone.statusWords) facts.push(milestone.statusWords);
  if (milestone.assignedTo) facts.push(milestone.assignedTo.name);
  return facts;
}

/** "Tied to the quote Patio wiring (Northside Electric)", the record as a link to its own page. */
export function TiedTo({ milestone }: { milestone: MilestoneView }) {
  if (!milestone.tie) return null;
  return (
    <p className="muted small">
      Tied to the {milestone.tie.kindWords} <Link href={milestone.tie.path}>{milestone.tie.label}</Link>
    </p>
  );
}

type Props = {
  milestone: MilestoneView;
  /** The US Central day (`centralDateKey()`), for "Dec 3" without the year. */
  today: string;
  /** It is the next milestone (`timeline.nextId`): the only one drawn in teal. */
  next?: boolean;
  /** The row's id on the timeline page (`milestone-<id>`), where search leads. */
  id?: string;
  /**
   * The box that changes the status right in the row, for an Owner, on a
   * milestone that has a status of its own. The row then leaves the status
   * out of its words.
   */
  statusBox?: React.ReactNode;
};

/**
 * One milestone in a list: its name, leading to its page; in words that
 * stand out without colour, that it is overdue; its date (its own, or the
 * date of the record it is tied to), its status and who it is given to;
 * and, for a tied one, the record its date and status come from.
 */
export function MilestoneRow({ milestone, today, next = false, id, statusBox }: Props) {
  const facts = milestoneFacts(statusBox ? { ...milestone, statusWords: null } : milestone, today, next);
  return (
    <RecordRow href={milestonePath(milestone.id)} title={milestone.name} id={id} className={milestoneLook(milestone, next)} side={statusBox}>
      {milestone.lateWords && <p className="record-flag">{milestone.lateWords}</p>}
      {facts.length > 0 && (
        <p className="muted small">
          {facts.map((fact, index) => (
            // (The facts of one row never change places.)
            <span key={index}>
              {index > 0 && DOT}
              {fact}
            </span>
          ))}
        </p>
      )}
      <TiedTo milestone={milestone} />
    </RecordRow>
  );
}
