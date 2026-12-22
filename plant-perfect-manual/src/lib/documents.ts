import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser, sqlState } from "@/db/client";
import { documentLinks, documents, notes, payments, proposals, quotes, sections, users, vendors } from "@/db/schema";
import { logActivity } from "./activity";
import { type BusinessTag, parseBusinessTag } from "./business";
import { KIND_BYTES, findKind, kindRefusalSentence } from "./file-kinds";
import { FILE_IS_EMPTY, type UploadTarget, fileStore, isStorageKey, newStorageKey, readStart } from "./files";
import { formatMoney } from "./money";
import { businessFilterTags } from "./notes";
import { type Actor, AppError, assertCan } from "./permissions";
import { displayTitle, sectionAndBelow, titleFieldsFor } from "./proposals";
import { quoteLabelFor } from "./quotes";
import {
  type AttachKind,
  DOCUMENT_LABELS,
  DOC_KIND_WORDS,
  type DocKind,
  type DocumentSort,
  MAX_FILE_BYTES,
  NAME_MAX,
  RECORDS_KIND_PATHS,
  documentDownloadPath,
  documentFilePath,
  documentPath,
  fileTooLarge,
  formatFileSize,
  isAttachKind,
  isTextPictureKind,
  isViewableKind,
  notAPictureForText,
  notePath,
} from "./record-fields";
import {
  FORM_UNREADABLE,
  LIST_SHOWN,
  type LinkedSection,
  NO_PERMISSION,
  type RecordHistory,
  type RecordList,
  aToZ,
  cleanLine,
  cutList,
  goneSentence,
  goneWhileEditing,
  linkedSection,
  notAllowedByDatabase,
  parseSeen,
  personName,
  recordHistory,
  removedSentence,
  removedWhileEditing,
  requireChanged,
  requireNotChangedSince,
} from "./records";
import { searchWords } from "./search";
import { type SectionNode, findNode, flattenTree, isUuid, loadTree } from "./sections";
import { type TextUse, shownInTextSentence, textUsesOf } from "./text-picture-uses";
import { centralDateKey, formatDate, formatDateKey } from "./time";
import { sourceNoteLabel } from "./todos";
import { vendorLabelFor } from "./vendors";

export {
  ATTACH_KINDS,
  type AttachKind,
  CHOOSE_SECTION_CHOICE,
  DOCUMENTS_PATH,
  DOCUMENT_FACT_LABELS,
  DOCUMENT_LABELS,
  DOCUMENT_SORTS,
  DOCUMENT_SORT_LABELS,
  DOCUMENT_SORT_WORDS,
  DOC_KINDS,
  DOC_KIND_WORDS,
  type DocKind,
  type DocumentSort,
  FILE_INPUT_ACCEPT,
  MAX_FILE_BYTES,
  MAX_FILE_WORDS,
  PDF_NOT_SHOWN,
  UPLOAD_HINT,
  documentDownloadPath,
  documentFilePath,
  documentPath,
  fileNotSent,
  fileTooLarge,
  formatFileSize,
  isAttachKind,
  isDocumentSort,
  isViewableKind,
  noPreviewWords,
} from "./record-fields";

/**
 * The documents library (Phase 4): every uploaded file, and where each one
 * is used.
 *
 * A document is one record: its name, the kind of file it is, its size and
 * where its bytes are kept (`src/lib/files.ts`). The bytes are written
 * once and kept byte for byte; the kind, the size and the place never
 * change. A document can be linked to several manual sections, and
 * attached to a Daily Log note, a quote, a payment or a proposal: each of
 * those is a row in `document_links`, never a second copy of the file.
 *
 * A file comes in in two steps. `startUpload` makes the random name the
 * bytes are kept under and says where the browser sends them;
 * `recordDocument` then reads the size and the first bytes back from the
 * store, decides what kind of file it is, and only then writes the
 * document (with its link, when the file was added on a record). Nothing a
 * browser says about a file is believed.
 *
 * A file reaches a note, a quote, a payment or a proposal by being
 * uploaded there, or from the library with `linkDocumentToRecord`; a
 * section is linked from the document's own page.
 *
 * Owners upload, rename, link, take off, remove and restore (the
 * `manage_records` permission); Advisors read, files included. Removing is
 * soft and can be undone: a removed document disappears everywhere it was
 * attached and comes back when it is restored.
 */

/** How a document is called in a sentence to a person. */
const THING = "document";

/** What a document can be attached to, in a word for a heading or a line. */
export const ATTACH_KIND_WORDS: Record<AttachKind, string> = {
  note: "Note",
  quote: "Quote",
  payment: "Payment",
  proposal: "Proposal",
};

/** A manual section a document is linked to, named ready to show, with the link that "Take off" ends. */
export type DocumentSection = LinkedSection & { linkId: string };

/** A record a document is attached to: a note, a quote, a payment or a proposal. */
export type DocumentUse = {
  /** The link itself: what "Take off" ends (`takeOffDocument`). */
  linkId: string;
  kind: AttachKind;
  /** "Note", "Quote", "Payment" or "Proposal". */
  kindWords: string;
  /** The record's id. */
  id: string;
  /**
   * The record, named as everywhere else: "Note by Kale, Nov 20, 2026",
   * "Front sign (Prairie Sign Works)", "$1,200.00 to Northside Electric",
   * a proposal's title. It ends in "(removed)" when the record has been
   * removed (a proposal never is).
   */
  label: string;
  /** Where the record is. */
  href: string;
  /** The record has been removed since. The document keeps the link. */
  removed: boolean;
  /**
   * False for a proposal that has been decided: its files stay with it.
   * (Whether the person looking may take anything off at all is for the
   * page to ask: `can(user, "manage_records")`.)
   */
  canTakeOff: boolean;
};

/**
 * A record a document is attached to, in one line of a list: "Quote: Front
 * sign (Prairie Sign Works)", "Payment: $1,200.00 to Northside Electric",
 * "Proposal: Winter hours". A note's name already says what it is ("Note
 * by Kale, Nov 20, 2026"), so it stands alone.
 */
export function documentUseWords(use: Pick<DocumentUse, "kind" | "kindWords" | "label">): string {
  return use.kind === "note" ? use.label : `${use.kindWords}: ${use.label}`;
}

