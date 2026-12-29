import { sql } from "drizzle-orm";
import { type Tx, asUser } from "@/db/client";
import { BUSINESS_LABELS } from "../business";
import { loadHandbook } from "../handbooks";
import { type NoteView, loadDiscussion } from "../notes";
import { approvalLine, endorsementLine, loadOfficial } from "../official";
import { type Actor, assertCan } from "../permissions";
import { type RichDoc, isEmptyDoc } from "../richtext";
import { type SectionNode, flattenTree, isUuid, loadTree, pathTo } from "../sections";
import { centralDateKey, formatDateTime } from "../time";
import { ExportProblem, MAX_PARTS } from "./problems";

/**
 * What goes into an exported file, as one plain value: the same for Word
 * and for PDF. It is read from the database in one read-only transaction
 * (`readOnly`), as the person, so the database's own rules on who may read
 * apply, and the database itself refuses any write.
 *
 * What a part holds: the section's current official text and its approval
 * line. With "include discussion" also its endorsement lines and its
 * Discussion as the section page shows it with no filter: all of it,
 * newest first. Never: waiting proposals, earlier versions, linked
 * records, lists of records, removed notes, earlier wordings of a note.
 */

/** The few fixed words an export adds itself. */
export const MANUAL_TITLE = "Plant Perfect Fargo Manual";
export const NO_OFFICIAL_TEXT = "No official text yet.";
export const DISCUSSION_HEADING = "Discussion";
export const NO_DISCUSSION = "No discussion yet.";
export const INTERNAL_COPY = "Internal copy. Includes discussion.";
export const CONTENTS_HEADING = "Contents";

export type ExportComment = { heading: string; body: RichDoc };
export type ExportNote = { heading: string; body: RichDoc; comments: ExportComment[] };

export type ExportPart = {
  id: string;
  /** "2.1"; null in a handbook, which has its own order. */
  number: string | null;
  title: string;
  level: 1 | 2 | 3;
  /** The current official text; null when the section has none. */
  official: RichDoc | null;
  /** "Approved by Kale and Casey, Nov 12, 2026", as on the section's page; null when nothing was ever approved. */
  approval: string | null;
  /** Only with "include discussion". */
  endorsements: string[];
  /** Only with "include discussion". */
  discussion: ExportNote[];
};

export type ExportModel = {
  title: string;
  subtitle: string | null;
  madeAt: Date;
  /** True when discussion was asked for: the file says so under its title and on every page. */
  internal: boolean;
  /** A handbook: a title page, a contents list, and every part on a new page. */
  handbook: boolean;
  parts: ExportPart[];
  /** The file's name without its ending. */
  fileBase: string;
};

/** What a part is called in a sentence and in a heading: "2.1 Wages", or just the name. */
export function partLabel(part: Pick<ExportPart, "number" | "title">): string {
  return part.number ? `${part.number} ${part.title}` : part.title;
}

/**
 * Run `read` as the person, in a transaction the database is told is read
 * only: whatever the code inside does, the database refuses to write. Every
 * export reads through this, so an export can never change anything.
 */
export async function readOnly<T>(actor: Actor, read: (tx: Tx) => Promise<T>): Promise<T> {
  return asUser(actor.id, async (tx) => {
    await tx.execute(sql`set transaction read only`);
    return read(tx);
  });
}

/** A name that is safe as a file's name: letters, digits and the usual signs stay; anything else becomes one "-". */
export function fileNameFrom(text: string): string {
  const name = text
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}._()&'-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80)
    .replace(/[-.]+$/g, "");
  return name || "Export";
}

function noteHeading(note: NoteView): string {
  const said = `${note.authorName}, ${formatDateTime(note.createdAt)}`;
  return note.businessTag ? `${said} · ${BUSINESS_LABELS[note.businessTag]}` : said;
}

