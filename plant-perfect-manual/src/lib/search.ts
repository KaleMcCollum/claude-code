import { type SQL, and, desc, eq, exists, ilike, inArray, isNull, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Queryable } from "@/db/client";
import {
  comments,
  documentLinks,
  documents,
  noteSections,
  notes,
  officialVersions,
  orderDeadlines,
  payments,
  proposals,
  quotes,
  todos,
  users,
  vendors,
} from "@/db/schema";
import type { BusinessTag } from "./business";
import { findMilestones } from "./milestones";
import { formatMoney } from "./money";
import { type NoteSectionLink, businessFilterTags, loadNoteSectionLinks } from "./notes";
import { paymentTitle } from "./payments";
import { type ProposalTitleFields, sectionAndBelow, titleFieldsFor } from "./proposals";
import {
  DOC_KIND_WORDS,
  type DocKind,
  type OrderStatus,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  type QuoteStatus,
  RECORDS_KIND_PATHS,
  type TodoStatus,
  documentPath,
  formatFileSize,
  milestoneOnTimelinePath,
  todoPath,
} from "./record-fields";
import { type SectionNode, findNode, flattenTree } from "./sections";
import { centralDay } from "./sqltime";
import { centralDateKey } from "./time";
import { vendorLabel, vendorLabelFor } from "./vendors";

/**
 * Global search. It covers section names, current official text, notes
 * (which are also the Discussion), comments (on notes and on proposals),
 * proposals, and the operations records: to-dos, quotes, vendors,
 * payments, order deadlines, the milestones of the timeline, and the
 * documents of the library (by their names; what is inside a file is not
 * searched).
 *
 * What is searched in each kind of record, and what its filters look at:
 *
 *   To-do          title, description. Date: the due date (the day it was
 *                  added when it has none). Section: its linked section.
 *   Quote          project, notes, the vendor's name and company. Date:
 *                  the date received (the day it was added when empty).
 *                  Section: its linked section.
 *   Vendor         name, company, what they handle, notes, phone, email.
 *                  No date, no section.
 *   Payment        who was paid, purpose, the way it was paid. Date: the
 *                  day it was paid. No section.
 *   Order deadline what is being ordered, notes, the vendor. Date: the
 *                  order-by date. No section.
 *   Milestone      name. Date: the date it shows (its own, or its tied
 *                  record's). No section, no business.
 *   Document       its name only. Date: the day it was added. Section:
 *                  the sections it is linked to.
 *
 * "Written by" is who added the record (for a document: who uploaded it). Removed records are never found,
 * and amounts are not searched. A kind that lacks what a filter asks
 * about is left out while that filter is in use, as section names are.
 */

export type SearchHit = {
  sectionId: string;
  number: string;
  title: string;
  /** A short piece of the official text around the match, when the match is in the text. */
  excerpt: string | null;
};

export type NoteHit = {
  noteId: string;
  /** The Daily Log day the note is on, e.g. "2026-11-10". */
  logDate: string;
  createdAt: Date;
  authorName: string;
  excerpt: string;
  businessTag: BusinessTag | null;
  sections: NoteSectionLink[];
};

/**
 * A comment that matched. It is on a note or on a proposal: exactly one of
 * `noteId` and `proposalId` is set, and that is where its link goes
 * (`/daily-log/<logDate>#note-<noteId>` or `/proposals/<proposalId>`).
 */
export type CommentHit = {
  commentId: string;
  /** The note it is on. Null for a comment on a proposal. */
  noteId: string | null;
  /** The proposal it is on (a direct edit counts). Null for a comment on a note. */
  proposalId: string | null;
  /**
   * A comment on a note: the Daily Log day that note is on, e.g.
   * "2026-11-10". A comment on a proposal has no such day; this is then the
   * (US Central) day the comment was written.
   */
  logDate: string;
  createdAt: Date;
  authorName: string;
  excerpt: string;
};

/**
 * A proposal that matched. `title` is the stored title, which is what was
 * searched. The fields of `ProposalTitleFields` are there so the screen can
 * show `displayTitle(hit, tree)`, the same title as every other list.
 */
export type ProposalHit = ProposalTitleFields & {
  proposalId: string;
  createdAt: Date;
  /** Empty when the AI proposed it (Phase 5). */
  proposedByName: string | null;
  /** A piece of the title, description, proposed text or decline reason around the match. */
  excerpt: string;
};

