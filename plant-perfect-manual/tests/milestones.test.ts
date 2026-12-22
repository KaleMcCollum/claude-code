import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { activityLog, milestones, orderDeadlines, todos } from "@/db/schema";
import {
  MILESTONE_HINTS,
  MILESTONE_LABELS,
  MILESTONE_STATUSES,
  MILESTONE_STATUS_LABELS,
  type MilestoneInput,
  NOT_TIED_CHOICE,
  TIE_KINDS,
  TIE_KIND_GROUPS,
  TIE_KIND_WORDS,
  addMilestone,
  editMilestone,
  listMilestones,
  listMilestonesAhead,
  listRemovedMilestones,
  listTieChoices,
  loadMilestone,
  milestonePath,
  milestonesTiedTo,
  removeMilestone,
  restoreMilestone,
  setMilestoneStatus,
  tieValue,
  tiedRecordPath,
} from "@/lib/milestones";
import { addOrder, removeOrder, restoreOrder, setOrderStatus } from "@/lib/orders";
import type { Actor } from "@/lib/permissions";
import { addQuote, editQuote, loadQuote, removeQuote, restoreQuote, setQuoteStatus } from "@/lib/quotes";
import { ASSIGNEE_NOT_ON_OFFER, FORM_UNREADABLE, statusSetLine } from "@/lib/records";
import { addTodo, editTodo, loadTodo, removeTodo, restoreTodo, setTodoStatus, tickTodo } from "@/lib/todos";
import { changeUserRole, removeUser } from "@/lib/users";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * The milestones of the opening timeline: adding and changing them, tying
 * them to a record, and what each one then shows. (The two views of the
 * timeline page are in tests/timeline.test.ts.) Everything is made up.
 */

const TODAY = "2026-11-30";
const view = async (id: string, today: string = TODAY) => (await asSystem((db) => loadMilestone(db, id, today)))!;
/** What an edit page hands its form: the time the record was last changed. */
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const row = async (id: string) => (await asSystem((db) => db.select().from(milestones).where(eq(milestones.id, id))))[0];
const logOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
/** A moment, so that two changes never carry the same time. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
/** A time in the past, a number of minutes after noon on November 2, 2026. */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 18, minutes));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";
const DENIED = "You don't have permission to do that.";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let signs: string;
let roasters: string;
/** A to-do, an order deadline and a quote to tie milestones to. */
let todo: string;
let order: string;
let quote: string;

/** What the milestone form sends for a milestone with its own date, with `fields` filled in. */
const form = (fields: Partial<MilestoneInput> & { now?: Date } = {}): MilestoneInput & { now?: Date } => ({
  name: "Signs are up",
  assignedTo: "",
  tiedTo: "",
  targetDate: "2027-02-01",
  ...fields,
});
const quoteForm = (fields: Record<string, unknown> = {}) => ({
  project: "Parking lot striping",
  vendorId: signs,
  amount: "4200",
  receivedOn: "",
  validUntil: "",
  workDate: "2027-01-15",
  businessTag: "garden_center",
  sectionId: "",
  ...fields,
});

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  const blank = { phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
  signs = (await addVendor(kale, { ...blank, name: "", company: "Prairie Sign Works" })).id;
  roasters = (await addVendor(kale, { ...blank, name: "Sam", company: "Red River Roasters" })).id;
  todo = (await addTodo(kale, { title: "Call the electrician", dueDate: "2026-12-05" })).id;
  order = (await addOrder(kale, { vendorId: roasters, what: "Spring annuals", dueDate: "2026-12-10", businessTag: "" })).id;
  quote = (await addQuote(kale, quoteForm())).id;
});

