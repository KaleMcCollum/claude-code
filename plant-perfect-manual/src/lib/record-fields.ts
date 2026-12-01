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