/** What every operations record that matched carries. */
type RecordHit = {
  id: string;
  /** Where the hit leads: the record's own page (a milestone: its place on the timeline). */
  href: string;
  /** When it was added, and by whom. */
  createdAt: Date;
  addedByName: string | null;
  /** A short piece of its long text (description, notes) around the match, when a word was found there. */
  excerpt: string | null;
};

export type TodoHit = RecordHit & {
  title: string;
  dueDate: string | null;
  status: TodoStatus;
  businessTag: BusinessTag | null;
};

export type QuoteHit = RecordHit & {
  project: string;
  /** The vendor's label; it ends in "(removed)" when the vendor has been removed. */
  vendor: string;
  /** "$4,200.50", or null while there is none. (Amounts are shown, not searched.) */
  amount: string | null;
  status: QuoteStatus;
  receivedOn: string | null;
  businessTag: BusinessTag;
};

export type VendorHit = RecordHit & {
  /** "Name, Company". */
  label: string;
  handles: string | null;
  phone: string | null;
  email: string | null;
  businessTag: BusinessTag | null;
};

export type PaymentHit = RecordHit & {
  /** "$1,200.00 to Northside Electric": how a payment is named everywhere. */
  title: string;
  paidOn: string;
  method: PaymentMethod;
  purpose: string | null;
  businessTag: BusinessTag;
};

export type OrderHit = RecordHit & {
  what: string;
  /** The vendor's label; it ends in "(removed)" when the vendor has been removed. */
  vendor: string;
  dueDate: string;
  status: OrderStatus;
  businessTag: BusinessTag | null;
};

export type MilestoneHit = RecordHit & {
  name: string;
  /** The date the timeline shows for it, or null when it has none. */
  date: string | null;
  /** Its status in words (its own, or its tied record's). */
  statusWords: string | null;
};

export type DocumentHit = RecordHit & {
  name: string;
  kind: DocKind;
  /** The type as a plain word: "PDF", "Photo", "Word". */
  kindWords: string;
  /** "340 KB". */
  sizeWords: string;
  businessTag: BusinessTag | null;
};

export type SearchFilters = {
  /** First and last day to include, as "YYYY-MM-DD" in US Central time. */
  from?: string | null;
  to?: string | null;
  /** A section; its subsections are included. */
  sectionId?: string | null;
  business?: BusinessTag | null;
  /** Who wrote it. */
  authorId?: string | null;
};

export type SearchResults = {
  sections: SearchHit[];
  official: SearchHit[];
  /** The newest matching notes, at most MAX_PER_TYPE. */
  notes: NoteHit[];
  comments: CommentHit[];
  /** Written proposals (direct edits are found through the official text). */
  proposals: ProposalHit[];
  /** Operations records, each kind the newest added first, at most MAX_PER_TYPE of a kind. */
  todos: TodoHit[];
  quotes: QuoteHit[];
  vendors: VendorHit[];
  payments: PaymentHit[];
  orders: OrderHit[];
  milestones: MilestoneHit[];
  /** Documents of the library whose name matches, the newest added first, at most MAX_PER_TYPE. */
  documents: DocumentHit[];
  /** True when there were more matches than the list shows. */
  moreNotes: boolean;
  moreComments: boolean;
  moreTodos: boolean;
  moreQuotes: boolean;
  moreVendors: boolean;
  morePayments: boolean;
  moreOrders: boolean;
  moreMilestones: boolean;
  moreDocuments: boolean;
};

export const MAX_PER_TYPE = 50;

/** The part of the results that holds the operations records. */
type RecordResults = Pick<
  SearchResults,
  | "todos"
  | "quotes"
  | "vendors"
  | "payments"
  | "orders"
  | "milestones"
  | "documents"
  | "moreTodos"
  | "moreQuotes"
  | "moreVendors"
  | "morePayments"
  | "moreOrders"
  | "moreMilestones"
  | "moreDocuments"
>;

const NO_RECORDS: RecordResults = {
  todos: [],
  quotes: [],
  vendors: [],
  payments: [],
  orders: [],
  milestones: [],
  documents: [],
  moreTodos: false,
  moreQuotes: false,
  moreVendors: false,
  morePayments: false,
  moreOrders: false,
  moreMilestones: false,
  moreDocuments: false,
};
const EMPTY: SearchResults = {
  sections: [],
  official: [],
  notes: [],
  comments: [],
  proposals: [],
  moreNotes: false,
  moreComments: false,
  ...NO_RECORDS,
};

