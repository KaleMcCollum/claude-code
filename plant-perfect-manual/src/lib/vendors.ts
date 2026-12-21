import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { users, vendors } from "@/db/schema";
import { logActivity } from "./activity";
import { looksLikeEmail } from "./auth/core";
import { type BusinessTag, parseBusinessTag } from "./business";
import { businessFilterTags } from "./notes";
import { type Actor, AppError, assertCan } from "./permissions";
import { NAME_MAX, NEW_VENDOR, NEW_VENDOR_LABEL, SHORT_LINE_MAX, VENDOR_LABELS } from "./record-fields";
import {
  FORM_UNREADABLE,
  LIST_SHOWN,
  NO_PERMISSION,
  type RecordHistory,
  type RecordList,
  aToZ,
  cleanAsTyped,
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

export { NEW_VENDOR, NEW_VENDOR_CHOICE, NEW_VENDOR_LABEL, VENDOR_LABELS } from "./record-fields";

/**
 * Vendors and contacts (Phase 4).
 *
 * A vendor is one record: quotes, order deadlines and payments point at it
 * and never copy its name, phone or email. `name` is the person and
 * `company` the firm; at least one of the two is filled in, and two
 * vendors may have the same name.
 *
 * Owners add, change, remove and restore (the `manage_records`
 * permission); Advisors read. Removing is soft and can be undone: a
 * removed vendor is hidden from the list and from the vendor picker, and a
 * record that points at it keeps the link and names it with "(removed)".
 */

/** How a vendor is called in a sentence to a person. */
const THING = "vendor";

export type VendorView = {
  id: string;
  /** "Name, Company", or whichever of the two there is. */
  label: string;
  /** The person. */
  name: string | null;
  company: string | null;
  /** As typed. */
  phone: string | null;
  /** A link that calls the number ("tel:..."), when there is a number in what was typed. */
  phoneHref: string | null;
  /** As typed. */
  email: string | null;
  /** A link that writes to the address ("mailto:..."), when what was typed is an email address. */
  emailHref: string | null;
  /** "What they handle". */
  handles: string | null;
  businessTag: BusinessTag | null;
  /** A day a person typed in, "2026-11-10". */
  lastContacted: string | null;
  notes: RichDoc | null;
  /**
   * When it was last changed. An edit page hands this to its form, written
   * out with `toISOString()`, and the form sends it back as `seen`.
   */
  updatedAt: Date;
  /** Who added it and who last changed it, for the quiet line on its page. */
  history: RecordHistory;
  /** Set when the vendor has been removed (it is then hidden from lists and pickers). */
  removedAt: Date | null;
  removedByName: string | null;
};

/** One line of the vendor picker. */
export type VendorChoice = { id: string; label: string };

/** What the vendor form sends. Every value comes from a browser and is checked here. */
export type VendorInput = {
  name: unknown;
  company: unknown;
  phone: unknown;
  email: unknown;
  handles: unknown;
  /** A business tag, or empty for none. */
  businessTag: unknown;
  /** "2026-11-10", or empty. */
  lastContacted: unknown;
  /** The editor's document, or null for none. Left out altogether: an edit keeps the notes as they are. */
  notes?: unknown;
};

/** "Name, Company", or whichever of the two there is. */
export function vendorLabel(vendor: { name: string | null; company: string | null }): string {
  return [vendor.name, vendor.company].filter(Boolean).join(", ");
}

/** The same, for a record that points at this vendor: a removed vendor is named with "(removed)". */
export function vendorLabelFor(vendor: { name: string | null; company: string | null; removedAt: Date | null }): string {
  return vendor.removedAt ? `${vendorLabel(vendor)} (removed)` : vendorLabel(vendor);
}

/**
 * A link that calls a phone number, built from what was typed (the stored
 * text is never changed): the first run of digits, spaces and the usual
 * signs between them that holds at least seven digits. "(701) 555-0100
 * ext 12" calls 7015550100. Null when there is no such run: the text is
 * then shown without a link.
 */
export function phoneHref(phone: string | null): string | null {
  if (!phone) return null;
  for (const match of phone.matchAll(/\+?[\d(][\d\s().-]*/g)) {
    const number = match[0].replace(/[^\d+]/g, "");
    if (number.replace("+", "").length >= 7) return `tel:${number}`;
  }
  return null;
}

/** A link that writes to an email address, when what was typed is one. */
export function emailHref(email: string | null): string | null {
  if (!email || !looksLikeEmail(email)) return null;
  return `mailto:${email.replace(/[?&#%]/g, (sign) => encodeURIComponent(sign))}`;
}

// ------------------------------------------------------------------ readers

const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");

const vendorColumns = {
  id: vendors.id,
  name: vendors.name,
  company: vendors.company,
  phone: vendors.phone,
  email: vendors.email,
  handles: vendors.handles,
  businessTag: vendors.businessTag,
  lastContacted: vendors.lastContacted,
  notes: vendors.notes,
  createdAt: vendors.createdAt,
  createdByName: creator.name,
  updatedAt: vendors.updatedAt,
  updatedByName: changer.name,
  removedAt: vendors.removedAt,
  removedByName: remover.name,
};

type VendorRow = {
  id: string;
  name: string | null;
  company: string | null;
  phone: string | null;
  email: string | null;
  handles: string | null;
  businessTag: BusinessTag | null;
  lastContacted: string | null;
  notes: unknown;
  createdAt: Date;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
  removedAt: Date | null;
  removedByName: string | null;
};

/** Vendors joined with who added, last changed and removed them. */
function selectVendors(q: Queryable) {
  return q
    .select(vendorColumns)
    .from(vendors)
    .innerJoin(creator, eq(creator.id, vendors.createdBy))
    .leftJoin(changer, eq(changer.id, vendors.updatedBy))
    .leftJoin(remover, eq(remover.id, vendors.removedBy));
}

function toView(row: VendorRow): VendorView {
  return {
    id: row.id,
    label: vendorLabel(row),
    name: row.name,
    company: row.company,
    phone: row.phone,
    phoneHref: phoneHref(row.phone),
    email: row.email,
    emailHref: emailHref(row.email),
    handles: row.handles,
    businessTag: row.businessTag,
    lastContacted: row.lastContacted,
    notes: (row.notes as RichDoc | null) ?? null,
    updatedAt: row.updatedAt,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

/** A to Z by what is shown: the company (the name, for a person without one), then the name. */
function byLabel(a: { name: string | null; company: string | null; id: string }, b: typeof a): number {
  return (
    aToZ.compare(a.company ?? a.name ?? "", b.company ?? b.name ?? "") ||
    aToZ.compare(a.name ?? "", b.name ?? "") ||
    a.id.localeCompare(b.id)
  );
}

export type VendorFilters = {
  /** Garden Center or Coffee Shop also shows the vendors tagged Both. */
  business?: BusinessTag | null;
};

/**
 * The vendors, A to Z by what is shown (company, then name). Removed
 * vendors are left out. Stops at `limit` rows; `more` says there are more.
 */
export async function listVendors(
  q: Queryable,
  filters: VendorFilters = {},
  limit: number = LIST_SHOWN,
): Promise<RecordList<VendorView>> {
  const rows = await selectVendors(q).where(
    and(
      isNull(vendors.removedAt),
      filters.business ? inArray(vendors.businessTag, businessFilterTags(filters.business)) : undefined,
    ),
  );
  return cutList(rows.sort(byLabel).slice(0, limit + 1).map(toView), limit);
}

/**
 * Every vendor that can be picked on a form (not removed), A to Z. A form
 * whose record already points at a removed vendor shows that one as its
 * current choice from the record itself, not from this list.
 */
export async function listVendorChoices(q: Queryable): Promise<VendorChoice[]> {
  const rows = await q
    .select({ id: vendors.id, name: vendors.name, company: vendors.company })
    .from(vendors)
    .where(isNull(vendors.removedAt));
  return rows.sort(byLabel).map((row) => ({ id: row.id, label: vendorLabel(row) }));
}

/** Removed vendors, the most recently removed first, for the "Removed (n)" fold. */
export async function listRemovedVendors(q: Queryable, limit: number = LIST_SHOWN): Promise<VendorView[]> {
  const rows = await selectVendors(q)
    .where(isNotNull(vendors.removedAt))
    .orderBy(desc(vendors.removedAt), desc(vendors.id))
    .limit(limit);
  return rows.map(toView);
}

/** One vendor, whether or not it has been removed (check `removedAt`). */
export async function loadVendor(q: Queryable, vendorId: string): Promise<VendorView | null> {
  if (!isUuid(vendorId)) return null;
  const [row] = await selectVendors(q).where(eq(vendors.id, vendorId));
  return row ? toView(row) : null;
}

// ------------------------------------------------------------------- checks

type VendorValues = {
  name: string | null;
  company: string | null;
  phone: string | null;
  email: string | null;
  handles: string | null;
  businessTag: BusinessTag | null;
  lastContacted: string | null;
};

/** Read and check everything the vendor form sent. Nothing is saved here. */
function readVendor(input: VendorInput) {
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  const values: VendorValues = {
    name: cleanLine(input.name, { label: VENDOR_LABELS.name, max: NAME_MAX }),
    company: cleanLine(input.company, { label: VENDOR_LABELS.company, max: NAME_MAX }),
    phone: cleanAsTyped(input.phone, { label: VENDOR_LABELS.phone, max: SHORT_LINE_MAX }),
    email: cleanAsTyped(input.email, { label: VENDOR_LABELS.email, max: SHORT_LINE_MAX }),
    handles: cleanLine(input.handles, { label: VENDOR_LABELS.handles, max: SHORT_LINE_MAX }),
    businessTag: parseBusinessTag(input.businessTag),
    lastContacted: parseDay(input.lastContacted, VENDOR_LABELS.lastContacted),
  };
  if (!values.name && !values.company) {
    throw new AppError(
      `Fill in "${VENDOR_LABELS.name}" or "${VENDOR_LABELS.company}" (or both) before saving.`,
    );
  }
  return { values, notes: readLongText(input.notes) };
}

/**
 * The vendor row, or a plain-English error if it is missing (or removed). For buttons, not for the edit form.
 *
 * The row is always held until the press is done, so that two presses on
 * the same vendor at the same moment go one after the other: the second
 * then sees what the first one did (already removed, already restored,
 * already that status) and quietly changes nothing.
 */
async function requireVendor(tx: Tx, vendorId: string, options: { allowRemoved?: boolean } = {}) {
  if (!isUuid(vendorId)) throw new AppError(goneSentence(THING));
  const [row] = await tx.select().from(vendors).where(eq(vendors.id, vendorId)).for("update");
  if (!row) {
    // A row the person may read but not hold is a matter of permission, not a missing record.
    const [there] = await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, vendorId));
    throw new AppError(there ? NO_PERMISSION : goneSentence(THING));
  }
  if (row.removedAt && !options.allowRemoved) throw new AppError(removedSentence(THING));
  return row;
}

// ------------------------------------------------------------------ changes

/**
 * Add a vendor inside a transaction that is already open, and write its
 * line in the activity log. Used by `addVendor`, and by the "New vendor"
 * choice of the vendor picker (`vendorForRecord`), so that a vendor typed
 * into an order's or a quote's form is saved together with that record or
 * not at all.
 */
async function addVendorIn(
  tx: Tx,
  actor: Actor,
  values: VendorValues,
  notes: { doc: RichDoc | null; text: string },
  now: Date,
): Promise<{ id: string; label: string }> {
  const [created] = await tx
    .insert(vendors)
    .values({
      ...values,
      notes: notes.doc,
      notesText: notes.text,
      createdAt: now,
      createdBy: actor.id,
      updatedAt: now,
      updatedBy: actor.id,
    })
    .returning({ id: vendors.id })
    .catch(notAllowedByDatabase);
  const label = vendorLabel(values);
  await logActivity(tx, actor.id, {
    action: "vendor.added",
    entityType: "vendor",
    entityId: created.id,
    summary: `Added the vendor "${label}"`,
    data: { name: values.name, company: values.company },
  });
  return { id: created.id, label };
}

/** Add a vendor. (`now` exists for tests; the database checks that it is the real time.) */
export async function addVendor(actor: Actor, input: VendorInput & { now?: Date }): Promise<{ id: string }> {
  assertCan(actor, "manage_records");
  const { values, notes } = readVendor(input);
  const now = input.now ?? new Date();
  return asUser(actor.id, async (tx) => {
    const { id } = await addVendorIn(tx, actor, values, notes ?? { doc: null, text: "" }, now);
    return { id };
  });
}

/** The words an activity line uses for each field that can change. */
const FIELD_WORDS: Record<keyof VendorValues, string> = {
  name: "name",
  company: "company",
  phone: "phone",
  email: "email",
  handles: "what they handle",
  businessTag: "business",
  lastContacted: "last contacted",
};

/**
 * Save the vendor's edit form. `seen` is the time the vendor was last
 * changed when the form's page was drawn (`parseSeen`): if someone has
 * changed the vendor since, the save is refused in a sentence that says
 * who, and the same press sent again (from the page as redrawn) replaces
 * their changes. Saving exactly what is stored changes nothing and is
 * quietly accepted.
 */
export async function editVendor(
  actor: Actor,
  vendorId: string,
  input: VendorInput,
  seen: unknown,
): Promise<{ changed: boolean }> {
  assertCan(actor, "manage_records");
  const { values, notes } = readVendor(input);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (!isUuid(vendorId)) throw new AppError(goneWhileEditing(THING));
    // Locked, so that two saves of the same vendor go one after the other.
    const [row] = await tx.select().from(vendors).where(eq(vendors.id, vendorId)).for("update");
    if (!row) {
      // A row the person may read but not lock is a matter of permission, not a missing vendor.
      const [there] = await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, vendorId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const changes: Record<string, unknown> = {};
    const words: string[] = [];
    for (const key of Object.keys(FIELD_WORDS) as (keyof VendorValues)[]) {
      if (row[key] === values[key]) continue;
      changes[key] = { from: row[key], to: values[key] };
      words.push(FIELD_WORDS[key]);
    }
    const notesChanged = notes !== undefined && !sameLongText(row.notes, notes.doc);
    if (notesChanged) {
      // (Long text never goes into the activity log.)
      changes.notes = { changed: true };
      words.push("notes");
    }
    if (words.length === 0) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);

    requireChanged(
      await tx
        .update(vendors)
        .set({
          ...values,
          ...(notesChanged ? { notes: notes.doc, notesText: notes.text } : {}),
          updatedAt: new Date(),
          updatedBy: actor.id,
        })
        .where(eq(vendors.id, vendorId))
        .returning({ id: vendors.id }),
    );
    await logActivity(tx, actor.id, {
      action: "vendor.changed",
      entityType: "vendor",
      entityId: vendorId,
      summary: `Changed the vendor "${vendorLabel(values)}": ${words.join(", ")}`,
      data: { changes },
    });
    return { changed: true };
  });
}

