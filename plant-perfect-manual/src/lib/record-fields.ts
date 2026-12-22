/**
 * Operations records (Phase 4): what the lists and their fields are called
 * on screen, and how long a typed line can be.
 *
 * This file touches no database, so a piece that runs in the browser (a
 * form) can import from it. The rules files (`records.ts`, `vendors.ts`,
 * `orders.ts`, ...) hand the same names on, for code that runs on the
 * server. A refusal names a field by the label it has here, so a form must
 * label its boxes with these same words.
 */

// ------------------------------------------------------------------ lengths

/** The longest a title or a name can be (a vendor's name, a to-do's title, a quote's project). */
export const NAME_MAX = 160;
/** The longest any other one-line field can be ("what they handle", a phone number, a purpose). */
export const SHORT_LINE_MAX = 200;

/**
 * The first line of the "Linked section" box of a form (a quote's, later a
 * to-do's), which stands for no section. A refusal about that box names it.
 */
export const NO_SECTION_CHOICE = "No section";

// ---------------------------------------------------------------- the lists

/**
 * The five lists that have a page of their own and no entry in the sidebar.
 * (To-dos and documents are in the sidebar.) In the order they are named
 * at the foot of Today.
 */
export const RECORDS_KINDS = ["orders", "quotes", "payments", "vendors", "timeline"] as const;
export type RecordsKind = (typeof RECORDS_KINDS)[number];

export const RECORDS_KIND_LABELS: Record<RecordsKind, string> = {
  orders: "Order deadlines",
  quotes: "Quotes",
  payments: "Payments",
  vendors: "Vendors",
  timeline: "Timeline",
};

/** Where each list's own page is. */
export const RECORDS_KIND_PATHS: Record<RecordsKind, string> = {
  orders: "/orders",
  quotes: "/quotes",
  payments: "/payments",
  vendors: "/vendors",
  timeline: "/timeline",
};

export function isRecordsKind(value: unknown): value is RecordsKind {
  return typeof value === "string" && (RECORDS_KINDS as readonly string[]).includes(value);
}

// ------------------------------------------------------------------ vendors

/** A vendor's eight fields, as they are labelled on screen. */
export const VENDOR_LABELS = {
  name: "Name",
  company: "Company",
  phone: "Phone",
  email: "Email",
  handles: "What they handle",
  businessTag: "Business",
  lastContacted: "Last contacted",
  notes: "Notes",
} as const;

/**
 * The vendor picker in the forms of an order deadline, a quote and a
 * payment offers "New vendor" besides the vendors there are: the picker
 * then sends this value in place of a vendor's id, together with what was
 * typed in the one box that opens, labelled `NEW_VENDOR_LABEL`. The new
 * vendor is saved together with the record. (The person's name, phone and
 * the rest are added afterwards on the vendor's own page.)
 */
export const NEW_VENDOR = "new";
export const NEW_VENDOR_CHOICE = "New vendor";
export const NEW_VENDOR_LABEL = "Company or name";

// ---------------------------------------------------------- order deadlines

export const ORDER_STATUSES = ["not_started", "submitted", "confirmed"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  not_started: "Not started",
  submitted: "Submitted",
  confirmed: "Confirmed",
};

export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === "string" && (ORDER_STATUSES as readonly string[]).includes(value);
}

/** An order deadline's six fields, as they are labelled on screen. */
export const ORDER_LABELS = {
  vendor: "Vendor",
  what: "What is being ordered",
  dueDate: "Order by",
  status: "Status",
  businessTag: "Business",
  notes: "Notes",
} as const;

// ------------------------------------------------------------------- quotes

export const QUOTE_STATUSES = ["requested", "received", "approved", "declined"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

/** "Approved" is a plain status word here. It is never drawn like the "Approved by" line of official text. */
export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  requested: "Requested",
  received: "Received",
  approved: "Approved",
  declined: "Declined",
};

export function isQuoteStatus(value: unknown): value is QuoteStatus {
  return typeof value === "string" && (QUOTE_STATUSES as readonly string[]).includes(value);
}

/**
 * The two ways a list of quotes can be ordered; the choice lives in the
 * address (`?order=`). "Date" is by the date received, the newest first (a
 * quote with no date received stands at the day it was added); "Price" is
 * the lowest amount first, with the quotes that have no amount yet last.
 * The Quotes list starts on Date, the side-by-side page on Price.
 */
