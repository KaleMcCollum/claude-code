import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { activityLog, vendors } from "@/db/schema";
import { type Actor, AppError } from "@/lib/permissions";
import { FORM_UNREADABLE, historyLine } from "@/lib/records";
import type { RichDoc } from "@/lib/richtext";
import { changeUserRole } from "@/lib/users";
import {
  NEW_VENDOR,
  VENDOR_LABELS,
  type VendorInput,
  addVendor,
  editVendor,
  emailHref,
  listRemovedVendors,
  listVendorChoices,
  listVendors,
  loadVendor,
  parseVendorPick,
  phoneHref,
  removeVendor,
  restoreVendor,
  vendorLabel,
  vendorLabelFor,
} from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Vendors and contacts. All names here are made up.
 */

const doc = (...paragraphs: string[]): RichDoc => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});
/** What the vendor form sends, with `fields` filled in. */
const form = (fields: Partial<VendorInput> = {}): VendorInput => ({
  name: "",
  company: "",
  phone: "",
  email: "",
  handles: "",
  businessTag: "",
  lastContacted: "",
  notes: null,
  ...fields,
});
const view = async (id: string) => (await asSystem((db) => loadVendor(db, id)))!;
/** What an edit page hands its form: the time the vendor was last changed. */
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const row = async (id: string) => (await asSystem((db) => db.select().from(vendors).where(eq(vendors.id, id))))[0];
const logOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
const labels = async (...args: Parameters<typeof listVendors> extends [unknown, ...infer Rest] ? Rest : never) =>
  (await asSystem((db) => listVendors(db, ...args))).rows.map((vendor) => vendor.label);