export type DocumentView = {
  id: string;
  name: string;
  kind: DocKind;
  /** The type as a plain word: "PDF", "Photo", "Word", "Excel", "CSV", "Text". */
  kindWords: string;
  /** The app can show it on the document's page (a PDF, a JPEG, PNG or WebP picture). Anything else is a download. */
  viewable: boolean;
  sizeBytes: number;
  /** "340 KB", "1.2 MB". */
  sizeWords: string;
  businessTag: BusinessTag | null;
  /** Who uploaded it, when, and the US Central day that was ("2026-11-10"). */
  uploadedByName: string | null;
  uploadedAt: Date;
  uploadedOn: string;
  /** The manual sections it is linked to, in the order of the manual; sections no longer in use last. */
  sections: DocumentSection[];
  /** The records it is attached to, in the order it was attached. */
  records: DocumentUse[];
  /** Where its own page is, where its bytes are served, and the same as a download. */
  path: string;
  filePath: string;
  downloadPath: string;
  /**
   * When it was last changed (its name or business; linking is not a
   * change of the document). An edit page hands this to its form, written
   * out with `toISOString()`, and the form sends it back as `seen`.
   */
  updatedAt: Date;
  /** Who uploaded it and who last changed it, for the quiet line on its page. */
  history: RecordHistory;
  /** Set when it has been removed (it is then hidden from the library, from search and everywhere it was attached). */
  removedAt: Date | null;
  removedByName: string | null;
};

/** A file on a record's page (a note, a quote, a payment, a proposal). */
export type AttachmentView = {
  /** The link itself: what "Take off" ends (`takeOffDocument`). */
  linkId: string;
  document: {
    id: string;
    name: string;
    kind: DocKind;
    kindWords: string;
    viewable: boolean;
    sizeWords: string;
    /** The document's own page, where its bytes are served, and the same as a download. */
    path: string;
    filePath: string;
    downloadPath: string;
  };
  /** Who added the file here, and when. */
  addedByName: string | null;
  addedAt: Date;
  /** False on a proposal that has been decided: its files stay with it. */
  canTakeOff: boolean;
};

/** What the Edit form of a document sends. Every value comes from a browser and is checked here. */
export type DocumentInput = {
  name: unknown;
  /** A business tag, or empty for none. */
  businessTag: unknown;
};

/** What a file is being added to: `{ kind: "quote", id }`. */
export type AttachTo = { kind: AttachKind; id: string };

// ------------------------------------------------------------------ readers

const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");

const documentColumns = {
  id: documents.id,
  name: documents.name,
  kind: documents.kind,
  sizeBytes: documents.sizeBytes,
  businessTag: documents.businessTag,
  createdAt: documents.createdAt,
  createdBy: documents.createdBy,
  createdByName: creator.name,
  updatedAt: documents.updatedAt,
  updatedByName: changer.name,
  removedAt: documents.removedAt,
  removedByName: remover.name,
};

type DocumentRow = {
  id: string;
  name: string;
  kind: DocKind;
  sizeBytes: number;
  businessTag: BusinessTag | null;
  createdAt: Date;
  createdBy: string;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
  removedAt: Date | null;
  removedByName: string | null;
};

/** Documents joined with who uploaded, last changed and removed them. */
function selectDocuments(q: Queryable) {
  return q
    .select(documentColumns)
    .from(documents)
    .innerJoin(creator, eq(creator.id, documents.createdBy))
    .leftJoin(changer, eq(changer.id, documents.updatedBy))
    .leftJoin(remover, eq(remover.id, documents.removedBy));
}

/** Where each section stands in the manual (0, 1, 2, ...), for putting linked sections in order. */
function manualOrder(tree: SectionNode[]): Map<string, number> {
  return new Map(flattenTree(tree).map((node, place) => [node.id, place]));
}

/** Sections in the order of the manual; those no longer in use last, A to Z. */
function bySectionOrder(order: Map<string, number>) {
  return (a: LinkedSection, b: LinkedSection): number => {
    const [placeA, placeB] = [order.get(a.id), order.get(b.id)];
    if (placeA !== undefined && placeB !== undefined) return placeA - placeB;
    if (placeA !== undefined || placeB !== undefined) return placeA !== undefined ? -1 : 1;
    return aToZ.compare(a.label, b.label) || a.id.localeCompare(b.id);
  };
}

/** The sections each of these documents is linked to right now, in order. */
async function sectionsOf(q: Queryable, tree: SectionNode[], documentIds: string[]): Promise<Map<string, DocumentSection[]>> {
  const result = new Map<string, DocumentSection[]>();
  if (documentIds.length === 0) return result;
  const rows = await q
    .select({ linkId: documentLinks.id, documentId: documentLinks.documentId, sectionId: documentLinks.sectionId, title: sections.title })
    .from(documentLinks)
    .innerJoin(sections, eq(sections.id, documentLinks.sectionId))
    .where(and(inArray(documentLinks.documentId, documentIds), isNull(documentLinks.removedAt)));
  for (const row of rows) {
    const section = linkedSection(tree, row.sectionId, row.title);
    if (!section) continue;
    result.set(row.documentId, [...(result.get(row.documentId) ?? []), { ...section, linkId: row.linkId }]);
  }
  const inOrder = bySectionOrder(manualOrder(tree));
  for (const list of result.values()) list.sort(inOrder);
  return result;
}

/** A live link to a record (not to a section), as read from the table. */
type RecordLink = {
  linkId: string;
  documentId: string;
  noteId: string | null;
  quoteId: string | null;
  paymentId: string | null;
  proposalId: string | null;
};

const noteAuthor = alias(users, "note_author");

/**
 * How the records these links point at are named, by the record's id:
 * its label, where it is, whether it has been removed, and whether a file
 * can still be taken off it.
 */