/** Remove a vendor (soft: it is hidden, and can be restored). A second press changes nothing. */
export async function removeVendor(actor: Actor, vendorId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireVendor(tx, vendorId, { allowRemoved: true });
    if (row.removedAt) return;
    const now = new Date();
    requireChanged(
      await tx
        .update(vendors)
        .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
        .where(eq(vendors.id, vendorId))
        .returning({ id: vendors.id }),
    );
    await logActivity(tx, actor.id, {
      action: "vendor.removed",
      entityType: "vendor",
      entityId: vendorId,
      summary: `Removed the vendor "${vendorLabel(row)}"`,
    });
  });
}

/** Put a removed vendor back, with everything it had. A second press changes nothing. */
export async function restoreVendor(actor: Actor, vendorId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireVendor(tx, vendorId, { allowRemoved: true });
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(vendors)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(vendors.id, vendorId))
        .returning({ id: vendors.id }),
    );
    await logActivity(tx, actor.id, {
      action: "vendor.restored",
      entityType: "vendor",
      entityId: vendorId,
      summary: `Restored the vendor "${vendorLabel(row)}"`,
    });
  });
}

// --------------------------------------------- the vendor picker of other forms

/**
 * What the vendor picker of a form chose: a vendor there is, or "New
 * vendor" with what was typed in the one box that opens ("Company or name").
 */
