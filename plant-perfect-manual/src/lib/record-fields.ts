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
