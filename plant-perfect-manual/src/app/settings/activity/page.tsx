import type { Metadata } from "next";
import Link from "next/link";
import { AiMark } from "@/components/ai/AiMark";
import { AiUndo } from "@/components/ai/AiUndo";
import { ArrowLeftIcon } from "@/components/icons";
import { SamePerson } from "@/components/SamePerson";
import { requirePermission } from "@/lib/auth/session";
import { listActivity } from "@/lib/activity";
import { undoTookBack } from "@/lib/ai/log";
import { notePath } from "@/lib/record-fields";
import { formatDateKey, formatDateTime } from "@/lib/time";

export const metadata: Metadata = { title: "Activity log" };

/**
 * How many rows one page shows: 50. (The browser test sets
 * ACTIVITY_PAGE_SIZE to a smaller number, so it can turn the page without
 * making 50 changes first.)
 */
function pageSize(): number {
  const asked = Number(process.env.ACTIVITY_PAGE_SIZE);
  return Number.isInteger(asked) && asked >= 1 && asked <= 200 ? asked : 50;
}

/**
 * The activity log: every change, who made it and when, newest first.
 * Read-only, Owners only. Like Settings it opens as its own page, without
 * the sidebar, with a Back button.
 */
export default async function ActivityLogPage({
  searchParams,
}: {
  searchParams: Promise<{ before?: string | string[] }>;
}) {
  const user = await requirePermission("settings");
  const asked = (await searchParams).before;
  // `before` is the number of the last row on the page before this one.
  const before = typeof asked === "string" && /^\d{1,15}$/.test(asked) ? Number(asked) : undefined;
  const { rows, more } = await listActivity(user, { before, limit: pageSize() });
  const last = rows.at(-1);

  return (
    <main className="plain-page">
      {/* As on the other signed-in pages: if someone else signs in from another page of this browser, this page loads itself again. */}
      <SamePerson userId={user.id} />
      <Link href="/settings" className="btn back-link">
        <ArrowLeftIcon size={18} /> Back
      </Link>
      <h1>Activity log</h1>
      <p className="meta">Every change, who made it and when. Newest first.</p>

      {rows.length === 0 ? (
        <p className="muted" style={{ marginTop: 20 }}>
          {before ? "Nothing older than this." : "Nothing has been recorded yet."}
        </p>
      ) : (
        <ul className="activity-list" aria-label="Activity" style={{ marginTop: 20 }}>
          {rows.map((row) => (
            <li key={row.id}>
              <p className="byline">
                {formatDateTime(row.at)} ·{" "}
                {row.byAi ? (
                  // The AI's own line: the mark, and the person whose press or saved note it ran for.
                  <>
                    <AiMark /> <span className="who">for {row.userName ?? "someone"}</span>
                  </>
                ) : (
                  <span className="who">{row.userName ?? "The app"}</span>
                )}
              </p>
              <p>{row.summary}</p>
              {row.byAi && row.aiActionId && (
                <div className="ai-line muted small">
                  {row.aiNote && (
                    <>
                      <Link href={notePath(row.aiNote)}>from the note of {formatDateKey(row.aiNote.logDate)}</Link>{" "}
                    </>
                  )}
                  <AiUndo
                    line={{
                      actionId: row.aiActionId,
                      canUndo: !row.aiUndone && user.permissions.includes("approve"),
                      undone: row.aiUndoneAt
                        ? `${undoTookBack(row.aiUndoResult) ? "Undone" : "Undo pressed"}${row.aiUndoneByName ? ` by ${row.aiUndoneByName}` : ""}, ${formatDateTime(row.aiUndoneAt)}.`
                        : null,
                    }}
                    what={row.summary}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {(before !== undefined || (more && last)) && (
        <nav className="pager" aria-label="Pages">
          {before !== undefined && <Link href="/settings/activity">Newest</Link>}
          {more && last && <Link href={`/settings/activity?before=${last.id}`}>Older</Link>}
        </nav>
      )}
    </main>
  );
}