async function nameRecords(q: Queryable, tree: SectionNode[], links: RecordLink[]): Promise<Map<string, Omit<DocumentUse, "linkId">>> {
  const named = new Map<string, Omit<DocumentUse, "linkId">>();
  const idsOf = (pick: (link: RecordLink) => string | null) => [...new Set(links.map(pick).filter((id): id is string => id !== null))];
  const [noteIds, quoteIds, paymentIds, proposalIds] = [
    idsOf((link) => link.noteId),
    idsOf((link) => link.quoteId),
    idsOf((link) => link.paymentId),
    idsOf((link) => link.proposalId),
  ];
  if (noteIds.length > 0) {
    const rows = await q
      .select({ id: notes.id, logDate: notes.logDate, authorName: noteAuthor.name, removedAt: notes.removedAt })
      .from(notes)
      .innerJoin(noteAuthor, eq(noteAuthor.id, notes.createdBy))
      .where(inArray(notes.id, noteIds));
    for (const row of rows) {
      const removed = row.removedAt !== null;
      named.set(row.id, {
        kind: "note",
        kindWords: ATTACH_KIND_WORDS.note,
        id: row.id,
        label: sourceNoteLabel({ authorName: row.authorName, logDate: row.logDate, removed }),
        href: notePath(row),
        removed,
        canTakeOff: true,
      });
    }
  }
  if (quoteIds.length > 0) {
    const rows = await q
      .select({ id: quotes.id, project: quotes.project, removedAt: quotes.removedAt, name: vendors.name, company: vendors.company })
      .from(quotes)
      .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
      .where(inArray(quotes.id, quoteIds));
    for (const row of rows) {
      named.set(row.id, {
        kind: "quote",
        kindWords: ATTACH_KIND_WORDS.quote,
        id: row.id,
        label: quoteLabelFor(row.project, row, row.removedAt),
        href: `${RECORDS_KIND_PATHS.quotes}/${row.id}`,
        removed: row.removedAt !== null,
        canTakeOff: true,
      });
    }
  }
  if (paymentIds.length > 0) {
    const rows = await q
      .select({
        id: payments.id,
        amountCents: payments.amountCents,
        paidTo: payments.paidTo,
        removedAt: payments.removedAt,
        vendorName: vendors.name,
        vendorCompany: vendors.company,
        vendorRemovedAt: vendors.removedAt,
      })
      .from(payments)
      .leftJoin(vendors, eq(vendors.id, payments.vendorId))
      .where(inArray(payments.id, paymentIds));
    for (const row of rows) {
      const removed = row.removedAt !== null;
      named.set(row.id, {
        kind: "payment",
        kindWords: ATTACH_KIND_WORDS.payment,
        id: row.id,
        label: paymentWords(row) + (removed ? " (removed)" : ""),
        href: `${RECORDS_KIND_PATHS.payments}/${row.id}`,
        removed,
        canTakeOff: true,
      });
    }
  }
  if (proposalIds.length > 0) {
    for (const [id, fields] of await titleFieldsFor(q, proposalIds)) {
      named.set(id, {
        kind: "proposal",
        kindWords: ATTACH_KIND_WORDS.proposal,
        id,
        label: displayTitle(fields, tree),
        href: proposalPath(id),
        removed: false,
        // A decided proposal keeps its files.
        canTakeOff: fields.status === "open",
      });
    }
  }
  return named;
}

/** Where a proposal's own page is. */
function proposalPath(proposalId: string): string {
  return `/proposals/${proposalId}`;
}

/** How a payment is named everywhere: "$1,200.00 to Northside Electric" (a removed vendor reads "(removed)"). */
function paymentWords(row: {
  amountCents: bigint;
  paidTo: string | null;
  vendorName: string | null;
  vendorCompany: string | null;
  vendorRemovedAt: Date | null;
}): string {
  const paidTo = row.paidTo ?? vendorLabelFor({ name: row.vendorName, company: row.vendorCompany, removedAt: row.vendorRemovedAt });
  return `${formatMoney(row.amountCents)} to ${paidTo}`;
}

const subjectOf = (link: RecordLink) => link.noteId ?? link.quoteId ?? link.paymentId ?? link.proposalId;

/** The records each of these documents is attached to right now, in the order it was attached. */
async function recordsOf(q: Queryable, tree: SectionNode[], documentIds: string[]): Promise<Map<string, DocumentUse[]>> {
  const result = new Map<string, DocumentUse[]>();
  if (documentIds.length === 0) return result;
  const links: RecordLink[] = await q
    .select({
      linkId: documentLinks.id,
      documentId: documentLinks.documentId,
      noteId: documentLinks.noteId,
      quoteId: documentLinks.quoteId,
      paymentId: documentLinks.paymentId,
      proposalId: documentLinks.proposalId,
    })
    .from(documentLinks)
    .where(and(inArray(documentLinks.documentId, documentIds), isNull(documentLinks.removedAt), isNull(documentLinks.sectionId)))
    .orderBy(asc(documentLinks.createdAt), asc(documentLinks.id));
  const named = await nameRecords(q, tree, links);
  for (const link of links) {
    const record = named.get(subjectOf(link) ?? "");
    if (!record) continue;
    result.set(link.documentId, [...(result.get(link.documentId) ?? []), { ...record, linkId: link.linkId }]);
  }
  return result;
}

function toView(row: DocumentRow, linkedSections: DocumentSection[], records: DocumentUse[]): DocumentView {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    kindWords: DOC_KIND_WORDS[row.kind],
    viewable: isViewableKind(row.kind),
    sizeBytes: row.sizeBytes,
    sizeWords: formatFileSize(row.sizeBytes),
    businessTag: row.businessTag,
    uploadedByName: row.createdByName,
    uploadedAt: row.createdAt,
    uploadedOn: centralDateKey(row.createdAt),
    sections: linkedSections,
    records,
    path: documentPath(row.id),
    filePath: documentFilePath(row.id),
    downloadPath: documentDownloadPath(row.id),
    updatedAt: row.updatedAt,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

/** Views for these rows, each with where it is used (two reads for all of them together). */
async function toViews(q: Queryable, tree: SectionNode[], rows: DocumentRow[]): Promise<DocumentView[]> {
  const ids = rows.map((row) => row.id);
  const linkedSections = await sectionsOf(q, tree, ids);
  const records = await recordsOf(q, tree, ids);
  return rows.map((row) => toView(row, linkedSections.get(row.id) ?? [], records.get(row.id) ?? []));
}

/** The order the library is in unless the address says otherwise. */
export const DOCUMENT_LIST_SORT: DocumentSort = "name";

type Sortable = Pick<DocumentRow, "id" | "name" | "kind" | "createdAt" | "createdByName">;

/** A to Z by name; the same name, the newest first. */
function byName(a: Sortable, b: Sortable): number {
  return aToZ.compare(a.name, b.name) || byDateAdded(a, b);
}

/** The newest first. */
function byDateAdded(a: Sortable, b: Sortable): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);
}

/**
 * The six orders of the library. `firstSection` says where a document's
 * first linked section stands in the manual (see `listDocuments`).
 */
function comparing(sort: DocumentSort, firstSection: (id: string) => number) {
  if (sort === "name_desc") return (a: Sortable, b: Sortable) => aToZ.compare(b.name, a.name) || byDateAdded(a, b);
  if (sort === "date") return byDateAdded;
  if (sort === "type") return (a: Sortable, b: Sortable) => aToZ.compare(DOC_KIND_WORDS[a.kind], DOC_KIND_WORDS[b.kind]) || byName(a, b);
  if (sort === "uploader") return (a: Sortable, b: Sortable) => aToZ.compare(a.createdByName ?? "", b.createdByName ?? "") || byName(a, b);
  if (sort === "section") return (a: Sortable, b: Sortable) => firstSection(a.id) - firstSection(b.id) || byName(a, b);
  return byName;
}

export type DocumentFilters = {
  /** One of the six orders; by name, A to Z, unless chosen. */
  sort?: DocumentSort | null;
  /** Garden Center or Coffee Shop also shows the documents tagged Both. */
  business?: BusinessTag | null;
  /** A manual section: the documents linked to it, or to a section under it. */
  sectionId?: string | null;
  /** What was typed in the box that searches by name: every word must be in the name, capitals ignored. */
  search?: string | null;
};