export const QUOTE_ORDERS = ["date", "price"] as const;
export type QuoteOrder = (typeof QUOTE_ORDERS)[number];

export const QUOTE_ORDER_LABELS: Record<QuoteOrder, string> = {
  date: "Date",
  price: "Price",
};

export function isQuoteOrder(value: unknown): value is QuoteOrder {
  return typeof value === "string" && (QUOTE_ORDERS as readonly string[]).includes(value);
}

/** A quote's ten fields, as they are labelled on screen. */
export const QUOTE_LABELS = {
  project: "Project",
  vendor: "Vendor",
  amount: "Amount",
  receivedOn: "Date received",
  validUntil: "Valid until",
  workDate: "Work date",
  status: "Status",
  businessTag: "Business",
  section: "Linked section",
  notes: "Notes",
} as const;

/** The one line of explanation under the "Work date" box of the quote form. */
export const QUOTE_HINTS = {
  workDate: "When the work or delivery is planned",
  /** Above the button of the New quote form (files are never added inside a form). */
  files: "A photo or PDF of the quote is added on the next page, with \u201cAdd file\u201d.",
} as const;

/**
 * Where the quotes for one project are shown side by side. "The same
 * project" is the same project text, capitals ignored; the page finds the
 * quotes itself from the text in the address.
 */
export function quoteComparePath(project: string): string {
  return `/quotes/compare?project=${encodeURIComponent(project)}`;
}

// ----------------------------------------------------------------- payments

export const PAYMENT_METHODS = ["check", "card", "cash", "bank_transfer", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  check: "Check",
  card: "Card",
  cash: "Cash",
  bank_transfer: "Bank transfer",
  other: "Other",
};

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === "string" && (PAYMENT_METHODS as readonly string[]).includes(value);
}

/** A payment's seven fields, as they are labelled on screen. */
export const PAYMENT_LABELS = {
  paidOn: "Paid on",
  paidTo: "Paid to",
  amount: "Amount",
  method: "Payment method",
  purpose: "Purpose",
  businessTag: "Business",
  quote: "Quote",
} as const;

/**
 * A payment is paid to a vendor or to a name typed in (a permit office,
 * say, which is not kept as a vendor). So the "Paid to" box of the payment
 * form offers, besides the vendors there are and "New vendor", one more
 * choice, `PAID_TO_TYPED_CHOICE`: the form then sends `PAID_TO_TYPED` in
 * place of a vendor's id, together with what was typed in the one box that
 * opens, labelled `PAID_TO_TYPED_LABEL`.
 */
export const PAID_TO_TYPED = "typed";
export const PAID_TO_TYPED_CHOICE = "Someone else (type the name)";
export const PAID_TO_TYPED_LABEL = "Who was paid";

/**
 * The first line of the "Quote" box of the payment form, which stands for
 * "this payment is not for a quote". A refusal about that box names it.
 */
export const NO_QUOTE_CHOICE = "No quote";

// ------------------------------------------- "Assigned to" (to-dos, milestones)

/**
 * The first line of the "Assigned to" box of a to-do's and a milestone's
 * form, which stands for nobody. A refusal about that box names it.
 */
export const UNASSIGNED_CHOICE = "Unassigned";

// ------------------------------------------------------------------- to-dos

export const TODO_STATUSES = ["open", "in_progress", "done"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];

export const TODO_STATUS_LABELS: Record<TodoStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  done: "Done",
};

export function isTodoStatus(value: unknown): value is TodoStatus {
  return typeof value === "string" && (TODO_STATUSES as readonly string[]).includes(value);
}

/** In the order they break a tie between two to-dos that are due on the same day. */
export const TODO_PRIORITIES = ["high", "normal", "low"] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];

export const TODO_PRIORITY_LABELS: Record<TodoPriority, string> = {
  high: "High",
  normal: "Normal",
  low: "Low",
};

export function isTodoPriority(value: unknown): value is TodoPriority {
  return typeof value === "string" && (TODO_PRIORITIES as readonly string[]).includes(value);
}

/**
 * The words a list shows for a to-do's priority: "High priority", "Low
 * priority", and nothing at all for Normal (a priority is only said when
 * it is not the usual one).
 */
