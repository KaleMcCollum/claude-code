import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { loadOrder, setOrderStatus } from "@/lib/orders";
import { editPayment, loadPayment, paymentTotals } from "@/lib/payments";
import { type Actor, AppError } from "@/lib/permissions";
import { loadQuote, removeQuote, restoreQuote, setQuoteStatus } from "@/lib/quotes";
import type { RichDoc } from "@/lib/richtext";
import { archiveSection, flattenTree, loadTree, restoreSection } from "@/lib/sections";
import { changeUserRole } from "@/lib/users";
import { addVendor, editVendor, listVendorChoices, loadVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, insertUser, withRealTimeOnly, withTestDatabase } from "./helpers/db";

/**
 * The forms of operations records (a vendor, an order deadline, a quote,
 * a payment; new and edit) hold several typed fields in the open page. Two promises follow,
 * the same two the proposal form makes:
 *
 *  - No refusal of such a form ever says "reload": that would lose what
 *    was typed. Every refused press in this file is checked for the word
 *    (see `press`), and the last group presses the refusals the stories
 *    above it do not reach.
 *  - A refused press has the form's page drawn again in place, so the form
 *    is handed what is true now (the time the record was last changed, the
 *    vendors there are) while it keeps everything typed. But never where
 *    the page would no longer show the form (the record was removed
 *    meanwhile, the person may no longer manage records): then the page is
 *    left as it is, with the refusal on it.
 *
 * The framework's "draw this page again" is stood in for by a counter
 * here, as are the signed-in person and the refresh after a successful
 * change. Everything else is the real thing, database included.
 */
const signedIn: { actor: Actor | null } = { actor: null };
const redraws = { count: 0 };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: () => {},
  refresh: () => {
    redraws.count += 1;
  },
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));

const { addVendorAction, editVendorAction, removeVendorAction, restoreVendorAction } = await import("@/app/(app)/vendors/actions");
const { addOrderAction, editOrderAction, removeOrderAction, restoreOrderAction, setOrderStatusAction } = await import("@/app/(app)/orders/actions");
const { addQuoteAction, editQuoteAction, removeQuoteAction, restoreQuoteAction, setQuoteStatusAction } = await import("@/app/(app)/quotes/actions");
const { addPaymentAction, editPaymentAction, removePaymentAction, restorePaymentAction } = await import("@/app/(app)/payments/actions");
const { redrawFormPage, runAction } = await import("@/lib/actions");

withTestDatabase();

const TODAY = "2026-11-30";
const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
/** What the vendor form sends. */
const vendorForm = (fields: Record<string, unknown> = {}) => ({
  name: "",
  company: "Prairie Sign Works",
  phone: "",
  email: "",
  handles: "",
  businessTag: "",
  lastContacted: "",
  notes: null,
  ...fields,
});
/** What the order deadline form sends. */
const orderForm = (vendorId: string, fields: Record<string, unknown> = {}) => ({
  vendorId,
  newVendor: "",
  what: "Spring annuals",
  dueDate: "2026-12-10",
  status: "not_started",
  businessTag: "",
  notes: null,
  ...fields,
});
/** What the quote form sends. */
const quoteForm = (vendorId: string, fields: Record<string, unknown> = {}) => ({
  project: "Parking lot striping",
  vendorId,
  newVendor: "",
  amount: "4200",
  receivedOn: "",
  validUntil: "",
  workDate: "",
  status: "requested",
  businessTag: "garden_center",
  sectionId: "",
  notes: null,
  ...fields,
});
/** What the payment form sends. */
const paymentForm = (vendorId: string, fields: Record<string, unknown> = {}) => ({
  paidOn: "2026-11-10",
  vendorId,
  newVendor: "",
  paidTo: "",
  amount: "1200",
  method: "check",
  purpose: "",
  businessTag: "garden_center",
  quoteId: "",
  ...fields,
});
const quoteSeen = async (id: string) => (await asSystem((db) => loadQuote(db, id)))!.updatedAt.toISOString();
const paymentSeen = async (id: string) => (await asSystem((db) => loadPayment(db, id)))!.updatedAt.toISOString();
const vendorSeen = async (id: string) => (await asSystem((db) => loadVendor(db, id)))!.updatedAt.toISOString();
const orderSeen = async (id: string) => (await asSystem((db) => loadOrder(db, id, TODAY)))!.updatedAt.toISOString();
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

/**
 * Run one press of a form's button; hand back the answer and whether the
 * page was drawn again. Whatever the press is refused with, it must not
 * ask for a reload.
 */
async function press<T extends { ok: boolean; error?: string }>(work: () => Promise<T>): Promise<{ result: T; redrawn: boolean }> {
  redraws.count = 0;
  const result = await work();
  if (!result.ok) expect(result.error).not.toMatch(/reload/i);
  return { result, redrawn: redraws.count > 0 };
}

const SIGNED_OUT =
  "You have been signed out, so this was not saved. To keep what you typed, leave this page open, sign in again in a new browser tab, then come back to this page and press the button again.";
const FORM_UNREADABLE = "That could not be read, so nothing was saved. What you typed is still on this page: press the button again.";
const STILL_HERE = "What you typed is still on this page: copy it if you want to keep it.";
const NO_PERMISSION = "You don't have permission to do that.";

