import { type SQL, and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Queryable } from "@/db/client";
import { comments, noteRevisions, notes, officialVersions, proposals, sections, users } from "@/db/schema";
import { displayTitle, titleFieldsFor } from "./proposals";
import { notePath } from "./record-fields";
import { type SectionNode, findNode, isUuid, loadTree } from "./sections";
import { sourceNoteLabel } from "./todos";

/**
 * Which stored texts show a document as a picture (Phase 4, slice 5).
 * Read from the texts themselves: there are no link rows for this (see
 * `text-pictures.ts`, which holds the rule every save asks).
 */

/** A stored text that shows a document as a picture. */
export type TextUse = {
  kind: "official" | "proposal" | "note" | "comment";
  /**
   * The text, named as everywhere else: "Official text of 2.1 Wages",
   * "2.1 Wages, version 2", a proposal's title, "Note by Kale, Nov 20,
   * 2026", "Comment by Kale on ...".
   */
  label: string;
  /** Where it can be read. */
  href: string;
  /**
   * The text is in use right now: a section's current official text, an
   * open or approved proposal, a note or comment that is not removed.
   * False for an earlier version or wording, a declined or withdrawn
   * proposal and a removed note. Live ones come first.
   */
  live: boolean;
};

/**
 * Asked of the database, so that no text is read into the app to answer
 * it: does this stored text hold a picture node with this document's id?
 * A typed word that happens to be the id, or text that looks like the
 * node written out, is not one (those are text, not a node).
 */
function showsPicture(column: unknown, documentId: string): SQL {
  return sql`jsonb_path_exists(${column}, '$.** ? (@.type == "picture" && @.attrs.documentId == $id)'::jsonpath, jsonb_build_object('id', ${documentId}::text))`;
}

const author = alias(users, "text_author");

/**
 * Every stored text that shows this document as a picture, live ones
 * first. Everything stored counts: earlier versions of official text,
 * decided, declined and withdrawn proposals, removed notes and the
 * earlier wordings of a note.
 *
 * One line per section (its current official text, or else the newest
 * earlier version that shows the picture), per proposal, per note and per
 * comment. A text saved with "Edit official" or "Restore" is counted as
 * the version it made, not a second time as a proposal.
 *
 * `removedNotes: false` leaves out what stands in a removed note (for a
 * page read by someone who is not shown removed notes). Removing a
 * document always counts them.
 */