export function todoPriorityWords(priority: TodoPriority): string | null {
  return priority === "normal" ? null : `${TODO_PRIORITY_LABELS[priority]} priority`;
}

/** A to-do's fields, as they are labelled on screen. */
export const TODO_LABELS = {
  title: "Title",
  description: "Description",
  assignedTo: "Assigned to",
  dueDate: "Due date",
  status: "Status",
  priority: "Priority",
  businessTag: "Business",
  section: "Linked section",
  /** On the to-do's own page: the Daily Log note it was made from. Not a box of the form. */
  sourceNote: "Made from",
} as const;

/** The short label of the date box on the quick-add line of the To-do page (the same field as "Due date"). */
export const TODO_QUICK_DUE_LABEL = "Due";

/** The ways the To-do page can be ordered; the choice lives in the address (`?order=`). The first is the usual one. */
export const TODO_ORDERS = ["due", "assigned", "section"] as const;
export type TodoOrder = (typeof TODO_ORDERS)[number];

export const TODO_ORDER_LABELS: Record<TodoOrder, string> = {
  due: "Due date",
  assigned: "Assigned to",
  section: "Section",
};

export function isTodoOrder(value: unknown): value is TodoOrder {
  return typeof value === "string" && (TODO_ORDERS as readonly string[]).includes(value);
}

/** Which to-dos the To-do page shows; the choice lives in the address (`?show=`). The first is the usual one. */
export const TODO_SHOWS = ["not_done", "open", "in_progress", "done", "all"] as const;
export type TodoShow = (typeof TODO_SHOWS)[number];

export const TODO_SHOW_LABELS: Record<TodoShow, string> = {
  not_done: "Not done",
  open: "Open",
  in_progress: "In progress",
  done: "Done",
  all: "All",
};

export function isTodoShow(value: unknown): value is TodoShow {
  return typeof value === "string" && (TODO_SHOWS as readonly string[]).includes(value);
}

/**
 * Where "Add to-do" on Today leads: the To-do page with the cursor in the
 * title box of its quick-add line (`new=1`) and that line's Due box
 * started at today (`due=today`), so that what is added from Today shows
 * on Today.
 */
export const TODO_ADD_FROM_TODAY_PATH = "/todo?new=1&due=today";

/**
 * What the Due box of the quick-add line starts with, read from the
 * address of the To-do page (`?due=`): today's date for "today", and
 * empty for anything else. `today` is the US Central day.
 */
export function quickAddDue(value: unknown, today: string): string {
  return value === "today" ? today : "";
}

/** Where a to-do's own page is. */
export function todoPath(todoId: string): string {
  return `/todo/${todoId}`;
}

/** Where the form opens that makes a to-do from a Daily Log note ("To-do" under a note). */
export function todoFromNotePath(noteId: string): string {
  return `/todo/new?note=${encodeURIComponent(noteId)}`;
}

/** Where a note stands in the Daily Log. */
export function notePath(note: { id: string; logDate: string }): string {
  return `/daily-log/${note.logDate}#note-${note.id}`;
}

// --------------------------------------------------- the opening timeline

export const MILESTONE_STATUSES = ["not_started", "in_progress", "done"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export const MILESTONE_STATUS_LABELS: Record<MilestoneStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  done: "Done",
};

export function isMilestoneStatus(value: unknown): value is MilestoneStatus {
  return typeof value === "string" && (MILESTONE_STATUSES as readonly string[]).includes(value);
}

/** A milestone's fields, as they are labelled on screen. */
export const MILESTONE_LABELS = {
  name: "Name",
  tiedTo: "Tied to",
  targetDate: "Target date",
  status: "Status",
  assignedTo: "Assigned to",
} as const;

/** The one line of explanation under the "Tied to" box of the milestone form. */
export const MILESTONE_HINTS = {
  tiedTo: "A milestone that is tied takes its date and its status from what it is tied to",
} as const;

/**
 * The kinds of record a milestone can be tied to. The "Tied to" box of the
 * milestone form sends one value: empty for nothing, or the kind and the
 * record's id with a colon between them ("quote:<id>", see `tieValue`).
 */
export const TIE_KINDS = ["todo", "order", "quote"] as const;
export type TieKind = (typeof TIE_KINDS)[number];

