import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { OfficialBlock } from "@/components/OfficialBlock";
import { RichText } from "@/components/RichText";
import { ActionButton } from "@/components/decisions/ActionButton";
import { endorseConfirm } from "@/components/decisions/endorse";
import { NoteBlock } from "@/components/notes/NoteBlock";
import { toNoteBlockData } from "@/components/notes/data";
import { HomeBlock } from "@/components/records/HomeBlock";
import { LinkedRecords } from "@/components/records/LinkedRecords";
import { asUser } from "@/db/client";
import { aiAvailable } from "@/lib/ai/client";
import { aiActionsForNotes } from "@/lib/ai/log";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { attachmentsFor } from "@/lib/documents";
import { loadHomeBlock, loadLinkedRecords } from "@/lib/home-blocks";
import { loadDiscussion } from "@/lib/notes";
import { approvalLine, endorsementLine, loadOfficial } from "@/lib/official";
import { can } from "@/lib/permissions";
import {
  activeApprovers,
  canApproveToo,
  canEndorse,
  displayTitle,
  listOpenProposalsForSection,
  loadProposal,
  proposalsForNotes,
  waitingText,
} from "@/lib/proposals";
import { isEmptyDoc } from "@/lib/richtext";
import { isUuid, loadTree, pathTo } from "@/lib/sections";
import { centralDateKey, formatDate } from "@/lib/time";
import { todosForNotes } from "@/lib/todos";
import { loadUserNames } from "@/lib/users";
import { addApprovalAction, endorseProposalAction } from "../../proposals/actions";

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/** "Draft with AI" waits for the AI's answer: let a press on this page run that long where the app is hosted. */
export const maxDuration = 120;

type Order = "newest" | "oldest";
type BusinessFilter = "garden_center" | "coffee_shop" | null;

/** The section's address with the Discussion order and filter kept in it. */
function discussionHref(sectionId: string, order: Order, business: BusinessFilter): string {
  const query = new URLSearchParams();
  if (order === "oldest") query.set("order", "oldest");
  if (business) query.set("business", business);
  const text = query.toString();
  return `/sections/${sectionId}${text ? `?${text}` : ""}`;
}

/** One choice in a row of choices: plain text when it is the current one, a link otherwise. */
function Choice({ href, current, children }: { href: string; current: boolean; children: string }) {
  return current ? (
    <span className="current" aria-current="true">
      {children}
    </span>
  ) : (
    // Stay where you are on the page; only the list below changes.
    <Link href={href} scroll={false}>
      {children}
    </Link>
  );
}

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  if (!isUuid(id)) return null;
  // The US Central day, for what is overdue in a list of records shown here.
  const today = centralDateKey();
  return asUser(user.id, async (tx) => {
    const tree = await loadTree(tx);
    const path = pathTo(tree, id);
    const node = path.at(-1);
    if (!node) return null;
    const official = await loadOfficial(tx, id);
    return {
      user,
      tree,
      path,
      node,
      today,
      // A section that is the home of a list of operations records (7.1
      // Vendor Contacts, 7.2 Order Deadlines) shows that list; null otherwise.
      homeBlock: await loadHomeBlock(tx, id, today),
      // The to-dos (not done) and quotes that are linked to this section; null when nothing is.
      linked: await loadLinkedRecords(tx, id, today),
      official,
      // The approved change behind the text on screen: its approvals can still grow.
      officialProposal: official ? await loadProposal(tx, official.proposalId) : null,
      waiting: await listOpenProposalsForSection(tx, id),
      approvers: await activeApprovers(tx),
      names: await loadUserNames(tx),
    };
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? `${data.node.number} ${data.node.title}` : "Section not found" };
}