/** A moment, so that two changes never carry the same time. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

let kale: Actor;
let casey: Actor;
let karen: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
});

describe("adding a vendor", () => {
  it("keeps all eight fields, tidies the one-line names, and leaves the phone, email and notes as typed", async () => {
    const { id } = await addVendor(
      kale,
      form({
        name: "  Kim   Olsen ",
        company: "Prairie Sign\tWorks",
        phone: " (701) 555-0100   ext 12 ",
        email: " Kim@PrairieSigns.example.com ",
        handles: "Signs,  banners and  install",
        businessTag: "garden_center",
        lastContacted: "2026-11-10",
        notes: doc("  Ask for Kim.   Net 30.", "Closed Mondays"),
      }),
    );
    expect(await view(id)).toMatchObject({
      id,
      label: "Kim Olsen, Prairie Sign Works",
      name: "Kim Olsen",
      company: "Prairie Sign Works",
      phone: "(701) 555-0100   ext 12",
      phoneHref: "tel:7015550100",
      email: "Kim@PrairieSigns.example.com",
      emailHref: "mailto:Kim@PrairieSigns.example.com",
      handles: "Signs, banners and install",
      businessTag: "garden_center",
      lastContacted: "2026-11-10",
      notes: doc("  Ask for Kim.   Net 30.", "Closed Mondays"),
      removedAt: null,
      removedByName: null,
    });
    const stored = await row(id);
    expect(stored).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, notesText: "Ask for Kim.   Net 30.\nClosed Mondays" });
    expect(stored.updatedAt).toEqual(stored.createdAt);
    // The quiet line on its page.
    const { history } = await view(id);
    expect(history).toMatchObject({ addedByName: "Kale", changedAt: null, changedByName: null });
    expect(historyLine(history)).toMatch(/^Added by Kale, [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/);
    // One line in the activity log, in plain words.
    expect((await logOf(id)).map((entry) => [entry.action, entry.entityType, entry.summary, entry.userId])).toEqual([
      ["vendor.added", "vendor", 'Added the vendor "Kim Olsen, Prairie Sign Works"', kale.id],
    ]);
  });

  it("needs a name or a company, and is shown as whichever there is", async () => {
    const person = await addVendor(kale, form({ name: "Mike" }));
    const firm = await addVendor(kale, form({ company: "Northside Electric" }));
    expect((await view(person.id)).label).toBe("Mike");
    expect(await view(person.id)).toMatchObject({ company: null, phone: null, email: null, handles: null, businessTag: null, lastContacted: null, notes: null });
    expect((await view(firm.id)).label).toBe("Northside Electric");
    expect(await row(firm.id)).toMatchObject({ name: null, notes: null, notesText: "" });
    for (const empty of [form(), form({ name: "   ", company: "\t" }), form({ phone: "701-555-0100", handles: "Wiring" })]) {
      await expect(addVendor(kale, empty)).rejects.toThrow('Fill in "Name" or "Company" (or both) before saving.');
    }
    // Two vendors may have the same name (two firms can each have a "Mike").
    const other = await addVendor(kale, form({ name: "Mike" }));
    expect(other.id).not.toBe(person.id);
    expect(vendorLabel({ name: "Mike", company: null })).toBe("Mike");
    expect(vendorLabelFor({ name: "Mike", company: "Northside Electric", removedAt: new Date() })).toBe("Mike, Northside Electric (removed)");
    await removeVendor(kale, other.id);
  });

  it("refuses a field that cannot be read, naming the field as it is labelled on the form", async () => {
    const base = { company: "Red River Roasters" };
    await expect(addVendor(kale, form({ ...base, name: "x".repeat(161) }))).rejects.toThrow('"Name" can be up to 160 characters. This is 161.');
    await expect(addVendor(kale, form({ company: "x".repeat(161) }))).rejects.toThrow('"Company" can be up to 160 characters. This is 161.');
    await expect(addVendor(kale, form({ ...base, handles: "x".repeat(201) }))).rejects.toThrow('"What they handle" can be up to 200 characters. This is 201.');
    await expect(addVendor(kale, form({ ...base, phone: "701-555-0100\n701-555-0111" }))).rejects.toThrow('"Phone" has a line break or a tab in it');
    await expect(addVendor(kale, form({ ...base, email: "kim@example.com\tx" }))).rejects.toThrow('"Email" has a line break or a tab in it');
    await expect(addVendor(kale, form({ ...base, phone: "7".repeat(201) }))).rejects.toThrow('"Phone" can be up to 200 characters.');
    await expect(addVendor(kale, form({ ...base, businessTag: "bakery" }))).rejects.toThrow("Choose Garden Center, Coffee Shop or Both.");
    await expect(addVendor(kale, form({ ...base, lastContacted: "last week" }))).rejects.toThrow('"Last contacted" is not a date the app can read.');
    await expect(addVendor(kale, form({ ...base, notes: "plain words" }))).rejects.toThrow("That text could not be read. Please try again.");
    await expect(addVendor(kale, form({ ...base, name: 42 }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addVendor(kale, null as unknown as VendorInput)).rejects.toThrow(FORM_UNREADABLE);
    expect(Object.values(VENDOR_LABELS)).toEqual(["Name", "Company", "Phone", "Email", "What they handle", "Business", "Last contacted", "Notes"]);
    // Nothing was added by any of these.
    expect(await labels()).not.toContain("Red River Roasters");
  });

  it("an email that is not an address, or a phone with no number in it, is kept as typed and simply has no link", async () => {
    const { id } = await addVendor(kale, form({ company: "Red River Roasters", phone: "ask at the counter", email: "see their website", businessTag: "coffee_shop" }));
    expect(await view(id)).toMatchObject({ phone: "ask at the counter", phoneHref: null, email: "see their website", emailHref: null });
    expect(phoneHref("701-555-0100")).toBe("tel:7015550100");
    expect(phoneHref("+1 (701) 555-0100")).toBe("tel:+17015550100");
    expect(phoneHref("Building 2, call 701.555.0100 or 701.555.0111")).toBe("tel:7015550100");
    expect(phoneHref("cell 555-0100")).toBe("tel:5550100");
    expect(phoneHref("ext 12")).toBeNull();
    expect(phoneHref(null)).toBeNull();
    expect(emailHref("kim@example.com")).toBe("mailto:kim@example.com");
    expect(emailHref("kim+signs@example.com")).toBe("mailto:kim+signs@example.com");
    expect(emailHref("kim@example.com?subject=hello")).toBe("mailto:kim@example.com%3Fsubject=hello");
    expect(emailHref("kim at example dot com")).toBeNull();
    expect(emailHref(null)).toBeNull();
  });

  it("is for Owners only", async () => {
    const before = (await asSystem((db) => db.select().from(vendors))).length;
    await expect(addVendor(karen, form({ company: "Sneaky Supplies" }))).rejects.toThrow("You don't have permission to do that.");
    await expect(addVendor(karen, form({ company: "Sneaky Supplies" }))).rejects.toThrow(AppError);
    expect((await asSystem((db) => db.select().from(vendors))).length).toBe(before);
  });

  it("the app asks for the permission itself, before the database is asked", async () => {
    // Someone the database would let through (an Owner there), whose sign-in does not carry the
    // permission: the rules refuse on their own, so neither check is hidden behind the other.
    const withoutIt = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "manage_records") };
    const { id } = await addVendor(kale, form({ company: "Checked Twice Co." }));
    const seen = (await view(id)).updatedAt.toISOString();
    await expect(addVendor(withoutIt, form({ company: "Sneaky Supplies" }))).rejects.toThrow("You don't have permission to do that.");
    await expect(editVendor(withoutIt, id, form({ company: "Sneaky Supplies" }), seen)).rejects.toThrow("You don't have permission to do that.");
    await expect(removeVendor(withoutIt, id)).rejects.toThrow("You don't have permission to do that.");
    expect(await view(id)).toMatchObject({ label: "Checked Twice Co.", removedAt: null });
    await removeVendor(kale, id);
    await expect(restoreVendor(withoutIt, id)).rejects.toThrow("You don't have permission to do that.");
    expect((await view(id)).removedAt).not.toBeNull();
    expect(await labels()).not.toContain("Sneaky Supplies");
  });
});

describe("the list of vendors", () => {
  it("runs A to Z by what is shown (the company, then the name), whatever the capitals", async () => {
    await addVendor(kale, form({ name: "Ana", company: "prairie sign works" }));
    await addVendor(kale, form({ name: "Zed", company: "Acme Greenhouse 10" }));
    await addVendor(kale, form({ company: "Acme Greenhouse 9", businessTag: "both" }));
    expect(await labels()).toEqual([
      "Acme Greenhouse 9",
      "Zed, Acme Greenhouse 10",
      "Mike",
      "Northside Electric",
      "Ana, prairie sign works",
      "Kim Olsen, Prairie Sign Works",
      "Red River Roasters",
    ]);
  });

  it("can be narrowed to one business; a vendor tagged Both shows under either, an untagged one under neither", async () => {
    expect(await labels({ business: "garden_center" })).toEqual(["Acme Greenhouse 9", "Kim Olsen, Prairie Sign Works"]);
    expect(await labels({ business: "coffee_shop" })).toEqual(["Acme Greenhouse 9", "Red River Roasters"]);
    expect(await labels({ business: "both" })).toEqual(["Acme Greenhouse 9"]);
    expect(await labels({ business: null })).toHaveLength(7);
  });

  it("stops at a number of rows and says there are more", async () => {
    const short = await asSystem((db) => listVendors(db, {}, 3));
    expect(short.rows.map((vendor) => vendor.label)).toEqual(["Acme Greenhouse 9", "Zed, Acme Greenhouse 10", "Mike"]);
    expect(short.more).toBe(true);
    expect((await asSystem((db) => listVendors(db, {}, 7))).more).toBe(false);
    expect((await asSystem((db) => listVendors(db))).rows).toHaveLength(7);
  });

  it("the vendor picker offers the same vendors in the same order, and an Advisor reads the list too", async () => {
    const choices = await asSystem((db) => listVendorChoices(db));
    expect(choices.map((choice) => choice.label)).toEqual(await labels());
    expect(choices.every((choice) => typeof choice.id === "string")).toBe(true);
    expect((await asUser(karen.id, (tx) => listVendors(tx))).rows).toHaveLength(7);
  });
});

describe("changing a vendor", () => {
  let id: string;
  const full = (fields: Partial<VendorInput> = {}) =>
    form({ name: "Kim Olsen", company: "Prairie Sign Works", phone: "(701) 555-0100   ext 12", email: "Kim@PrairieSigns.example.com", handles: "Signs, banners and install", businessTag: "garden_center", lastContacted: "2026-11-10", notes: doc("  Ask for Kim.   Net 30.", "Closed Mondays"), ...fields });

  beforeAll(async () => {
    id = (await asSystem((db) => listVendors(db))).rows.find((vendor) => vendor.label === "Kim Olsen, Prairie Sign Works")!.id;
  });

  it("saves what changed, says which fields in the activity log, and keeps who changed it", async () => {
    await tick();
    const result = await editVendor(casey, id, full({ phone: "701-555-0199", handles: "Signs and install", lastContacted: "2026-11-28" }), await seenOf(id));
    expect(result).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ phone: "701-555-0199", handles: "Signs and install", lastContacted: "2026-11-28", name: "Kim Olsen" });
    const stored = await row(id);
    expect(stored).toMatchObject({ createdBy: kale.id, updatedBy: casey.id });
    expect(stored.updatedAt.getTime()).toBeGreaterThan(stored.createdAt.getTime());
    const { history } = await view(id);
    expect(history).toMatchObject({ addedByName: "Kale", changedByName: "Casey" });
    expect(historyLine(history)).toMatch(/^Added by Kale, .+ Last changed by Casey, /);
    const log = await logOf(id);
    expect(log.map((entry) => entry.summary)).toEqual([
      'Added the vendor "Kim Olsen, Prairie Sign Works"',
      'Changed the vendor "Kim Olsen, Prairie Sign Works": phone, what they handle, last contacted',
    ]);
    expect(log[1]).toMatchObject({ action: "vendor.changed", userId: casey.id });
    expect(log[1].data).toEqual({
      changes: {
        phone: { from: "(701) 555-0100   ext 12", to: "701-555-0199" },
        handles: { from: "Signs, banners and install", to: "Signs and install" },
        lastContacted: { from: "2026-11-10", to: "2026-11-28" },
      },
    });
  });

  it("the words of the notes never go into the activity log", async () => {
    await tick();
    const current = full({ phone: "701-555-0199", handles: "Signs and install", lastContacted: "2026-11-28" });
    await editVendor(kale, id, { ...current, notes: doc("Ask for Kim. Net 45 from January.") }, await seenOf(id));
    expect((await view(id)).notes).toEqual(doc("Ask for Kim. Net 45 from January."));
    expect((await row(id)).notesText).toBe("Ask for Kim. Net 45 from January.");
    const last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe('Changed the vendor "Kim Olsen, Prairie Sign Works": notes');
    expect(last.data).toEqual({ changes: { notes: { changed: true } } });
    expect(JSON.stringify(last)).not.toContain("Net 45");
  });

  it("saving exactly what is stored changes nothing and writes nothing, also with an old time", async () => {
    const before = await row(id);
    const current = full({ phone: "701-555-0199", handles: "Signs and install", lastContacted: "2026-11-28", notes: doc("Ask for Kim. Net 45 from January.") });
    expect(await editVendor(kale, id, current, await seenOf(id))).toEqual({ changed: false });
    // A second press of Save that arrives after the first went through (a lost answer).
    expect(await editVendor(kale, id, current, before.createdAt.toISOString())).toEqual({ changed: false });
    // A form whose notes box never finished loading leaves the notes out: they stay.
    const withoutNotes = { ...current };
    delete withoutNotes.notes;
    expect(await editVendor(kale, id, withoutNotes, await seenOf(id))).toEqual({ changed: false });
    expect(await row(id)).toEqual(before);
    expect(await logOf(id)).toHaveLength(3);
    // An empty notes box, on the other hand, clears them.
    await tick();
    expect(await editVendor(kale, id, { ...current, notes: null }, await seenOf(id))).toEqual({ changed: true });
    expect(await row(id)).toMatchObject({ notes: null, notesText: "" });
  });

  it("is refused when someone else changed the vendor while the form was open, and goes through on the next press", async () => {
    const current = full({ phone: "701-555-0199", handles: "Signs and install", lastContacted: "2026-11-28", notes: null });
    // Kale opens the edit page.
    const kaleSaw = await seenOf(id);
    await tick();
    // Casey changes the email meanwhile.
    await editVendor(casey, id, { ...current, email: "office@prairiesigns.example.com" }, await seenOf(id));
    // Kale saves a new phone number from the page opened earlier.
    const kaleForm = { ...current, phone: "701-555-0142" };
    await expect(editVendor(kale, id, kaleForm, kaleSaw)).rejects.toThrow(
      "Casey changed this vendor while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect(await view(id)).toMatchObject({ phone: "701-555-0199", email: "office@prairiesigns.example.com" });
    // The page is drawn again with the newer time; the same form sent once more replaces Casey's change.
    await tick();
    expect(await editVendor(kale, id, kaleForm, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ phone: "701-555-0142", email: "Kim@PrairieSigns.example.com" });
    expect((await logOf(id)).at(-1)!.summary).toBe('Changed the vendor "Kim Olsen, Prairie Sign Works": phone, email');
  });

  it("says so in its own words when it was the same person, from another window", async () => {
    const current = full({ phone: "701-555-0142", handles: "Signs and install", lastContacted: "2026-11-28", notes: null });
    const firstWindow = await seenOf(id);
    await tick();
    await editVendor(kale, id, { ...current, handles: "Signs" }, await seenOf(id));
    await expect(editVendor(kale, id, { ...current, lastContacted: "2026-11-30" }, firstWindow)).rejects.toThrow(
      "You changed this vendor somewhere else while you had it open here. Press Save again to replace those changes with what is in this form, or leave the page to keep them.",
    );
  });

  it("is refused in its own sentence when the vendor was removed meanwhile, or cannot be found, or the form cannot be read", async () => {
    const current = full({ phone: "701-555-0142", handles: "Signs", lastContacted: "2026-11-28", notes: null });
    const saw = await seenOf(id);
    await tick();
    await removeVendor(casey, id);
    await expect(editVendor(kale, id, { ...current, handles: "Signs and banners" }, saw)).rejects.toThrow(
      "Casey removed this vendor while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    // Also with the newest time: a removed vendor is restored first.
    await expect(editVendor(kale, id, { ...current, handles: "Signs and banners" }, await seenOf(id))).rejects.toThrow("Casey removed this vendor while you had it open");
    await restoreVendor(casey, id);
    expect((await view(id)).handles).toBe("Signs");

    const GONE = "That vendor could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.";
    await expect(editVendor(kale, NO_SUCH_ID, current, saw)).rejects.toThrow(GONE);
    await expect(editVendor(kale, "not-an-id", current, saw)).rejects.toThrow(GONE);
    for (const odd of [undefined, null, "", "yesterday", 5]) {
      await expect(editVendor(kale, id, { ...current, handles: "Signs and banners" }, odd)).rejects.toThrow(FORM_UNREADABLE);
    }
    await expect(editVendor(kale, id, { ...current, name: "", company: "" }, await seenOf(id))).rejects.toThrow('Fill in "Name" or "Company" (or both) before saving.');
    await expect(editVendor(karen, id, current, await seenOf(id))).rejects.toThrow("You don't have permission to do that.");
    expect((await view(id)).handles).toBe("Signs");
  });

  it("the database has the last word: someone who was an Owner a moment ago changes nothing, and nothing is logged", async () => {
    const current = full({ phone: "701-555-0142", handles: "Signs", lastContacted: "2026-11-28", notes: null });
    const lines = (await logOf(id)).length;
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(editVendor(casey, id, { ...current, handles: "Everything" }, await seenOf(id))).rejects.toThrow("You don't have permission to do that.");
      await expect(removeVendor(casey, id)).rejects.toThrow("You don't have permission to do that.");
      await removeVendor(kale, id);
      await expect(restoreVendor(casey, id)).rejects.toThrow("You don't have permission to do that.");
      expect((await view(id)).removedAt).not.toBeNull();
      await restoreVendor(kale, id);
      await expect(addVendor(casey, form({ company: "Sneaky Supplies" }))).rejects.toThrow("You don't have permission to do that.");
      await expect(addVendor(casey, form({ company: "Sneaky Supplies" }))).rejects.toThrow(AppError);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await view(id)).toMatchObject({ handles: "Signs", removedAt: null });
    // (Only Kale's own remove and restore above were written down.)
    expect((await logOf(id)).slice(lines).map((entry) => [entry.action, entry.userId])).toEqual([
      ["vendor.removed", kale.id],
      ["vendor.restored", kale.id],
    ]);
    expect(await labels()).not.toContain("Sneaky Supplies");
  });
});

describe("removing a vendor", () => {
  it("hides it without deleting anything, and restoring brings it back with everything it had", async () => {
    const { id } = await addVendor(kale, form({ company: "Old Mill Pottery", handles: "Pots", notes: doc("Cash only.") }));
    await removeVendor(casey, id);
    expect(await labels()).not.toContain("Old Mill Pottery");
    expect((await asSystem((db) => listVendorChoices(db))).map((choice) => choice.label)).not.toContain("Old Mill Pottery");
    // Still there, marked with who and when.
    const removed = await row(id);
    expect(removed).toMatchObject({ company: "Old Mill Pottery", removedBy: casey.id, updatedBy: casey.id });
    expect(Math.abs(removed.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ label: "Old Mill Pottery", removedByName: "Casey" });
    expect((await asSystem((db) => listRemovedVendors(db))).map((vendor) => vendor.label)).toContain("Old Mill Pottery");
    // Pressed twice: nothing more happens.
    await removeVendor(kale, id);
    expect((await row(id)).removedBy).toBe(casey.id);

    await restoreVendor(kale, id);
    await restoreVendor(kale, id);
    expect(await view(id)).toMatchObject({ handles: "Pots", notes: doc("Cash only."), removedAt: null, removedByName: null });
    expect(await row(id)).toMatchObject({ removedAt: null, removedBy: null, updatedBy: kale.id });
    expect(await labels()).toContain("Old Mill Pottery");
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["vendor.added", 'Added the vendor "Old Mill Pottery"', kale.id],
      ["vendor.removed", 'Removed the vendor "Old Mill Pottery"', casey.id],
      ["vendor.restored", 'Restored the vendor "Old Mill Pottery"', kale.id],
    ]);
  });

  it("lists the removed ones with the most recently removed first", async () => {
    const first = await addVendor(kale, form({ company: "First Gone" }));
    const second = await addVendor(kale, form({ company: "Second Gone" }));
    await removeVendor(kale, first.id);
    await tick();
    await removeVendor(kale, second.id);
    const removed = (await asSystem((db) => listRemovedVendors(db))).map((vendor) => vendor.label);
    expect(removed.slice(0, 2)).toEqual(["Second Gone", "First Gone"]);
    expect((await asSystem((db) => listRemovedVendors(db, 1))).map((vendor) => vendor.label)).toEqual(["Second Gone"]);
  });

  it("is for Owners only, and a vendor that is not there cannot be removed or restored", async () => {
    const { id } = await addVendor(kale, form({ company: "Stays Put" }));
    await expect(removeVendor(karen, id)).rejects.toThrow("You don't have permission to do that.");
    await expect(restoreVendor(karen, id)).rejects.toThrow("You don't have permission to do that.");
    expect((await view(id)).removedAt).toBeNull();
    for (const bad of [NO_SUCH_ID, "not-an-id"]) {
      await expect(removeVendor(kale, bad)).rejects.toThrow("That vendor could not be found. Reload the page and try again.");
      await expect(restoreVendor(kale, bad)).rejects.toThrow("That vendor could not be found. Reload the page and try again.");
      expect(await asSystem((db) => loadVendor(db, bad))).toBeNull();
    }
  });
});

describe("the vendor picker of another record's form", () => {
  it("reads a chosen vendor, or New vendor with what was typed", () => {
    expect(parseVendorPick(NO_SUCH_ID, "")).toEqual({ kind: "existing", id: NO_SUCH_ID });
    expect(parseVendorPick(NO_SUCH_ID, "ignored unless New vendor is chosen")).toEqual({ kind: "existing", id: NO_SUCH_ID });
    expect(parseVendorPick(NEW_VENDOR, "  Dakota   Seed Co. ")).toEqual({ kind: "new", company: "Dakota Seed Co." });
    expect(NEW_VENDOR).toBe("new");
  });

  it("refuses an empty pick and an empty or overlong new name, in sentences that keep the form", () => {
    const sentence = (work: () => unknown) => {
      try {
        work();
      } catch (error) {
        return (error as Error).message;
      }
      return "accepted";
    };
    for (const empty of ["", null, undefined]) {
      expect(sentence(() => parseVendorPick(empty, ""))).toBe('Choose a vendor, or choose "New vendor" and type its name.');
    }
    expect(sentence(() => parseVendorPick(NEW_VENDOR, "   "))).toBe('Fill in "Company or name" before saving.');
    expect(sentence(() => parseVendorPick(NEW_VENDOR, undefined))).toBe('Fill in "Company or name" before saving.');
    expect(sentence(() => parseVendorPick(NEW_VENDOR, "x".repeat(161)))).toBe('"Company or name" can be up to 160 characters. This is 161.');
    expect(sentence(() => parseVendorPick("not-an-id", ""))).toBe(FORM_UNREADABLE);
    expect(sentence(() => parseVendorPick(7, ""))).toBe(FORM_UNREADABLE);
  });
});

describe("a change to a vendor that the database does not make", () => {
  it("is never recorded as made: not saved, not logged, and the person is told", async () => {
    // (Added last in this file, so that the lists the tests above count are as they left them.)
    const { id } = await addVendor(kale, form({ company: "Not Changed Supply", handles: "Pots" }));
    const removed = await addVendor(kale, form({ company: "Stays Removed Supply" }));
    await removeVendor(kale, removed.id);
    const DENIED = "You don't have permission to do that.";
    // A stand-in for the database leaving a row as it is without saying so (as it does for someone
    // whose permission went a moment ago): every change to a vendor is quietly skipped.
    await asSystem((db) => db.execute(sql`create function skip_for_this_test() returns trigger language plpgsql as $$ begin return null; end $$`));
    await asSystem((db) => db.execute(sql`create trigger skip_for_this_test before update on vendors for each row execute function skip_for_this_test()`));
    try {
      await expect(editVendor(kale, id, form({ company: "Not Changed Supply", handles: "Everything" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(removeVendor(kale, id)).rejects.toThrow(DENIED);
      await expect(restoreVendor(kale, removed.id)).rejects.toThrow(DENIED);
    } finally {
      await asSystem((db) => db.execute(sql`drop trigger skip_for_this_test on vendors`));
      await asSystem((db) => db.execute(sql`drop function skip_for_this_test()`));
    }
    expect(await view(id)).toMatchObject({ handles: "Pots", removedAt: null });
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["vendor.added"]);
    expect((await logOf(removed.id)).map((entry) => entry.action)).toEqual(["vendor.added", "vendor.removed"]);
    // With the stand-in gone, the same change goes through.
    expect(await editVendor(kale, id, form({ company: "Not Changed Supply", handles: "Everything" }), await seenOf(id))).toEqual({ changed: true });
  });
});