async function loadPart(tx: Tx, tree: SectionNode[], node: SectionNode, shape: { number: boolean; level: 1 | 2 | 3; discussion: boolean }): Promise<ExportPart> {
  const official = await loadOfficial(tx, node.id);
  const hasText = official !== null && !isEmptyDoc(official.content);
  const approved = official ? approvalLine(official.approvals) : null;
  const notes = shape.discussion ? await loadDiscussion(tx, tree, node.id) : [];
  return {
    id: node.id,
    number: shape.number ? node.number : null,
    title: node.title,
    level: shape.level,
    official: hasText ? official.content : null,
    // (As the section's page says it when the official text was taken away again.)
    approval: approved ? (hasText ? approved : `Official text removed. ${approved}.`) : null,
    endorsements: shape.discussion && official ? official.endorsements.map(endorsementLine) : [],
    discussion: notes.map((note) => ({
      heading: noteHeading(note),
      body: note.body,
      comments: note.comments.map((comment) => ({
        heading: `Comment by ${comment.authorName}, ${formatDateTime(comment.createdAt)}`,
        body: comment.body,
      })),
    })),
  };
}

/**
 * The sections that were ticked, as a file's content. What is ticked is
 * what is exported, exactly: nothing is added that was not sent. The order
 * is always the manual's order, whatever order the ticks arrived in.
 */
export async function loadExport(
  tx: Tx,
  actor: Actor,
  input: { sectionIds: unknown; discussion: boolean; now?: Date },
): Promise<ExportModel> {
  assertCan(actor, "read");
  const sent = input.sectionIds;
  if (!Array.isArray(sent) || sent.length === 0) throw new ExportProblem("none");
  if (sent.some((id) => typeof id !== "string" || !isUuid(id))) throw new ExportProblem("gone");
  const wanted = new Set((sent as string[]).map((id) => id.toLowerCase()));
  if (wanted.size > MAX_PARTS) throw new ExportProblem("too_many");

  const tree = await loadTree(tx);
  const nodes = flattenTree(tree).filter((node) => wanted.has(node.id));
  // A section that is not in use any more (archived, or under an archived one) is never exported.
  if (nodes.length !== wanted.size) throw new ExportProblem("gone");

  const top = Math.min(...nodes.map((node) => node.depth));
  const parts: ExportPart[] = [];
  for (const node of nodes) {
    const level = Math.min(3, Math.max(1, node.depth - top + 1)) as 1 | 2 | 3;
    parts.push(await loadPart(tx, tree, node, { number: true, level, discussion: input.discussion }));
  }

  const madeAt = input.now ?? new Date();
  // One section, with or without what is under it, gives the file that section's name.
  const first = nodes[0];
  const oneSection = nodes.every((node) => pathTo(tree, node.id).some((step) => step.id === first.id));
  const base = oneSection ? fileNameFrom(`${first.number}-${first.title}`) : `Manual-${centralDateKey(madeAt)}`;
  return {
    title: MANUAL_TITLE,
    subtitle: null,
    madeAt,
    internal: input.discussion,
    handbook: false,
    parts,
    fileBase: input.discussion ? `${base}-internal` : base,
  };
}

/**
 * A saved handbook as a file's content: its parts in its own order, each
 * under the section's name without its manual number, all at the top
 * level. Official text only, always, each with its approval line: there is
 * no option for discussion here. Parts that are no longer in the manual or
 * have no official text right now are left out (the handbook's page says
 * which, before the buttons).
 */
export async function loadHandbookExport(tx: Tx, actor: Actor, handbookId: unknown, now?: Date): Promise<ExportModel> {
  assertCan(actor, "handbook");
  const handbook = typeof handbookId === "string" ? await loadHandbook(tx, handbookId) : null;
  if (!handbook || handbook.removedAt) throw new ExportProblem("no_handbook");
  const tree = await loadTree(tx);
  const nodes = new Map(flattenTree(tree).map((node) => [node.id, node]));
  const parts: ExportPart[] = [];
  for (const chosen of handbook.parts) {
    const node = nodes.get(chosen.sectionId);
    if (chosen.state !== "ok" || !node) continue;
    parts.push(await loadPart(tx, tree, node, { number: false, level: 1, discussion: false }));
  }
  if (parts.length === 0) throw new ExportProblem("nothing");
  return {
    title: handbook.title,
    subtitle: handbook.subtitle,
    madeAt: now ?? new Date(),
    internal: false,
    handbook: true,
    parts,
    fileBase: fileNameFrom(handbook.title),
  };
}

/** Every stored text of a model, in reading order (to find the pictures they name). */
export function textsOf(model: ExportModel): RichDoc[] {
  return model.parts.flatMap((part) => [
    ...(part.official ? [part.official] : []),
    ...part.discussion.flatMap((note) => [note.body, ...note.comments.map((comment) => comment.body)]),
  ]);
}