/** How each kind is called in a sentence ("the date comes from the quote ..."). */
export const TIE_KIND_WORDS: Record<TieKind, string> = {
  todo: "to-do",
  order: "order deadline",
  quote: "quote",
};

/** The headings of the three groups in the "Tied to" box. */
export const TIE_KIND_GROUPS: Record<TieKind, string> = {
  todo: "To-dos",
  order: "Order deadlines",
  quote: "Quotes",
};

/** The first line of the "Tied to" box, which stands for "tied to nothing". A refusal about that box names it. */
export const NOT_TIED_CHOICE = "Nothing (it has its own date and status)";

/** What the "Tied to" box sends for a record. */
export function tieValue(kind: TieKind, id: string): string {
  return `${kind}:${id}`;
}

/** The two views of the timeline page; the choice lives in the address (`?view=`). The first is the usual one. */
export const TIMELINE_VIEWS = ["weeks", "line"] as const;
export type TimelineView = (typeof TIMELINE_VIEWS)[number];

export const TIMELINE_VIEW_LABELS: Record<TimelineView, string> = {
  weeks: "By week",
  line: "Timeline",
};

export function isTimelineView(value: unknown): value is TimelineView {
  return typeof value === "string" && (TIMELINE_VIEWS as readonly string[]).includes(value);
}

/** Where a milestone's own page is. */
export function milestonePath(milestoneId: string): string {
  return `${RECORDS_KIND_PATHS.timeline}/${milestoneId}`;
}

/**
 * Where a milestone stands on the timeline page: the page, at the
 * milestone. Search leads here. (The timeline page gives each milestone's
 * row the id `milestone-<id>`, as the Daily Log gives each note
 * `note-<id>`.)
 */
export function milestoneOnTimelinePath(milestoneId: string): string {
  return `${RECORDS_KIND_PATHS.timeline}#milestone-${milestoneId}`;
}

/** Where the page of the record a milestone is tied to is. */
export function tiedRecordPath(kind: TieKind, id: string): string {
  if (kind === "todo") return todoPath(id);
  return `${kind === "order" ? RECORDS_KIND_PATHS.orders : RECORDS_KIND_PATHS.quotes}/${id}`;
}

/** What the timeline calls the two days it names that are not milestones, and a milestone that has no date. */
export const TIMELINE_WORDS = {
  today: "Today",
  openingDay: "Opening day",
  noDate: "No date yet",
} as const;

// ---------------------------------------------------------------- documents

/**
 * The kinds of file the documents library keeps. Which kind a file is
 * comes from its first bytes when it is recorded (`src/lib/file-kinds.ts`),
 * never from what a browser says about it, and never changes afterwards.
 */
export const DOC_KINDS = ["pdf", "jpeg", "png", "webp", "heic", "word", "excel", "csv", "text"] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** A file's type as a plain word, the way a list shows it. Every kind of picture is a "Photo". */
export const DOC_KIND_WORDS: Record<DocKind, string> = {
  pdf: "PDF",
  jpeg: "Photo",
  png: "Photo",
  webp: "Photo",
  heic: "Photo",
  word: "Word",
  excel: "Excel",
  csv: "Spreadsheet",
  text: "Text",
};

/**
 * The four kinds the app shows on a document's own page: a PDF (drawn page
 * by page) and the three kinds of picture every browser draws. Every other
 * kind is kept and handed back as a download.
 */
export const VIEWABLE_KINDS: readonly DocKind[] = ["pdf", "jpeg", "png", "webp"];

export function isViewableKind(kind: DocKind): boolean {
  return VIEWABLE_KINDS.includes(kind);
}

/**
 * The three kinds that can stand inside text as a picture (Phase 4, slice
 * 5): the pictures every browser draws. Not a PDF, which the app shows on
 * a document's own page only.
 */
export const TEXT_PICTURE_KINDS: readonly DocKind[] = ["jpeg", "png", "webp"];

export function isTextPictureKind(kind: DocKind): boolean {
  return TEXT_PICTURE_KINDS.includes(kind);
}

/**
 * What the file input of "Picture" in the editor asks the phone or
 * computer for: the three kinds, by name. On purpose neither HEIC nor
 * "image/*", so a phone hands over a JPEG. What the app keeps is decided
 * from the file's first bytes after it has arrived, not by this list.
 */
