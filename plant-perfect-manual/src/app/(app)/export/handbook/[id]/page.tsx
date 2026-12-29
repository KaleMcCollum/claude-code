import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { ActionButton } from "@/components/decisions/ActionButton";
import { HistoryLine } from "@/components/records/RecordFacts";
import { RemoveButton } from "@/components/records/RemoveButton";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { ProblemNotice } from "@/components/export/ProblemNotice";
import { PROBLEM_FIELDS, problemSentence } from "@/lib/export/request";
import { leftOutNotices, loadHandbook } from "@/lib/handbooks";
import { can } from "@/lib/permissions";
import { historyLine, removedLine } from "@/lib/records";
import { EXPORT_FILE_TYPES, EXPORT_FILE_TYPE_LABELS } from "@/lib/settings";
import { removeHandbookAction, restoreHandbookAction } from "../actions";

type Params = { [key: string]: string | string[] | undefined };
type PageProps = { params: Promise<{ id: string }>; searchParams: Promise<Params> };

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  if (!can(user, "handbook")) redirect("/export");
  return asUser(user.id, (tx) => loadHandbook(tx, id));
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const handbook = await loadPage((await params).id);
  return { title: handbook ? handbook.title : "Handbook not found" };
}

/**
 * One saved handbook: its title, the line under it, its parts in order,
 * and the two buttons that make its file. Owners only. Each button is a
 * plain form sent to `/export/handbook/[id]/file`; the answer is the file.
 * Parts that would be left out of the file today (no longer in the manual,
 * or with no official text right now) are named before the buttons.
 */
export default async function HandbookPage({ params, searchParams }: PageProps) {
  const handbook = await loadPage((await params).id);
  if (!handbook) notFound();
  const removed = removedLine(handbook, "time");
  const notices = leftOutNotices(handbook);
  const canExport = handbook.parts.some((part) => part.state === "ok");
  const problem = problemSentence(
    await searchParams,
    (id) => handbook.parts.find((part) => part.sectionId === id)?.title ?? null,
    handbook.title,
  );

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/export/handbook">Employee handbook</Link>
        </nav>
        <h1>{handbook.title}</h1>
        {handbook.subtitle && <p className="meta">{handbook.subtitle}</p>}
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>{removed}. This handbook is hidden from the list and cannot be exported or changed. Nothing was deleted.</p>
          <ActionButton label="Restore" action={restoreHandbookAction.bind(null, handbook.id)} />
        </div>
      )}

      {problem && <ProblemNotice forget={PROBLEM_FIELDS}>{problem}</ProblemNotice>}

      <section className="block" aria-labelledby="handbook-parts-heading">
        <div className="block-head">
          <h2 id="handbook-parts-heading">Parts ({handbook.parts.length})</h2>
        </div>
        <ol className="handbook-parts-shown">
          {handbook.parts.map((part) => (
            <li key={part.sectionId}>
              {part.state === "gone" ? (
                <>
                  {part.title} <span className="record-flag">(no longer in the manual)</span>
                </>
              ) : (
                <>
                  <Link href={`/sections/${part.sectionId}`}>
                    {part.number} {part.title}
                  </Link>
                  {part.state === "no_text" && <span className="record-flag"> (no official text right now)</span>}
                </>
              )}
            </li>
          ))}
        </ol>
      </section>
      <HistoryLine lines={[historyLine(handbook.history)]} />

      {!handbook.removedAt && (
        <>
          {notices.map((notice) => (
            <p key={notice} className="notice">
              {notice}
            </p>
          ))}
          {canExport ? (
            <div className="row handbook-export">
              {EXPORT_FILE_TYPES.map((type) => (
                <form key={type} method="post" action={`/export/handbook/${handbook.id}/file`}>
                  <input type="hidden" name="format" value={type} />
                  <button type="submit" className={type === "word" ? "btn btn-primary" : "btn"}>
                    Export to {EXPORT_FILE_TYPE_LABELS[type]}
                  </button>
                </form>
              ))}
            </div>
          ) : (
            <p className="notice">None of the parts can be exported right now. Press Edit to choose the parts again.</p>
          )}
          <p className="muted small">
            The file has the official text as it is today, each part with who approved it and when. The PDF&rsquo;s contents
            page has page numbers; in Word the contents are links.
          </p>

          <div className="actions record-actions">
            <Link className="btn" href={`/export/handbook/${handbook.id}/edit`}>
              Edit
            </Link>
            <RemoveButton
              question="Remove this handbook? It is hidden, not deleted, and can be restored from the list of handbooks. Nothing in the manual changes."
              yes="Remove handbook"
              action={removeHandbookAction.bind(null, handbook.id)}
            />
          </div>
        </>
      )}
    </article>
  );
}