/**
 * The documents of the library. Removed ones are left out. Stops at
 * `limit` rows; `more` says there are more.
 *
 * Six orders: by name A to Z (the usual one) or Z to A, by date added
 * (the newest first), by type (the plain word, A to Z), by section (the
 * first linked section in the order of the manual; documents linked to no
 * section last) and by who uploaded it. They are worked out here and not
 * by the database, so that A to Z is the same on every database the app
 * runs on.
 */
export async function listDocuments(
  q: Queryable,
  filters: DocumentFilters = {},
  limit: number = LIST_SHOWN,
): Promise<RecordList<DocumentView>> {
  const tree = await loadTree(q);
  // The section of the filter with everything under it, read from the
  // stored sections: a document linked to a subsection stays under the
  // section above it after the subsection is archived, as in search.
  let inSections: string[] | null = null;
  if (filters.sectionId) {
    if (!isUuid(filters.sectionId) || !findNode(tree, filters.sectionId)) return { rows: [], more: false };
    const wanted = await sectionAndBelow(q, filters.sectionId);
    const linked = await q
      .selectDistinct({ documentId: documentLinks.documentId })
      .from(documentLinks)
      .where(and(isNull(documentLinks.removedAt), inArray(documentLinks.sectionId, wanted)));
    inSections = linked.map((row) => row.documentId);
    if (inSections.length === 0) return { rows: [], more: false };
  }
  const words = searchWords(filters.search ?? "");
  const found = await selectDocuments(q).where(
    and(
      isNull(documents.removedAt),
      filters.business ? inArray(documents.businessTag, businessFilterTags(filters.business)) : undefined,
      inSections ? inArray(documents.id, inSections) : undefined,
    ),
  );
  const rows = found.filter((row) => {
    const name = row.name.toLowerCase();
    return words.every((word) => name.includes(word));
  });

  const sort = filters.sort ?? DOCUMENT_LIST_SORT;
  // Only the order by section needs to know, for every document, where its first section stands.
  const firstPlace = new Map<string, number>();
  if (sort === "section") {
    const order = manualOrder(tree);
    const AFTER_THE_MANUAL = order.size;
    const linked = await q
      .select({ documentId: documentLinks.documentId, sectionId: documentLinks.sectionId })
      .from(documentLinks)
      .where(and(isNull(documentLinks.removedAt), isNotNull(documentLinks.sectionId)));
    for (const { documentId, sectionId } of linked) {
      // (A section that is no longer in use stands after every section of the manual.)
      const place = order.get(sectionId ?? "") ?? AFTER_THE_MANUAL;
      firstPlace.set(documentId, Math.min(firstPlace.get(documentId) ?? Number.POSITIVE_INFINITY, place));
    }
  }
  // (Linked to no section at all: last.)
  const NOT_LINKED = Number.MAX_SAFE_INTEGER;
  rows.sort(comparing(sort, (id) => firstPlace.get(id) ?? NOT_LINKED));
  const shown = cutList(rows, limit);
  return { rows: await toViews(q, tree, shown.rows), more: shown.more };
}

/**
 * The documents linked to one manual section that are not removed, A to Z
 * by name (for "Linked records" on the section's page). Only documents
 * linked to this very section, not those of the sections under it.
 */
