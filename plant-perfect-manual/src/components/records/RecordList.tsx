import Link from "next/link";

/**
 * The shapes every list of records is drawn with (Phase 4): rows that
 * follow one another with a light line between them, each with a title
 * that leads to the record, a line or two of facts under it and, where
 * there is one, the one thing that can be changed right in the row (a
 * status). On a phone that one thing moves under the words by itself.
 * No boxes, no coloured marks: a status is a word, and what is overdue is
 * said in words (`.record-flag`).
 */

/** A list of records. `label` names it for screen readers and tests: "Vendors". */
export function RecordList({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <ul className="record-list" aria-label={label}>
      {children}
    </ul>
  );
}

type RowProps = {
  /** Where the title leads: the record's own page. */
  href: string;
  title: string;
  /** The lines under the title (`<p>` each). */
  children?: React.ReactNode;
  /** What can be changed right in the row, or a button for it (Restore). */
  side?: React.ReactNode;
  /** A second class for the side, where it holds more than one thing (a quote's status box and "Compare"). */
  sideClass?: string;
  /** What stands before the words: the checkbox of a to-do. */
  lead?: React.ReactNode;
  /** An id for the row, where another page leads straight to it (a milestone on the timeline). */
  id?: string;
  /** A class for the row, where it is drawn differently (a milestone that is done: gray). */
  className?: string;
};

/** One row of a list of records. */
export function RecordRow({ href, title, children, side, sideClass, lead, id, className }: RowProps) {
  return (
    <li id={id} className={className}>
      {lead}
      <div className="record-row-main">
        <Link className="title" href={href}>
          {title}
        </Link>
        {children}
      </div>
      {side && <div className={sideClass ? `record-row-side ${sideClass}` : "record-row-side"}>{side}</div>}
    </li>
  );
}

/**
 * Under a list that stops at its limit (200 rows): one sentence that says
 * so. `rest` says how to get at the rest: "Use the filter to find the others."
 */
export function ListCut({ shown, rest }: { shown: number; rest: string }) {
  return (
    <p className="muted small record-list-note">
      Showing the first {shown}. {rest}
    </p>
  );
}

/**
 * A part of a list that is folded away until asked for: "Confirmed (3)",
 * "Removed (2)". Draw it only when there is something in it.
 */
export function RecordsFold({
  summary,
  note,
  children,
}: {
  /** The words to tap, with the count: "Confirmed (3)". */
  summary: string;
  /** One muted line under it, when the fold needs explaining. */
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <details className="records-fold">
      <summary>{summary}</summary>
      {note && <p className="muted small">{note}</p>}
      {children}
    </details>
  );
}

/**
 * The "Removed (n)" fold at the foot of a list, for Owners only: what was
 * removed is hidden, not deleted, and each row has Restore. `things` is
 * what the list holds, in a sentence: "vendors", "order deadlines".
 */
export function RemovedFold({
  count,
  things,
  children,
}: {
  count: number;
  things: string;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <RecordsFold
      summary={`Removed (${count})`}
      note={`Removed ${things} are hidden, not deleted. Restore puts one back in the list with everything it had.`}
    >
      {children}
    </RecordsFold>
  );
}
