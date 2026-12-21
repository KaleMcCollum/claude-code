import { and, asc, desc, eq, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { orderDeadlines, users, vendors } from "@/db/schema";
import { logActivity } from "./activity";
import { type BusinessTag, parseBusinessTag } from "./business";
import { type Actor, AppError, assertCan } from "./permissions";
import { NAME_MAX, ORDER_LABELS, ORDER_STATUS_LABELS, type OrderStatus, isOrderStatus } from "./record-fields";
import {
  FORM_UNREADABLE,
  LIST_SHOWN,
  NO_PERMISSION,
  type RecordHistory,
  type RecordList,
  cleanLine,
  cutList,
  goneSentence,
  goneWhileEditing,
  notAllowedByDatabase,
  parseDay,
  parseSeen,
  personName,
  readLongText,
  recordHistory,
  removedSentence,
  removedWhileEditing,
  requireChanged,
  requireNotChangedSince,
  sameLongText,
} from "./records";
import type { RichDoc } from "./richtext";
import { isUuid } from "./sections";
import { parseVendorPick, vendorForRecord, vendorLabel, vendorLabelFor } from "./vendors";

export { ORDER_LABELS, ORDER_STATUSES, ORDER_STATUS_LABELS, type OrderStatus, isOrderStatus } from "./record-fields";

/**
 * Order deadlines (Phase 4): a date by which something has to be ordered
 * from a vendor. No prices.
 *
 * An order deadline points at its vendor (one record per fact: it never
 * copies the vendor's name). Its status is Not started, Submitted or
 * Confirmed; who set the current status and when is kept, and written by
 * the database. "Overdue" is worked out, never stored: Not started, and
 * the order-by date has passed.
 *
 * Owners add, change, set the status, remove and restore (the
 * `manage_records` permission); Advisors read. Removing is soft and can be
 * undone.
 */

/** How an order deadline is called in a sentence to a person. */
const THING = "order deadline";

export type OrderView = {
  id: string;
  /** "What is being ordered". */
  what: string;
  /** The vendor it is ordered from. A removed vendor keeps the link; its label then ends in "(removed)". */
  vendor: { id: string; label: string; removed: boolean };
  /** The day the order has to be placed by, "2026-12-01". */
  dueDate: string;
  status: OrderStatus;
  /** Who set the current status and when (for a new one: who added it, and when). */
  statusAt: Date | null;
  statusByName: string | null;
  /** Not started, and the order-by date has passed. Say it in words (`overdueWords`). */
  overdue: boolean;
  businessTag: BusinessTag | null;
  notes: RichDoc | null;
  /**
   * When it was last changed. An edit page hands this to its form, written
   * out with `toISOString()`, and the form sends it back as `seen`.
   */
  updatedAt: Date;
  /** Who added it and who last changed it, for the quiet line on its page. */
  history: RecordHistory;
  /** Set when it has been removed (it is then hidden from lists and from Today). */
  removedAt: Date | null;
  removedByName: string | null;
};

/** What the order deadline form sends. Every value comes from a browser and is checked here. */
export type OrderInput = {
  /** The chosen vendor's id, or `NEW_VENDOR` when "New vendor" was chosen. */
  vendorId: unknown;
  /** What was typed in "Company or name" (read only for "New vendor"). */
  newVendor?: unknown;
  what: unknown;
  /** "2026-12-01". */
  dueDate: unknown;
  /** Left out: a new one is Not started, and an edit leaves the status as it is. */
  status?: unknown;
  /** A business tag, or empty for none. */
  businessTag: unknown;
  /** The editor's document, or null for none. Left out altogether: an edit keeps the notes as they are. */
  notes?: unknown;
};

// ------------------------------------------------------------------ readers

const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");
const statusSetter = alias(users, "status_setter");

const orderColumns = {
  id: orderDeadlines.id,
  what: orderDeadlines.what,
  vendorId: orderDeadlines.vendorId,
  vendorName: vendors.name,
  vendorCompany: vendors.company,
  vendorRemovedAt: vendors.removedAt,
  dueDate: orderDeadlines.dueDate,
  status: orderDeadlines.status,
  statusAt: orderDeadlines.statusAt,
  statusByName: statusSetter.name,
  businessTag: orderDeadlines.businessTag,
  notes: orderDeadlines.notes,
  createdAt: orderDeadlines.createdAt,
  createdByName: creator.name,
  updatedAt: orderDeadlines.updatedAt,
  updatedByName: changer.name,
  removedAt: orderDeadlines.removedAt,
  removedByName: remover.name,
};

type OrderRow = {
  id: string;
  what: string;
  vendorId: string;
  vendorName: string | null;
  vendorCompany: string | null;
  vendorRemovedAt: Date | null;
  dueDate: string;
  status: OrderStatus;
  statusAt: Date | null;
  statusByName: string | null;
  businessTag: BusinessTag | null;
  notes: unknown;
  createdAt: Date;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
  removedAt: Date | null;
  removedByName: string | null;
};

/** Order deadlines joined with their vendor and with who added, changed, removed them and set the status. */
function selectOrders(q: Queryable) {
  return q
    .select(orderColumns)
    .from(orderDeadlines)
    .innerJoin(vendors, eq(vendors.id, orderDeadlines.vendorId))
    .innerJoin(creator, eq(creator.id, orderDeadlines.createdBy))
    .leftJoin(changer, eq(changer.id, orderDeadlines.updatedBy))
    .leftJoin(remover, eq(remover.id, orderDeadlines.removedBy))
    .leftJoin(statusSetter, eq(statusSetter.id, orderDeadlines.statusBy));
}

/** Not started, and the order-by date has passed. (An order that was submitted has met its deadline.) */
export function isOverdue(order: { status: OrderStatus; dueDate: string }, today: string): boolean {
  return order.status === "not_started" && order.dueDate < today;
}

function toView(row: OrderRow, today: string): OrderView {
  return {
    id: row.id,
    what: row.what,
    vendor: {
      id: row.vendorId,
      label: vendorLabelFor({ name: row.vendorName, company: row.vendorCompany, removedAt: row.vendorRemovedAt }),
      removed: row.vendorRemovedAt !== null,
    },
    dueDate: row.dueDate,
    status: row.status,
    statusAt: row.statusAt,
    statusByName: row.statusByName,
    overdue: isOverdue(row, today),
    businessTag: row.businessTag,
    notes: (row.notes as RichDoc | null) ?? null,
    updatedAt: row.updatedAt,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

/**
 * The order deadlines that are not Confirmed yet: the overdue ones first
 * (Not started, and the date has passed), then the rest, each soonest
 * first. Removed ones are left out. `today` is the US Central day
 * (`centralDateKey()`). Stops at `limit` rows; `more` says there are more.
 */
export async function listOrders(
  q: Queryable,
  today: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<OrderView>> {
  const rows = await selectOrders(q)
    .where(and(isNull(orderDeadlines.removedAt), ne(orderDeadlines.status, "confirmed")))
    .orderBy(
      desc(sql`(${orderDeadlines.status} = 'not_started' and ${orderDeadlines.dueDate} < ${today}::date)`),
      asc(orderDeadlines.dueDate),
      asc(orderDeadlines.createdAt),
      asc(orderDeadlines.id),
    )
    .limit(limit + 1);
  return cutList(
    rows.map((row) => toView(row, today)),
    limit,
  );
}

/**
 * The order deadlines that belong under "Coming up" on Today: Not started,
 * with an order-by date up to and including `until` (so everything that is
 * overdue, and what is due in the days ahead), soonest first. Removed ones
 * are left out.
 */
export async function listOrdersDue(
  q: Queryable,
  today: string,
  until: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<OrderView>> {
  const rows = await selectOrders(q)
    .where(and(isNull(orderDeadlines.removedAt), eq(orderDeadlines.status, "not_started"), lte(orderDeadlines.dueDate, until)))
    .orderBy(asc(orderDeadlines.dueDate), asc(orderDeadlines.createdAt), asc(orderDeadlines.id))
    .limit(limit + 1);
  return cutList(
    rows.map((row) => toView(row, today)),
    limit,
  );
}

/** The Confirmed order deadlines (the fold under the list), the latest date first. */
export async function listConfirmedOrders(
  q: Queryable,
  today: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<OrderView>> {
  const rows = await selectOrders(q)
    .where(and(isNull(orderDeadlines.removedAt), eq(orderDeadlines.status, "confirmed")))
    .orderBy(desc(orderDeadlines.dueDate), desc(orderDeadlines.createdAt), desc(orderDeadlines.id))
    .limit(limit + 1);
  return cutList(
    rows.map((row) => toView(row, today)),
    limit,
  );
}

/** Every order deadline of one vendor that is not removed, whatever its status, soonest first. */
export async function listOrdersOfVendor(q: Queryable, vendorId: string, today: string): Promise<OrderView[]> {
  if (!isUuid(vendorId)) return [];
  const rows = await selectOrders(q)
    .where(and(eq(orderDeadlines.vendorId, vendorId), isNull(orderDeadlines.removedAt)))
    .orderBy(asc(orderDeadlines.dueDate), asc(orderDeadlines.createdAt), asc(orderDeadlines.id));
  return rows.map((row) => toView(row, today));
}

/** Removed order deadlines, the most recently removed first, for the "Removed (n)" fold. */
export async function listRemovedOrders(q: Queryable, today: string, limit: number = LIST_SHOWN): Promise<OrderView[]> {
  const rows = await selectOrders(q)
    .where(isNotNull(orderDeadlines.removedAt))
    .orderBy(desc(orderDeadlines.removedAt), desc(orderDeadlines.id))
    .limit(limit);
  return rows.map((row) => toView(row, today));
}

/** One order deadline, whether or not it has been removed (check `removedAt`). */
export async function loadOrder(q: Queryable, orderId: string, today: string): Promise<OrderView | null> {
  if (!isUuid(orderId)) return null;
  const [row] = await selectOrders(q).where(eq(orderDeadlines.id, orderId));
  return row ? toView(row, today) : null;
}

// ------------------------------------------------------------------- checks

/** Read a status coming from a form or a button. */
function parseStatus(value: unknown): OrderStatus {
  if (isOrderStatus(value)) return value;
  throw new AppError(
    `Choose ${ORDER_STATUS_LABELS.not_started}, ${ORDER_STATUS_LABELS.submitted} or ${ORDER_STATUS_LABELS.confirmed}.`,
  );
}

/** Read and check everything the order deadline form sent. Nothing is saved here. */
function readOrder(input: OrderInput) {
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  return {
    pick: parseVendorPick(input.vendorId, input.newVendor),
    what: cleanLine(input.what, { label: ORDER_LABELS.what, max: NAME_MAX, required: true }),
    dueDate: parseDay(input.dueDate, ORDER_LABELS.dueDate, { required: true }),
    status: input.status === undefined || input.status === null || input.status === "" ? undefined : parseStatus(input.status),
    businessTag: parseBusinessTag(input.businessTag),
    notes: readLongText(input.notes),
  };
}

/**
 * The order row, or a plain-English error if it is missing (or removed). For buttons, not for the edit form.
 *
 * The row is always held until the press is done, so that two presses on
 * the same order deadline at the same moment go one after the other: the second
 * then sees what the first one did (already removed, already restored,
 * already that status) and quietly changes nothing.
 */
async function requireOrder(tx: Tx, orderId: string, options: { allowRemoved?: boolean } = {}) {
  if (!isUuid(orderId)) throw new AppError(goneSentence(THING));
  const [row] = await tx.select().from(orderDeadlines).where(eq(orderDeadlines.id, orderId)).for("update");
  if (!row) {
    // A row the person may read but not hold is a matter of permission, not a missing record.
    const [there] = await tx.select({ id: orderDeadlines.id }).from(orderDeadlines).where(eq(orderDeadlines.id, orderId));
    throw new AppError(there ? NO_PERMISSION : goneSentence(THING));
  }
  if (row.removedAt && !options.allowRemoved) throw new AppError(removedSentence(THING));
  return row;
}

/** How an activity line names an order: `"Spring annuals" (Red River Roasters)`. */
async function nameWithVendor(tx: Tx, what: string, vendorId: string): Promise<string> {
  const [vendor] = await tx
    .select({ name: vendors.name, company: vendors.company })
    .from(vendors)
    .where(eq(vendors.id, vendorId));
  return vendor ? `"${what}" (${vendorLabel(vendor)})` : `"${what}"`;
}

// ------------------------------------------------------------------ changes

/**
 * Add an order deadline. With "New vendor" chosen in its vendor picker,
 * the vendor is added in the same step: both are saved, or neither.
 * (`now` exists for tests; the database checks that it is the real time.)
 */
export async function addOrder(
  actor: Actor,
  input: OrderInput & { now?: Date },
): Promise<{ id: string; vendorId: string }> {
  assertCan(actor, "manage_records");
  const order = readOrder(input);
  const now = input.now ?? new Date();
  return asUser(actor.id, async (tx) => {
    const vendor = await vendorForRecord(tx, actor, order.pick, { now });
    const status = order.status ?? "not_started";
    const [created] = await tx
      .insert(orderDeadlines)
      .values({
        vendorId: vendor.id,
        what: order.what,
        dueDate: order.dueDate,
        status,
        businessTag: order.businessTag,
        notes: order.notes?.doc ?? null,
        notesText: order.notes?.text ?? "",
        createdAt: now,
        createdBy: actor.id,
        updatedAt: now,
        updatedBy: actor.id,
      })
      .returning({ id: orderDeadlines.id })
      .catch(notAllowedByDatabase);
    await logActivity(tx, actor.id, {
      action: "order.added",
      entityType: "order",
      entityId: created.id,
      summary:
        `Added the order "${order.what}" (${vendor.label})` +
        (status === "not_started" ? "" : `, already ${ORDER_STATUS_LABELS[status]}`),
      data: { vendorId: vendor.id, dueDate: order.dueDate, status },
    });
    return { id: created.id, vendorId: vendor.id };
  });
}

/**
 * Save the order deadline's edit form. `seen` is the time it was last
 * changed when the form's page was drawn (`parseSeen`): if someone has
 * changed it since, the save is refused in a sentence that says who, and
 * the same press sent again (from the page as redrawn) replaces their
 * changes. Saving exactly what is stored changes nothing and is quietly
 * accepted. A change of status gets a line of its own in the activity log.
 */
export async function editOrder(
  actor: Actor,
  orderId: string,
  input: OrderInput,
  seen: unknown,
): Promise<{ changed: boolean }> {
  assertCan(actor, "manage_records");
  const order = readOrder(input);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (!isUuid(orderId)) throw new AppError(goneWhileEditing(THING));
    // Locked, so that two saves of the same order deadline go one after the other.
    const [row] = await tx.select().from(orderDeadlines).where(eq(orderDeadlines.id, orderId)).for("update");
    if (!row) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx
        .select({ id: orderDeadlines.id })
        .from(orderDeadlines)
        .where(eq(orderDeadlines.id, orderId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const changes: Record<string, unknown> = {};
    const words: string[] = [];
    const vendorChanged = order.pick.kind === "new" || order.pick.id !== row.vendorId;
    if (vendorChanged) words.push("vendor");
    if (row.what !== order.what) {
      changes.what = { from: row.what, to: order.what };
      words.push("what is being ordered");
    }
    if (row.dueDate !== order.dueDate) {
      changes.dueDate = { from: row.dueDate, to: order.dueDate };
      words.push("order by");
    }
    if (row.businessTag !== order.businessTag) {
      changes.businessTag = { from: row.businessTag, to: order.businessTag };
      words.push("business");
    }
    const notesChanged = order.notes !== undefined && !sameLongText(row.notes, order.notes.doc);
    if (notesChanged) {
      // (Long text never goes into the activity log.)
      changes.notes = { changed: true };
      words.push("notes");
    }
    const statusChanged = order.status !== undefined && order.status !== row.status;
    if (words.length === 0 && !statusChanged) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);

    // A vendor that has not changed is kept, also when it has been removed
    // since; "New vendor" adds the vendor here. (All of this is one
    // transaction: a save that is refused further down leaves no vendor behind.)
    const now = new Date();
    const vendor = await vendorForRecord(tx, actor, order.pick, { current: row.vendorId, now });
    if (vendorChanged) changes.vendorId = { from: row.vendorId, to: vendor.id };
    requireChanged(
      await tx
        .update(orderDeadlines)
        .set({
          vendorId: vendor.id,
          what: order.what,
          dueDate: order.dueDate,
          businessTag: order.businessTag,
          ...(statusChanged ? { status: order.status } : {}),
          ...(notesChanged ? { notes: order.notes?.doc ?? null, notesText: order.notes?.text ?? "" } : {}),
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(orderDeadlines.id, orderId))
        .returning({ id: orderDeadlines.id }),
    );
    if (words.length > 0) {
      await logActivity(tx, actor.id, {
        action: "order.changed",
        entityType: "order",
        entityId: orderId,
        summary: `Changed the order "${order.what}" (${vendor.label}): ${words.join(", ")}`,
        data: { changes },
      });
    }
    if (statusChanged && order.status) {
      await logActivity(tx, actor.id, {
        action: "order.status_set",
        entityType: "order",
        entityId: orderId,
        summary: `Set the order "${order.what}" to ${ORDER_STATUS_LABELS[order.status]}`,
        data: { from: row.status, to: order.status },
      });
    }
    return { changed: true };
  });
}

/**
 * Set the status from the list or from the order deadline's page. There
 * is no check for someone else's change here: the last press wins, and a
 * press that changes nothing is quietly accepted. Who set the status and
 * when is written by the database.
 */
export async function setOrderStatus(actor: Actor, orderId: string, status: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  const wanted = parseStatus(status);
  await asUser(actor.id, async (tx) => {
    const row = await requireOrder(tx, orderId);
    if (row.status === wanted) return;
    requireChanged(
      await tx
        .update(orderDeadlines)
        .set({ status: wanted, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(orderDeadlines.id, orderId))
        .returning({ id: orderDeadlines.id }),
    );
    await logActivity(tx, actor.id, {
      action: "order.status_set",
      entityType: "order",
      entityId: orderId,
      summary: `Set the order "${row.what}" to ${ORDER_STATUS_LABELS[wanted]}`,
      data: { from: row.status, to: wanted },
    });
  });
}

/** Remove an order deadline (soft: it is hidden, and can be restored). A second press changes nothing. */
export async function removeOrder(actor: Actor, orderId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireOrder(tx, orderId, { allowRemoved: true });
    if (row.removedAt) return;
    const now = new Date();
    requireChanged(
      await tx
        .update(orderDeadlines)
        .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
        .where(eq(orderDeadlines.id, orderId))
        .returning({ id: orderDeadlines.id }),
    );
    await logActivity(tx, actor.id, {
      action: "order.removed",
      entityType: "order",
      entityId: orderId,
      summary: `Removed the order ${await nameWithVendor(tx, row.what, row.vendorId)}`,
    });
  });
}

/** Put a removed order deadline back, with everything it had. A second press changes nothing. */
export async function restoreOrder(actor: Actor, orderId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireOrder(tx, orderId, { allowRemoved: true });
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(orderDeadlines)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(orderDeadlines.id, orderId))
        .returning({ id: orderDeadlines.id }),
    );
    await logActivity(tx, actor.id, {
      action: "order.restored",
      entityType: "order",
      entityId: orderId,
      summary: `Restored the order ${await nameWithVendor(tx, row.what, row.vendorId)}`,
    });
  });
}