export async function listDocumentsOfSection(
  q: Queryable,
  sectionId: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<DocumentView>> {
  if (!isUuid(sectionId)) return { rows: [], more: false };
  const linked = await q
    .selectDistinct({ documentId: documentLinks.documentId })
    .from(documentLinks)
    .where(and(isNull(documentLinks.removedAt), eq(documentLinks.sectionId, sectionId)));
  if (linked.length === 0) return { rows: [], more: false };
  const rows = await selectDocuments(q).where(
    and(
      isNull(documents.removedAt),
      inArray(
        documents.id,
        linked.map((row) => row.documentId),
      ),
    ),
  );
  const shown = cutList(rows.sort(byName), limit);
  return { rows: await toViews(q, await loadTree(q), shown.rows), more: shown.more };
}

/** Removed documents, the most recently removed first, for the "Removed (n)" fold. */
export async function listRemovedDocuments(q: Queryable, limit: number = LIST_SHOWN): Promise<DocumentView[]> {
  const rows = await selectDocuments(q)
    .where(isNotNull(documents.removedAt))
    .orderBy(desc(documents.removedAt), desc(documents.id))
    .limit(limit);
  return toViews(q, await loadTree(q), rows);
}

/**
 * One document with where it is used, whether or not it has been removed
 * (check `removedAt`): for its own page. The page of a removed document
 * is for people who may manage records only, as its file is.
 */
export async function loadDocument(
  q: Queryable,
  documentId: string,
  options: { removedNotes?: boolean } = {},
): Promise<DocumentWithUses | null> {
  if (!isUuid(documentId)) return null;
  const [row] = await selectDocuments(q).where(eq(documents.id, documentId));
  if (!row) return null;
  const tree = await loadTree(q);
  const [view] = await toViews(q, tree, [row]);
  // Only a picture can stand in a text, so nothing else is asked about.
  const textUses = isTextPictureKind(row.kind) ? await textUsesOf(q, row.id, { tree, removedNotes: options.removedNotes }) : [];
  return { ...view, textUses };
}

/**
 * A document as its own page shows it: with the texts it stands in as a
 * picture ("Shown in text"). While there are any it cannot be removed.
 * `removedNotes: false` leaves out what stands in a removed note, for
 * someone who is not shown removed notes.
 */
export type DocumentWithUses = DocumentView & { textUses: TextUse[] };

/** What the route that serves a file needs to know about it, and nothing more. */
export type StoredDocument = {
  id: string;
  name: string;
  kind: DocKind;
  sizeBytes: number;
  storageKey: string;
  removedAt: Date | null;
};

/** One document as the file route reads it (removed or not; the route decides who may have a removed one). */
export async function loadStoredDocument(q: Queryable, documentId: string): Promise<StoredDocument | null> {
  if (!isUuid(documentId)) return null;
  const [row] = await q
    .select({
      id: documents.id,
      name: documents.name,
      kind: documents.kind,
      sizeBytes: documents.sizeBytes,
      storageKey: documents.storageKey,
      removedAt: documents.removedAt,
    })
    .from(documents)
    .where(eq(documents.id, documentId));
  return row ?? null;
}

const linker = alias(users, "linker");

/** The column of `document_links` that holds each kind of record. */
const LINK_COLUMN = {
  note: documentLinks.noteId,
  quote: documentLinks.quoteId,
  payment: documentLinks.paymentId,
  proposal: documentLinks.proposalId,
} as const;

/**
 * The files on each of these records, in the order they were added, by the
 * record's id: for the lines under a note wherever the note shows, and for
 * the quotes of the side-by-side page. Removed documents are left out (and
 * come back when they are restored); files that were taken off are too.
 */
export async function attachmentsFor(q: Queryable, kind: AttachKind, recordIds: string[]): Promise<Map<string, AttachmentView[]>> {
  const result = new Map<string, AttachmentView[]>();
  const ids = [...new Set(recordIds)].filter(isUuid);
  if (ids.length === 0) return result;
  const column = LINK_COLUMN[kind];
  const rows = await q
    .select({
      linkId: documentLinks.id,
      recordId: column,
      addedAt: documentLinks.createdAt,
      addedByName: linker.name,
      id: documents.id,
      name: documents.name,
      kind: documents.kind,
      sizeBytes: documents.sizeBytes,
    })
    .from(documentLinks)
    .innerJoin(documents, eq(documents.id, documentLinks.documentId))
    .innerJoin(linker, eq(linker.id, documentLinks.createdBy))
    .where(and(inArray(column, ids), isNull(documentLinks.removedAt), isNull(documents.removedAt)))
    .orderBy(asc(documentLinks.createdAt), asc(documentLinks.id));
  // A decided proposal keeps its files.
  const decided = new Set<string>();
  if (kind === "proposal" && rows.length > 0) {
    const found = await q.select({ id: proposals.id, status: proposals.status }).from(proposals).where(inArray(proposals.id, ids));
    for (const proposal of found) if (proposal.status !== "open") decided.add(proposal.id);
  }
  for (const row of rows) {
    if (!row.recordId) continue;
    const attachment: AttachmentView = {
      linkId: row.linkId,
      document: {
        id: row.id,
        name: row.name,
        kind: row.kind,
        kindWords: DOC_KIND_WORDS[row.kind],
        viewable: isViewableKind(row.kind),
        sizeWords: formatFileSize(row.sizeBytes),
        path: documentPath(row.id),
        filePath: documentFilePath(row.id),
        downloadPath: documentDownloadPath(row.id),
      },
      addedByName: row.addedByName,
      addedAt: row.addedAt,
      canTakeOff: !decided.has(row.recordId),
    };
    result.set(row.recordId, [...(result.get(row.recordId) ?? []), attachment]);
  }
  return result;
}

/** A document that can be chosen for a record: its id, and one line that tells it from the others. */
export type DocumentChoice = {
  id: string;
  /** `Front sign quote.pdf (PDF, added Nov 3, 2026)`: phone photos are often all called alike. */
  label: string;
};

/**
 * The documents of the library that can be put on this record with
 * `linkDocumentToRecord`: every document that is not removed and is not on
 * that record already, A to Z by name. For the box of "Choose from
 * Documents" on the page of a quote, a payment or a proposal, or under a
 * note. (A file that was taken off the record is offered again.)
 */
export async function listDocumentChoices(q: Queryable, kind: AttachKind, recordId: string): Promise<DocumentChoice[]> {
  if (!isUuid(recordId)) return [];
  const onIt = await q
    .select({ documentId: documentLinks.documentId })
    .from(documentLinks)
    .where(and(eq(LINK_COLUMN[kind], recordId), isNull(documentLinks.removedAt)));
  const there = new Set(onIt.map((link) => link.documentId));
  const rows = await selectDocuments(q).where(isNull(documents.removedAt));
  return rows
    .filter((row) => !there.has(row.id))
    .sort(byName)
    .map((row) => ({ id: row.id, label: `${row.name} (${DOC_KIND_WORDS[row.kind]}, added ${formatDate(row.createdAt)})` }));
}

/** The files on one record, in the order they were added: for the page of a quote, a payment or a proposal. */
export async function listAttachments(q: Queryable, kind: AttachKind, recordId: string): Promise<AttachmentView[]> {
  return (await attachmentsFor(q, kind, [recordId])).get(recordId) ?? [];
}

// ------------------------------------------------------------------- checks

export const FILE_NOT_READ = "That file could not be read, so nothing was saved. Choose it again.";
export const FILE_NOT_ARRIVED = "That file did not arrive, so nothing was saved. Choose it again.";
export const CHOOSE_A_SECTION = "Choose a section to link this document to.";
export const SECTION_CANNOT_BE_LINKED = "That section can no longer be chosen (it may have been archived). Choose another section.";
export const CHOOSE_A_DOCUMENT = "Choose a document to add.";
export const DOCUMENT_CANNOT_BE_CHOSEN = "That document can no longer be chosen (it may have been removed). Choose another document.";
/** What a document was to be put on could not be read (it can only come from a page that is not the app's). */
export const RECORD_NOT_READ = "That could not be read, so nothing was changed. Reload the page and try again.";
export const DECIDED_KEEPS_FILES = "This proposal has been decided, so its files stay with it. A file can no longer be taken off.";
/** The database's own code for "a file cannot be taken off a proposal that has been decided" (step 0019). */
const DECIDED_MEANWHILE = "PPF05";

/**
 * Read the name of a file that has just been sent: one line, as the file
 * had it. (The person has no box for it at that moment, so a name that is
 * too long is refused in words about the file, not about a box.)
 */
function readFileName(value: unknown): string {
  const name = cleanLine(value, { label: DOCUMENT_LABELS.name, max: Number.MAX_SAFE_INTEGER, required: true });
  if (name.length > NAME_MAX) {
    throw new AppError(
      `The name of that file is longer than ${NAME_MAX} characters, so it was not kept. Give the file a shorter name on your device, then choose it again.`,
    );
  }
  return name;
}

/** Read a name typed into a box labelled "Name". */
function readName(value: unknown): string {
  return cleanLine(value, { label: DOCUMENT_LABELS.name, max: NAME_MAX, required: true });
}

/** Read what a file is being added to: nothing (the library), or a kind of record and its id. Nothing is looked up here. */
function parseAttachTo(value: unknown): AttachTo | null {
  if (value === null || value === undefined || value === "") return null;
  // (Anything that is not `{ kind, id }` has neither, and is refused on the next line.)
  const { kind, id } = value as { kind?: unknown; id?: unknown };
  if (!isAttachKind(kind) || typeof id !== "string" || !isUuid(id)) throw new AppError(FILE_NOT_READ);
  return { kind, id };
}

/** Read the record a document from the library is being put on: a kind of record and its id. Nothing is looked up here. */
function parseRecordPick(value: unknown): AttachTo {
  const { kind, id } = (typeof value === "object" && value !== null ? value : {}) as { kind?: unknown; id?: unknown };
  if (!isAttachKind(kind) || typeof id !== "string" || !isUuid(id)) throw new AppError(RECORD_NOT_READ);
  return { kind, id };
}

/** What `recordDocument` needs to know about the record a file is added to. */
type Subject = {
  /** Which column of the link names it. */
  link: { noteId?: string; quoteId?: string; paymentId?: string; proposalId?: string };
  /** How an activity line names it: `the quote "Front sign" (Prairie Sign Works)`. */
  words: string;
  /** The record's business: a file added on a record starts with it. */
  businessTag: BusinessTag | null;
};

/**
 * The record a file is being added to, inside the transaction that saves
 * the document: it has to be there and, for a note, a quote or a payment,
 * not removed. (A proposal can get a file in any state; once it has been
 * decided, the file stays.)
 */
async function subjectFor(tx: Tx, target: AttachTo): Promise<Subject> {
  if (target.kind === "note") {
    const [row] = await tx
      .select({ logDate: notes.logDate, businessTag: notes.businessTag, removedAt: notes.removedAt })
      .from(notes)
      .where(eq(notes.id, target.id));
    if (!row) throw new AppError(goneSentence("note"));
    if (row.removedAt) throw new AppError(removedSentence("note"));
    return { link: { noteId: target.id }, words: `a note from ${formatDateKey(row.logDate)}`, businessTag: row.businessTag };
  }
  if (target.kind === "quote") {
    const [row] = await tx
      .select({ project: quotes.project, businessTag: quotes.businessTag, removedAt: quotes.removedAt, name: vendors.name, company: vendors.company })
      .from(quotes)
      .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
      .where(eq(quotes.id, target.id));
    if (!row) throw new AppError(goneSentence("quote"));
    if (row.removedAt) throw new AppError(removedSentence("quote"));
    return { link: { quoteId: target.id }, words: `the quote ${quoteWords(row)}`, businessTag: row.businessTag };
  }
  if (target.kind === "payment") {
    const [row] = await tx
      .select({
        amountCents: payments.amountCents,
        paidTo: payments.paidTo,
        businessTag: payments.businessTag,
        removedAt: payments.removedAt,
        vendorName: vendors.name,
        vendorCompany: vendors.company,
      })
      .from(payments)
      .leftJoin(vendors, eq(vendors.id, payments.vendorId))
      .where(eq(payments.id, target.id));
    if (!row) throw new AppError(goneSentence("payment"));
    if (row.removedAt) throw new AppError(removedSentence("payment"));
    // (An activity line names the vendor plainly, as the payment's own lines do.)
    return { link: { paymentId: target.id }, words: `the payment of ${paymentWords({ ...row, vendorRemovedAt: null })}`, businessTag: row.businessTag };
  }
  const fields = (await titleFieldsFor(tx, [target.id])).get(target.id);
  if (!fields) throw new AppError(goneSentence("proposal"));
  const [row] = await tx.select({ businessTag: proposals.businessTag }).from(proposals).where(eq(proposals.id, target.id));
  return {
    link: { proposalId: target.id },
    words: `the proposal: ${displayTitle(fields, await loadTree(tx))}`,
    businessTag: row?.businessTag ?? null,
  };
}

/** How an activity line names a quote: `"Front sign" (Prairie Sign Works)`. */
function quoteWords(row: { project: string; name: string | null; company: string | null }): string {
  return `"${row.project}" (${vendorLabelFor({ ...row, removedAt: null })})`;
}

/**
 * The document row, or a plain-English error if it is missing (or
 * removed). For buttons on the library and on the document's page, not
 * for the Edit form. With `lock` the row is held until the press is done.
 */
async function requireDocument(tx: Tx, documentId: string, options: { allowRemoved?: boolean; lock?: boolean } = {}) {
  if (!isUuid(documentId)) throw new AppError(goneSentence(THING));
  const found = tx.select().from(documents).where(eq(documents.id, documentId));
  const [row] = await (options.lock ? found.for("update") : found);
  if (!row) {
    if (options.lock) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId));
      if (there) throw new AppError(NO_PERMISSION);
    }
    throw new AppError(goneSentence(THING));
  }
  if (row.removedAt && !options.allowRemoved) throw new AppError(removedSentence(THING));
  return row;
}