export const PICTURE_INPUT_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];
export const PICTURE_INPUT_ACCEPT = PICTURE_INPUT_TYPES.join(",");

/** Said for a file that was chosen for a text and is not one of the three kinds. No format is named. */
export function notAPictureForText(name: string): string {
  return `"${name}" cannot be shown inside text, so it was not added. Choose a photo or a screenshot. Any other file can be added with Upload in Documents.`;
}

/** The two kinds of place an editor that takes pictures opens in: on text that is stored already, or empty. */
export type PicturePlace = "stored text" | "new text";

/**
 * What an editor in a place that takes pictures is told (`pictures` of
 * `RichTextEditor`), decided here once:
 *  - `"add"` for someone who may add pictures (whoever may manage records);
 *  - `"keep"` for anyone else in an editor that opens on stored text: the
 *    pictures in it stay and can be taken out, none can be added;
 *  - nothing for anyone else in an editor that starts empty: a picture is
 *    dropped and the words are kept.
 */
export function picturesSetting(mayAdd: boolean, place: PicturePlace): "add" | "keep" | undefined {
  if (mayAdd) return "add";
  return place === "stored text" ? "keep" : undefined;
}

/** The word a picture inside text is read out as, and shows when it cannot be loaded. Nobody types one. */
export const PICTURE_ALT = "Picture";

/**
 * The document a picture's address names, when the address is exactly the
 * one the app serves a document's file under (`documentFilePath`), on the
 * site given. For a picture copied with the browser's own "Copy image":
 * only the id is ever taken from an address, never the address itself.
 */
export function documentIdOfFileAddress(address: string, origin: string): string | null {
  let url: URL;
  try {
    url = new URL(address, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || url.search !== "" || url.hash !== "") return null;
  const found = /^\/documents\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/file$/i.exec(url.pathname);
  return found ? found[1].toLowerCase() : null;
}

/** The most one file can hold: 25 MB. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** The same, in the words a sentence uses. */
export const MAX_FILE_WORDS = "25 MB";

/**
 * What a person is told when a file is too big. The piece in the browser
 * that sends files checks `file.size` against `MAX_FILE_BYTES` and says
 * this before anything is sent; the app says the same when one arrives.
 */
export function fileTooLarge(name?: string | null): string {
  const what = name ? `"${name}"` : "That file";
  return `${what} is larger than ${MAX_FILE_WORDS}, which is the most the app keeps in one file. Nothing was saved.`;
}

/**
 * What a person is told when a file never reached the app (no connection,
 * or the connection dropped while the file was on its way). The piece in
 * the browser that sends files says this. Nothing was saved, so the file
 * can simply be chosen again.
 */
export function fileNotSent(name?: string | null): string {
  const what = name ? `"${name}"` : "That file";
  return `${what} could not be sent. Check your connection, then choose the file again. Nothing was saved.`;
}

/**
 * The line under "Upload" in the documents library: what can be chosen.
 * (What the app really keeps is decided from the file itself, see
 * `kindRefusalSentence` in src/lib/file-kinds.ts for the same list.)
 */
export const UPLOAD_HINT = `Choose one file or several: each becomes a document of its own. The app keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files, up to ${MAX_FILE_WORDS} each.`;

/** The words a download-only kind of file gets in a sentence. */
const A_FILE_OF_KIND: Record<DocKind, string> = {
  pdf: "A PDF",
  jpeg: "A photo",
  png: "A photo",
  webp: "A photo",
  heic: "This kind of photo",
  word: "A Word file",
  excel: "An Excel file",
  csv: "This kind of spreadsheet file",
  text: "A plain text file",
};

/**
 * What a document's page says where the preview would be, for a kind of
 * file the app does not show (Word, Excel, CSV, plain text, and HEIC
 * photos, which most browsers cannot draw). Null for the four kinds it
 * shows.
 */
export function noPreviewWords(kind: DocKind): string | null {
  if (isViewableKind(kind)) return null;
  return `${A_FILE_OF_KIND[kind]} is not shown on this page. Download it to open it on your device.`;
}

/** What a document's page says when a PDF could not be drawn (it is damaged, locked with a password, or did not arrive). */
export const PDF_NOT_SHOWN = "This PDF could not be shown here. Download it to open it on your device.";

/**
 * The `accept` of the one file input behind "Upload" and "Add file": the
 * kinds a phone or computer should offer. It names JPEG, PNG, WebP, PDF
 * and the Word, Excel, CSV and plain text types, and on purpose neither
 * HEIC nor "image/*" (a phone then hands over a JPEG, which every browser
 * can show). What the app really keeps is decided from the file's first
 * bytes after it has arrived, not by this list.
 */
export const FILE_INPUT_ACCEPT = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
  "text/plain",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".csv",
  ".txt",
].join(",");

