import { desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { handbookConfigs, officialVersions, sections, users } from "@/db/schema";
import { logActivity } from "./activity";
import { type Actor, AppError, assertCan } from "./permissions";
import {
  FORM_UNREADABLE,
  NO_PERMISSION,
  type RecordHistory,
  cleanLine,
  goneSentence,
  goneWhileEditing,
  notAllowedByDatabase,
  parseSeen,
  personName,
  recordHistory,
  removedSentence,
  removedWhileEditing,
  requireChanged,
  requireNotChangedSince,
} from "./records";
import { type RichDoc, isEmptyDoc } from "./richtext";
import { type SectionNode, flattenTree, isUuid, loadTree } from "./sections";

/**
 * Saved handbooks (Phase 6): which sections of the manual go into the
 * Employee Handbook, in which order, under which title.
 *
 * A saved handbook holds none of the manual's words. An export reads the
 * official text as it is at that moment (`loadHandbookExport`), so a
 * handbook exported after the manual changed has the new words.
 *
 * Built like the operations records of Phase 4: Owners only (permission
 * `handbook`), a soft Remove with Restore, the "seen" time check when two
 * people edit one, and a line in the activity log for every change.
 */

const THING = "handbook";

export const HANDBOOK_LABELS = { title: "Title", subtitle: "Line under the title" } as const;
/** What the Title box starts with on a new handbook. */
export const HANDBOOK_TITLE_START = "Employee Handbook";
export const HANDBOOK_TITLE_MAX = 120;
export const HANDBOOK_SUBTITLE_MAX = 200;
/** The most parts one handbook may have (the most one exported file may hold). */
export const HANDBOOK_MAX_PARTS = 200;

export const NO_PARTS = "Add at least one part before saving.";
export const TOO_MANY_PARTS = `A handbook can have up to ${HANDBOOK_MAX_PARTS} parts. Take some out, then save again.`;
export const NO_OFFICIAL_TEXT_YET = "(no official text yet)";

/** One chosen part, as it stands right now. */
export type HandbookPart = {
  sectionId: string;
  /**
   * `ok`: in the manual, with official text. `gone`: no longer in the
   * manual (archived, or under an archived section). `no_text`: in the
   * manual, but with no official text right now.
   */
  state: "ok" | "gone" | "no_text";
  /** "2.1" (its number in the manual today); null when it is gone. */
  number: string | null;
  /** The section's name as stored. */
  title: string;
};

export type HandbookView = {
  id: string;
  title: string;
  subtitle: string | null;
  /** In the handbook's own order. */
  parts: HandbookPart[];
  updatedAt: Date;
  updatedByName: string | null;
  history: RecordHistory;
  removedAt: Date | null;
  removedByName: string | null;
};

/** A section that can be offered as a part. */
export type PartChoice = { id: string; number: string; title: string; depth: number; hasText: boolean };

const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");

function selectHandbooks(q: Queryable) {
  return q
    .select({
      id: handbookConfigs.id,
      title: handbookConfigs.title,
      subtitle: handbookConfigs.subtitle,
      sectionIds: handbookConfigs.sectionIds,
      createdAt: handbookConfigs.createdAt,
      createdByName: creator.name,
      updatedAt: handbookConfigs.updatedAt,
      updatedByName: changer.name,
      removedAt: handbookConfigs.removedAt,
      removedByName: remover.name,
    })
    .from(handbookConfigs)
    .innerJoin(creator, eq(creator.id, handbookConfigs.createdBy))
    .leftJoin(changer, eq(changer.id, handbookConfigs.updatedBy))
    .leftJoin(remover, eq(remover.id, handbookConfigs.removedBy));
}

type HandbookRow = Awaited<ReturnType<typeof selectHandbooks>>[number];

/**
 * Which of these sections have official text right now: the newest version
 * of each is looked at, and a text with no words and no picture counts as
 * none (the same test the section page uses).
 */
export async function sectionsWithOfficialText(q: Queryable, sectionIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(sectionIds.filter(isUuid))];
  if (ids.length === 0) return new Set();
  const rows = await q
    .selectDistinctOn([officialVersions.sectionId], { sectionId: officialVersions.sectionId, content: officialVersions.content })
    .from(officialVersions)
    .where(inArray(officialVersions.sectionId, ids))
    .orderBy(officialVersions.sectionId, desc(officialVersions.version));
  return new Set(rows.filter((row) => !isEmptyDoc(row.content as RichDoc)).map((row) => row.sectionId));
}