export async function textUsesOf(
  q: Queryable,
  documentId: string,
  options: { removedNotes?: boolean; tree?: SectionNode[] } = {},
): Promise<TextUse[]> {
  if (!isUuid(documentId)) return [];
  const id = documentId.toLowerCase();
  const withRemoved = options.removedNotes !== false;
  const tree = options.tree ?? (await loadTree(q));
  const uses: TextUse[] = [];

  // Official text, now and earlier.
  const versions = await q
    .select({
      sectionId: officialVersions.sectionId,
      version: officialVersions.version,
      title: sections.title,
    })
    .from(officialVersions)
    .innerJoin(sections, eq(sections.id, officialVersions.sectionId))
    .where(showsPicture(officialVersions.content, id))
    .orderBy(asc(officialVersions.sectionId), asc(officialVersions.version));
  if (versions.length > 0) {
    const sectionIds = [...new Set(versions.map((row) => row.sectionId))];
    const newest = new Map(
      (
        await q
          .select({ sectionId: officialVersions.sectionId, version: max(officialVersions.version) })
          .from(officialVersions)
          .where(inArray(officialVersions.sectionId, sectionIds))
          .groupBy(officialVersions.sectionId)
      ).map((row) => [row.sectionId, row.version]),
    );
    for (const sectionId of sectionIds) {
      const shown = versions.filter((row) => row.sectionId === sectionId);
      const last = shown[shown.length - 1];
      const node = findNode(tree, sectionId);
      const name = node ? `${node.number} ${node.title}` : `${last.title} (archived)`;
      const current = last.version === newest.get(sectionId);
      uses.push(
        current
          ? { kind: "official", label: `Official text of ${name}`, href: `/sections/${sectionId}`, live: node !== null }
          : { kind: "official", label: `${name}, version ${last.version}`, href: `/sections/${sectionId}/history`, live: false },
      );
    }
  }

  // Proposals, in any state. (A direct edit or a restore is the version it made.)
  const proposed = await q
    .select({ id: proposals.id, status: proposals.status })
    .from(proposals)
    .where(and(eq(proposals.direct, false), showsPicture(proposals.proposedOfficial, id)))
    .orderBy(asc(proposals.createdAt), asc(proposals.id));
  const proposalHref = (proposalId: string) => `/proposals/${proposalId}`;
  if (proposed.length > 0) {
    const titles = await titleFieldsFor(
      q,
      proposed.map((row) => row.id),
    );
    for (const row of proposed) {
      const fields = titles.get(row.id);
      if (!fields) continue;
      uses.push({
        kind: "proposal",
        label: `Proposal: ${displayTitle(fields, tree)}`,
        href: proposalHref(row.id),
        live: row.status === "open" || row.status === "approved",
      });
    }
  }

  // Notes: the wording as it is, and every earlier wording.
  const inBody = await q.select({ id: notes.id }).from(notes).where(showsPicture(notes.body, id));
  const inEarlier = await q
    .selectDistinct({ id: noteRevisions.noteId })
    .from(noteRevisions)
    .where(showsPicture(noteRevisions.body, id));
  const now = new Set(inBody.map((row) => row.id));
  const noteIds = [...new Set([...now, ...inEarlier.map((row) => row.id)])];
  if (noteIds.length > 0) {
    const rows = await q
      .select({ id: notes.id, logDate: notes.logDate, authorName: author.name, removedAt: notes.removedAt })
      .from(notes)
      .innerJoin(author, eq(author.id, notes.createdBy))
      .where(inArray(notes.id, noteIds))
      .orderBy(asc(notes.createdAt), asc(notes.id));
    for (const row of rows) {
      const removed = row.removedAt !== null;
      if (removed && !withRemoved) continue;
      const label = sourceNoteLabel({ authorName: row.authorName, logDate: row.logDate, removed });
      uses.push({
        kind: "note",
        label: now.has(row.id) ? label : `${label}, an earlier wording`,
        href: notePath(row),
        live: now.has(row.id) && !removed,
      });
    }
  }

  // Comments, on notes and on proposals. A comment never changes.
  const noteOf = alias(notes, "commented_note");
  const noteAuthor = alias(users, "commented_note_author");
  const said = await q
    .select({
      id: comments.id,
      authorName: author.name,
      proposalId: comments.proposalId,
      noteId: noteOf.id,
      logDate: noteOf.logDate,
      noteRemovedAt: noteOf.removedAt,
      noteAuthorName: noteAuthor.name,
    })
    .from(comments)
    .innerJoin(author, eq(author.id, comments.createdBy))
    .leftJoin(noteOf, eq(noteOf.id, comments.noteId))
    .leftJoin(noteAuthor, eq(noteAuthor.id, noteOf.createdBy))
    .where(showsPicture(comments.body, id))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  if (said.length > 0) {
    const titles = await titleFieldsFor(
      q,
      said.map((row) => row.proposalId).filter((value): value is string => value !== null),
    );
    for (const row of said) {
      if (row.noteId && row.logDate) {
        const removed = row.noteRemovedAt !== null;
        if (removed && !withRemoved) continue;
        const note = sourceNoteLabel({ authorName: row.noteAuthorName, logDate: row.logDate, removed });
        uses.push({
          kind: "comment",
          label: `Comment by ${row.authorName} on the ${note.charAt(0).toLowerCase()}${note.slice(1)}`,
          href: notePath({ id: row.noteId, logDate: row.logDate }),
          live: !removed,
        });
      } else if (row.proposalId) {
        const fields = titles.get(row.proposalId);
        uses.push({
          kind: "comment",
          label: `Comment by ${row.authorName} on the proposal${fields ? `: ${displayTitle(fields, tree)}` : ""}`,
          href: proposalHref(row.proposalId),
          live: true,
        });
      }
    }
  }

  // Live ones first; otherwise in the order found (official text, proposals, notes, comments).
  return [...uses.filter((use) => use.live), ...uses.filter((use) => !use.live)];
}

/**
 * The sentence that refuses to remove a document a text shows. It names
 * the first use (and says how many more there are).
 */
export function shownInTextSentence(uses: TextUse[]): string {
  const more = uses.length - 1;
  const where = `${uses[0].label}${more > 0 ? ` and ${more} more` : ""}`;
  return `This picture is shown in text (${where}), so it stays in Documents. A picture can be removed once no text, and no earlier version of a text, shows it.`;
}

/** Said on the document's own page in place of the Remove button. */
export const STAYS_IN_DOCUMENTS = "This picture is shown in text, so it stays in Documents.";