/**
 * A file's size the way a list shows it: "Under 1 KB", "340 KB", "1.2 MB",
 * "25 MB". (A very small file is not counted out: nobody needs the number.)
 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return "Under 1 KB";
  // (What rounds to 1024 KB is said as 1 MB.)
  if (Math.round(bytes / 1024) < 1024) return `${Math.round(bytes / 1024)} KB`;
  const tenths = Math.round((bytes / (1024 * 1024)) * 10);
  return `${tenths % 10 === 0 ? tenths / 10 : (tenths / 10).toFixed(1)} MB`;
}

/** A document's two fields that a person fills in, as they are labelled on screen. */
export const DOCUMENT_LABELS = {
  name: "Name",
  businessTag: "Business",
} as const;

/** What the facts about a document are called in a list and on its page (none of these is a box of a form). */
export const DOCUMENT_FACT_LABELS = {
  kind: "Type",
  size: "Size",
  uploadedBy: "Uploaded by",
  uploadedOn: "Date added",
  sections: "Linked sections",
  records: "Linked records",
} as const;

/**
 * The ways the documents library can be ordered; the choice lives in the
 * address (`?sort=`). The first is the usual one.
 */
export const DOCUMENT_SORTS = ["name", "name_desc", "date", "type", "section", "uploader"] as const;
export type DocumentSort = (typeof DOCUMENT_SORTS)[number];

export const DOCUMENT_SORT_LABELS: Record<DocumentSort, string> = {
  name: "Name A to Z",
  name_desc: "Name Z to A",
  date: "Date added",
  type: "Type",
  section: "Section",
  uploader: "Uploaded by",
};

/** The line under the library's heading that says which order the list is in. */
export const DOCUMENT_SORT_WORDS: Record<DocumentSort, string> = {
  name: "By name, A to Z.",
  name_desc: "By name, Z to A.",
  date: "By the date they were added, the newest first.",
  type: "By type, A to Z; documents of the same type by name.",
  section: "By linked section, in the order of the manual; documents linked to no section are last.",
  uploader: "By who uploaded them, A to Z; one person's documents by name.",
};

export function isDocumentSort(value: unknown): value is DocumentSort {
  return typeof value === "string" && (DOCUMENT_SORTS as readonly string[]).includes(value);
}

/** The first line of the box that links a document to a section, which is no choice. A refusal about that box names it. */
export const CHOOSE_SECTION_CHOICE = "Choose a section";

/**
 * What a file can be added to, besides the library itself: a Daily Log
 * note, a quote, a payment or a proposal. "Add file" on its page sends
 * the kind and the id as `attachTo`. (A manual section is linked from the
 * document's own page instead.)
 */
export const ATTACH_KINDS = ["note", "quote", "payment", "proposal"] as const;
export type AttachKind = (typeof ATTACH_KINDS)[number];

export function isAttachKind(value: unknown): value is AttachKind {
  return typeof value === "string" && (ATTACH_KINDS as readonly string[]).includes(value);
}

/** Where the documents library is. */
export const DOCUMENTS_PATH = "/documents";

/** Where a document's own page is. */
export function documentPath(documentId: string): string {
  return `${DOCUMENTS_PATH}/${documentId}`;
}

/**
 * Where a document's bytes are served: the one address a page ever uses
 * for a file (in an `<img>`, for the PDF viewer). A PDF or a picture is
 * shown; every other kind comes as a download.
 */
export function documentFilePath(documentId: string): string {
  return `${DOCUMENTS_PATH}/${documentId}/file`;
}

/** The same file, always as a download ("Download"). */
export function documentDownloadPath(documentId: string): string {
  return `${documentFilePath(documentId)}?download=1`;
}
