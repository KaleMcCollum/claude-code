import type { Metadata } from "next";
import Link from "next/link";
import { AiMark } from "@/components/ai/AiMark";
import { SortWithAiButton } from "@/components/ai/SortWithAiButton";
import { ActionButton } from "@/components/decisions/ActionButton";
import { NoteBlock } from "@/components/notes/NoteBlock";
import { toNoteBlockData, toSectionOptions } from "@/components/notes/data";
import { RecordList } from "@/components/records/RecordList";
import { TodoRow } from "@/components/records/TodoRow";
import { DOT, TIED_DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { aiAvailable } from "@/lib/ai/client";
import { countSendableNotes } from "@/lib/ai/sort";
import { aiActionsForNotes } from "@/lib/ai/log";
import { requireUser } from "@/lib/auth/session";
import { attachmentsFor } from "@/lib/documents";
import { can } from "@/lib/permissions";
import {
  type ProposalView,
  SOLO_FLAG_DAYS,
  canApproveToo,
  displayTitle,
  groupOneOwnerDecisions,
  proposalsForNotes,
  waitingText,
} from "@/lib/proposals";
import { RECORDS_KINDS, RECORDS_KIND_LABELS, RECORDS_KIND_PATHS, TODO_ADD_FROM_TODAY_PATH } from "@/lib/record-fields";
import { loadTree } from "@/lib/sections";
import { type StaleSection, countdown, loadToday } from "@/lib/today";
import { formatDate, formatDateKey, formatDateKeyLong } from "@/lib/time";
import { todosForNotes } from "@/lib/todos";
import { addApprovalAction } from "./proposals/actions";

export const metadata: Metadata = { title: "Today" };

/** "Sort with AI" waits for the AI's answers: let a press on this page run that long where the app is hosted. */
export const maxDuration = 120;

/** How many stale sections are listed before the "Show all" line. */
const STALE_SHOWN = 8;

/**
 * What an earlier one-person change of a section is called in the line under
 * the newest one: what it was, whose it was and its day. A direct edit or a
 * restore goes by the version it made ("version 2 by Kale (Nov 10)"), a
 * written proposal by its title ("Vendor contacts in bold by Kale (Nov 10)").
 * Whose it was matters: the newest change of a section can be one's own,
 * with an earlier one by the other Owner still waiting for "I approve too".
 */
function earlierLabel(view: ProposalView): string {
  const what = view.direct && view.resultVersion ? `version ${view.resultVersion.version}` : view.title;
  // (The person who decided it, as in the line above: not always the first name on it.)
  const by = view.decidedByName ?? view.approvals[0]?.name;
  const day = formatDate(view.decidedAt ?? view.createdAt).replace(/, \d{4}$/, "");
  return `${what}${by ? ` by ${by}` : ""} (${day})`;
}

function StaleList({ sections }: { sections: StaleSection[] }) {
  return (
    <ul className="today-list">
      {sections.map((section) => (
        <li key={section.id}>
          <Link href={`/sections/${section.id}`}>
            {section.number} {section.title}
          </Link>
          <span className="muted small">
            {" "}
            last updated {formatDate(section.updatedAt)} ({section.daysAgo} days ago)
          </span>
        </li>
      ))}
    </ul>
  );
}

export default async function TodayPage() {
  const user = await requireUser();
  const today = await loadToday(user);
  const { unsorted, stale, opening, awaiting, decidedAlone, approvers, todos, comingUp } = today;
  const canWrite = can(user, "write_notes");
  const canComment = can(user, "comment");
  // Owners tick a to-do done right here, and add one.
  const canManage = can(user, "manage_records");
  // Titles of direct edits name their section, and the sorting form lists the sections.
  const { tree, noteProposals, noteTodos, noteFiles, noteAi, aiOn, aiCanSort } = await asUser(user.id, async (tx) => ({
    tree: await loadTree(tx),
    // What the AI did from each note (its line, its marks, Undo), and whether AI can be asked right now.
    noteAi: await aiActionsForNotes(
      tx,
      unsorted.notes.map((note) => note.id),
    ),
    aiOn: await aiAvailable(tx),
    // Notes the AI could still be sent (not the ones it found no section for, or whose sorting was undone).
    aiCanSort: (await countSendableNotes(tx)) > 0,
    noteProposals: await proposalsForNotes(
      tx,
      unsorted.notes.map((note) => note.id),
    ),
    // The to-dos made from each note are listed under it.
    noteTodos: await todosForNotes(
      tx,
      unsorted.notes.map((note) => note.id),
    ),
    // The files added to each note are listed under it.
    noteFiles: await attachmentsFor(
      tx,
      "note",
      unsorted.notes.map((note) => note.id),
    ),
  }));
  // Only Owners can sort.
  const sections = canWrite && unsorted.notes.length > 0 ? toSectionOptions(tree) : [];

  return (
    <>
      <div className="page-head">
        <h1>Today</h1>
        <p className="meta">{formatDateKeyLong(today.todayKey)}</p>
      </div>

      <p className="today-opening">
        {countdown(opening.days)} ({formatDateKey(opening.date)})
        {can(user, "settings") && (
          <>
            {" "}
            <Link href="/settings?from=/" aria-label="Change the opening date">
              Change
            </Link>
          </>
        )}
      </p>

      {/* What has to be done today or is overdue, by the person it is given to. Always drawn. */}
      <section className="block" aria-labelledby="todos-heading">
        <div className="block-head">
          <h2 id="todos-heading">To-dos ({todos.count})</h2>
          <div className="block-actions">
            <Link className="tap-link" href="/todo">
              To-do
            </Link>
            {canManage && (
              <Link className="tap-link" href={TODO_ADD_FROM_TODAY_PATH}>
                Add to-do
              </Link>
            )}
          </div>
        </div>
        {todos.count === 0 ? (
          <p className="muted">Nothing is due today, and nothing is overdue.</p>
        ) : (
          <>
            {todos.groups.map((group) => (
              <div key={group.assignedTo?.id ?? "unassigned"} className="todo-group" role="group" aria-label={`To-dos: ${group.heading}`}>
                <h3 className="todo-group-name">{group.heading}</h3>
                <RecordList label={`To-dos: ${group.heading}`}>
                  {group.todos.map((todo) => (
                    <TodoRow key={todo.id} todo={todo} today={today.todayKey} canTick={canManage} hideAssignee />
                  ))}
                </RecordList>
              </div>
            ))}
            {todos.more && (
              <p className="muted small record-list-note">
                Showing the first {todos.count}. The rest are on the <Link href="/todo">To-do</Link> page.
              </p>
            )}
          </>
        )}
      </section>

      {/* Order deadlines, quotes to follow up and milestones: what is overdue, and the days ahead. Always drawn. */}
      <section className="block" aria-labelledby="coming-heading">
        <div className="block-head">
          <h2 id="coming-heading">Coming up ({comingUp.rows.length})</h2>
          <div className="block-actions">
            <Link className="tap-link" href={RECORDS_KIND_PATHS.orders}>
              {RECORDS_KIND_LABELS.orders}
            </Link>
            <Link className="tap-link" href={RECORDS_KIND_PATHS.quotes}>
              {RECORDS_KIND_LABELS.quotes}
            </Link>
            <Link className="tap-link" href={RECORDS_KIND_PATHS.timeline}>
              {RECORDS_KIND_LABELS.timeline}
            </Link>
          </div>
        </div>
        {comingUp.rows.length === 0 ? (
          <p className="muted">
            Nothing is overdue, and nothing comes up in the next {comingUp.days} days.
          </p>
        ) : (
          <>
            <p className="muted small list-note">What is overdue, and the next {comingUp.days} days.</p>
            <RecordList label="Coming up">
              {comingUp.rows.map((row) => (
                <li key={`${row.kind}-${row.id}`}>
                  <div className="record-row-main">
                    <Link className="title" href={row.href}>
                      {row.title}
                    </Link>
                    {row.lateWords && <p className="record-flag">{row.lateWords}</p>}
                    <p className="muted small">
                      {row.kindWords}
                      {/* "Order by Dec 12", "Quote valid until Dec 12"; a milestone's date stands on its own. */}
                      {row.kind === "milestone" ? DOT : " "}
                      {row.dateWords}
                      {row.vendor && (
                        <>
                          {DOT}
                          {row.vendor}
                        </>
                      )}
                      {row.milestoneWords && ` ${row.milestoneWords}`}
                    </p>
                  </div>
                </li>
              ))}
            </RecordList>
            {comingUp.more && (
              <p className="muted small record-list-note">There is more than is shown here. The lists have the rest.</p>
            )}
          </>
        )}
      </section>

      <section className="block" aria-labelledby="awaiting-heading">
        <div className="block-head">
          <h2 id="awaiting-heading">Awaiting approval ({awaiting.length})</h2>
          <Link href="/proposals">Proposals</Link>
        </div>
        {awaiting.length === 0 ? (
          <p className="muted">Nothing is waiting for approval.</p>
        ) : (
          <ul className="decision-list">
            {awaiting.map((view) => (
              <li key={view.id}>
                <Link className="title" href={`/proposals/${view.id}`}>
                  {displayTitle(view, tree)}
                </Link>
                <p className="muted small">
                  {view.byAi ? (
                    <>
                      <AiMark /> Proposed by AI
                    </>
                  ) : (
                    `Proposed${view.proposedByName ? ` by ${view.proposedByName}` : ""}`
                  )}
                  , {formatDate(view.createdAt)}
                </p>
                <p className="small">{waitingText(view, approvers, user.id)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="block" aria-labelledby="alone-heading">
        <div className="block-head">
          <h2 id="alone-heading">Decided by one person ({decidedAlone.length})</h2>
        </div>
        {decidedAlone.length === 0 ? (
          <p className="muted">
            Nothing was decided by one person in the last {SOLO_FLAG_DAYS} days.
          </p>
        ) : (
          <>
            <p className="muted small list-note">
              Approved by one Owner in the last {SOLO_FLAG_DAYS} days.
            </p>
            <ul className="decision-list">
              {/* One row for each section that was changed: the newest change,
                  with the earlier ones in one line under it. None is left out. */}
              {groupOneOwnerDecisions(decidedAlone).map(({ head: view, earlier }) => {
                // (The title of a direct edit names its section and its version.)
                const title = displayTitle(view, tree);
                // The person who decided it: not always the first name on it
                // (the proposer may have stopped being an Owner since).
                const by = view.decidedByName ?? view.approvals[0]?.name;
                return (
                  <li key={view.id}>
                    <Link className="title" href={`/proposals/${view.id}`}>
                      {title}
                    </Link>
                    <p className="flag">
                      Decided by {by ?? "one Owner"} alone, {formatDate(view.decidedAt ?? view.createdAt)}
                    </p>
                    {view.superseded && <p className="muted small">No longer the current text</p>}
                    {canApproveToo(view, user) && (
                      <div className="actions">
                        <ActionButton
                          label="I approve too"
                          ariaLabel={`I approve too: ${title}`}
                          action={addApprovalAction.bind(null, view.id)}
                        />
                      </div>
                    )}
                    {earlier.length > 0 && (
                      <p className="muted small earlier-changes">
                        Earlier one-person changes to this section:{" "}
                        {earlier.map((change, index) => (
                          <span key={change.id}>
                            {/* (A piece of its own: on a phone each link has its own line and the commas are not drawn.) */}
                            {index > 0 && <span className="sep">, </span>}
                            <Link href={`/proposals/${change.id}`}>{earlierLabel(change)}</Link>
                          </span>
                        ))}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      <section className="block" aria-labelledby="unsorted-heading">
        <div className="block-head">
          <h2 id="unsorted-heading">Unsorted notes ({unsorted.total})</h2>
          <Link href="/daily-log">Daily Log</Link>
        </div>
        {/* Only while AI is on and can be asked; never drawn otherwise. */}
        {canWrite && aiOn && <SortWithAiButton hasNotes={aiCanSort} />}
        {unsorted.total === 0 ? (
          <p className="muted">Nothing waiting. Every note has been sorted.</p>
        ) : (
          <>
            <div className="notes">
              {unsorted.notes.map((note) => (
                <NoteBlock
                  key={note.id}
                  note={toNoteBlockData(note, user.id, tree, noteProposals.get(note.id), noteTodos.get(note.id), noteFiles.get(note.id), {
                    actions: noteAi.get(note.id),
                    viewer: user,
                    available: aiOn,
                  })}
                  mode="today"
                  canWrite={canWrite}
                  canComment={canComment}
                  canPropose={can(user, "propose")}
                  canAddTodo={canManage}
                  canAddFile={canManage}
                  sections={sections}
                />
              ))}
            </div>
            {unsorted.total > unsorted.notes.length && (
              <p className="muted small">
                Showing the newest {unsorted.notes.length}. The rest are in the{" "}
                <Link href="/daily-log">Daily Log</Link>.
              </p>
            )}
          </>
        )}
      </section>

      <section className="block" aria-labelledby="stale-heading">
        <div className="block-head">
          <h2 id="stale-heading">Stale sections ({stale.sections.length})</h2>
        </div>
        {stale.sections.length === 0 ? (
          <p className="muted">
            Every section has been updated in the last {stale.afterDays} days.
          </p>
        ) : (
          <>
            <p className="muted small">
              Not updated in {stale.afterDays} days or more. Are we still good with these?
            </p>
            <StaleList sections={stale.sections.slice(0, STALE_SHOWN)} />
            {stale.sections.length > STALE_SHOWN && (
              <details className="today-more">
                <summary>Show all {stale.sections.length}</summary>
                <StaleList sections={stale.sections.slice(STALE_SHOWN)} />
              </details>
            )}
          </>
        )}
      </section>

      {/* The five lists that have no entry in the menu: reached from here also when a home section is archived. */}
      <nav className="today-lists" aria-label="Lists">
        <span className="muted">Lists:</span>{" "}
        {RECORDS_KINDS.map((kind, index) => (
          <span key={kind}>
            <span className="record-choice">
              <Link href={RECORDS_KIND_PATHS[kind]}>{RECORDS_KIND_LABELS[kind]}</Link>
              {index < RECORDS_KINDS.length - 1 && TIED_DOT}
            </span>{" "}
          </span>
        ))}
      </nav>
    </>
  );
}