const MAX_WORDS = 6;

/**
 * The words to look for. A record matches when every word appears in it,
 * in any order ("scanner line buster" finds "scanners ... for line busters").
 */
export function searchWords(rawQuery: string): string[] {
  const query = rawQuery.trim().slice(0, 100);
  if (query.length < 2) return [];
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
}

/** Treat what the user typed as plain text, not as a search pattern. */
function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** Every word must appear somewhere in the column. */
function containsAll(column: AnyPgColumn, words: string[]): SQL | undefined {
  return and(...words.map((word) => ilike(column, likePattern(word))));
}

/** A short piece of the text around the first place one of the words appears. */
function excerptAround(text: string, words: string[], radius = 90): string {
  const lower = text.toLowerCase();
  const places = words.map((word) => ({ at: lower.indexOf(word), length: word.length })).filter((p) => p.at >= 0);
  const first = places.sort((a, b) => a.at - b.at)[0];
  if (!first) return text.slice(0, radius * 2);
  const start = Math.max(0, first.at - radius);
  const end = Math.min(text.length, first.at + first.length + radius);
  return (start > 0 ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : "");
}


export async function search(
  q: Queryable,
  tree: SectionNode[],
  rawQuery: string,
  filters: SearchFilters = {},
): Promise<SearchResults> {
  const query = rawQuery.trim().slice(0, 100);
  const words = searchWords(query);
  if (words.length === 0) return EMPTY;
  const nodes = flattenTree(tree);
  const byId = new Map(nodes.map((node) => [node.id, node]));

  // A section filter covers the section and everything under it.
  //  - Section names, official text and notes (with the comments on them)
  //    look at the sections as they are now: `sectionIds`. An archived
  //    subsection is not among them.
  //  - Proposals and the comments on them look at the stored sections,
  //    archived ones included: `proposalSectionIds`. What was proposed about
  //    a subsection stays under the section above it after the subsection
  //    is archived, as in the Decisions Log.
  let sectionIds: string[] | null = null;
  let proposalSectionIds: string[] | null = null;
  if (filters.sectionId) {
    const node = findNode(tree, filters.sectionId);
    if (!node) return EMPTY;
    sectionIds = [node, ...flattenTree(node.children)].map((n) => n.id);
    proposalSectionIds = await sectionAndBelow(q, node.id);
  }
  const businessTags = filters.business ? businessFilterTags(filters.business) : null;
  const hasDateOrPerson = Boolean(filters.from || filters.to || filters.authorId);

  // Section names. They have no date, author or business tag, so they are
  // only listed when none of those filters is in use.
  const sectionHits: SearchHit[] =
    hasDateOrPerson || businessTags
      ? []
      : nodes
          .filter((n) => !sectionIds || sectionIds.includes(n.id))
          .filter((n) => {
            const title = n.title.toLowerCase();
            return words.every((word) => title.includes(word)) || n.number === query;
          })
          .map((n) => ({ sectionId: n.id, number: n.number, title: n.title, excerpt: null }));

  // Official text: only the current version of each section counts. It has
  // no business tag, so a business filter leaves it out.
  const officialHits: SearchHit[] = [];
  if (!businessTags) {
    const rows = await q
      .select({
        sectionId: officialVersions.sectionId,
        version: officialVersions.version,
        text: officialVersions.contentText,
      })
      .from(officialVersions)
      .where(
        and(
          containsAll(officialVersions.contentText, words),
          sectionIds ? inArray(officialVersions.sectionId, sectionIds) : undefined,
          filters.authorId ? eq(officialVersions.createdBy, filters.authorId) : undefined,
          filters.from ? sql`${centralDay(officialVersions.createdAt)} >= ${filters.from}::date` : undefined,
          filters.to ? sql`${centralDay(officialVersions.createdAt)} <= ${filters.to}::date` : undefined,
        ),
      )
      .orderBy(desc(officialVersions.version));
    const latest = new Map<string, number>();
    const all = await q
      .select({ sectionId: officialVersions.sectionId, version: officialVersions.version })
      .from(officialVersions);
    for (const row of all) {
      latest.set(row.sectionId, Math.max(latest.get(row.sectionId) ?? 0, row.version));
    }
    for (const row of rows) {
      const node = byId.get(row.sectionId);
      if (!node || latest.get(row.sectionId) !== row.version) continue;
      officialHits.push({
        sectionId: node.id,
        number: node.number,
        title: node.title,
        excerpt: excerptAround(row.text, words),
      });
    }
    officialHits.sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true }));
  }

  /** True for notes filed (right now) under one of the wanted sections. */
  const filedUnder = (ids: string[]) =>
    exists(
      q
        .select({ one: sql`1` })
        .from(noteSections)
        .where(
          and(
            eq(noteSections.noteId, notes.id),
            isNull(noteSections.removedAt),
            inArray(noteSections.sectionId, ids),
          ),
        ),
    );

  const noteRows = await q
    .select({
      noteId: notes.id,
      logDate: notes.logDate,
      createdAt: notes.createdAt,
      authorName: users.name,
      text: notes.bodyText,
      businessTag: notes.businessTag,
    })
    .from(notes)
    .innerJoin(users, eq(users.id, notes.createdBy))
    .where(
      and(
        containsAll(notes.bodyText, words),
        isNull(notes.removedAt),
        filters.from ? sql`${notes.logDate} >= ${filters.from}::date` : undefined,
        filters.to ? sql`${notes.logDate} <= ${filters.to}::date` : undefined,
        filters.authorId ? eq(notes.createdBy, filters.authorId) : undefined,
        businessTags ? inArray(notes.businessTag, businessTags) : undefined,
        sectionIds ? filedUnder(sectionIds) : undefined,
      ),
    )
    .orderBy(desc(notes.createdAt), desc(notes.id))
    .limit(MAX_PER_TYPE + 1);
  // One extra row was asked for, only to know whether there are more.
  const moreNotes = noteRows.length > MAX_PER_TYPE;
  noteRows.length = Math.min(noteRows.length, MAX_PER_TYPE);
  const links = await loadNoteSectionLinks(
    q,
    tree,
    noteRows.map((row) => row.noteId),
  );
  const noteHits: NoteHit[] = noteRows.map((row) => ({
    noteId: row.noteId,
    logDate: row.logDate,
    createdAt: row.createdAt,
    authorName: row.authorName,
    excerpt: excerptAround(row.text, words),
    businessTag: row.businessTag,
    sections: links.get(row.noteId) ?? [],
  }));

  /**
   * True for proposals about one of the wanted sections (or that created one
   * of them). Hand it `proposalSectionIds`, which keeps archived subsections.
   */
  const aboutSection = (ids: string[]) =>
    sql`(${inArray(proposals.sectionId, ids)} or ${inArray(proposals.createdSectionId, ids)})`;

  // Comments, on notes and on proposals alike, are found by their own words,
  // author and date. The section and business filters look at what the
  // comment is on: a note's business tag and where it is filed; a proposal's
  // business tag and the section it is about (the same test as for the
  // proposals themselves, below). A comment on a direct edit is found too:
  // it is on that edit's own page. A comment on a removed note is not.
  const commentRows = await q
    .select({
      commentId: comments.id,
      noteId: comments.noteId,
      proposalId: comments.proposalId,
      noteLogDate: notes.logDate,
      createdAt: comments.createdAt,
      authorName: users.name,
      text: comments.bodyText,
    })
    .from(comments)
    .leftJoin(notes, eq(notes.id, comments.noteId))
    .leftJoin(proposals, eq(proposals.id, comments.proposalId))
    .innerJoin(users, eq(users.id, comments.createdBy))
    .where(
      and(
        containsAll(comments.bodyText, words),
        isNull(notes.removedAt),
        filters.from ? sql`${centralDay(comments.createdAt)} >= ${filters.from}::date` : undefined,
        filters.to ? sql`${centralDay(comments.createdAt)} <= ${filters.to}::date` : undefined,
        filters.authorId ? eq(comments.createdBy, filters.authorId) : undefined,
        businessTags
          ? sql`(${inArray(notes.businessTag, businessTags)} or ${inArray(proposals.businessTag, businessTags)})`
          : undefined,
        sectionIds && proposalSectionIds
          ? sql`(${filedUnder(sectionIds)} or ${aboutSection(proposalSectionIds)})`
          : undefined,
      ),
    )
    .orderBy(desc(comments.createdAt), desc(comments.id))
    .limit(MAX_PER_TYPE + 1);
  const moreComments = commentRows.length > MAX_PER_TYPE;
  commentRows.length = Math.min(commentRows.length, MAX_PER_TYPE);
  const commentHits: CommentHit[] = commentRows.map((row) => ({
    commentId: row.commentId,
    noteId: row.noteId,
    proposalId: row.proposalId,
    logDate: row.noteLogDate ?? centralDateKey(row.createdAt),
    createdAt: row.createdAt,
    authorName: row.authorName,
    excerpt: excerptAround(row.text, words),
  }));

  // Proposals: found by their title, description, proposed text or the
  // reason they were declined for. The date filter uses the day it was
  // proposed, the author filter who proposed it.
  const proposalText = sql<string>`${proposals.title} || E'\n' || ${proposals.descriptionText} || E'\n' || coalesce(${proposals.proposedOfficialText}, '') || E'\n' || coalesce(${proposals.declineReason}, '')`;
  const proposalRows = await q
    .select({
      proposalId: proposals.id,
      createdAt: proposals.createdAt,
      proposedByName: users.name,
      text: proposalText,
    })
    .from(proposals)
    .leftJoin(users, eq(users.id, proposals.proposedBy))
    .where(
      and(
        eq(proposals.direct, false),
        and(...words.map((word) => sql`${proposalText} ilike ${likePattern(word)}`)),
        proposalSectionIds ? aboutSection(proposalSectionIds) : undefined,
        businessTags ? inArray(proposals.businessTag, businessTags) : undefined,
        filters.authorId ? eq(proposals.proposedBy, filters.authorId) : undefined,
        filters.from ? sql`${centralDay(proposals.createdAt)} >= ${filters.from}::date` : undefined,
        filters.to ? sql`${centralDay(proposals.createdAt)} <= ${filters.to}::date` : undefined,
      ),
    )
    .orderBy(desc(proposals.createdAt), desc(proposals.id))
    .limit(MAX_PER_TYPE);
  // What `displayTitle` needs to name each of them (one more query).
  const titleFields = await titleFieldsFor(
    q,
    proposalRows.map((row) => row.proposalId),
  );
  const proposalHits: ProposalHit[] = proposalRows.flatMap((row) => {
    const fields = titleFields.get(row.proposalId);
    if (!fields) return [];
    return [
      {
        ...fields,
        proposalId: row.proposalId,
        createdAt: row.createdAt,
        proposedByName: row.proposedByName,
        excerpt: excerptAround(row.text, words),
      },
    ];
  });

  return {
    sections: sectionHits,
    official: officialHits,
    notes: noteHits,
    comments: commentHits,
    proposals: proposalHits,
    moreNotes,
    moreComments,
    ...(await searchRecords(q, words, filters, { businessTags, sectionIds: proposalSectionIds })),
  };
}