export default async function SectionPage({ params, searchParams }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, tree, path, node, today, homeBlock, linked, official, officialProposal, waiting, approvers, names } = data;

  // The Discussion's order and business filter live in the address.
  const query = await searchParams;
  const order: Order = query.order === "oldest" ? "oldest" : "newest";
  const business: BusinessFilter =
    query.business === "garden_center" || query.business === "coffee_shop" ? query.business : null;
  const { thread, noteProposals, noteTodos, noteFiles, noteAi, aiOn, hasDiscussion } = await asUser(user.id, async (tx) => {
    const notes = await loadDiscussion(tx, tree, node.id, { order, business });
    return {
      thread: notes,
      // What the AI did from each note (its line, its marks, Undo), and whether AI can be asked right now.
      noteAi: await aiActionsForNotes(
        tx,
        notes.map((note) => note.id),
      ),
      aiOn: await aiAvailable(tx),
      // Draft with AI needs a note in the Discussion, whatever the filter above it shows.
      hasDiscussion: notes.length > 0 || (business !== null && (await loadDiscussion(tx, tree, node.id)).length > 0),
      noteProposals: await proposalsForNotes(
        tx,
        notes.map((note) => note.id),
      ),
      // The to-dos made from each note are listed under it, as in the Daily Log.
      noteTodos: await todosForNotes(
        tx,
        notes.map((note) => note.id),
      ),
      // The files added to each note are listed under it too.
      noteFiles: await attachmentsFor(
        tx,
        "note",
        notes.map((note) => note.id),
      ),
    };
  });
  const canComment = can(user, "comment");
  const parents = path.slice(0, -1);
  const updatedBy = node.updatedBy ? names.get(node.updatedBy) : null;
  const hasOfficialText = official !== null && !isEmptyDoc(official.content);
  const approved = official ? approvalLine(official.approvals) : null;

  return (
    <article>
      <header className="page-head">
        {parents.length > 0 && (
          <nav className="crumbs" aria-label="Parent sections">
            {parents.map((parent, index) => (
              <span key={parent.id}>
                {index > 0 && " / "}
                <Link href={`/sections/${parent.id}`}>
                  {parent.number} {parent.title}
                </Link>
              </span>
            ))}
          </nav>
        )}
        <h1>
          <span className="num">{node.number}</span> {node.title}
        </h1>
        <p className="meta">
          Last updated {formatDate(node.updatedAt)}
          {updatedBy ? ` by ${updatedBy}` : " (starting setup)"}
        </p>
        {/* Quiet: to the Export page, with this section and what is under it ticked. */}
        <p className="page-head-link">
          <Link className="tap-link" href={`/export?section=${node.id}`} aria-label={`Export ${node.number} ${node.title}`}>
            Export
          </Link>
        </p>
      </header>

      {node.children.length > 0 && (
        <section className="block" aria-labelledby="subsections-heading">
          <div className="block-head">
            <h2 id="subsections-heading">Subsections</h2>
          </div>
          <ul className="sublist">
            {node.children.map((child) => (
              <li key={child.id}>
                <Link href={`/sections/${child.id}`}>
                  <span className="num">{child.number}</span>
                  <span>{child.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <OfficialBlock
        // A new saved version resets the block, so it never shows stale text.
        key={official?.id ?? "none"}
        sectionId={node.id}
        doc={official?.content ?? null}
        versionId={official?.id ?? null}
        canEdit={can(user, "edit_official")}
        canPropose={can(user, "propose")}
        canDraftWithAi={aiOn && hasDiscussion && can(user, "propose") && can(user, "approve")}
      >
        {waiting.length > 0 && (
          <div className="official-notices">
            {waiting.map((proposal) => {
              // Who it is waiting for, and for what ("Waiting for you").
              const who = waitingText(proposal, approvers, user.id);
              return (
                <p key={proposal.id} className="notice">
                  Waiting for approval:{" "}
                  <Link href={`/proposals/${proposal.id}`}>{displayTitle(proposal, tree)}</Link>
                  {who && `. ${who}${who.endsWith(".") ? "" : "."}`}
                </p>
              );
            })}
          </div>
        )}
        <div className="official-box">
          {hasOfficialText && official ? (
            <RichText doc={official.content} />
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              No official text yet.
            </p>
          )}
          {approved && hasOfficialText && <p className="approval">{approved}</p>}
          {approved && !hasOfficialText && (
            <p className="meta">
              Official text removed. {approved}.
            </p>
          )}
          {official?.endorsements.map((endorsement) => (
            <p key={endorsement.userId} className="endorsements">
              {endorsementLine(endorsement)}
            </p>
          ))}
          {official && (
            <div className="official-actions">
              {officialProposal && canApproveToo(officialProposal, user) && (
                <ActionButton
                  label="I approve too"
                  look="quiet"
                  action={addApprovalAction.bind(null, officialProposal.id)}
                />
              )}
              {officialProposal && canEndorse(officialProposal, user) && (
                <ActionButton
                  label="Endorse"
                  look="quiet"
                  action={endorseProposalAction.bind(null, officialProposal.id, {
                    revision: officialProposal.revision,
                  })}
                  // Someone who can approve is asked first: it is not a softer "I approve too".
                  confirm={can(user, "approve") ? endorseConfirm(officialProposal) : undefined}
                />
              )}
              <Link href={`/sections/${node.id}/history`}>Version history</Link>
            </div>
          )}
        </div>
      </OfficialBlock>

      {/* The list this section is the home of, if any: between Official and Discussion, and part of neither. */}
      {homeBlock && <HomeBlock block={homeBlock} canManage={can(user, "manage_records")} today={today} />}

      {/* What is linked to this section, drawn only when something is. */}
      {linked && <LinkedRecords linked={linked} canManage={can(user, "manage_records")} today={today} />}

      <section className="block" aria-labelledby="discussion-heading">
        <div className="block-head">
          <h2 id="discussion-heading">Discussion</h2>
        </div>
        {(thread.length > 0 || business) && (
          <nav className="discussion-controls" aria-label="Discussion order and filter">
            <span>
              <Choice href={discussionHref(node.id, "newest", business)} current={order === "newest"}>
                Newest first
              </Choice>
              {" · "}
              <Choice href={discussionHref(node.id, "oldest", business)} current={order === "oldest"}>
                Oldest first
              </Choice>
            </span>
            <span>
              <Choice href={discussionHref(node.id, order, null)} current={business === null}>
                All
              </Choice>
              {" · "}
              <Choice
                href={discussionHref(node.id, order, "garden_center")}
                current={business === "garden_center"}
              >
                {BUSINESS_LABELS.garden_center}
              </Choice>
              {" · "}
              <Choice
                href={discussionHref(node.id, order, "coffee_shop")}
                current={business === "coffee_shop"}
              >
                {BUSINESS_LABELS.coffee_shop}
              </Choice>
            </span>
          </nav>
        )}
        <div className="discussion-box">
          {thread.length > 0 ? (
            <div className="notes">
              {thread.map((note) => (
                <NoteBlock
                  key={note.id}
                  note={toNoteBlockData(note, user.id, tree, noteProposals.get(note.id), noteTodos.get(note.id), noteFiles.get(note.id), {
                    actions: noteAi.get(note.id),
                    viewer: user,
                  })}
                  mode="discussion"
                  canWrite={false}
                  canComment={canComment}
                />
              ))}
            </div>
          ) : business ? (
            <p className="muted">No notes here match this filter.</p>
          ) : (
            <p className="muted">
              No discussion yet. Notes sorted into this section will show here, word for word, with
              who wrote them and when.
            </p>
          )}
        </div>
      </section>
    </article>
  );
}