// ------------------------------------------------------------------ changes

/** What `startUpload` hands the browser: the key to record the file under afterwards, and where to send its bytes. */
export type UploadStart = UploadTarget & {
  /** The name the bytes will be kept under. Send it back with `recordDocument`. */
  key: string;
  /** The most the file may hold. */
  maxBytes: number;
};

/**
 * The first step of an upload: make the random name the file's bytes will
 * be kept under, and ask the file store where the browser sends them.
 * Nothing is written to the database yet.
 */
export async function startUpload(actor: Actor): Promise<UploadStart> {
  assertCan(actor, "manage_records");
  const key = newStorageKey();
  const target = await fileStore().startUpload(key, MAX_FILE_BYTES);
  return { ...target, key, maxBytes: MAX_FILE_BYTES };
}

/**
 * The second step of an upload: the bytes have been sent, now the document
 * is written down. The size and the first bytes are read back from the
 * file store and checked here (the size limit, the kind of file): nothing
 * a browser says about a file is believed. A file that is refused stays in
 * the store with no document pointing at it.
 *
 * `name` is the file's own name. `attachTo` names the record the file was
 * added on (`{ kind, id }`: a note, a quote, a payment or a proposal); the
 * document, its link and the activity line are then saved together or not
 * at all. `businessTag` left out altogether: a file added on a record
 * starts with that record's business, and a file added in the library
 * with none.
 *
 * The same press arriving twice (the same key) saves one document.
 * (`now` exists for tests; the database checks that it is the real time.)
 */
export async function recordDocument(
  actor: Actor,
  input: { key: unknown; name: unknown; businessTag?: unknown; attachTo?: unknown; forText?: unknown; now?: Date },
): Promise<{ id: string }> {
  assertCan(actor, "manage_records");
  if (typeof input !== "object" || input === null) throw new AppError(FILE_NOT_READ);
  if (!isStorageKey(input.key)) throw new AppError(FILE_NOT_READ);
  const key = input.key;
  const name = readFileName(input.name);
  const businessTag = input.businessTag === undefined ? undefined : parseBusinessTag(input.businessTag);
  const target = parseAttachTo(input.attachTo);
  const now = input.now ?? new Date();

  // The file itself, as it is in the store.
  const store = fileStore();
  const size = await store.size(key);
  if (size === null) throw new AppError(FILE_NOT_ARRIVED);
  if (size > MAX_FILE_BYTES) throw new AppError(fileTooLarge(name));
  if (size === 0) throw new AppError(FILE_IS_EMPTY);
  const found = findKind(await readStart(store, key, size, KIND_BYTES), size, name);
  if (found.kind === null) throw new AppError(kindRefusalSentence(found.refusal, name));
  const kind = found.kind;
  // A file chosen as a picture for a text has to be one of the three kinds
  // a text can show. Refused before anything is written (the file stays
  // in the store with no document pointing at it, like any refused file).
  if (input.forText === true && !isTextPictureKind(kind)) throw new AppError(notAPictureForText(name));

  return asUser(actor.id, async (tx) => {
    // The same press arriving a second time: the document is already there.
    const stored = () => tx.select({ id: documents.id }).from(documents).where(eq(documents.storageKey, key));
    const [already] = await stored();
    if (already) return { id: already.id };
    const subject = target ? await subjectFor(tx, target) : null;
    const tag = businessTag === undefined ? (subject?.businessTag ?? null) : businessTag;
    const [created] = await tx
      .insert(documents)
      .values({ name, kind, sizeBytes: size, storageKey: key, businessTag: tag, createdAt: now, createdBy: actor.id, updatedAt: now, updatedBy: actor.id })
      // (Two presses in the very same moment: the second adds nothing.)
      .onConflictDoNothing({ target: documents.storageKey })
      .returning({ id: documents.id })
      .catch(notAllowedByDatabase);
    if (!created) {
      const [other] = await stored();
      if (!other) throw new AppError(FILE_NOT_READ);
      return { id: other.id };
    }
    if (subject) {
      await tx
        .insert(documentLinks)
        .values({ documentId: created.id, ...subject.link, createdAt: now, createdBy: actor.id })
        .catch(notAllowedByDatabase);
    }
    await logActivity(tx, actor.id, {
      action: "document.added",
      entityType: "document",
      entityId: created.id,
      summary: `Added the document "${name}"${subject ? ` to ${subject.words}` : ""}`,
      data: { kind, sizeBytes: size, businessTag: tag, attachedTo: target },
    });
    return { id: created.id };
  });
}