/** One extra row was asked for, only to know whether there are more: cut it off again. */
function cutHits<T>(rows: T[]): { hits: T[]; more: boolean } {
  return { hits: rows.slice(0, MAX_PER_TYPE), more: rows.length > MAX_PER_TYPE };
}

/** A piece of a record's long text around the match, or nothing when none of the words is in it. */
function excerptIn(text: string, words: string[]): string | null {
  const lower = text.toLowerCase();
  return words.some((word) => lower.includes(word)) ? excerptAround(text, words) : null;
}

/**
 * The operations records that match (see the table at the top of this
 * file). `sectionIds` is the section of the filter with everything under
 * it, read from the stored sections: a to-do or a quote linked to a
 * subsection stays under the section above it after the subsection is
 * archived, as proposals do.
 */
async function searchRecords(
  q: Queryable,
  words: string[],
  filters: SearchFilters,
  scope: { businessTags: BusinessTag[] | null; sectionIds: string[] | null },
): Promise<RecordResults> {
  const { businessTags, sectionIds } = scope;
  const hasDate = Boolean(filters.from || filters.to);
  /** Every word must appear somewhere in the text a kind is searched by. */
  const matches = (text: SQL) => and(...words.map((word) => sql`${text} ilike ${likePattern(word)}`));
  /** The day (a `date`) a record is filed under must be inside the dates of the filter. */
  const inDates = (day: SQL | AnyPgColumn) =>
    and(filters.from ? sql`${day} >= ${filters.from}::date` : undefined, filters.to ? sql`${day} <= ${filters.to}::date` : undefined);

  // To-dos.
  const todoText = sql`${todos.title} || E'\n' || ${todos.descriptionText}`;
  const todoRows = await q
    .select({
      id: todos.id,
      title: todos.title,
      description: todos.descriptionText,
      dueDate: todos.dueDate,
      status: todos.status,
      businessTag: todos.businessTag,
      createdAt: todos.createdAt,
      addedByName: users.name,
    })
    .from(todos)
    .innerJoin(users, eq(users.id, todos.createdBy))
    .where(
      and(
        isNull(todos.removedAt),
        matches(todoText),
        inDates(sql`coalesce(${todos.dueDate}, ${centralDay(todos.createdAt)})`),
        filters.authorId ? eq(todos.createdBy, filters.authorId) : undefined,
        sectionIds ? inArray(todos.sectionId, sectionIds) : undefined,
        businessTags ? inArray(todos.businessTag, businessTags) : undefined,
      ),
    )
    .orderBy(desc(todos.createdAt), desc(todos.id))
    .limit(MAX_PER_TYPE + 1);
  const foundTodos = cutHits(todoRows);

  // Quotes.
  const quoteText = sql`${quotes.project} || E'\n' || ${quotes.notesText} || E'\n' || coalesce(${vendors.name}, '') || E'\n' || coalesce(${vendors.company}, '')`;
  const quoteRows = await q
    .select({
      id: quotes.id,
      project: quotes.project,
      notes: quotes.notesText,
      amountCents: quotes.amountCents,
      status: quotes.status,
      receivedOn: quotes.receivedOn,
      businessTag: quotes.businessTag,
      vendorName: vendors.name,
      vendorCompany: vendors.company,
      vendorRemovedAt: vendors.removedAt,
      createdAt: quotes.createdAt,
      addedByName: users.name,
    })
    .from(quotes)
    .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
    .innerJoin(users, eq(users.id, quotes.createdBy))
    .where(
      and(
        isNull(quotes.removedAt),
        matches(quoteText),
        inDates(sql`coalesce(${quotes.receivedOn}, ${centralDay(quotes.createdAt)})`),
        filters.authorId ? eq(quotes.createdBy, filters.authorId) : undefined,
        sectionIds ? inArray(quotes.sectionId, sectionIds) : undefined,
        businessTags ? inArray(quotes.businessTag, businessTags) : undefined,
      ),
    )
    .orderBy(desc(quotes.createdAt), desc(quotes.id))
    .limit(MAX_PER_TYPE + 1);
  const foundQuotes = cutHits(quoteRows);

  // Vendors have no date and no section: they are left out while one of those filters is in use.
  const vendorText = sql`coalesce(${vendors.name}, '') || E'\n' || coalesce(${vendors.company}, '') || E'\n' || coalesce(${vendors.handles}, '') || E'\n' || ${vendors.notesText} || E'\n' || coalesce(${vendors.phone}, '') || E'\n' || coalesce(${vendors.email}, '')`;
  const vendorRows =
    hasDate || sectionIds
      ? []
      : await q
          .select({
            id: vendors.id,
            name: vendors.name,
            company: vendors.company,
            handles: vendors.handles,
            phone: vendors.phone,
            email: vendors.email,
            notes: vendors.notesText,
            businessTag: vendors.businessTag,
            createdAt: vendors.createdAt,
            addedByName: users.name,
          })
          .from(vendors)
          .innerJoin(users, eq(users.id, vendors.createdBy))
          .where(
            and(
              isNull(vendors.removedAt),
              matches(vendorText),
              filters.authorId ? eq(vendors.createdBy, filters.authorId) : undefined,
              businessTags ? inArray(vendors.businessTag, businessTags) : undefined,
            ),
          )
          .orderBy(desc(vendors.createdAt), desc(vendors.id))
          .limit(MAX_PER_TYPE + 1);
  const foundVendors = cutHits(vendorRows);

  // Payments (no section). The way it was paid is searched by its word on screen ("Bank transfer").
  const methodWords = sql`case ${payments.method}::text ${sql.join(
    PAYMENT_METHODS.map((method) => sql`when ${method} then ${PAYMENT_METHOD_LABELS[method]}::text`),
    sql` `,
  )} else '' end`;
  const paymentText = sql`coalesce(${payments.paidTo}, '') || E'\n' || coalesce(${vendors.name}, '') || E'\n' || coalesce(${vendors.company}, '') || E'\n' || coalesce(${payments.purpose}, '') || E'\n' || ${methodWords}`;
  const paymentRows = sectionIds
    ? []
    : await q
        .select({
          id: payments.id,
          paidOn: payments.paidOn,
          paidTo: payments.paidTo,
          vendorId: payments.vendorId,
          vendorName: vendors.name,
          vendorCompany: vendors.company,
          vendorRemovedAt: vendors.removedAt,
          amountCents: payments.amountCents,
          method: payments.method,
          purpose: payments.purpose,
          businessTag: payments.businessTag,
          createdAt: payments.createdAt,
          addedByName: users.name,
        })
        .from(payments)
        .leftJoin(vendors, eq(vendors.id, payments.vendorId))
        .innerJoin(users, eq(users.id, payments.createdBy))
        .where(
          and(
            isNull(payments.removedAt),
            matches(paymentText),
            inDates(payments.paidOn),
            filters.authorId ? eq(payments.createdBy, filters.authorId) : undefined,
            businessTags ? inArray(payments.businessTag, businessTags) : undefined,
          ),
        )
        .orderBy(desc(payments.createdAt), desc(payments.id))
        .limit(MAX_PER_TYPE + 1);
  const foundPayments = cutHits(paymentRows);

  // Order deadlines (no section).
  const orderText = sql`${orderDeadlines.what} || E'\n' || ${orderDeadlines.notesText} || E'\n' || coalesce(${vendors.name}, '') || E'\n' || coalesce(${vendors.company}, '')`;
  const orderRows = sectionIds
    ? []
    : await q
        .select({
          id: orderDeadlines.id,
          what: orderDeadlines.what,
          notes: orderDeadlines.notesText,
          dueDate: orderDeadlines.dueDate,
          status: orderDeadlines.status,
          businessTag: orderDeadlines.businessTag,
          vendorName: vendors.name,
          vendorCompany: vendors.company,
          vendorRemovedAt: vendors.removedAt,
          createdAt: orderDeadlines.createdAt,
          addedByName: users.name,
        })
        .from(orderDeadlines)
        .innerJoin(vendors, eq(vendors.id, orderDeadlines.vendorId))
        .innerJoin(users, eq(users.id, orderDeadlines.createdBy))
        .where(
          and(
            isNull(orderDeadlines.removedAt),
            matches(orderText),
            inDates(orderDeadlines.dueDate),
            filters.authorId ? eq(orderDeadlines.createdBy, filters.authorId) : undefined,
            businessTags ? inArray(orderDeadlines.businessTag, businessTags) : undefined,
          ),
        )
        .orderBy(desc(orderDeadlines.createdAt), desc(orderDeadlines.id))
        .limit(MAX_PER_TYPE + 1);
  const foundOrders = cutHits(orderRows);

  // Milestones have no section and no business. Their date is the one the
  // timeline shows (their own, or their tied record's), which the
  // milestones' own reader works out: they are few, so they are read and
  // matched here rather than by the database.
  const foundMilestones =
    sectionIds || businessTags
      ? { hits: [], more: false }
      : cutHits(
          (await findMilestones(q, centralDateKey()))
            .filter((found) => {
              const name = found.view.name.toLowerCase();
              if (!words.every((word) => name.includes(word))) return false;
              if (filters.authorId && found.createdBy !== filters.authorId) return false;
              if (!hasDate) return true;
              const date = found.view.date;
              return date !== null && (!filters.from || date >= filters.from) && (!filters.to || date <= filters.to);
            })
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.view.id.localeCompare(a.view.id)),
        );

  // Documents: found by their name alone. The date is the day the file was
  // added, "written by" is who uploaded it, and the section filter looks at
  // the sections the document is linked to right now.
  const linkedUnder = (ids: string[]) =>
    exists(
      q
        .select({ one: sql`1` })
        .from(documentLinks)
        .where(and(eq(documentLinks.documentId, documents.id), isNull(documentLinks.removedAt), inArray(documentLinks.sectionId, ids))),
    );
  const documentRows = await q
    .select({
      id: documents.id,
      name: documents.name,
      kind: documents.kind,
      sizeBytes: documents.sizeBytes,
      businessTag: documents.businessTag,
      createdAt: documents.createdAt,
      addedByName: users.name,
    })
    .from(documents)
    .innerJoin(users, eq(users.id, documents.createdBy))
    .where(
      and(
        isNull(documents.removedAt),
        containsAll(documents.name, words),
        inDates(centralDay(documents.createdAt)),
        filters.authorId ? eq(documents.createdBy, filters.authorId) : undefined,
        sectionIds ? linkedUnder(sectionIds) : undefined,
        businessTags ? inArray(documents.businessTag, businessTags) : undefined,
      ),
    )
    .orderBy(desc(documents.createdAt), desc(documents.id))
    .limit(MAX_PER_TYPE + 1);
  const foundDocuments = cutHits(documentRows);

  return {
    todos: foundTodos.hits.map((row) => ({
      id: row.id,
      href: todoPath(row.id),
      title: row.title,
      excerpt: excerptIn(row.description, words),
      dueDate: row.dueDate,
      status: row.status,
      businessTag: row.businessTag,
      createdAt: row.createdAt,
      addedByName: row.addedByName,
    })),
    quotes: foundQuotes.hits.map((row) => ({
      id: row.id,
      href: `${RECORDS_KIND_PATHS.quotes}/${row.id}`,
      project: row.project,
      vendor: vendorLabelFor({ name: row.vendorName, company: row.vendorCompany, removedAt: row.vendorRemovedAt }),
      amount: row.amountCents === null ? null : formatMoney(row.amountCents),
      status: row.status,
      receivedOn: row.receivedOn,
      excerpt: excerptIn(row.notes, words),
      businessTag: row.businessTag,
      createdAt: row.createdAt,
      addedByName: row.addedByName,
    })),
    vendors: foundVendors.hits.map((row) => ({
      id: row.id,
      href: `${RECORDS_KIND_PATHS.vendors}/${row.id}`,
      label: vendorLabel(row),
      handles: row.handles,
      phone: row.phone,
      email: row.email,
      excerpt: excerptIn(row.notes, words),
      businessTag: row.businessTag,
      createdAt: row.createdAt,
      addedByName: row.addedByName,
    })),
    payments: foundPayments.hits.map((row) => ({
      id: row.id,
      href: `${RECORDS_KIND_PATHS.payments}/${row.id}`,
      title: paymentTitle({
        amount: formatMoney(row.amountCents),
        paidTo: row.vendorId
          ? {
              kind: "vendor",
              id: row.vendorId,
              label: vendorLabelFor({ name: row.vendorName, company: row.vendorCompany, removedAt: row.vendorRemovedAt }),
              removed: row.vendorRemovedAt !== null,
            }
          : { kind: "typed", label: row.paidTo ?? "" },
      }),
      paidOn: row.paidOn,
      method: row.method,
      purpose: row.purpose,
      // (A payment has no long text.)
      excerpt: null,
      businessTag: row.businessTag,
      createdAt: row.createdAt,
      addedByName: row.addedByName,
    })),
    orders: foundOrders.hits.map((row) => ({
      id: row.id,
      href: `${RECORDS_KIND_PATHS.orders}/${row.id}`,
      what: row.what,
      vendor: vendorLabelFor({ name: row.vendorName, company: row.vendorCompany, removedAt: row.vendorRemovedAt }),
      dueDate: row.dueDate,
      status: row.status,
      excerpt: excerptIn(row.notes, words),
      businessTag: row.businessTag,
      createdAt: row.createdAt,
      addedByName: row.addedByName,
    })),
    milestones: foundMilestones.hits.map((found) => ({
      id: found.view.id,
      href: milestoneOnTimelinePath(found.view.id),
      name: found.view.name,
      date: found.view.date,
      statusWords: found.view.statusWords,
      excerpt: null,
      createdAt: found.createdAt,
      addedByName: found.createdByName,
    })),
    documents: foundDocuments.hits.map((row) => ({
      id: row.id,
      href: documentPath(row.id),
      name: row.name,
      kind: row.kind,
      kindWords: DOC_KIND_WORDS[row.kind],
      sizeWords: formatFileSize(row.sizeBytes),
      // (A document has no long text: what is inside a file is not searched.)
      excerpt: null,
      businessTag: row.businessTag,
      createdAt: row.createdAt,
      addedByName: row.addedByName,
    })),
    moreTodos: foundTodos.more,
    moreQuotes: foundQuotes.more,
    moreVendors: foundVendors.more,
    morePayments: foundPayments.more,
    moreOrders: foundOrders.more,
    moreMilestones: foundMilestones.more,
    moreDocuments: foundDocuments.more,
  };
}
