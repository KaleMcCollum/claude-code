/**
 * A record's own page (Phase 4): its facts one under the other, each with
 * what it is called; then the quiet line that says who added it and who
 * last changed it.
 */

import { tieDots } from "./words";

/** The facts of a record. Put one `Fact` in it per field. */
export function Facts({ children }: { children: React.ReactNode }) {
  return <dl className="record-facts">{children}</dl>;
}

/**
 * One fact: what it is called (the field's label, as on the form) and what
 * it says. A field that was left empty says so in muted words (`empty`),
 * so the page shows every field there is.
 */
export function Fact({
  label,
  empty = "Not filled in",
  children,
}: {
  label: string;
  empty?: string;
  children?: React.ReactNode;
}) {
  const filled = children !== null && children !== undefined && children !== false && children !== "";
  return (
    <div>
      <dt>{label}</dt>
      <dd>{filled ? children : <span className="muted">{empty}</span>}</dd>
    </div>
  );
}

/**
 * The quiet history of a record: "Added by Kale, Nov 3, 2026 · Last
 * changed by Casey, Nov 10, 2026", and for a record with a status a second
 * line, "Status set by Casey, Nov 10, 2026". The sentences come from the
 * rules layer (`historyLine`, `statusSetLine` in src/lib/records.ts); a
 * line that is null is left out.
 */
export function HistoryLine({ lines }: { lines: (string | null)[] }) {
  return (
    <>
      {lines.map(
        (line) =>
          line && (
            <p key={line} className="muted small record-history">
              {tieDots(line)}
            </p>
          ),
      )}
    </>
  );
}