describe("adding a milestone", () => {
  it("tied to nothing, it has a date and a status of its own, and starts Not started", async () => {
    const { id } = await addMilestone(kale, form({ name: "  Signs   are up ", assignedTo: casey.id, now: at(0) }));
    expect(await view(id)).toMatchObject({
      id,
      name: "Signs are up",
      assignedTo: { id: casey.id, name: "Casey" },
      tie: null,
      tieWords: null,
      date: "2027-02-01",
      statusWords: "Not started",
      state: "ahead",
      lateWords: null,
      targetDate: "2027-02-01",
      status: "not_started",
      untieStart: null,
      statusByName: "Kale",
      removedAt: null,
      removedByName: null,
    });
    const stored = await row(id);
    expect(stored).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, statusBy: kale.id, tiedTodoId: null, tiedOrderId: null, tiedQuoteId: null });
    expect(stored.statusAt).toEqual(stored.createdAt);
    expect(stored.createdAt).toEqual(at(0));
    expect((await logOf(id)).map((entry) => [entry.action, entry.entityType, entry.summary, entry.userId])).toEqual([
      ["milestone.added", "milestone", 'Added the milestone "Signs are up"', kale.id],
    ]);
    expect((await logOf(id))[0].data).toEqual({ assignedTo: casey.id, tiedTo: null, targetDate: "2027-02-01", status: "not_started" });
  });

  it("can be recorded as already In progress or Done", async () => {
    const { id } = await addMilestone(casey, form({ name: "Lease signed", targetDate: "2026-10-01", status: "done", now: at(1) }));
    // Done is drawn as done, whatever its date: never overdue.
    expect(await view(id)).toMatchObject({ status: "done", statusWords: "Done", state: "done", lateWords: null, statusByName: "Casey" });
    expect((await logOf(id))[0].summary).toBe('Added the milestone "Lease signed", already Done');
    const going = await addMilestone(casey, form({ name: "Greenhouse frame", targetDate: "2026-12-20", status: "in_progress", now: at(2) }));
    expect(await view(going.id)).toMatchObject({ statusWords: "In progress", state: "ahead" });
  });

  it("tied to a record, it stores no date and no status of its own, and says where they come from", async () => {
    const { id } = await addMilestone(kale, form({ name: "Lot striped", tiedTo: tieValue("quote", quote), targetDate: "", now: at(3) }));
    expect(await row(id)).toMatchObject({ tiedQuoteId: quote, tiedTodoId: null, tiedOrderId: null, targetDate: null, status: null, statusAt: null, statusBy: null });
    expect(await view(id)).toMatchObject({
      tie: { kind: "quote", id: quote, value: `quote:${quote}`, kindWords: "quote", label: "Parking lot striping (Prairie Sign Works)", path: `/quotes/${quote}`, removed: false },
      tieWords: 'The date and status come from the quote "Parking lot striping" (Prairie Sign Works). Change them there.',
      date: "2027-01-15",
      statusWords: "Requested",
      state: "ahead",
      targetDate: null,
      status: null,
      statusAt: null,
      statusByName: null,
    });
    // Nobody set a status on it: the quiet line says nothing about one.
    const shown = await view(id);
    expect(statusSetLine(shown, shown.history)).toBeNull();
    expect((await logOf(id)).map((entry) => entry.summary)).toEqual(['Added the milestone "Lot striped", tied to the quote "Parking lot striping" (Prairie Sign Works)']);
    expect((await logOf(id))[0].data).toEqual({ assignedTo: null, tiedTo: { kind: "quote", id: quote }, targetDate: null, status: null });
  });

  it("while it is tied, a date and a status sent along are not read", async () => {
    const { id } = await addMilestone(kale, form({ name: "Electrician booked", tiedTo: tieValue("todo", todo), targetDate: "not a date", status: "finished", now: at(4) }));
    expect(await row(id)).toMatchObject({ tiedTodoId: todo, targetDate: null, status: null });
    const byOrder = await addMilestone(kale, form({ name: "Plants ordered", tiedTo: tieValue("order", order), targetDate: "2030-01-01", status: "done", now: at(5) }));
    expect(await row(byOrder.id)).toMatchObject({ tiedOrderId: order, targetDate: null, status: null });
    expect((await logOf(id))[0].summary).toBe('Added the milestone "Electrician booked", tied to the to-do "Call the electrician"');
    expect((await logOf(byOrder.id))[0].summary).toBe('Added the milestone "Plants ordered", tied to the order deadline "Spring annuals" (Sam, Red River Roasters)');
  });

  it("refuses a form that is not filled in or cannot be read, naming the field as it is labelled", async () => {
    await expect(addMilestone(kale, form({ name: "   " }))).rejects.toThrow('Fill in "Name" before saving.');
    await expect(addMilestone(kale, form({ name: "x".repeat(161) }))).rejects.toThrow('"Name" can be up to 160 characters. This is 161.');
    await expect(addMilestone(kale, form({ name: 5 }))).rejects.toThrow(FORM_UNREADABLE);
    // Tied to nothing, it needs a date of its own.
    await expect(addMilestone(kale, form({ targetDate: "" }))).rejects.toThrow('Choose a date for "Target date".');
    await expect(addMilestone(kale, form({ targetDate: undefined }))).rejects.toThrow('Choose a date for "Target date".');
    await expect(addMilestone(kale, form({ targetDate: "in spring" }))).rejects.toThrow('"Target date" is not a date the app can read.');
    await expect(addMilestone(kale, form({ targetDate: "2027-02-30" }))).rejects.toThrow('"Target date" is not a date the app can read.');
    await expect(addMilestone(kale, form({ status: "finished" }))).rejects.toThrow("Choose Not started, In progress or Done.");
    await expect(addMilestone(kale, form({ assignedTo: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    // The "Tied to" box sends nothing, or a kind and a record's id.
    // (It comes from a browser: a list that holds a good value is not one.)
    for (const bad of ["quote", `quote:${quote}:extra`, `note:${quote}`, "quote:not-an-id", `${quote}`, 5, { kind: "quote" }, [`quote:${quote}`]]) {
      await expect(addMilestone(kale, form({ tiedTo: bad }))).rejects.toThrow(FORM_UNREADABLE);
    }
    await expect(addMilestone(kale, null as unknown as MilestoneInput)).rejects.toThrow(FORM_UNREADABLE);
    expect(Object.values(MILESTONE_LABELS)).toEqual(["Name", "Tied to", "Target date", "Status", "Assigned to"]);
    expect(MILESTONE_STATUSES.map((status) => MILESTONE_STATUS_LABELS[status])).toEqual(["Not started", "In progress", "Done"]);
    expect(MILESTONE_HINTS.tiedTo).toBe("A milestone that is tied takes its date and its status from what it is tied to");
    expect(NOT_TIED_CHOICE).toBe("Nothing (it has its own date and status)");
    expect(TIE_KINDS.map((kind) => [TIE_KIND_WORDS[kind], TIE_KIND_GROUPS[kind]])).toEqual([
      ["to-do", "To-dos"],
      ["order deadline", "Order deadlines"],
      ["quote", "Quotes"],
    ]);
  });

  it("refuses a record that is not there or has been removed, and a person who is not offered", async () => {
    const CHOOSE = 'Choose another one, or "Nothing (it has its own date and status)".';
    await expect(addMilestone(kale, form({ tiedTo: tieValue("todo", NO_SUCH_ID) }))).rejects.toThrow(`That to-do could not be found. ${CHOOSE}`);
    await expect(addMilestone(kale, form({ tiedTo: tieValue("order", NO_SUCH_ID) }))).rejects.toThrow(`That order deadline could not be found. ${CHOOSE}`);
    await expect(addMilestone(kale, form({ tiedTo: tieValue("quote", NO_SUCH_ID) }))).rejects.toThrow(`That quote could not be found. ${CHOOSE}`);
    // A to-do's id is not a quote's.
    await expect(addMilestone(kale, form({ tiedTo: tieValue("quote", todo) }))).rejects.toThrow(`That quote could not be found. ${CHOOSE}`);
    const gone = {
      todo: (await addTodo(kale, { title: "Dropped idea" })).id,
      order: (await addOrder(kale, { vendorId: roasters, what: "Cancelled cups", dueDate: "2026-12-10", businessTag: "" })).id,
      quote: (await addQuote(kale, quoteForm({ project: "Dropped awning" }))).id,
    };
    await removeTodo(kale, gone.todo);
    await removeOrder(kale, gone.order);
    await removeQuote(kale, gone.quote);
    await expect(addMilestone(kale, form({ tiedTo: tieValue("todo", gone.todo) }))).rejects.toThrow(
      `The to-do "Dropped idea" has been removed, so a milestone can't be tied to it. ${CHOOSE}`,
    );
    await expect(addMilestone(kale, form({ tiedTo: tieValue("order", gone.order) }))).rejects.toThrow(
      `The order deadline "Cancelled cups" (Sam, Red River Roasters) has been removed, so a milestone can't be tied to it. ${CHOOSE}`,
    );
    await expect(addMilestone(kale, form({ tiedTo: tieValue("quote", gone.quote) }))).rejects.toThrow(
      `The quote "Dropped awning" (Prairie Sign Works) has been removed, so a milestone can't be tied to it. ${CHOOSE}`,
    );
    await expect(addMilestone(kale, form({ assignedTo: karen.id }))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    await expect(addMilestone(kale, form({ assignedTo: NO_SUCH_ID }))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    expect(await asSystem((db) => db.select().from(milestones).where(eq(milestones.name, "Signs are up")))).toHaveLength(1);
  });

  it("is for Owners only", async () => {
    const before = (await asSystem((db) => db.select().from(milestones))).length;
    await expect(addMilestone(karen, form())).rejects.toThrow(DENIED);
    await expect(addMilestone(karen, form({ tiedTo: tieValue("todo", todo) }))).rejects.toThrow(DENIED);
    expect((await asSystem((db) => db.select().from(milestones))).length).toBe(before);
  });

  it("the app asks for the permission itself, before the database is asked", async () => {
    const withoutIt = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "manage_records") };
    const { id } = await addMilestone(kale, form({ name: "Checked twice", now: at(6) }));
    await expect(addMilestone(withoutIt, form({ name: "Sneaky milestone" }))).rejects.toThrow(DENIED);
    await expect(editMilestone(withoutIt, id, form({ name: "Sneaky milestone" }), await seenOf(id))).rejects.toThrow(DENIED);
    await expect(setMilestoneStatus(withoutIt, id, "done")).rejects.toThrow(DENIED);
    await expect(removeMilestone(withoutIt, id)).rejects.toThrow(DENIED);
    expect(await view(id)).toMatchObject({ name: "Checked twice", status: "not_started", removedAt: null });
    await removeMilestone(kale, id);
    await expect(restoreMilestone(withoutIt, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).not.toBeNull();
    expect(await asSystem((db) => db.select().from(milestones).where(eq(milestones.name, "Sneaky milestone")))).toEqual([]);
  });

  it("the database has the last word: someone who was an Owner a moment ago changes nothing, and nothing is logged", async () => {
    const { id } = await addMilestone(kale, form({ name: "Last word", now: at(7) }));
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(addMilestone(casey, form({ name: "Sneaky milestone" }))).rejects.toThrow(DENIED);
      await expect(editMilestone(casey, id, form({ name: "Sneaky milestone" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setMilestoneStatus(casey, id, "done")).rejects.toThrow(DENIED);
      await expect(removeMilestone(casey, id)).rejects.toThrow(DENIED);
      await removeMilestone(kale, id);
      await expect(restoreMilestone(casey, id)).rejects.toThrow(DENIED);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await view(id)).toMatchObject({ name: "Last word", status: "not_started", removedByName: "Kale" });
    expect((await logOf(id)).map((entry) => [entry.action, entry.userId])).toEqual([
      ["milestone.added", kale.id],
      ["milestone.removed", kale.id],
    ]);
  });
});

describe("what a milestone shows", () => {
  const idOf = async (name: string) => (await asSystem((db) => db.select().from(milestones).where(eq(milestones.name, name))))[0].id;

  it("with a date of its own: overdue once the date has passed, unless it is done", async () => {
    const id = await idOf("Greenhouse frame");
    expect(await view(id, "2026-12-20")).toMatchObject({ state: "ahead", lateWords: null });
    expect(await view(id, "2026-12-21")).toMatchObject({ state: "overdue", lateWords: "Overdue, was due Dec 20" });
    // In another year the date is said in full.
    expect((await view(id, "2027-01-02")).lateWords).toBe("Overdue, was due Dec 20, 2026");
    await setMilestoneStatus(kale, id, "done");
    expect(await view(id, "2026-12-21")).toMatchObject({ state: "done", lateWords: null, statusWords: "Done" });
    await setMilestoneStatus(kale, id, "in_progress");
  });

  it("tied to a to-do: the due date, the to-do's status (Open reads Not started), done when the to-do is", async () => {
    const id = await idOf("Electrician booked");
    expect(await view(id)).toMatchObject({
      tie: { kind: "todo", id: todo, value: `todo:${todo}`, kindWords: "to-do", label: "Call the electrician", path: `/todo/${todo}`, removed: false },
      tieWords: 'The date and status come from the to-do "Call the electrician". Change them there.',
      date: "2026-12-05",
      statusWords: "Not started",
      state: "ahead",
      untieStart: { targetDate: "2026-12-05", status: "not_started" },
    });
    expect(await view(id, "2026-12-06")).toMatchObject({ state: "overdue", lateWords: "Overdue, was due Dec 5" });
    await setTodoStatus(kale, todo, "in_progress");
    expect(await view(id)).toMatchObject({ statusWords: "In progress", state: "ahead", untieStart: { status: "in_progress" } });
    await tickTodo(casey, todo, true);
    expect(await view(id, "2026-12-06")).toMatchObject({ statusWords: "Done", state: "done", lateWords: null, untieStart: { status: "done" } });
    await tickTodo(casey, todo, false);
    // Changing the to-do's due date moves the milestone; taking it away leaves the milestone with no date yet.
    const seen = (await asSystem((db) => loadTodo(db, todo, TODAY)))!.updatedAt.toISOString();
    await editTodo(kale, todo, { title: "Call the electrician", dueDate: "2026-12-08", assignedTo: "", businessTag: "", sectionId: "" }, seen);
    expect((await view(id)).date).toBe("2026-12-08");
    await tick();
    const again = (await asSystem((db) => loadTodo(db, todo, TODAY)))!.updatedAt.toISOString();
    await editTodo(kale, todo, { title: "Call the electrician", dueDate: "", assignedTo: "", businessTag: "", sectionId: "" }, again);
    expect(await view(id)).toMatchObject({ date: null, state: "no_date", statusWords: "Not started", lateWords: null, untieStart: { targetDate: null, status: "not_started" } });
    await tick();
    const last = (await asSystem((db) => loadTodo(db, todo, TODAY)))!.updatedAt.toISOString();
    await editTodo(kale, todo, { title: "Call the electrician", dueDate: "2026-12-05", assignedTo: "", businessTag: "", sectionId: "" }, last);
    // The milestone itself was not touched by any of this.
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["milestone.added"]);
  });

  it("tied to an order deadline: the order-by date and the order's status, done when it is Confirmed", async () => {
    const id = await idOf("Plants ordered");
    expect(await view(id)).toMatchObject({
      tie: { kind: "order", id: order, value: `order:${order}`, kindWords: "order deadline", label: "Spring annuals (Sam, Red River Roasters)", path: `/orders/${order}`, removed: false },
      tieWords: 'The date and status come from the order deadline "Spring annuals" (Sam, Red River Roasters). Change them there.',
      date: "2026-12-10",
      statusWords: "Not started",
      state: "ahead",
      untieStart: { targetDate: "2026-12-10", status: "not_started" },
    });
    await setOrderStatus(kale, order, "submitted");
    // Submitted is not done yet: past its date, it is overdue until the order is Confirmed.
    expect(await view(id, "2026-12-11")).toMatchObject({ statusWords: "Submitted", state: "overdue", lateWords: "Overdue, was due Dec 10", untieStart: { status: "in_progress" } });
    await setOrderStatus(kale, order, "confirmed");
    expect(await view(id, "2026-12-11")).toMatchObject({ statusWords: "Confirmed", state: "done", lateWords: null, untieStart: { status: "done" } });
    await setOrderStatus(kale, order, "not_started");
  });

  it("tied to a quote: the work date and the quote's status; never done by itself, past once the date has passed, never overdue", async () => {
    const id = await idOf("Lot striped");
    for (const status of ["received", "approved", "declined", "requested"] as const) {
      await setQuoteStatus(kale, quote, status);
      const shown = await view(id);
      expect([shown.statusWords, shown.state]).toEqual([{ received: "Received", approved: "Approved", declined: "Declined", requested: "Requested" }[status], "ahead"]);
      expect(shown.untieStart).toEqual({ targetDate: "2027-01-15", status: "not_started" });
    }
    // The day of the work is still ahead; the day after, it is the past, in gray, and nothing is called overdue.
    expect(await view(id, "2027-01-15")).toMatchObject({ state: "ahead", lateWords: null });
    expect(await view(id, "2027-01-16")).toMatchObject({ state: "past", lateWords: null });
    await setQuoteStatus(kale, quote, "approved");
    expect(await view(id, "2027-01-16")).toMatchObject({ state: "past", statusWords: "Approved" });
    await setQuoteStatus(kale, quote, "requested");
  });

  it("changing the quote's work date moves the milestone tied to it", async () => {
    const id = await idOf("Lot striped");
    const before = await row(id);
    const seen = (await asSystem((db) => loadQuote(db, quote)))!.updatedAt.toISOString();
    await tick();
    await editQuote(casey, quote, quoteForm({ workDate: "2027-02-08" }), seen);
    expect(await view(id)).toMatchObject({ date: "2027-02-08", state: "ahead" });
    // One record per fact: the milestone stores no date, and was not changed.
    expect(await row(id)).toEqual(before);
    await tick();
    await editQuote(casey, quote, quoteForm({ workDate: "" }), (await asSystem((db) => loadQuote(db, quote)))!.updatedAt.toISOString());
    expect(await view(id)).toMatchObject({ date: null, state: "no_date", statusWords: "Requested", untieStart: { targetDate: null, status: "not_started" } });
    await tick();
    await editQuote(casey, quote, quoteForm(), (await asSystem((db) => loadQuote(db, quote)))!.updatedAt.toISOString());
    expect((await view(id)).date).toBe("2027-01-15");
  });

  it("when the tied record is removed the milestone says so and shows no date; restored, it is back", async () => {
    const byTodo = await idOf("Electrician booked");
    const byOrder = await idOf("Plants ordered");
    const byQuote = await idOf("Lot striped");
    await removeTodo(kale, todo);
    await removeOrder(kale, order);
    await removeQuote(kale, quote);
    try {
      expect(await view(byTodo)).toMatchObject({
        tie: { kind: "todo", id: todo, label: "Call the electrician (removed)", removed: true },
        tieWords: 'It is tied to the to-do "Call the electrician", which has been removed, so it has no date.',
        date: null,
        statusWords: null,
        state: "no_date",
        lateWords: null,
        untieStart: { targetDate: null, status: "not_started" },
      });
      expect(await view(byOrder)).toMatchObject({
        tie: { label: "Spring annuals (Sam, Red River Roasters) (removed)", removed: true },
        tieWords: 'It is tied to the order deadline "Spring annuals" (Sam, Red River Roasters), which has been removed, so it has no date.',
        date: null,
        state: "no_date",
      });
      expect(await view(byQuote, "2027-06-01")).toMatchObject({
        tie: { label: "Parking lot striping (Prairie Sign Works) (removed)", removed: true },
        tieWords: 'It is tied to the quote "Parking lot striping" (Prairie Sign Works), which has been removed, so it has no date.',
        date: null,
        statusWords: null,
        state: "no_date",
      });
      // A record that was finished and then removed no longer makes its milestone done: there is nothing to go by.
      await asSystem((db) => db.update(todos).set({ status: "done" }).where(eq(todos.id, todo)));
      await asSystem((db) => db.update(orderDeadlines).set({ status: "confirmed" }).where(eq(orderDeadlines.id, order)));
      expect(await view(byTodo)).toMatchObject({ state: "no_date", statusWords: null, date: null });
      expect(await view(byOrder)).toMatchObject({ state: "no_date", statusWords: null, date: null });
      await asSystem((db) => db.update(todos).set({ status: "open" }).where(eq(todos.id, todo)));
      await asSystem((db) => db.update(orderDeadlines).set({ status: "not_started" }).where(eq(orderDeadlines.id, order)));
    } finally {
      await restoreTodo(kale, todo);
      await restoreOrder(kale, order);
      await restoreQuote(kale, quote);
    }
    expect(await view(byTodo)).toMatchObject({ tie: { label: "Call the electrician", removed: false }, date: "2026-12-05", state: "ahead" });
    expect(await view(byQuote)).toMatchObject({ date: "2027-01-15", statusWords: "Requested" });
  });

  it("a record's page can name the milestones tied to it", async () => {
    expect(await asSystem((db) => milestonesTiedTo(db, "quote", quote))).toEqual([{ id: await idOf("Lot striped"), name: "Lot striped" }]);
    expect(await asSystem((db) => milestonesTiedTo(db, "todo", todo))).toEqual([{ id: await idOf("Electrician booked"), name: "Electrician booked" }]);
    expect(await asSystem((db) => milestonesTiedTo(db, "order", order))).toEqual([{ id: await idOf("Plants ordered"), name: "Plants ordered" }]);
    // Two milestones can be tied to one record, and are named in the order they were added; a removed one is not named.
    const second = await addMilestone(kale, form({ name: "Arrows painted", tiedTo: tieValue("quote", quote) }));
    expect((await asSystem((db) => milestonesTiedTo(db, "quote", quote))).map((milestone) => milestone.name)).toEqual(["Lot striped", "Arrows painted"]);
    await removeMilestone(kale, second.id);
    expect((await asSystem((db) => milestonesTiedTo(db, "quote", quote))).map((milestone) => milestone.name)).toEqual(["Lot striped"]);
    // A quote's id finds nothing among the to-do ties.
    expect(await asSystem((db) => milestonesTiedTo(db, "todo", quote))).toEqual([]);
    expect(await asSystem((db) => milestonesTiedTo(db, "todo", "not-an-id"))).toEqual([]);
    expect([tiedRecordPath("todo", todo), tiedRecordPath("order", order), tiedRecordPath("quote", quote)]).toEqual([`/todo/${todo}`, `/orders/${order}`, `/quotes/${quote}`]);
  });
});

describe("the list of milestones", () => {
  // Not removed so far: Signs are up (Feb 1, 2027), Lease signed (Oct 1, done), Greenhouse frame (Dec 20, in progress),
  // Lot striped (quote, Jan 15, 2027), Electrician booked (to-do, Dec 5), Plants ordered (order, Dec 10).

  it("is in date order, past ones included, and an Advisor reads it", async () => {
    const list = await asSystem((db) => listMilestones(db, TODAY));
    expect(list.map((milestone) => [milestone.name, milestone.date, milestone.state])).toEqual([
      ["Lease signed", "2026-10-01", "done"],
      ["Electrician booked", "2026-12-05", "ahead"],
      ["Plants ordered", "2026-12-10", "ahead"],
      ["Greenhouse frame", "2026-12-20", "ahead"],
      ["Lot striped", "2027-01-15", "ahead"],
      ["Signs are up", "2027-02-01", "ahead"],
    ]);
    expect((await asUser(karen.id, (tx) => listMilestones(tx, TODAY))).map((milestone) => milestone.name)).toEqual(list.map((milestone) => milestone.name));
    // Milestones on the same day stand in the order they were added, whatever their names.
    const later = await addMilestone(kale, form({ name: "Aisle signs hung", targetDate: "2026-12-20", now: at(40) }));
    const earlier = await addMilestone(kale, form({ name: "Zinnia bench built", targetDate: "2026-12-20", now: at(1.5) }));
    const sameDay = (await asSystem((db) => listMilestones(db, TODAY))).filter((milestone) => milestone.date === "2026-12-20").map((milestone) => milestone.name);
    expect(sameDay).toEqual(["Zinnia bench built", "Greenhouse frame", "Aisle signs hung"]);
    await removeMilestone(kale, later.id);
    await removeMilestone(kale, earlier.id);
  });

  it("what is still to come leaves out what is done or past, puts what is overdue first and what has no date last", async () => {
    const ahead = async (today: string, limit?: number) => {
      const { rows, more } = await asSystem((db) => listMilestonesAhead(db, today, limit));
      return { names: rows.map((milestone) => `${milestone.name}: ${milestone.state}`), more };
    };
    expect(await ahead(TODAY)).toEqual({
      names: ["Electrician booked: ahead", "Plants ordered: ahead", "Greenhouse frame: ahead", "Lot striped: ahead", "Signs are up: ahead"],
      more: false,
    });
    // In late January: three are overdue; the quote's milestone has become the past and is left out.
    expect(await ahead("2027-01-20")).toEqual({
      names: ["Electrician booked: overdue", "Plants ordered: overdue", "Greenhouse frame: overdue", "Signs are up: ahead"],
      more: false,
    });
    expect(await ahead(TODAY, 2)).toEqual({ names: ["Electrician booked: ahead", "Plants ordered: ahead"], more: true });
    // A milestone whose record has no date is not done: it stands last.
    const undated = (await addTodo(kale, { title: "Pick a grand opening band" })).id;
    const waiting = await addMilestone(kale, form({ name: "Band booked", tiedTo: tieValue("todo", undated) }));
    expect((await ahead(TODAY)).names.at(-1)).toBe("Band booked: no_date");
    expect((await asSystem((db) => listMilestones(db, TODAY))).at(-1)).toMatchObject({ name: "Band booked", date: null });
    await removeMilestone(kale, waiting.id);
  });

  it("the Tied to box offers what is still ahead: to-dos not done, order deadlines not Confirmed, quotes not Declined", async () => {
    const doneTodo = (await addTodo(kale, { title: "A finished to-do", status: "done" })).id;
    const confirmed = (await addOrder(kale, { vendorId: signs, what: "A confirmed order", dueDate: "2026-12-01", status: "confirmed", businessTag: "" })).id;
    const declined = (await addQuote(kale, quoteForm({ project: "A declined quote", status: "declined" }))).id;
    const groups = await asSystem((db) => listTieChoices(db));
    expect(groups.map((group) => [group.kind, group.heading])).toEqual([
      ["todo", "To-dos"],
      ["order", "Order deadlines"],
      ["quote", "Quotes"],
    ]);
    expect(groups[0].choices).toEqual([
      { value: `todo:${todo}`, label: "Call the electrician" },
      { value: expect.stringMatching(/^todo:/), label: "Pick a grand opening band" },
    ]);
    expect(groups[1].choices).toEqual([{ value: `order:${order}`, label: "Spring annuals (Sam, Red River Roasters)" }]);
    expect(groups[2].choices).toEqual([{ value: `quote:${quote}`, label: "Parking lot striping (Prairie Sign Works)" }]);
    // What is not offered can still be tied when the form sends it (it was offered when the page was drawn): it is there, and not removed.
    const late = await addMilestone(kale, form({ name: "Tied to what is finished", tiedTo: tieValue("todo", doneTodo) }));
    expect(await view(late.id)).toMatchObject({ state: "done", statusWords: "Done", date: null });
    const byConfirmed = await addMilestone(kale, form({ name: "Tied to what is confirmed", tiedTo: tieValue("order", confirmed) }));
    expect(await view(byConfirmed.id)).toMatchObject({ state: "done", statusWords: "Confirmed" });
    const byDeclined = await addMilestone(kale, form({ name: "Tied to what was declined", tiedTo: tieValue("quote", declined) }));
    expect(await view(byDeclined.id)).toMatchObject({ state: "ahead", statusWords: "Declined" });
    for (const { id } of [late, byConfirmed, byDeclined]) await removeMilestone(kale, id);
  });
});

describe("setting the status of a milestone", () => {
  const idOf = async (name: string) => (await asSystem((db) => db.select().from(milestones).where(eq(milestones.name, name))))[0].id;

  it("records who set it and when, with a line of its own in the activity log; a press that changes nothing is quietly accepted", async () => {
    const id = await idOf("Signs are up");
    const before = await row(id);
    await setMilestoneStatus(casey, id, "in_progress");
    const after = await row(id);
    expect(after).toMatchObject({ status: "in_progress", statusBy: casey.id, updatedBy: casey.id, createdBy: kale.id });
    expect(after.statusAt!.getTime()).toBeGreaterThan(before.statusAt!.getTime());
    expect(Math.abs(after.statusAt!.getTime() - Date.now())).toBeLessThan(60_000);
    const now = await view(id);
    expect(now).toMatchObject({ statusWords: "In progress", statusByName: "Casey" });
    expect(statusSetLine(now, now.history)).toMatch(/^Status set by Casey, [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/);
    await setMilestoneStatus(kale, id, "in_progress");
    expect(await row(id)).toEqual(after);
    await setMilestoneStatus(kale, id, "done");
    await setMilestoneStatus(kale, id, "not_started");
    expect((await logOf(id)).slice(1).map((entry) => [entry.action, entry.summary, entry.data])).toEqual([
      ["milestone.status_set", 'Set the milestone "Signs are up" to In progress', { from: "not_started", to: "in_progress" }],
      ["milestone.status_set", 'Set the milestone "Signs are up" to Done', { from: "in_progress", to: "done" }],
      ["milestone.status_set", 'Set the milestone "Signs are up" to Not started', { from: "done", to: "not_started" }],
    ]);
  });

  it("a milestone that is tied has no status of its own: the press says where its status comes from", async () => {
    await expect(setMilestoneStatus(kale, await idOf("Electrician booked"), "done")).rejects.toThrow("This milestone takes its status from the to-do it is tied to. Change it there.");
    await expect(setMilestoneStatus(kale, await idOf("Plants ordered"), "done")).rejects.toThrow("This milestone takes its status from the order deadline it is tied to. Change it there.");
    await expect(setMilestoneStatus(kale, await idOf("Lot striped"), "done")).rejects.toThrow("This milestone takes its status from the quote it is tied to. Change it there.");
    expect(await row(await idOf("Lot striped"))).toMatchObject({ status: null, statusAt: null, statusBy: null });
  });

  it("is refused for a status that does not exist, a record that is not there or was removed, and anyone but an Owner", async () => {
    const id = await idOf("Signs are up");
    await expect(setMilestoneStatus(kale, id, "finished")).rejects.toThrow("Choose Not started, In progress or Done.");
    await expect(setMilestoneStatus(kale, id, null)).rejects.toThrow("Choose Not started, In progress or Done.");
    await expect(setMilestoneStatus(kale, NO_SUCH_ID, "done")).rejects.toThrow("That milestone could not be found. Reload the page and try again.");
    await expect(setMilestoneStatus(kale, "not-an-id", "done")).rejects.toThrow("That milestone could not be found. Reload the page and try again.");
    await expect(setMilestoneStatus(karen, id, "done")).rejects.toThrow(DENIED);
    await removeMilestone(kale, id);
    await expect(setMilestoneStatus(kale, id, "done")).rejects.toThrow("That milestone was removed. Restore it first.");
    await restoreMilestone(kale, id);
    expect((await view(id)).status).toBe("not_started");
  });
});

describe("changing a milestone", () => {
  let id: string;
  const current = (fields: Partial<MilestoneInput> = {}) => form({ name: "Signs are up", assignedTo: casey.id, tiedTo: "", targetDate: "2027-02-01", status: "not_started", ...fields });

  beforeAll(async () => {
    id = (await asSystem((db) => db.select().from(milestones).where(eq(milestones.name, "Signs are up"))))[0].id;
  });

  it("saves what changed and says which fields in the activity log", async () => {
    await tick();
    expect(await editMilestone(casey, id, current({ name: "Road signs are up", assignedTo: kale.id, targetDate: "2027-02-08" }), await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ name: "Road signs are up", assignedTo: { id: kale.id, name: "Kale" }, date: "2027-02-08", targetDate: "2027-02-08", status: "not_started" });
    expect(await row(id)).toMatchObject({ createdBy: kale.id, updatedBy: casey.id });
    const last = (await logOf(id)).at(-1)!;
    expect(last).toMatchObject({ action: "milestone.changed", userId: casey.id });
    expect(last.summary).toBe('Changed the milestone "Road signs are up": name, assigned to, target date');
    expect(last.data).toEqual({
      changes: { name: { from: "Signs are up", to: "Road signs are up" }, assignedTo: { from: casey.id, to: kale.id }, targetDate: { from: "2027-02-01", to: "2027-02-08" } },
    });
    await tick();
    await editMilestone(casey, id, current({ assignedTo: "" }), await seenOf(id));
    expect(await view(id)).toMatchObject({ name: "Signs are up", assignedTo: null, date: "2027-02-01" });
    await tick();
    await editMilestone(casey, id, current(), await seenOf(id));
  });

  it("a change of its own status from the form gets a line of its own, and the database stamps who set it", async () => {
    await tick();
    const lines = (await logOf(id)).length;
    await editMilestone(casey, id, current({ status: "in_progress", targetDate: "2027-02-03" }), await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "in_progress", statusByName: "Casey", date: "2027-02-03" });
    expect((await logOf(id)).slice(lines).map((entry) => [entry.action, entry.summary])).toEqual([
      ["milestone.changed", 'Changed the milestone "Signs are up": target date'],
      ["milestone.status_set", 'Set the milestone "Signs are up" to In progress'],
    ]);
    await tick();
    await editMilestone(kale, id, current({ status: "done", targetDate: "2027-02-03" }), await seenOf(id));
    expect((await logOf(id)).slice(lines + 2).map((entry) => [entry.summary, entry.data])).toEqual([['Set the milestone "Signs are up" to Done', { from: "in_progress", to: "done" }]]);
    await tick();
    await editMilestone(kale, id, current(), await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "not_started", statusByName: "Kale", date: "2027-02-01" });
  });

  it("saving exactly what is stored changes nothing; a form that leaves the status out leaves it alone", async () => {
    const before = await row(id);
    expect(await editMilestone(kale, id, current(), await seenOf(id))).toEqual({ changed: false });
    expect(await editMilestone(kale, id, current({ name: " Signs  are up " }), await seenOf(id))).toEqual({ changed: false });
    // A second press that arrives after the first went through.
    expect(await editMilestone(kale, id, current(), before.createdAt.toISOString())).toEqual({ changed: false });
    const bare = { ...current() };
    delete bare.status;
    expect(await editMilestone(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    expect(await row(id)).toEqual(before);
    // Left out means "as it is", whatever it is: not "back to Not started".
    await setMilestoneStatus(casey, id, "in_progress");
    expect(await editMilestone(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    await tick();
    expect(await editMilestone(kale, id, { ...bare, targetDate: "2027-02-05" }, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ status: "in_progress", statusByName: "Casey", date: "2027-02-05" });
    await tick();
    await editMilestone(kale, id, current(), await seenOf(id));
  });

  it("tying it to a record clears its own date and status, with a line of its own; the date and status sent along are not read", async () => {
    await tick();
    const lines = (await logOf(id)).length;
    expect(await editMilestone(casey, id, current({ tiedTo: tieValue("quote", quote), targetDate: "2027-02-01", status: "done" }), await seenOf(id))).toEqual({ changed: true });
    expect(await row(id)).toMatchObject({ tiedQuoteId: quote, tiedTodoId: null, tiedOrderId: null, targetDate: null, status: null, statusAt: null, statusBy: null, updatedBy: casey.id });
    expect(await view(id)).toMatchObject({ tie: { kind: "quote", id: quote }, date: "2027-01-15", statusWords: "Requested", targetDate: null, status: null });
    expect((await logOf(id)).slice(lines).map((entry) => [entry.action, entry.summary, entry.data])).toEqual([
      [
        "milestone.tied",
        'Tied the milestone "Signs are up" to the quote "Parking lot striping" (Prairie Sign Works)',
        { from: null, to: { kind: "quote", id: quote }, hadTargetDate: "2027-02-01", hadStatus: "not_started" },
      ],
    ]);
    // Saving the form of a tied milestone again changes nothing, whatever stands in the boxes it no longer shows.
    expect(await editMilestone(kale, id, current({ tiedTo: tieValue("quote", quote), targetDate: "", status: "in_progress" }), await seenOf(id))).toEqual({ changed: false });
    expect(await editMilestone(kale, id, { name: "Signs are up", assignedTo: casey.id, tiedTo: tieValue("quote", quote) }, await seenOf(id))).toEqual({ changed: false });
  });

  it("the tie can be moved to another record, and a name changed in the same save", async () => {
    await tick();
    const lines = (await logOf(id)).length;
    await editMilestone(kale, id, current({ name: "Signs ordered", tiedTo: tieValue("order", order) }), await seenOf(id));
    expect(await row(id)).toMatchObject({ tiedOrderId: order, tiedQuoteId: null, tiedTodoId: null, targetDate: null, status: null });
    expect(await view(id)).toMatchObject({ name: "Signs ordered", tie: { kind: "order", id: order }, date: "2026-12-10", statusWords: "Not started" });
    expect((await logOf(id)).slice(lines).map((entry) => [entry.action, entry.summary, entry.data])).toEqual([
      ["milestone.changed", 'Changed the milestone "Signs ordered": name', { changes: { name: { from: "Signs are up", to: "Signs ordered" } } }],
      [
        "milestone.tied",
        'Tied the milestone "Signs ordered" to the order deadline "Spring annuals" (Sam, Red River Roasters)',
        { from: { kind: "quote", id: quote }, to: { kind: "order", id: order } },
      ],
    ]);
    await tick();
    await editMilestone(kale, id, current({ tiedTo: tieValue("todo", todo) }), await seenOf(id));
    expect(await view(id)).toMatchObject({ name: "Signs are up", tie: { kind: "todo", id: todo }, date: "2026-12-05" });
  });

  it("untying asks for a date again, and gives it a status of its own, stamped with who untied it", async () => {
    // The form starts the two boxes from the record's values; the date is required again.
    expect((await view(id)).untieStart).toEqual({ targetDate: "2026-12-05", status: "not_started" });
    await expect(editMilestone(kale, id, current({ tiedTo: "", targetDate: "" }), await seenOf(id))).rejects.toThrow('Choose a date for "Target date".');
    expect((await row(id)).tiedTodoId).toBe(todo);
    await tick();
    const lines = (await logOf(id)).length;
    await editMilestone(casey, id, current({ tiedTo: "", targetDate: "2026-12-07", status: "in_progress" }), await seenOf(id));
    const untied = await row(id);
    expect(untied).toMatchObject({ tiedTodoId: null, tiedOrderId: null, tiedQuoteId: null, targetDate: "2026-12-07", status: "in_progress", statusBy: casey.id });
    expect(Math.abs(untied.statusAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ tie: null, tieWords: null, date: "2026-12-07", statusWords: "In progress", untieStart: null });
    expect((await logOf(id)).slice(lines).map((entry) => [entry.action, entry.summary, entry.data])).toEqual([
      ["milestone.untied", 'Untied the milestone "Signs are up" from the to-do "Call the electrician"', { from: { kind: "todo", id: todo }, targetDate: "2026-12-07", status: "in_progress" }],
    ]);
    // Untied with the status left out, it starts Not started.
    await tick();
    await editMilestone(kale, id, current({ tiedTo: tieValue("todo", todo) }), await seenOf(id));
    await tick();
    const bare = { ...current({ tiedTo: "", targetDate: "2027-02-01" }) };
    delete bare.status;
    await editMilestone(kale, id, bare, await seenOf(id));
    expect(await view(id)).toMatchObject({ tie: null, status: "not_started", date: "2027-02-01" });
  });

  it("is refused when someone else changed it while the form was open, then goes through", async () => {
    const kaleSaw = await seenOf(id);
    await tick();
    await setMilestoneStatus(casey, id, "in_progress");
    const kaleForm = current({ targetDate: "2027-02-10" });
    await expect(editMilestone(kale, id, kaleForm, kaleSaw)).rejects.toThrow(
      "Casey changed this milestone while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect(await view(id)).toMatchObject({ date: "2027-02-01", status: "in_progress" });
    await tick();
    await setMilestoneStatus(kale, id, "done");
    await expect(editMilestone(kale, id, kaleForm, kaleSaw)).rejects.toThrow("You changed this milestone somewhere else while you had it open here.");
    await tick();
    expect(await editMilestone(kale, id, kaleForm, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ date: "2027-02-10", status: "not_started", statusByName: "Kale" });
    await tick();
    await editMilestone(kale, id, current(), await seenOf(id));
  });

  it("a tie that has not changed is kept, also after its record was removed; only a new pick has to be there and not removed", async () => {
    const other = (await addTodo(kale, { title: "Order sign posts", dueDate: "2026-12-15" })).id;
    await tick();
    await editMilestone(kale, id, current({ tiedTo: tieValue("todo", other) }), await seenOf(id));
    await removeTodo(casey, other);
    expect((await view(id)).tie).toMatchObject({ id: other, label: "Order sign posts (removed)", removed: true });
    // Saving another field leaves the tie where it is.
    await tick();
    expect(await editMilestone(kale, id, current({ name: "Sign posts are in", tiedTo: tieValue("todo", other) }), await seenOf(id))).toEqual({ changed: true });
    expect(await row(id)).toMatchObject({ name: "Sign posts are in", tiedTodoId: other });
    expect((await logOf(id)).at(-1)!.summary).toBe('Changed the milestone "Sign posts are in": name');
    // Moving it to another removed record is refused, and nothing is saved.
    const dropped = (await addTodo(kale, { title: "Another dropped idea" })).id;
    await removeTodo(kale, dropped);
    await expect(editMilestone(kale, id, current({ tiedTo: tieValue("todo", dropped) }), await seenOf(id))).rejects.toThrow(
      'The to-do "Another dropped idea" has been removed, so a milestone can\'t be tied to it. Choose another one, or "Nothing (it has its own date and status)".',
    );
    await expect(editMilestone(kale, id, current({ tiedTo: tieValue("order", NO_SUCH_ID) }), await seenOf(id))).rejects.toThrow("That order deadline could not be found.");
    expect(await row(id)).toMatchObject({ name: "Sign posts are in", tiedTodoId: other });
    // It can be untied from the removed record, which is still named in the log.
    await tick();
    await editMilestone(kale, id, current(), await seenOf(id));
    expect((await logOf(id)).at(-1)!.summary).toBe('Untied the milestone "Signs are up" from the to-do "Order sign posts"');
    expect(await view(id)).toMatchObject({ tie: null, date: "2027-02-01", status: "not_started" });
  });

  it("a person who has not changed is kept, also after they stopped being offered; only a new pick has to be on offer", async () => {
    const helper = await insertUser("Hal", "hal@example.com", "owner");
    await tick();
    await editMilestone(kale, id, current({ assignedTo: helper.id }), await seenOf(id));
    await removeUser(kale, helper.id);
    expect((await view(id)).assignedTo).toEqual({ id: helper.id, name: "Hal" });
    await tick();
    expect(await editMilestone(kale, id, current({ assignedTo: helper.id, targetDate: "2027-02-02" }), await seenOf(id))).toEqual({ changed: true });
    expect((await row(id)).assignedTo).toBe(helper.id);
    await expect(editMilestone(kale, id, current({ assignedTo: karen.id }), await seenOf(id))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    await tick();
    await editMilestone(kale, id, current(), await seenOf(id));
    await expect(editMilestone(kale, id, current({ assignedTo: helper.id }), await seenOf(id))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    expect((await view(id)).assignedTo).toEqual({ id: casey.id, name: "Casey" });
  });

  it("is refused in its own sentence when it was removed meanwhile, cannot be found, or the form cannot be read", async () => {
    const saw = await seenOf(id);
    await tick();
    await removeMilestone(casey, id);
    await expect(editMilestone(kale, id, current({ name: "Signs" }), saw)).rejects.toThrow(
      "Casey removed this milestone while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    await restoreMilestone(casey, id);
    const GONE = "That milestone could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.";
    await expect(editMilestone(kale, NO_SUCH_ID, current(), saw)).rejects.toThrow(GONE);
    await expect(editMilestone(kale, "not-an-id", current(), saw)).rejects.toThrow(GONE);
    await expect(editMilestone(kale, id, current({ name: "Signs" }), "yesterday")).rejects.toThrow(FORM_UNREADABLE);
    await expect(editMilestone(kale, id, current({ name: "" }), await seenOf(id))).rejects.toThrow('Fill in "Name" before saving.');
    await expect(editMilestone(kale, id, current({ status: "finished" }), await seenOf(id))).rejects.toThrow("Choose Not started, In progress or Done.");
    await expect(editMilestone(kale, id, current({ tiedTo: "quote" }), await seenOf(id))).rejects.toThrow(FORM_UNREADABLE);
    await expect(editMilestone(karen, id, current(), await seenOf(id))).rejects.toThrow(DENIED);
    expect((await view(id)).name).toBe("Signs are up");
  });
});

describe("a change to a milestone that the database does not make", () => {
  it("is never recorded as made: not saved, not logged, and the person is told", async () => {
    const { id } = await addMilestone(kale, form({ name: "Not changed by the database", now: at(40) }));
    const removed = await addMilestone(kale, form({ name: "Stays removed", now: at(41) }));
    await removeMilestone(kale, removed.id);
    await asSystem((db) => db.execute(sql`create function skip_for_this_test() returns trigger language plpgsql as $$ begin return null; end $$`));
    await asSystem((db) => db.execute(sql`create trigger skip_for_this_test before update on milestones for each row execute function skip_for_this_test()`));
    try {
      await expect(editMilestone(kale, id, form({ name: "Changed after all" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(editMilestone(kale, id, form({ name: "Not changed by the database", status: "done" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(editMilestone(kale, id, form({ name: "Not changed by the database", tiedTo: tieValue("todo", todo) }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setMilestoneStatus(kale, id, "in_progress")).rejects.toThrow(DENIED);
      await expect(removeMilestone(kale, id)).rejects.toThrow(DENIED);
      await expect(restoreMilestone(kale, removed.id)).rejects.toThrow(DENIED);
    } finally {
      await asSystem((db) => db.execute(sql`drop trigger skip_for_this_test on milestones`));
      await asSystem((db) => db.execute(sql`drop function skip_for_this_test()`));
    }
    expect(await view(id)).toMatchObject({ name: "Not changed by the database", status: "not_started", tie: null, removedAt: null });
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["milestone.added"]);
    expect((await logOf(removed.id)).map((entry) => entry.action)).toEqual(["milestone.added", "milestone.removed"]);
    expect(await editMilestone(kale, id, form({ name: "Changed after all" }), await seenOf(id))).toEqual({ changed: true });
    await removeMilestone(kale, id);
  });
});

describe("removing a milestone", () => {
  it("hides it from the timeline without deleting anything, and restoring brings it back", async () => {
    const { id } = await addMilestone(kale, form({ name: "Gift cards printed", tiedTo: tieValue("quote", quote) }));
    await removeMilestone(casey, id);
    expect((await asSystem((db) => listMilestones(db, TODAY))).map((milestone) => milestone.name)).not.toContain("Gift cards printed");
    expect((await asSystem((db) => listMilestonesAhead(db, TODAY))).rows.map((milestone) => milestone.name)).not.toContain("Gift cards printed");
    expect((await asSystem((db) => milestonesTiedTo(db, "quote", quote))).map((milestone) => milestone.name)).not.toContain("Gift cards printed");
    const removed = await row(id);
    expect(removed).toMatchObject({ name: "Gift cards printed", removedBy: casey.id, updatedBy: casey.id, tiedQuoteId: quote });
    expect(Math.abs(removed.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ name: "Gift cards printed", removedByName: "Casey", date: "2027-01-15" });
    const fold = await asSystem((db) => listRemovedMilestones(db, TODAY));
    expect(fold.map((milestone) => milestone.name).slice(0, 3)).toEqual(["Gift cards printed", "Changed after all", "Stays removed"]);
    expect((await asSystem((db) => listRemovedMilestones(db, TODAY, 2))).map((milestone) => milestone.name)).toEqual(["Gift cards printed", "Changed after all"]);
    await removeMilestone(kale, id);
    expect((await row(id)).removedBy).toBe(casey.id);

    await restoreMilestone(kale, id);
    await restoreMilestone(kale, id);
    expect(await view(id)).toMatchObject({ name: "Gift cards printed", tie: { kind: "quote", id: quote }, removedAt: null, removedByName: null });
    expect((await asSystem((db) => listMilestones(db, TODAY))).map((milestone) => milestone.name)).toContain("Gift cards printed");
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["milestone.added", 'Added the milestone "Gift cards printed", tied to the quote "Parking lot striping" (Prairie Sign Works)', kale.id],
      ["milestone.removed", 'Removed the milestone "Gift cards printed"', casey.id],
      ["milestone.restored", 'Restored the milestone "Gift cards printed"', kale.id],
    ]);
    expect(milestonePath(id)).toBe(`/timeline/${id}`);
  });

  it("is for Owners only, and a record that is not there cannot be removed, restored or read", async () => {
    const id = (await asSystem((db) => db.select().from(milestones).where(eq(milestones.name, "Gift cards printed"))))[0].id;
    await expect(removeMilestone(karen, id)).rejects.toThrow(DENIED);
    await expect(restoreMilestone(karen, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).toBeNull();
    for (const bad of [NO_SUCH_ID, "not-an-id"]) {
      await expect(removeMilestone(kale, bad)).rejects.toThrow("That milestone could not be found. Reload the page and try again.");
      await expect(restoreMilestone(kale, bad)).rejects.toThrow("That milestone could not be found. Reload the page and try again.");
      expect(await asSystem((db) => loadMilestone(db, bad, TODAY))).toBeNull();
    }
  });
});
