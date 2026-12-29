import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { RichText } from "@/components/RichText";
import { AiMark } from "@/components/ai/AiMark";
import { AiUndo } from "@/components/ai/AiUndo";
import { DiffView } from "@/components/decisions/DiffView";
import { ProposalActions } from "@/components/decisions/ProposalActions";
import { ProposalCommentBox } from "@/components/decisions/ProposalCommentBox";
import { endorseConfirm } from "@/components/decisions/endorse";
import { sectionOf } from "@/components/decisions/words";
import { NoteBlock } from "@/components/notes/NoteBlock";
import { toNoteBlockData } from "@/components/notes/data";
import { RecordFiles } from "@/components/records/RecordFiles";
import { toAttachedFiles } from "@/components/records/attached";
import { asUser } from "@/db/client";
import { aiActionFor, aiActionsForNotes, toAiLine } from "@/lib/ai/log";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { DECIDED_KEEPS_FILES, attachmentsFor, listAttachments, listDocumentChoices } from "@/lib/documents";
import { loadNotesByIds } from "@/lib/notes";
import { endorsementLine, joinNames } from "@/lib/official";
import { can } from "@/lib/permissions";
import {
  PROPOSAL_TYPE_LABELS,
  activeApprovers,
  approveChoices,
  blockedNotice,
  canApproveToo,
  canEditProposal,
  canEndorse,
  changesNotApprovedBy,
  displayTitle,
  loadProposal,
  loadProposalComments,
  loadTextChange,
  proposalsForNotes,
  sourceNoteIds,
  statusLine,
  waitingOn,
  waitingText,
} from "@/lib/proposals";
import { findNode, loadTree } from "@/lib/sections";
import { formatDate, formatDateTime } from "@/lib/time";
import { todosForNotes } from "@/lib/todos";

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  return asUser(user.id, async (tx) => {
    const view = await loadProposal(tx, id);
    if (!view) return null;
    const tree = await loadTree(tx);
    // Removed notes are left out: they are hidden everywhere else too.
    const notes = (await loadNotesByIds(tx, tree, await sourceNoteIds(tx, id))).filter(
      (note) => note.removedAt === null,
    );
    const approvers = await activeApprovers(tx);
    return {
      user,
      view,
      tree,
      approvers,
      change: await loadTextChange(tx, view),
      // For someone about to approve a change to official text: the changes
      // already in that text which they have never approved.
      unapproved:
        view.type !== "structure" && view.sectionId && approveChoices(view, user, approvers).approve
          ? await changesNotApprovedBy(tx, view.sectionId, user)
          : null,
      notes,
      noteProposals: await proposalsForNotes(
        tx,
        notes.map((note) => note.id),
      ),
      // The to-dos made from those notes are listed under them, as everywhere a note shows.
      noteTodos: await todosForNotes(
        tx,
        notes.map((note) => note.id),
      ),
      // The AI action that made this proposal (null when a person made it), and what the AI did from its notes.
      aiAction: view.byAi ? await aiActionFor(tx, { proposalId: view.id }) : null,
      noteAi: await aiActionsForNotes(
        tx,
        notes.map((note) => note.id),
      ),
      comments: await loadProposalComments(tx, id),
      // The supporting papers that were added to it, and the files on the notes it was made from.
      files: toAttachedFiles(await listAttachments(tx, "proposal", id)),
      // What "Choose from Documents" offers, for someone who may add files to it.
      documentChoices: can(user, "manage_records") ? await listDocumentChoices(tx, "proposal", id) : [],
      noteFiles: await attachmentsFor(
        tx,
        "note",
        notes.map((note) => note.id),
      ),
    };
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? displayTitle(data.view, data.tree) : "Proposal not found" };
}

/** What the differences are measured against, said in one sentence. */
const COMPARED_WITH = {
  now: "Compared with the official text now.",
  replaced: "Compared with the text it replaced.",
  then: "Compared with the official text when it was proposed.",
};