/** The activity line for a changed name, a changed business, or both. */
function changeLine(row: { name: string }, name: string, nameChanged: boolean, businessChanged: boolean): string {
  if (!nameChanged) return `Changed the document "${row.name}": business`;
  return `Renamed the document "${row.name}" to "${name}"${businessChanged ? ", and changed its business" : ""}`;
}

/**
 * Change a document's name right in its row of the library (a phone's
 * camera names every photo alike, so a file is often renamed straight
 * after it was sent). There is no check for someone else's change here:
 * the last name wins, and the same name again is quietly accepted. Only
 * the name changes: the file itself, and what kind of file it is, never do.
 * Hands back the name as it is kept now (one line, single spaces), for the
 * row it was typed in.
 */
export async function renameDocument(actor: Actor, documentId: string, name: unknown): Promise<{ changed: boolean; name: string }> {
  assertCan(actor, "manage_records");
  const wanted = readName(name);
  return asUser(actor.id, async (tx) => {
    const row = await requireDocument(tx, documentId, { lock: true });
    if (row.name === wanted) return { changed: false, name: wanted };
    requireChanged(
      await tx
        .update(documents)
        .set({ name: wanted, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(documents.id, documentId))
        .returning({ id: documents.id }),
    );
    await logActivity(tx, actor.id, {
      action: "document.changed",
      entityType: "document",
      entityId: documentId,
      summary: changeLine(row, wanted, true, false),
      data: { changes: { name: { from: row.name, to: wanted } } },
    });
    return { changed: true, name: wanted };
  });
}

/**
 * Save the document's Edit form: its name and its business. `seen` is the
 * time it was last changed when the form's page was drawn (`parseSeen`):
 * if someone has changed it since, the save is refused in a sentence that
 * says who, and the same press sent again (from the page as redrawn)
 * replaces their changes. Saving exactly what is stored changes nothing
 * and is quietly accepted.
 */
export async function editDocument(
  actor: Actor,
  documentId: string,
  input: DocumentInput,
  seen: unknown,
): Promise<{ changed: boolean }> {
  assertCan(actor, "manage_records");
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  const name = readName(input.name);
  const businessTag = parseBusinessTag(input.businessTag);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (!isUuid(documentId)) throw new AppError(goneWhileEditing(THING));
    // Locked, so that two saves of the same document go one after the other.
    const [row] = await tx.select().from(documents).where(eq(documents.id, documentId)).for("update");
    if (!row) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const changes: Record<string, unknown> = {};
    const nameChanged = row.name !== name;
    if (nameChanged) changes.name = { from: row.name, to: name };
    const businessChanged = row.businessTag !== businessTag;
    if (businessChanged) changes.businessTag = { from: row.businessTag, to: businessTag };
    if (!nameChanged && !businessChanged) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);

    requireChanged(
      await tx
        .update(documents)
        .set({ name, businessTag, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(documents.id, documentId))
        .returning({ id: documents.id }),
    );
    await logActivity(tx, actor.id, {
      action: "document.changed",
      entityType: "document",
      entityId: documentId,
      summary: changeLine(row, name, nameChanged, businessChanged),
      data: { changes },
    });
    return { changed: true };
  });
}

/**
 * "Link to a section" on a document's page: one more manual section the
 * document belongs with. The section has to be among the sections in use.
 * A document that is already linked there stays as it is. (Linking never
 * touches the section's "Last updated".)
 */
export async function linkDocumentToSection(actor: Actor, documentId: string, sectionId: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  if (sectionId === null || sectionId === undefined || sectionId === "") throw new AppError(CHOOSE_A_SECTION);
  if (typeof sectionId !== "string" || !isUuid(sectionId)) throw new AppError(SECTION_CANNOT_BE_LINKED);
  await asUser(actor.id, async (tx) => {
    const row = await requireDocument(tx, documentId);
    const node = findNode(await loadTree(tx), sectionId);
    if (!node) throw new AppError(SECTION_CANNOT_BE_LINKED);
    const [linked] = await tx
      .insert(documentLinks)
      .values({ documentId, sectionId, createdAt: new Date(), createdBy: actor.id })
      // (Already linked there, or linked by someone else in this very moment: nothing to add.)
      .onConflictDoNothing()
      .returning({ id: documentLinks.id })
      .catch(notAllowedByDatabase);
    if (!linked) return;
    await logActivity(tx, actor.id, {
      action: "document.linked",
      entityType: "document",
      entityId: documentId,
      summary: `Linked the document "${row.name}" to ${node.number} ${node.title}`,
      data: { sectionId },
    });
  });
}

/**
 * "Choose from Documents" on a note, a quote, a payment or a proposal: put
 * a document that is already in the library on that record. It is a
 * second link, never a second copy of the file, and it is also how a file
 * that was taken off by mistake is put back (a new link row; the one that
 * was taken off stays as it is).
 *
 * `attachTo` is `{ kind, id }`, as for `recordDocument`, and the record is
 * checked the same way: it has to be there and, for a note, a quote or a
 * payment, not removed (a proposal takes a file in any state, and keeps it
 * once it has been decided). The document has to be in the library, not
 * removed. One that is already on that record stays as it is. The
 * document's business is not touched.
 */