/** Everything about the manual a handbook is read against: the sections in use, and which have official text. */
type Manual = { nodes: Map<string, SectionNode>; withText: Set<string>; storedTitles: Map<string, string> };

async function loadManual(q: Queryable, sectionIds: string[]): Promise<Manual> {
  const nodes = new Map(flattenTree(await loadTree(q)).map((node) => [node.id, node]));
  const withText = await sectionsWithOfficialText(q, sectionIds);
  // The names of sections that are no longer in the manual come from their rows: nothing is ever deleted.
  const missing = [...new Set(sectionIds.filter((id) => isUuid(id) && !nodes.has(id)))];
  const rows = missing.length === 0 ? [] : await q.select({ id: sections.id, title: sections.title }).from(sections).where(inArray(sections.id, missing));
  return { nodes, withText, storedTitles: new Map(rows.map((row) => [row.id, row.title])) };
}

function toPart(manual: Manual, sectionId: string): HandbookPart {
  const node = manual.nodes.get(sectionId);
  if (!node) return { sectionId, state: "gone", number: null, title: manual.storedTitles.get(sectionId) ?? "A section that no longer exists" };
  return { sectionId, state: manual.withText.has(sectionId) ? "ok" : "no_text", number: node.number, title: node.title };
}

function toView(row: HandbookRow, manual: Manual): HandbookView {
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    parts: row.sectionIds.map((id) => toPart(manual, id)),
    updatedAt: row.updatedAt,
    updatedByName: row.updatedByName,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

async function toViews(q: Queryable, rows: HandbookRow[]): Promise<HandbookView[]> {
  const manual = await loadManual(q, rows.flatMap((row) => row.sectionIds));
  return rows.map((row) => toView(row, manual));
}

/** The saved handbooks, the most recently changed first. Removed ones are left out. */
export async function listHandbooks(q: Queryable): Promise<HandbookView[]> {
  const rows = await selectHandbooks(q).where(isNull(handbookConfigs.removedAt)).orderBy(desc(handbookConfigs.updatedAt), desc(handbookConfigs.id));
  return toViews(q, rows);
}

/** Removed handbooks, the most recently removed first. */
export async function listRemovedHandbooks(q: Queryable): Promise<HandbookView[]> {
  const rows = await selectHandbooks(q).where(isNotNull(handbookConfigs.removedAt)).orderBy(desc(handbookConfigs.removedAt), desc(handbookConfigs.id));
  return toViews(q, rows);
}

/** One saved handbook, whether or not it has been removed (check `removedAt`). */
export async function loadHandbook(q: Queryable, handbookId: string): Promise<HandbookView | null> {
  if (typeof handbookId !== "string" || !isUuid(handbookId)) return null;
  const [row] = await selectHandbooks(q).where(eq(handbookConfigs.id, handbookId));
  return row ? (await toViews(q, [row]))[0] : null;
}

/** Every section of the manual, in the manual's order, with whether it can be a part (it has official text). */
export async function listPartChoices(q: Queryable): Promise<PartChoice[]> {
  const nodes = flattenTree(await loadTree(q));
  const withText = await sectionsWithOfficialText(q, nodes.map((node) => node.id));
  return nodes.map((node) => ({ id: node.id, number: node.number, title: node.title, depth: node.depth, hasText: withText.has(node.id) }));
}

/** "12 parts" / "1 part" */
export function partsCount(count: number): string {
  return count === 1 ? "1 part" : `${count} parts`;
}

/** The notices a handbook's page shows before its export buttons, when saved parts will be left out. Empty when none will. */
export function leftOutNotices(view: Pick<HandbookView, "parts">): string[] {
  const names = (state: HandbookPart["state"]) =>
    view.parts.filter((part) => part.state === state).map((part) => (part.number ? `${part.number} ${part.title}` : part.title));
  const gone = names("gone");
  const noText = names("no_text");
  const notices: string[] = [];
  if (gone.length > 0) notices.push(`These parts are no longer in the manual and will be left out: ${gone.join("; ")}`);
  if (noText.length > 0) notices.push(`These parts have no official text right now and will be left out: ${noText.join("; ")}`);
  return notices;
}

// ------------------------------------------------------------------- checks

export type HandbookInput = { title?: unknown; subtitle?: unknown; sectionIds?: unknown };

type HandbookValues = { title: string; subtitle: string | null; sectionIds: string[] };

/** Read and check what the handbook form sent, apart from what only the manual can answer. Nothing is saved here. */
function readHandbook(input: HandbookInput): HandbookValues {
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  const title = cleanLine(input.title, { label: HANDBOOK_LABELS.title, max: HANDBOOK_TITLE_MAX, required: true });
  const subtitle = cleanLine(input.subtitle, { label: HANDBOOK_LABELS.subtitle, max: HANDBOOK_SUBTITLE_MAX });
  const sent = input.sectionIds;
  if (!Array.isArray(sent) || sent.some((id) => typeof id !== "string" || !isUuid(id))) throw new AppError(FORM_UNREADABLE);
  const sectionIds = (sent as string[]).map((id) => id.toLowerCase());
  if (sectionIds.length === 0) throw new AppError(NO_PARTS);
  if (sectionIds.length > HANDBOOK_MAX_PARTS) throw new AppError(TOO_MANY_PARTS);
  return { title, subtitle, sectionIds };
}

/**
 * Check the chosen parts against the manual as it is now, inside the
 * save's own transaction: every part is a section in use that has official
 * text, and none is there twice. Each refusal names the part and says what
 * to do.
 */
async function checkParts(tx: Tx, sectionIds: string[]): Promise<void> {
  const manual = await loadManual(tx, sectionIds);
  const seen = new Set<string>();
  for (const id of sectionIds) {
    const part = toPart(manual, id);
    const name = part.number ? `${part.number} ${part.title}` : part.title;
    if (seen.has(id)) throw new AppError(`"${name}" is in the parts twice. Take one of them out, then save again.`);
    seen.add(id);
    if (part.state === "gone") throw new AppError(`"${name}" is no longer in the manual. Take it out of the parts, then save again.`);
    if (part.state === "no_text") {
      throw new AppError(`"${name}" has no official text right now, so it can't be a part. Take it out of the parts, then save again.`);
    }
  }
}

/** The row, held until the press is done; a plain-English error when it is missing (or removed). For buttons. */
async function requireHandbook(tx: Tx, handbookId: string, options: { allowRemoved?: boolean } = {}) {
  if (typeof handbookId !== "string" || !isUuid(handbookId)) throw new AppError(goneSentence(THING));
  const [row] = await tx.select().from(handbookConfigs).where(eq(handbookConfigs.id, handbookId)).for("update");
  if (!row) {
    // A row the person may read but not hold is a matter of permission, not a missing handbook.
    const [there] = await tx.select({ id: handbookConfigs.id }).from(handbookConfigs).where(eq(handbookConfigs.id, handbookId));
    throw new AppError(there ? NO_PERMISSION : goneSentence(THING));
  }
  if (row.removedAt && !options.allowRemoved) throw new AppError(removedSentence(THING));
  return row;
}

// ------------------------------------------------------------------ changes

/** Save a new handbook. (`now` exists for tests; the database checks that it is the real time.) */
export async function addHandbook(actor: Actor, input: HandbookInput & { now?: Date }): Promise<{ id: string }> {
  assertCan(actor, "handbook");
  const values = readHandbook(input);
  const now = input.now ?? new Date();
  return asUser(actor.id, async (tx) => {
    await checkParts(tx, values.sectionIds);
    const [created] = await tx
      .insert(handbookConfigs)
      .values({ ...values, createdAt: now, createdBy: actor.id, updatedAt: now, updatedBy: actor.id })
      .returning({ id: handbookConfigs.id })
      .catch(notAllowedByDatabase);
    await logActivity(tx, actor.id, {
      action: "handbook.added",
      entityType: "handbook",
      entityId: created.id,
      summary: `Added the handbook "${values.title}" (${partsCount(values.sectionIds.length)})`,
      data: { title: values.title, sectionIds: values.sectionIds },
    });
    return { id: created.id };
  });
}

const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * Save a handbook's edit form. `seen` is the time it was last changed when
 * the form's page was drawn (`parseSeen`): if someone has changed it since,
 * the save is refused in a sentence that says who, and the same press sent
 * again replaces their changes. Saving exactly what is stored changes
 * nothing and is quietly accepted.
 */
export async function editHandbook(actor: Actor, handbookId: string, input: HandbookInput, seen: unknown): Promise<{ changed: boolean }> {
  assertCan(actor, "handbook");
  const values = readHandbook(input);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (typeof handbookId !== "string" || !isUuid(handbookId)) throw new AppError(goneWhileEditing(THING));
    const [row] = await tx.select().from(handbookConfigs).where(eq(handbookConfigs.id, handbookId)).for("update");
    if (!row) {
      const [there] = await tx.select({ id: handbookConfigs.id }).from(handbookConfigs).where(eq(handbookConfigs.id, handbookId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const words: string[] = [];
    if (row.title !== values.title) words.push("title");
    if (row.subtitle !== values.subtitle) words.push("line under the title");
    if (!sameOrder(row.sectionIds, values.sectionIds)) words.push("parts");
    if (words.length === 0) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);
    await checkParts(tx, values.sectionIds);

    requireChanged(
      await tx
        .update(handbookConfigs)
        .set({ ...values, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(handbookConfigs.id, handbookId))
        .returning({ id: handbookConfigs.id }),
    );
    await logActivity(tx, actor.id, {
      action: "handbook.changed",
      entityType: "handbook",
      entityId: handbookId,
      summary: `Changed the handbook "${values.title}": ${words.join(", ")}`,
      data: { title: values.title, sectionIds: values.sectionIds },
    });
    return { changed: true };
  });
}

/** Remove a handbook (soft: it is hidden, and can be restored). A second press changes nothing. */
export async function removeHandbook(actor: Actor, handbookId: string): Promise<void> {
  assertCan(actor, "handbook");
  await asUser(actor.id, async (tx) => {
    const row = await requireHandbook(tx, handbookId, { allowRemoved: true });
    if (row.removedAt) return;
    const now = new Date();
    requireChanged(
      await tx
        .update(handbookConfigs)
        .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
        .where(eq(handbookConfigs.id, handbookId))
        .returning({ id: handbookConfigs.id }),
    );
    await logActivity(tx, actor.id, {
      action: "handbook.removed",
      entityType: "handbook",
      entityId: handbookId,
      summary: `Removed the handbook "${row.title}"`,
    });
  });
}

/** Put a removed handbook back as it was. A second press changes nothing. */
export async function restoreHandbook(actor: Actor, handbookId: string): Promise<void> {
  assertCan(actor, "handbook");
  await asUser(actor.id, async (tx) => {
    const row = await requireHandbook(tx, handbookId, { allowRemoved: true });
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(handbookConfigs)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(handbookConfigs.id, handbookId))
        .returning({ id: handbookConfigs.id }),
    );
    await logActivity(tx, actor.id, {
      action: "handbook.restored",
      entityType: "handbook",
      entityId: handbookId,
      summary: `Restored the handbook "${row.title}"`,
    });
  });
}