/** One proposal: what it changes, where it stands, who approved, and the talk about it. */
export default async function ProposalPage({ params, searchParams }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, view, tree, approvers, change, unapproved, notes, noteProposals, noteTodos, aiAction, noteAi, comments, files, documentChoices, noteFiles } = data;
  const query = await searchParams;
  // Files are for whoever may manage records to add, in any state of the proposal.
  const canManageFiles = can(user, "manage_records");

  const open = view.status === "open";
  const approved = view.status === "approved";
  const section = sectionOf(view, tree);
  const choices = approveChoices(view, user, approvers);
  const others = approvers.filter((owner) => owner.id !== user.id).map((owner) => owner.name);
  const created = view.createdSectionId ? findNode(tree, view.createdSectionId) : null;
  const mine = view.proposedById === user.id;
  // What it is waiting for, and for whom: approvals, its proposer's check
  // against new official text, or nothing that can still happen (its section
  // was archived, the official text already says it, or it is out of date
  // and its proposer can no longer change it). All of it is worked out by
  // the rules layer, and so are the sentences, which depend on who reads them.
  const waiting = waitingOn(view, approvers);
  const waitingLine = waitingText(view, approvers, user.id);
  // The notice above a proposal that cannot go ahead as it stands (null when it can).
  const blocked = blockedNotice(view, approvers, user.id);
  const proposerName = view.proposedByName ?? "the person who proposed it";
  // Just back from the edit page, where its proposer saved it again after
  // the official text had changed.
  const justChecked =
    query.checked === "1" && mine && view.type !== "structure" && waiting?.step === "approve";
  // The proposer has no Edit because someone else put their name on it: say who.
  const approvedByOthers = view.approvals.filter((a) => a.userId !== user.id).map((a) => a.name);
  const endorsedByOthers = view.endorsements.filter((e) => e.userId !== user.id).map((e) => e.name);
  const signedByOthers = [
    approvedByOthers.length > 0 ? `${joinNames(approvedByOthers)} approved it` : "",
    endorsedByOthers.length > 0 ? `${joinNames(endorsedByOthers)} endorsed it` : "",
  ].filter(Boolean);
  const whyNoEdit =
    open && mine && can(user, "propose") && !view.sectionGone && !canEditProposal(view, user) && signedByOthers.length > 0
      ? `It can no longer be changed because ${signedByOthers.join(" and ")}. To change it, withdraw it and make a new one.`
      : null;
  // Above what it would change: why it cannot go ahead, or (for a text
  // proposal that is out of date) who has to check it first.
  const standingNotice = blocked ? (
    <p className="notice">{blocked}</p>
  ) : waiting?.step === "check" && mine ? (
    <div className="notice notice-action">
      <p>
        The official text of this section has changed since you proposed this. Check your proposal
        against the new text and save it again. Until then it cannot be approved.
      </p>
      <Link className="btn btn-primary" href={`/proposals/${view.id}/edit`}>
        Check and save again
      </Link>
    </div>
  ) : waiting?.step === "check" ? (
    <p className="notice">
      The official text of this section has changed since {proposerName} proposed this. {proposerName}{" "}
      needs to check the proposal against the new text and save it again before it can be approved.
    </p>
  ) : null;
  // The newest change to the section's official text that this person never
  // approved. Versions are numbered from 1 without gaps, so when every one of
  // them is unapproved, they have never approved this section's text at all.
  const notApproved = unapproved?.items[0] ?? null;
  const neverApproved = unapproved !== null && notApproved !== null && unapproved.total >= notApproved.version;

  const facts: React.ReactNode[] = [PROPOSAL_TYPE_LABELS[view.type]];
  if (section) {
    facts.push(
      section.node ? <Link href={`/sections/${section.node.id}`}>{section.text}</Link> : section.text,
    );
  }
  if (view.businessTag) facts.push(BUSINESS_LABELS[view.businessTag]);
  // A proposal the AI made is in a person's name (the one it ran for), but it is the AI's: say so.
  facts.push(
    view.byAi
      ? `Proposed by AI, ${formatDateTime(view.createdAt)}`
      : `${view.direct ? "By" : "Proposed by"} ${view.proposedByName ?? "the app"}, ${formatDateTime(view.createdAt)}`,
  );
  // Where the AI's proposal came from: one note (sorting), or a section's discussion (Draft with AI).
  const aiFromNote = aiAction?.noteId ? notes.find((note) => note.id === aiAction.noteId) : null;
  const aiWords = !view.byAi
    ? null
    : aiAction?.noteId
      ? `Proposed by AI from ${aiFromNote ? `${aiFromNote.authorName}’s note` : "a note"}.`
      : `Drafted by AI from the discussion${aiAction?.forName ? `, asked for by ${aiAction.forName}` : ""}.`;
  // Undo is offered while the proposal is still open; what an earlier Undo did stays.
  const aiLine = aiAction ? toAiLine(aiAction, user) : null;
  const aiUndo = aiLine && (aiLine.undone || open) ? aiLine : null;
  // Just arrived from "Draft with AI": the person who pressed has not read it yet.
  const justDrafted = query.drafted === "1" && mine && open && view.byAi && aiAction !== null && aiAction.noteId === null;
  if (view.revision > 1) facts.push("changed after it was proposed");

  return (
    <article className="proposal">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/proposals">Proposals</Link>
        </nav>
        <h1>{displayTitle(view, tree)}</h1>
        <p className={approved ? "proposal-status approved" : "proposal-status"}>{statusLine(view)}</p>
        {view.status === "declined" && view.declineReason && (
          <p className="proposal-reason">Reason: {view.declineReason}</p>
        )}
        {view.superseded && section && (
          <p className="muted small proposal-superseded">
            This is no longer the current official text of{" "}
            {section.node ? <Link href={`/sections/${section.node.id}`}>{section.text}</Link> : section.text}.
          </p>
        )}
        <p className="meta">
          {facts.map((fact, index) => (
            <span key={index}>
              {index > 0 && " · "}
              {fact}
            </span>
          ))}
        </p>
        {aiWords && (
          <div className="ai-line small">
            <AiMark /> {aiWords} {aiUndo && <AiUndo line={aiUndo} what="this proposal" />}
          </div>
        )}
        {view.wordingByAi && (
          <p className="ai-line small">
            <AiMark /> Wording suggested by AI
          </p>
        )}
        {view.wordingOriginal && (
          <details className="wording-original">
            <summary>View original</summary>
            <p className="muted small">
              What {view.proposedByName ?? "the proposer"} had written before taking the AI&rsquo;s wording.
            </p>
            <RichText doc={view.wordingOriginal} />
          </details>
        )}
      </header>

      {justDrafted && (
        <p className="notice" role="status">
          The AI wrote this draft from the discussion. Nobody has approved it yet, you included. Read it first; Edit
          lets you change it. Bold and italics were not kept.
        </p>
      )}

      {view.description && (
        <section className="block" aria-labelledby="why-heading">
          <h2 id="why-heading">Why</h2>
          <RichText doc={view.description} />
        </section>
      )}

      <section className="block" aria-labelledby="change-heading">
        <h2 id="change-heading">{open ? "What will change" : approved ? "What changed" : "What it would have changed"}</h2>
        {change ? (
          <>
            {standingNotice}
            {justChecked && (
              <p className="notice" role="status">
                Checked against the new official text. It can be approved now.
              </p>
            )}
            {/* (Only asked for when this person has Approve, so never for a proposal that cannot go ahead.) */}
            {open && unapproved && notApproved && section?.node && (
              <p className="notice">
                {neverApproved
                  ? "You have never approved the official text of this section."
                  : "You have not approved the current official text of this section."}{" "}
                It was last changed
                {notApproved.approvedBy.length > 0 ? ` by ${joinNames(notApproved.approvedBy)}` : ""} on{" "}
                {formatDate(notApproved.savedAt)}
                {!neverApproved &&
                  ` (${unapproved.total} ${unapproved.total === 1 ? "change" : "changes"} since you last approved it)`}
                . Approving this proposal approves the whole text, not only the differences below. See
                the <Link href={`/sections/${section.node.id}/history`}>version history</Link>.
              </p>
            )}
            <p className="muted small">{COMPARED_WITH[change.basis]}</p>
            <DiffView
              before={change.before}
              after={change.after}
              sameMessage="This is what the official text already says."
              beforeHeading={
                change.basis === "now"
                  ? "Official text now"
                  : change.basis === "replaced"
                    ? "The text it replaced"
                    : "Official text when it was proposed"
              }
              afterHeading={approved ? "Text as approved" : "Proposed text"}
              whereToLook={approved ? "Open the full text as approved to see it." : "Open the full proposed text to see it."}
            />
            <details className="full-text">
              <summary>{approved ? "Full text as approved" : "Full proposed text"}</summary>
              <div className="official-box">
                <RichText doc={change.after} />
              </div>
            </details>
          </>
        ) : (
          <>
            {standingNotice}
            {/* Open: what it will do, with the sections as they are named now. Decided: the sentence it was decided under. */}
            <p>{displayTitle(view, tree)}.</p>
            {open && view.structureChange?.action === "archive" && (
              <p className="muted">
                Archiving hides the section and everything under it. Nothing is deleted, and it can be
                restored.
              </p>
            )}
            {approved && created && (
              <p>
                The new section:{" "}
                <Link href={`/sections/${created.id}`}>
                  {created.number} {created.title}
                </Link>
              </p>
            )}
          </>
        )}
      </section>

      <ProposalActions
        proposalId={view.id}
        seen={
          change
            ? { revision: view.revision, currentVersionId: change.currentVersionId }
            : { revision: view.revision }
        }
        // Which buttons: the rules layer's helpers say. (Nothing can be approved,
        // endorsed or changed while its section is archived; nothing approved or
        // endorsed while it is out of date or already says what is official.)
        show={{
          approve: choices.approve,
          alone: choices.alone,
          decline: open && can(user, "approve") && !mine,
          edit: canEditProposal(view, user),
          withdraw: open && can(user, "propose") && mine,
          endorse: canEndorse(view, user),
          approveToo: canApproveToo(view, user),
        }}
        otherApprovers={joinNames(others)}
        // Someone who can approve is asked first: Endorse is not a softer Approve.
        endorseAsks={can(user, "approve") ? endorseConfirm(view) : null}
        afterEndorse={
          waiting?.step === "approve" && waiting.ids.includes(user.id)
            ? "Endorsed. It is still waiting for your approval."
            : null
        }
        note={whyNoEdit}
      />

      <section className="block" aria-labelledby="approvals-heading">
        <h2 id="approvals-heading">Approvals</h2>
        <ul className="plain-list">
          {view.approvals.map((approval) => (
            <li key={approval.userId}>
              {approval.name} approved {formatDateTime(approval.at)}
              {approval.userId === view.proposedById && !view.direct && !view.byAi ? " (proposed it)" : ""}
            </li>
          ))}
          {waitingLine && <li className="muted">{waitingLine}</li>}
        </ul>
        {view.endorsements.map((endorsement) => (
          <p key={endorsement.userId} className="endorsements">
            {endorsementLine(endorsement)}
          </p>
        ))}
      </section>

      {/* Supporting papers. They are not part of what is approved: adding one changes nothing about the proposal itself. */}
      <RecordFiles
        kind="proposal"
        recordId={view.id}
        files={files}
        canAdd={canManageFiles}
        canTakeOff={canManageFiles}
        note={canManageFiles && !open ? DECIDED_KEEPS_FILES : undefined}
        choices={documentChoices}
      />

      {notes.length > 0 && (
        <section className="block" aria-labelledby="notes-heading">
          <h2 id="notes-heading">From these notes</h2>
          <div className="notes">
            {notes.map((note) => (
              <NoteBlock
                key={note.id}
                // This page is the proposal, so the note does not need to point back to it.
                note={toNoteBlockData(
                  note,
                  user.id,
                  tree,
                  (noteProposals.get(note.id) ?? []).filter((proposal) => proposal.id !== view.id),
                  noteTodos.get(note.id),
                  noteFiles.get(note.id),
                  { actions: noteAi.get(note.id), viewer: user },
                )}
                mode="discussion"
                canWrite={false}
                canComment={false}
              />
            ))}
          </div>
        </section>
      )}

      <section className="block" aria-labelledby="comments-heading">
        <h2 id="comments-heading">Comments</h2>
        {comments.length > 0 ? (
          <ul className="proposal-comments" aria-label="Comments on this proposal">
            {comments.map((comment) => (
              <li key={comment.id}>
                <p className="byline">
                  {formatDateTime(comment.createdAt)} · <span className="who">{comment.authorName}</span>
                </p>
                <RichText doc={comment.body} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No comments yet.</p>
        )}
        {can(user, "comment") && <ProposalCommentBox proposalId={view.id} />}
      </section>
    </article>
  );
}