export async function linkDocumentToRecord(actor: Actor, documentId: unknown, attachTo: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  const target = parseRecordPick(attachTo);
  if (documentId === null || documentId === undefined || documentId === "") throw new AppError(CHOOSE_A_DOCUMENT);
  if (typeof documentId !== "string" || !isUuid(documentId)) throw new AppError(DOCUMENT_CANNOT_BE_CHOSEN);
  await asUser(actor.id, async (tx) => {
    const [row] = await tx.select({ name: documents.name, removedAt: documents.removedAt }).from(documents).where(eq(documents.id, documentId));
    if (!row || row.removedAt) throw new AppError(DOCUMENT_CANNOT_BE_CHOSEN);
    const subject = await subjectFor(tx, target);
    const [linked] = await tx
      .insert(documentLinks)
      .values({ documentId, ...subject.link, createdAt: new Date(), createdBy: actor.id })
      // (Already on that record, or put there by someone else in this very moment: nothing to add.)
      .onConflictDoNothing()
      .returning({ id: documentLinks.id })
      .catch(notAllowedByDatabase);
    if (!linked) return;
    await logActivity(tx, actor.id, {
      action: "document.linked",
      entityType: "document",
      entityId: documentId,
      summary: `Linked the document "${row.name}" to ${subject.words}`,
      data: { attachedTo: target },
    });
  });
}

/** How an activity line names what a link points at. */
async function linkWords(
  tx: Tx,
  link: { sectionId: string | null; noteId: string | null; quoteId: string | null; paymentId: string | null; proposalId: string | null },
): Promise<string> {
  if (link.sectionId) {
    const tree = await loadTree(tx);
    const [stored] = await tx.select({ title: sections.title }).from(sections).where(eq(sections.id, link.sectionId));
    return linkedSection(tree, link.sectionId, stored?.title ?? null)?.label ?? "a section";
  }
  if (link.noteId) {
    const [note] = await tx.select({ logDate: notes.logDate }).from(notes).where(eq(notes.id, link.noteId));
    return note ? `a note from ${formatDateKey(note.logDate)}` : "a note";
  }
  if (link.quoteId) {
    const [quote] = await tx
      .select({ project: quotes.project, name: vendors.name, company: vendors.company })
      .from(quotes)
      .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
      .where(eq(quotes.id, link.quoteId));
    return quote ? `the quote ${quoteWords(quote)}` : "a quote";
  }
  if (link.paymentId) {
    const [payment] = await tx
      .select({ amountCents: payments.amountCents, paidTo: payments.paidTo, vendorName: vendors.name, vendorCompany: vendors.company })
      .from(payments)
      .leftJoin(vendors, eq(vendors.id, payments.vendorId))
      .where(eq(payments.id, link.paymentId));
    return payment ? `the payment of ${paymentWords({ ...payment, vendorRemovedAt: null })}` : "a payment";
  }
  const fields = link.proposalId ? (await titleFieldsFor(tx, [link.proposalId])).get(link.proposalId) : undefined;
  return fields ? `the proposal: ${displayTitle(fields, await loadTree(tx))}` : "a proposal";
}

/**
 * "Take off": end one link of a document, to a section or to the record it
 * was added on. The document stays in the library, and the link's row
 * stays too, marked with who took it off and when. A second press changes
 * nothing. A file cannot be taken off a proposal that has been decided.
 */
export async function takeOffDocument(actor: Actor, linkId: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  const LINK_GONE = "That link could not be found. Reload the page and try again.";
  if (typeof linkId !== "string" || !isUuid(linkId)) throw new AppError(LINK_GONE);
  await asUser(actor.id, async (tx) => {
    // Held until the press is done, so that two presses on the same link at the same moment are one change.
    const [link] = await tx.select().from(documentLinks).where(eq(documentLinks.id, linkId)).for("update");
    if (!link) {
      // A row the person may read but not lock is a matter of permission, not a missing link.
      const [there] = await tx.select({ id: documentLinks.id }).from(documentLinks).where(eq(documentLinks.id, linkId));
      throw new AppError(there ? NO_PERMISSION : LINK_GONE);
    }
    if (link.removedAt) return;
    const row = await requireDocument(tx, link.documentId);
    if (link.proposalId) {
      const [proposal] = await tx.select({ status: proposals.status }).from(proposals).where(eq(proposals.id, link.proposalId));
      if (proposal && proposal.status !== "open") throw new AppError(DECIDED_KEEPS_FILES);
    }
    const words = await linkWords(tx, link);
    requireChanged(
      await tx
        .update(documentLinks)
        .set({ removedAt: new Date(), removedBy: actor.id })
        .where(eq(documentLinks.id, linkId))
        .returning({ id: documentLinks.id })
        .catch((error) => {
          // The proposal was decided in this very moment: the database says so with a code of its own.
          if (sqlState(error) === DECIDED_MEANWHILE) throw new AppError(DECIDED_KEEPS_FILES);
          throw error;
        }),
    );
    await logActivity(tx, actor.id, {
      action: "document.taken_off",
      entityType: "document",
      entityId: link.documentId,
      summary: `Took the document "${row.name}" off ${words}`,
      data: { linkId, sectionId: link.sectionId, noteId: link.noteId, quoteId: link.quoteId, paymentId: link.paymentId, proposalId: link.proposalId },
    });
  });
}

/**
 * Remove a document (soft: it is hidden, and can be restored). It
 * disappears from the library, from search and from everywhere it was
 * attached; its links stay as they are, so restoring brings all of it
 * back. The file itself stays where it is kept. A second press changes
 * nothing, and neither does one from someone else in the same moment.
 */
export async function removeDocument(actor: Actor, documentId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    // Held until the press is done, so that two presses in the same moment are one change, written down once.
    const row = await requireDocument(tx, documentId, { allowRemoved: true, lock: true });
    if (row.removedAt) return;
    // A picture that a text shows stays: official text changes only through
    // an approved proposal, and an earlier version is never rewritten. Every
    // stored text counts (asked while the row is held, so a save that adds
    // the picture in this very moment has either landed or will be refused).
    const uses = await textUsesOf(tx, documentId);
    if (uses.length > 0) throw new AppError(shownInTextSentence(uses));
    const now = new Date();
    requireChanged(
      await tx
        .update(documents)
        .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
        .where(eq(documents.id, documentId))
        .returning({ id: documents.id }),
    );
    await logActivity(tx, actor.id, {
      action: "document.removed",
      entityType: "document",
      entityId: documentId,
      summary: `Removed the document "${row.name}"`,
    });
  });
}

/** Put a removed document back, everywhere it was attached. A second press changes nothing. */
export async function restoreDocument(actor: Actor, documentId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    // Held until the press is done, so that two presses in the same moment are one change, written down once.
    const row = await requireDocument(tx, documentId, { allowRemoved: true, lock: true });
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(documents)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(documents.id, documentId))
        .returning({ id: documents.id }),
    );
    await logActivity(tx, actor.id, {
      action: "document.restored",
      entityType: "document",
      entityId: documentId,
      summary: `Restored the document "${row.name}"`,
    });
  });
}