export type VendorPick = { kind: "existing"; id: string } | { kind: "new"; company: string };

const CHOOSE_A_VENDOR = `Choose a vendor, or choose "New vendor" and type its name.`;

/**
 * Read the vendor picker of a form (an order deadline's, a quote's, a
 * payment's): `vendorId` is the chosen vendor's id, or `NEW_VENDOR` when
 * "New vendor" was chosen; `newVendor` is what was typed in "Company or
 * name" (read only then). Nothing is saved here.
 */
export function parseVendorPick(vendorId: unknown, newVendor: unknown): VendorPick {
  if (vendorId === NEW_VENDOR) {
    return { kind: "new", company: cleanLine(newVendor, { label: NEW_VENDOR_LABEL, max: NAME_MAX, required: true }) };
  }
  if (vendorId === null || vendorId === undefined || vendorId === "") throw new AppError(CHOOSE_A_VENDOR);
  if (typeof vendorId !== "string" || !isUuid(vendorId)) throw new AppError(FORM_UNREADABLE);
  return { kind: "existing", id: vendorId };
}

/**
 * The vendor a record being saved will point at, inside that record's
 * transaction.
 *  - "New vendor": the vendor is added right here (with its own line in
 *    the activity log), so it is saved together with the record or not at
 *    all.
 *  - A pick that has not changed (`current`, the vendor the record already
 *    points at) is always kept, also when that vendor has been removed
 *    since: the form shows it as the current choice and saving leaves it.
 *  - Any other pick must be a vendor that is there and not removed.
 * Hands back the vendor's id and its label (for the record's activity line).
 */
export async function vendorForRecord(
  tx: Tx,
  actor: Actor,
  pick: VendorPick,
  options: { current?: string | null; now: Date },
): Promise<{ id: string; label: string }> {
  if (pick.kind === "new") {
    const values: VendorValues = {
      name: null,
      company: pick.company,
      phone: null,
      email: null,
      handles: null,
      businessTag: null,
      lastContacted: null,
    };
    return addVendorIn(tx, actor, values, { doc: null, text: "" }, options.now);
  }
  const [row] = await tx
    .select({ id: vendors.id, name: vendors.name, company: vendors.company, removedAt: vendors.removedAt })
    .from(vendors)
    .where(eq(vendors.id, pick.id));
  if (!row) throw new AppError("That vendor could not be found. Choose another vendor.");
  if (pick.id === options.current) return { id: row.id, label: vendorLabel(row) };
  if (row.removedAt) {
    throw new AppError(`${vendorLabel(row)} has been removed, so it can't be chosen. Choose another vendor.`);
  }
  return { id: row.id, label: vendorLabel(row) };
}