let kale: Actor;
let casey: Actor;
let karen: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
});
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the vendor form", () => {
  let id: string;

  it("Add vendor hands back the new vendor's id, so the screen can go to its page", async () => {
    signedIn.actor = kale;
    const added = await press(() => addVendorAction(vendorForm({ name: "Kim Olsen", notes: doc("Net 30.") })));
    expect(added.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(added.redrawn).toBe(false);
    id = (added.result as { data: { id: string } }).data.id;
    expect(await asSystem((db) => loadVendor(db, id))).toMatchObject({ label: "Kim Olsen, Prairie Sign Works", notes: doc("Net 30.") });
  });

  it("a refused Add says which box to fill in, and the page is drawn again with the form kept", async () => {
    signedIn.actor = kale;
    const empty = await press(() => addVendorAction(vendorForm({ company: "  " })));
    expect(empty.result).toEqual({ ok: false, error: 'Fill in "Name" or "Company" (or both) before saving.' });
    expect(empty.redrawn).toBe(true);
    const unreadable = await press(() => addVendorAction("not a form"));
    expect(unreadable.result).toEqual({ ok: false, error: FORM_UNREADABLE });
    expect(unreadable.redrawn).toBe(true);
  });

  it("Save on the edit form answers in a sentence, and a save that changes nothing says so", async () => {
    signedIn.actor = kale;
    await tick();
    const saved = await press(async () => editVendorAction(id, vendorForm({ name: "Kim Olsen", phone: "701-555-0100", notes: doc("Net 30.") }), await vendorSeen(id)));
    expect(saved.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(saved.redrawn).toBe(false);
    const same = await press(async () => editVendorAction(id, vendorForm({ name: "Kim Olsen", phone: "701-555-0100", notes: doc("Net 30.") }), await vendorSeen(id)));
    expect(same.result).toEqual({ ok: true, message: "No changes to save.", data: { id } });
  });

  it("someone else changed the vendor meanwhile: refused with their name, the page is drawn again, and the next press goes through", async () => {
    const mine = vendorForm({ name: "Kim Olsen", phone: "701-555-0142", notes: doc("Net 30.") });
    const opened = await vendorSeen(id);
    await tick();
    await editVendor(casey, id, vendorForm({ name: "Kim Olsen", phone: "701-555-0100", email: "kim@example.com", notes: doc("Net 30.") }), opened);

    signedIn.actor = kale;
    const stale = await press(() => editVendorAction(id, mine, opened));
    expect(stale.result).toEqual({
      ok: false,
      error:
        "Casey changed this vendor while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    });
    expect(stale.redrawn).toBe(true);
    // The redrawn page hands the form the newer time. The form kept what was typed and sends it again.
    await tick();
    const again = await press(async () => editVendorAction(id, mine, await vendorSeen(id)));
    expect(again.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await asSystem((db) => loadVendor(db, id))).toMatchObject({ phone: "701-555-0142", email: null });
  });

  it("the vendor was removed meanwhile: refused in its own sentence, and the page is left as it is", async () => {
    const opened = await vendorSeen(id);
    await removeVendor(casey, id);
    signedIn.actor = kale;
    const removed = await press(() => editVendorAction(id, vendorForm({ name: "Kim Olsen", phone: "701-555-0111" }), opened));
    expect(removed.result).toEqual({ ok: false, error: `Casey removed this vendor while you had it open, so nothing was saved. ${STILL_HERE}` });
    // Drawing the edit page of a removed vendor again would send the person away from their form.
    expect(removed.redrawn).toBe(false);
    await restoreVendor(casey, id);
  });

  it("a vendor that cannot be found, or a time that cannot be read: said without sending anyone to reload", async () => {
    signedIn.actor = kale;
    const GONE = `That vendor could not be found, so nothing was saved. ${STILL_HERE}`;
    for (const bad of [NO_SUCH_ID, "not-an-id", 7, null, undefined]) {
      const missing = await press(async () => editVendorAction(bad, vendorForm(), await vendorSeen(id)));
      expect(missing.result).toEqual({ ok: false, error: GONE });
      expect(missing.redrawn).toBe(false);
    }
    const noTime = await press(() => editVendorAction(id, vendorForm({ phone: "701-555-0188" }), undefined));
    expect(noTime.result).toEqual({ ok: false, error: FORM_UNREADABLE });
    // The page still shows the form, and drawing it again hands the form a time that can be read.
    expect(noTime.redrawn).toBe(true);
    const notAForm = await press(async () => editVendorAction(id, null, await vendorSeen(id)));
    expect(notAForm.result).toEqual({ ok: false, error: FORM_UNREADABLE });
  });

  it("someone who may not manage records, or is signed out: refused, and the page is left as it is", async () => {
    signedIn.actor = karen;
    const add = await press(() => addVendorAction(vendorForm({ company: "Sneaky Supplies" })));
    expect(add.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(add.redrawn).toBe(false);
    const edit = await press(async () => editVendorAction(id, vendorForm({ company: "Sneaky Supplies" }), await vendorSeen(id)));
    expect(edit.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(edit.redrawn).toBe(false);

    signedIn.actor = null;
    const out = await press(async () => editVendorAction(id, vendorForm({ phone: "701-555-0177" }), await vendorSeen(id)));
    expect(out.result).toEqual({ ok: false, error: SIGNED_OUT });
    expect(out.redrawn).toBe(false);
    expect((await press(() => addVendorAction(vendorForm()))).result).toEqual({ ok: false, error: SIGNED_OUT });
  });

  it("Remove and Restore are buttons on a page that holds nothing typed", async () => {
    signedIn.actor = kale;
    expect(await removeVendorAction(id)).toEqual({ ok: true });
    expect((await asSystem((db) => loadVendor(db, id)))!.removedAt).not.toBeNull();
    expect(await restoreVendorAction(id)).toEqual({ ok: true });
    expect((await asSystem((db) => loadVendor(db, id)))!.removedAt).toBeNull();
    for (const bad of [NO_SUCH_ID, "not-an-id", 7, undefined]) {
      expect(await removeVendorAction(bad)).toEqual({ ok: false, error: "That vendor could not be found. Reload the page and try again." });
      expect(await restoreVendorAction(bad)).toEqual({ ok: false, error: "That vendor could not be found. Reload the page and try again." });
    }
    signedIn.actor = karen;
    expect(await removeVendorAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = null;
    expect(await removeVendorAction(id)).toEqual({ ok: false, error: SIGNED_OUT });
  });
});

describe("the order deadline form", () => {
  let vendorId: string;
  let id: string;

  beforeAll(async () => {
    vendorId = (await asSystem((db) => listVendorChoices(db))).find((choice) => choice.label === "Kim Olsen, Prairie Sign Works")!.id;
  });

  it("Add hands back the new record's id, and New vendor adds the vendor in the same step", async () => {
    signedIn.actor = kale;
    const added = await press(() => addOrderAction(orderForm(vendorId, { notes: doc("72 trays.") })));
    expect(added.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(added.redrawn).toBe(false);
    id = (added.result as { data: { id: string } }).data.id;
    expect(await asSystem((db) => loadOrder(db, id, TODAY))).toMatchObject({ what: "Spring annuals", vendor: { id: vendorId }, status: "not_started" });

    const withNew = await press(() => addOrderAction(orderForm("new", { newVendor: "Red River Roasters", what: "Coffee cups" })));
    expect(withNew.result).toMatchObject({ ok: true });
    expect((await asSystem((db) => listVendorChoices(db))).map((choice) => choice.label)).toContain("Red River Roasters");
  });

  it("a vendor that was removed while the form was open: refused, and the page is drawn again so the picker shows the vendors there are", async () => {
    const closing = (await asSystem((db) => listVendorChoices(db))).find((choice) => choice.label === "Red River Roasters")!.id;
    await removeVendor(casey, closing);
    signedIn.actor = kale;
    const refused = await press(() => addOrderAction(orderForm(closing, { what: "Syrups" })));
    expect(refused.result).toEqual({ ok: false, error: "Red River Roasters has been removed, so it can't be chosen. Choose another vendor." });
    expect(refused.redrawn).toBe(true);
    const nothing = await press(() => addOrderAction(orderForm("", { what: "Syrups" })));
    expect(nothing.result).toEqual({ ok: false, error: 'Choose a vendor, or choose "New vendor" and type its name.' });
    expect(nothing.redrawn).toBe(true);
    for (const notAForm of ["not a form", null, ["a", "list"], 7]) {
      expect((await press(() => addOrderAction(notAForm))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
      expect((await press(async () => editOrderAction(id, notAForm, await orderSeen(id)))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
    }
    await restoreVendor(casey, closing);
  });

  it("someone set the status from the list meanwhile: Save is refused with their name, the page is drawn again, and the next press goes through", async () => {
    const mine = orderForm(vendorId, { dueDate: "2026-12-08", notes: doc("72 trays.") });
    const opened = await orderSeen(id);
    await tick();
    await setOrderStatus(casey, id, "submitted");

    signedIn.actor = kale;
    const stale = await press(() => editOrderAction(id, mine, opened));
    expect(stale.result).toEqual({
      ok: false,
      error:
        "Casey changed this order deadline while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    });
    expect(stale.redrawn).toBe(true);
    await tick();
    const again = await press(async () => editOrderAction(id, mine, await orderSeen(id)));
    expect(again.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await asSystem((db) => loadOrder(db, id, TODAY))).toMatchObject({ dueDate: "2026-12-08", status: "not_started" });
    const same = await press(async () => editOrderAction(id, mine, await orderSeen(id)));
    expect(same.result).toEqual({ ok: true, message: "No changes to save.", data: { id } });
  });

  it("removed meanwhile, not found, or by someone who may not: refused in its own sentence, and the page is left as it is", async () => {
    const mine = orderForm(vendorId, { dueDate: "2026-12-09", notes: doc("72 trays.") });
    const opened = await orderSeen(id);
    signedIn.actor = casey;
    expect(await removeOrderAction(id)).toEqual({ ok: true });
    signedIn.actor = kale;
    const removed = await press(() => editOrderAction(id, mine, opened));
    expect(removed.result).toEqual({ ok: false, error: `Casey removed this order deadline while you had it open, so nothing was saved. ${STILL_HERE}` });
    expect(removed.redrawn).toBe(false);
    expect(await restoreOrderAction(id)).toEqual({ ok: true });

    for (const bad of [NO_SUCH_ID, "not-an-id", 7, undefined]) {
      const missing = await press(async () => editOrderAction(bad, mine, await orderSeen(id)));
      expect(missing.result).toEqual({ ok: false, error: `That order deadline could not be found, so nothing was saved. ${STILL_HERE}` });
      expect(missing.redrawn).toBe(false);
    }
    signedIn.actor = karen;
    const advisor = await press(async () => editOrderAction(id, mine, await orderSeen(id)));
    expect(advisor.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(advisor.redrawn).toBe(false);
    expect((await press(() => addOrderAction(orderForm(vendorId)))).redrawn).toBe(false);
    signedIn.actor = null;
    expect((await press(() => addOrderAction(orderForm(vendorId)))).result).toEqual({ ok: false, error: SIGNED_OUT });
  });

  it("the status is set with one press from the list, and the last press wins", async () => {
    signedIn.actor = casey;
    expect(await setOrderStatusAction(id, "submitted")).toEqual({ ok: true });
    signedIn.actor = kale;
    expect(await setOrderStatusAction(id, "confirmed")).toEqual({ ok: true });
    expect(await setOrderStatusAction(id, "confirmed")).toEqual({ ok: true });
    expect(await asSystem((db) => loadOrder(db, id, TODAY))).toMatchObject({ status: "confirmed", statusByName: "Kale" });
    expect(await setOrderStatusAction(id, "ordered")).toEqual({ ok: false, error: "Choose Not started, Submitted or Confirmed." });
    expect(await setOrderStatusAction(NO_SUCH_ID, "submitted")).toEqual({ ok: false, error: "That order deadline could not be found. Reload the page and try again." });
    expect(await setOrderStatusAction(42, "submitted")).toEqual({ ok: false, error: "That order deadline could not be found. Reload the page and try again." });
    signedIn.actor = karen;
    expect(await setOrderStatusAction(id, "not_started")).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = null;
    expect(await setOrderStatusAction(id, "not_started")).toEqual({ ok: false, error: SIGNED_OUT });
    expect((await asSystem((db) => loadOrder(db, id, TODAY)))!.status).toBe("confirmed");
  });
});

describe("the quote form", () => {
  let vendorId: string;
  let id: string;

  beforeAll(async () => {
    vendorId = (await asSystem((db) => listVendorChoices(db))).find((choice) => choice.label === "Kim Olsen, Prairie Sign Works")!.id;
  });

  it("Add hands back the new record's id, and New vendor adds the vendor in the same step", async () => {
    signedIn.actor = kale;
    const added = await press(() => addQuoteAction(quoteForm(vendorId, { amount: "$4,200.50", notes: doc("Two coats.") })));
    expect(added.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(added.redrawn).toBe(false);
    id = (added.result as { data: { id: string } }).data.id;
    expect(await asSystem((db) => loadQuote(db, id))).toMatchObject({ project: "Parking lot striping", vendor: { id: vendorId }, amount: "$4,200.50", status: "requested", notes: doc("Two coats.") });

    const withNew = await press(() => addQuoteAction(quoteForm("new", { newVendor: "Valley Line Painting", amount: "3600" })));
    expect(withNew.result).toMatchObject({ ok: true });
    expect((await asSystem((db) => listVendorChoices(db))).map((choice) => choice.label)).toContain("Valley Line Painting");
  });

  it("a refused Add says what to fill in or choose, and the page is drawn again with the form kept", async () => {
    signedIn.actor = kale;
    const noBusiness = await press(() => addQuoteAction(quoteForm(vendorId, { businessTag: "" })));
    expect(noBusiness.result).toEqual({ ok: false, error: "Choose a business: Garden Center, Coffee Shop or Both." });
    expect(noBusiness.redrawn).toBe(true);
    const badAmount = await press(() => addQuoteAction(quoteForm(vendorId, { amount: "four thousand" })));
    expect(badAmount.result).toEqual({ ok: false, error: "That amount could not be read. Type it in dollars and cents, like 4200 or $4,200.50." });
    expect(badAmount.redrawn).toBe(true);
    // A section that was archived while the form was open: the redrawn page offers the sections there are.
    const signage = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Signage")!.id;
    await archiveSection(casey, signage);
    const archived = await press(() => addQuoteAction(quoteForm(vendorId, { sectionId: signage })));
    expect(archived.result).toEqual({ ok: false, error: 'That section can no longer be chosen (it may have been archived). Choose another section, or "No section".' });
    expect(archived.redrawn).toBe(true);
    await restoreSection(casey, signage);
    for (const notAForm of ["not a form", null, ["a", "list"], 7]) {
      expect((await press(() => addQuoteAction(notAForm))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
      expect((await press(async () => editQuoteAction(id, notAForm, await quoteSeen(id)))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
    }
  });

  it("someone set the status from the list meanwhile: Save is refused with their name, the page is drawn again, and the next press goes through", async () => {
    const mine = quoteForm(vendorId, { amount: "4,350", notes: doc("Two coats.") });
    const opened = await quoteSeen(id);
    await tick();
    await setQuoteStatus(casey, id, "received");

    signedIn.actor = kale;
    const stale = await press(() => editQuoteAction(id, mine, opened));
    expect(stale.result).toEqual({
      ok: false,
      error:
        "Casey changed this quote while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    });
    expect(stale.redrawn).toBe(true);
    await tick();
    const again = await press(async () => editQuoteAction(id, mine, await quoteSeen(id)));
    expect(again.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await asSystem((db) => loadQuote(db, id))).toMatchObject({ amount: "$4,350.00", status: "requested" });
    const same = await press(async () => editQuoteAction(id, mine, await quoteSeen(id)));
    expect(same.result).toEqual({ ok: true, message: "No changes to save.", data: { id } });
  });

  it("removed meanwhile, not found, or by someone who may not: refused in its own sentence, and the page is left as it is", async () => {
    const mine = quoteForm(vendorId, { amount: "4,400", notes: doc("Two coats.") });
    const opened = await quoteSeen(id);
    signedIn.actor = casey;
    expect(await removeQuoteAction(id)).toEqual({ ok: true });
    signedIn.actor = kale;
    const removed = await press(() => editQuoteAction(id, mine, opened));
    expect(removed.result).toEqual({ ok: false, error: `Casey removed this quote while you had it open, so nothing was saved. ${STILL_HERE}` });
    expect(removed.redrawn).toBe(false);
    expect(await restoreQuoteAction(id)).toEqual({ ok: true });

    // (An id arrives from a browser: a list that holds the real id is no id.)
    for (const bad of [NO_SUCH_ID, "not-an-id", 7, undefined, [id]]) {
      const missing = await press(async () => editQuoteAction(bad, mine, await quoteSeen(id)));
      expect(missing.result).toEqual({ ok: false, error: `That quote could not be found, so nothing was saved. ${STILL_HERE}` });
      expect(missing.redrawn).toBe(false);
    }
    signedIn.actor = karen;
    const advisor = await press(async () => editQuoteAction(id, mine, await quoteSeen(id)));
    expect(advisor.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(advisor.redrawn).toBe(false);
    expect((await press(() => addQuoteAction(quoteForm(vendorId)))).redrawn).toBe(false);
    signedIn.actor = null;
    expect((await press(() => addQuoteAction(quoteForm(vendorId)))).result).toEqual({ ok: false, error: SIGNED_OUT });
    expect((await press(async () => editQuoteAction(id, mine, await quoteSeen(id)))).result).toEqual({ ok: false, error: SIGNED_OUT });
  });

  it("the status is set with one press, by any Owner, and the last press wins; Remove and Restore are buttons too", async () => {
    signedIn.actor = casey;
    expect(await setQuoteStatusAction(id, "received")).toEqual({ ok: true });
    signedIn.actor = kale;
    expect(await setQuoteStatusAction(id, "approved")).toEqual({ ok: true });
    expect(await setQuoteStatusAction(id, "approved")).toEqual({ ok: true });
    expect(await asSystem((db) => loadQuote(db, id))).toMatchObject({ status: "approved", statusByName: "Kale" });
    expect(await setQuoteStatusAction(id, "accepted")).toEqual({ ok: false, error: "Choose Requested, Received, Approved or Declined." });
    for (const bad of [NO_SUCH_ID, "not-an-id", 42, undefined, [id]]) {
      expect(await setQuoteStatusAction(bad, "received")).toEqual({ ok: false, error: "That quote could not be found. Reload the page and try again." });
      expect(await removeQuoteAction(bad)).toEqual({ ok: false, error: "That quote could not be found. Reload the page and try again." });
      expect(await restoreQuoteAction(bad)).toEqual({ ok: false, error: "That quote could not be found. Reload the page and try again." });
    }
    signedIn.actor = karen;
    expect(await setQuoteStatusAction(id, "declined")).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await removeQuoteAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = null;
    expect(await setQuoteStatusAction(id, "declined")).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await removeQuoteAction(id)).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await asSystem((db) => loadQuote(db, id))).toMatchObject({ status: "approved", removedAt: null });
  });
});

describe("the payment form", () => {
  let vendorId: string;
  let quoteId: string;
  let id: string;

  beforeAll(async () => {
    vendorId = (await asSystem((db) => listVendorChoices(db))).find((choice) => choice.label === "Kim Olsen, Prairie Sign Works")!.id;
    signedIn.actor = kale;
    quoteId = ((await addQuoteAction(quoteForm(vendorId, { project: "Front sign", amount: "900" }))) as { data: { id: string } }).data.id;
  });

  it("Add hands back the new record's id; it can be paid to a vendor, a new vendor, or a name that is typed in", async () => {
    signedIn.actor = kale;
    const added = await press(() => addPaymentAction(paymentForm(vendorId, { amount: "$450.00", purpose: "Deposit", quoteId })));
    expect(added.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(added.redrawn).toBe(false);
    id = (added.result as { data: { id: string } }).data.id;
    expect(await asSystem((db) => loadPayment(db, id))).toMatchObject({ amount: "$450.00", paidTo: { kind: "vendor", id: vendorId }, quote: { id: quoteId, label: "Front sign (Kim Olsen, Prairie Sign Works)" } });

    expect((await press(() => addPaymentAction(paymentForm("new", { newVendor: "Northside Electric", amount: "75" })))).result).toMatchObject({ ok: true });
    expect((await asSystem((db) => listVendorChoices(db))).map((choice) => choice.label)).toContain("Northside Electric");
    const typed = await press(() => addPaymentAction(paymentForm("typed", { paidTo: "County permit office", amount: "85.50", method: "card", businessTag: "both" })));
    expect(typed.result).toMatchObject({ ok: true });
    const typedId = (typed.result as { data: { id: string } }).data.id;
    expect((await asSystem((db) => loadPayment(db, typedId)))!.paidTo).toEqual({ kind: "typed", label: "County permit office" });
    expect((await asSystem((db) => paymentTotals(db))).all).toBe("$610.50");
  });

  it("a refused Add says what to fill in or choose, and the page is drawn again with the form kept", async () => {
    signedIn.actor = kale;
    const nobody = await press(() => addPaymentAction(paymentForm("")));
    expect(nobody.result).toEqual({ ok: false, error: 'Choose who was paid: a vendor, "New vendor", or "Someone else (type the name)".' });
    expect(nobody.redrawn).toBe(true);
    const zero = await press(() => addPaymentAction(paymentForm(vendorId, { amount: "0" })));
    expect(zero.result).toEqual({ ok: false, error: "A payment has to be for more than $0.00. Type the amount that was paid." });
    expect(zero.redrawn).toBe(true);
    // A quote that was removed while the form was open: the redrawn page offers the quotes there are.
    await removeQuote(casey, quoteId);
    const removedQuote = await press(() => addPaymentAction(paymentForm(vendorId, { quoteId })));
    expect(removedQuote.result).toEqual({
      ok: false,
      error: 'The quote Front sign (Kim Olsen, Prairie Sign Works) has been removed, so it can\'t be chosen. Choose another quote, or "No quote".',
    });
    expect(removedQuote.redrawn).toBe(true);
    await restoreQuote(casey, quoteId);
    for (const notAForm of ["not a form", null, ["a", "list"], 7]) {
      expect((await press(() => addPaymentAction(notAForm))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
      expect((await press(async () => editPaymentAction(id, notAForm, await paymentSeen(id)))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
    }
  });

  it("someone else changed the payment meanwhile: Save is refused with their name, the page is drawn again, and the next press goes through", async () => {
    const mine = paymentForm(vendorId, { amount: "475", purpose: "Deposit", quoteId });
    const opened = await paymentSeen(id);
    await tick();
    await editPayment(casey, id, paymentForm(vendorId, { amount: "450", purpose: "Deposit", quoteId, method: "card" }), opened);

    signedIn.actor = kale;
    const stale = await press(() => editPaymentAction(id, mine, opened));
    expect(stale.result).toEqual({
      ok: false,
      error:
        "Casey changed this payment while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    });
    expect(stale.redrawn).toBe(true);
    await tick();
    const again = await press(async () => editPaymentAction(id, mine, await paymentSeen(id)));
    expect(again.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await asSystem((db) => loadPayment(db, id))).toMatchObject({ amount: "$475.00", method: "check" });
    const same = await press(async () => editPaymentAction(id, mine, await paymentSeen(id)));
    expect(same.result).toEqual({ ok: true, message: "No changes to save.", data: { id } });
  });

  it("removed meanwhile, not found, or by someone who may not: refused in its own sentence, and the page is left as it is", async () => {
    const mine = paymentForm(vendorId, { amount: "480", purpose: "Deposit", quoteId });
    const opened = await paymentSeen(id);
    signedIn.actor = casey;
    expect(await removePaymentAction(id)).toEqual({ ok: true });
    signedIn.actor = kale;
    const removed = await press(() => editPaymentAction(id, mine, opened));
    expect(removed.result).toEqual({ ok: false, error: `Casey removed this payment while you had it open, so nothing was saved. ${STILL_HERE}` });
    expect(removed.redrawn).toBe(false);
    expect(await restorePaymentAction(id)).toEqual({ ok: true });

    // (An id arrives from a browser: a list that holds the real id is no id.)
    for (const bad of [NO_SUCH_ID, "not-an-id", 7, undefined, [id]]) {
      const missing = await press(async () => editPaymentAction(bad, mine, await paymentSeen(id)));
      expect(missing.result).toEqual({ ok: false, error: `That payment could not be found, so nothing was saved. ${STILL_HERE}` });
      expect(missing.redrawn).toBe(false);
      expect(await removePaymentAction(bad)).toEqual({ ok: false, error: "That payment could not be found. Reload the page and try again." });
      expect(await restorePaymentAction(bad)).toEqual({ ok: false, error: "That payment could not be found. Reload the page and try again." });
    }
    signedIn.actor = karen;
    const advisor = await press(async () => editPaymentAction(id, mine, await paymentSeen(id)));
    expect(advisor.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(advisor.redrawn).toBe(false);
    expect((await press(() => addPaymentAction(paymentForm(vendorId)))).redrawn).toBe(false);
    expect(await removePaymentAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = null;
    expect((await press(() => addPaymentAction(paymentForm(vendorId)))).result).toEqual({ ok: false, error: SIGNED_OUT });
    expect((await press(async () => editPaymentAction(id, mine, await paymentSeen(id)))).result).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await removePaymentAction(id)).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await asSystem((db) => loadPayment(db, id))).toMatchObject({ amount: "$475.00", removedAt: null });
  });
});

describe("no refusal of a record form asks for a reload", () => {
  it("every way a press of the quote form and the payment form can be refused", async () => {
    signedIn.actor = kale;
    const vendorId = (await asSystem((db) => listVendorChoices(db)))[0].id;
    const quoteId = ((await addQuoteAction(quoteForm(vendorId, { project: "Walked through" }))) as { data: { id: string } }).data.id;
    const paymentId = ((await addPaymentAction(paymentForm(vendorId, { purpose: "Walked through" }))) as { data: { id: string } }).data.id;
    const long = "x".repeat(201);
    const half = String.fromCodePoint(0x1f331).slice(0, 1);

    const badQuoteForms = [
      null,
      [],
      "text",
      quoteForm("", {}),
      quoteForm("not-an-id", {}),
      quoteForm(NO_SUCH_ID, {}),
      quoteForm("new", { newVendor: "" }),
      quoteForm("new", { newVendor: long }),
      quoteForm("typed", { paidTo: "A payee is not a vendor" }),
      quoteForm(vendorId, { project: "" }),
      quoteForm(vendorId, { project: long }),
      quoteForm(vendorId, { project: half }),
      quoteForm(vendorId, { project: 5 }),
      quoteForm(vendorId, { amount: "lots" }),
      quoteForm(vendorId, { amount: "-5" }),
      quoteForm(vendorId, { amount: "4.555" }),
      quoteForm(vendorId, { amount: "99999999999" }),
      quoteForm(vendorId, { amount: 4200 }),
      quoteForm(vendorId, { receivedOn: "2026-02-30" }),
      quoteForm(vendorId, { validUntil: "soon" }),
      quoteForm(vendorId, { workDate: 12 }),
      quoteForm(vendorId, { status: "accepted" }),
      quoteForm(vendorId, { businessTag: "" }),
      quoteForm(vendorId, { businessTag: "bakery" }),
      quoteForm(vendorId, { sectionId: "not-an-id" }),
      quoteForm(vendorId, { sectionId: NO_SUCH_ID }),
      quoteForm(vendorId, { notes: "words" }),
    ];
    const badPaymentForms = [
      null,
      [],
      "text",
      paymentForm("", {}),
      paymentForm("not-an-id", {}),
      paymentForm(NO_SUCH_ID, {}),
      paymentForm("new", { newVendor: "" }),
      paymentForm("new", { newVendor: long }),
      paymentForm("typed", { paidTo: "" }),
      paymentForm("typed", { paidTo: long }),
      paymentForm("typed", { paidTo: half }),
      paymentForm("typed", { paidTo: 9 }),
      paymentForm(vendorId, { paidOn: "" }),
      paymentForm(vendorId, { paidOn: "2026-02-30" }),
      paymentForm(vendorId, { amount: "" }),
      paymentForm(vendorId, { amount: "0" }),
      paymentForm(vendorId, { amount: "lots" }),
      paymentForm(vendorId, { amount: "-5" }),
      paymentForm(vendorId, { amount: "4.555" }),
      paymentForm(vendorId, { amount: "99999999999" }),
      paymentForm(vendorId, { method: "" }),
      paymentForm(vendorId, { method: "barter" }),
      paymentForm(vendorId, { purpose: long }),
      paymentForm(vendorId, { purpose: half }),
      paymentForm(vendorId, { businessTag: "" }),
      paymentForm(vendorId, { businessTag: "bakery" }),
      paymentForm(vendorId, { quoteId: "not-an-id" }),
      paymentForm(vendorId, { quoteId: NO_SUCH_ID }),
    ];
    let refusals = 0;
    for (const form of badQuoteForms) {
      for (const send of [() => addQuoteAction(form), async () => editQuoteAction(quoteId, form, await quoteSeen(quoteId))]) {
        const { result } = await press(send);
        expect(result.ok, JSON.stringify(form)).toBe(false);
        refusals += 1;
      }
    }
    for (const form of badPaymentForms) {
      for (const send of [() => addPaymentAction(form), async () => editPaymentAction(paymentId, form, await paymentSeen(paymentId))]) {
        const { result } = await press(send);
        expect(result.ok, JSON.stringify(form)).toBe(false);
        refusals += 1;
      }
    }
    // A time the form sends back that cannot be read, on both edit forms.
    for (const seen of [undefined, null, "", "last Tuesday", 12, "2026-11-30"]) {
      expect((await press(() => editQuoteAction(quoteId, quoteForm(vendorId, { project: "Changed" }), seen))).result.ok).toBe(false);
      expect((await press(() => editPaymentAction(paymentId, paymentForm(vendorId, { purpose: "Changed" }), seen))).result.ok).toBe(false);
      refusals += 2;
    }
    // Someone who was an Owner when the page was drawn and is not any more.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      signedIn.actor = casey;
      expect((await press(async () => editQuoteAction(quoteId, quoteForm(vendorId, { project: "Changed" }), await quoteSeen(quoteId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(async () => editPaymentAction(paymentId, paymentForm(vendorId, { purpose: "Changed" }), await paymentSeen(paymentId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addQuoteAction(quoteForm(vendorId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addQuoteAction(quoteForm("new", { newVendor: "Changed Co." })))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addPaymentAction(paymentForm(vendorId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addPaymentAction(paymentForm("new", { newVendor: "Changed Co." })))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addPaymentAction(paymentForm("typed", { paidTo: "Changed Co." })))).result).toEqual({ ok: false, error: NO_PERMISSION });
    } finally {
      await changeUserRole(kale, casey.id, "owner");
      signedIn.actor = kale;
    }
    expect(refusals).toBe(2 * badQuoteForms.length + 2 * badPaymentForms.length + 12);
    // Nothing was saved along the way.
    expect(await asSystem((db) => loadQuote(db, quoteId))).toMatchObject({ project: "Walked through" });
    expect(await asSystem((db) => loadPayment(db, paymentId))).toMatchObject({ purpose: "Walked through" });
  });

  it("every way a press of the four forms can be refused", async () => {
    signedIn.actor = kale;
    const vendors = await asSystem((db) => listVendorChoices(db));
    const vendorId = vendors[0].id;
    const added = await addOrderAction(orderForm(vendorId, { what: "Walked through" }));
    const orderId = (added as { data: { id: string } }).data.id;
    const long = "x".repeat(201);
    const half = String.fromCodePoint(0x1f331).slice(0, 1);

    const badVendorForms = [
      null,
      [],
      "text",
      vendorForm({ company: "", name: "" }),
      vendorForm({ name: long }),
      vendorForm({ company: long }),
      vendorForm({ handles: long }),
      vendorForm({ phone: long }),
      vendorForm({ email: long }),
      vendorForm({ phone: "one\ntwo" }),
      vendorForm({ email: "one\ttwo" }),
      vendorForm({ name: half }),
      vendorForm({ phone: half }),
      vendorForm({ name: 5 }),
      vendorForm({ phone: {} }),
      vendorForm({ businessTag: "bakery" }),
      vendorForm({ lastContacted: "soon" }),
      vendorForm({ notes: "words" }),
      vendorForm({ notes: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: half }] }] } }),
    ];
    const badOrderForms = [
      null,
      [],
      orderForm("", {}),
      orderForm("not-an-id", {}),
      orderForm(NO_SUCH_ID, {}),
      orderForm("new", { newVendor: "" }),
      orderForm("new", { newVendor: long }),
      orderForm("new", { newVendor: 9 }),
      orderForm(vendorId, { what: "" }),
      orderForm(vendorId, { what: long }),
      orderForm(vendorId, { what: half }),
      orderForm(vendorId, { dueDate: "" }),
      orderForm(vendorId, { dueDate: "2026-02-30" }),
      orderForm(vendorId, { status: "ordered" }),
      orderForm(vendorId, { businessTag: "bakery" }),
      orderForm(vendorId, { notes: 5 }),
    ];
    let refusals = 0;
    for (const form of badVendorForms) {
      for (const send of [() => addVendorAction(form), async () => editVendorAction(vendorId, form, await vendorSeen(vendorId))]) {
        const { result } = await press(send);
        expect(result.ok, JSON.stringify(form)).toBe(false);
        refusals += 1;
      }
    }
    for (const form of badOrderForms) {
      for (const send of [() => addOrderAction(form), async () => editOrderAction(orderId, form, await orderSeen(orderId))]) {
        const { result } = await press(send);
        expect(result.ok, JSON.stringify(form)).toBe(false);
        refusals += 1;
      }
    }
    // A time the form sends back that cannot be read, on both edit forms.
    for (const seen of [undefined, null, "", "last Tuesday", 12, "2026-11-30"]) {
      expect((await press(() => editVendorAction(vendorId, vendorForm({ company: "Changed Co." }), seen))).result.ok).toBe(false);
      expect((await press(() => editOrderAction(orderId, orderForm(vendorId, { what: "Changed" }), seen))).result.ok).toBe(false);
      refusals += 2;
    }
    // The database's own refusal of a made-up time, put into words by `runAction`.
    const clock = await press(() =>
      withRealTimeOnly(() => runAction(async (actor) => void (await addVendor(actor, { ...vendorForm(), now: new Date("2020-01-01T00:00:00Z") })))),
    );
    expect(clock.result).toMatchObject({ ok: false, error: expect.stringContaining("the clock on the computer that runs this app") });
    // Someone who was an Owner when the page was drawn and is not any more.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      signedIn.actor = casey;
      expect((await press(async () => editVendorAction(vendorId, vendorForm({ company: "Changed Co." }), await vendorSeen(vendorId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(async () => editOrderAction(orderId, orderForm(vendorId, { what: "Changed" }), await orderSeen(orderId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addVendorAction(vendorForm({ company: "Changed Co." })))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addOrderAction(orderForm(vendorId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addOrderAction(orderForm("new", { newVendor: "Changed Co." })))).result).toEqual({ ok: false, error: NO_PERMISSION });
    } finally {
      await changeUserRole(kale, casey.id, "owner");
      signedIn.actor = kale;
    }
    expect(refusals).toBe(2 * badVendorForms.length + 2 * badOrderForms.length + 12);
  });
});

describe("drawing a form's page again after a refusal", () => {
  it("happens only where the page would still show the form", async () => {
    signedIn.actor = kale;
    redraws.count = 0;
    await redrawFormPage(async () => true)(kale);
    expect(redraws.count).toBe(1);
    await redrawFormPage(async () => false)(kale);
    expect(redraws.count).toBe(1);
  });

  it("is asked about the person who pressed, and a problem while asking never hides the refusal", async () => {
    signedIn.actor = casey;
    redraws.count = 0;
    const asked: string[] = [];
    const refusedWith = await runAction(
      async () => {
        throw new AppError("Refused for a reason.");
      },
      redrawFormPage(async (actor) => {
        asked.push(actor.name);
        throw new Error("could not ask");
      }),
    );
    expect(refusedWith).toEqual({ ok: false, error: "Refused for a reason." });
    expect(asked).toEqual(["Casey"]);
    expect(redraws.count).toBe(0);
  });
});

describe("the payment form's key", () => {
  it("travels with Add payment: the same press sent twice is answered with the same payment, and the sums count it once", async () => {
    signedIn.actor = kale;
    const vendorId = (await asSystem((db) => listVendorChoices(db)))[0].id;
    const addKey = "5a1e0b9c-3d2f-4c7a-9b1e-0f6d2c8a4e31";
    const before = (await asSystem((db) => paymentTotals(db))).cents.all;
    const first = await press(() => addPaymentAction(paymentForm(vendorId, { amount: "33", addKey })));
    expect(first.result).toEqual({ ok: true, data: { id: addKey } });
    const second = await press(() => addPaymentAction(paymentForm(vendorId, { amount: "33", addKey })));
    expect(second.result).toEqual({ ok: true, data: { id: addKey } });
    expect(second.redrawn).toBe(false);
    expect((await asSystem((db) => paymentTotals(db))).cents.all).toBe(String(BigInt(before) + BigInt(3300)));
    // A key that is not one is refused like any form that cannot be read, in a sentence without "reload".
    const unreadable = await press(() => addPaymentAction(paymentForm(vendorId, { amount: "33", addKey: "not-a-key" })));
    expect(unreadable.result).toEqual({ ok: false, error: FORM_UNREADABLE });
    expect(FORM_UNREADABLE).not.toMatch(/reload/i);
  });
});
