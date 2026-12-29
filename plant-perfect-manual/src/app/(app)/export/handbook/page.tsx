import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionButton } from "@/components/decisions/ActionButton";
import { RecordList, RecordRow, RemovedFold } from "@/components/records/RecordList";
import { DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { problemSentence } from "@/lib/export/request";
import { type HandbookView, listHandbooks, listRemovedHandbooks, partsCount } from "@/lib/handbooks";
import { can } from "@/lib/permissions";
import { removedLine } from "@/lib/records";
import { formatDate } from "@/lib/time";
import { restoreHandbookAction } from "./actions";

export const metadata: Metadata = { title: "Employee handbook" };

type Params = { [key: string]: string | string[] | undefined };

function changedLine(handbook: HandbookView): string {
  return `Changed ${formatDate(handbook.updatedAt)}${handbook.updatedByName ? ` by ${handbook.updatedByName}` : ""}`;
}

/**
 * The saved handbooks: which sections of the manual go into the Employee
 * Handbook, in which order. Owners only; anyone else is sent to the Export
 * page. Removed handbooks are folded away at the foot, each with Restore.
 */
export default async function HandbooksPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  if (!can(user, "handbook")) redirect("/export");
  const { list, removed } = await asUser(user.id, async (tx) => ({ list: await listHandbooks(tx), removed: await listRemovedHandbooks(tx) }));
  const params = await searchParams;
  // (Only "that handbook could not be found" ever leads here.)
  const problem = params.problem === "no_handbook" ? problemSentence(params, () => null) : null;

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/export">Export</Link>
        </nav>
        <h1>Employee handbook</h1>
        <p className="meta">
          A handbook is a saved choice of sections, in the order you want them. Its file always has the official text as it
          is on the day you export, and never any discussion.
        </p>
      </div>

      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}

      <div className="row">
        <Link className="btn btn-primary" href="/export/handbook/new">
          New handbook
        </Link>
      </div>

      {list.length === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          No handbooks yet.
        </p>
      ) : (
        <div style={{ marginTop: 12 }}>
          <RecordList label="Handbooks">
            {list.map((handbook) => (
              <RecordRow key={handbook.id} href={`/export/handbook/${handbook.id}`} title={handbook.title}>
                <p className="muted small">
                  {partsCount(handbook.parts.length)}
                  {DOT}
                  {changedLine(handbook)}
                </p>
              </RecordRow>
            ))}
          </RecordList>
        </div>
      )}

      <RemovedFold count={removed.length} things="handbooks">
        <RecordList label="Removed handbooks">
          {removed.map((handbook) => (
            <RecordRow
              key={handbook.id}
              href={`/export/handbook/${handbook.id}`}
              title={handbook.title}
              side={<ActionButton label="Restore" ariaLabel={`Restore ${handbook.title}`} action={restoreHandbookAction.bind(null, handbook.id)} />}
            >
              <p className="muted small">{removedLine(handbook)}</p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
