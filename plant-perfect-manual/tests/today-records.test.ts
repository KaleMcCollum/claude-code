import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { addMilestone, removeMilestone, setMilestoneStatus, tieValue } from "@/lib/milestones";
import { addOrder, listOrdersDue, removeOrder, setOrderStatus } from "@/lib/orders";
import type { Actor } from "@/lib/permissions";
import { addQuote, listQuoteFollowUps, removeQuote, setQuoteStatus } from "@/lib/quotes";
import { SOLO_FLAG_DAYS } from "@/lib/proposals";
import { COMING_UP_DAYS, COMING_UP_KIND_WORDS, type ComingUpRow, countdown, loadComingUp, loadToday, loadTodayTodos } from "@/lib/today";
import { addTodo, removeTodo, setTodoStatus, tickTodo } from "@/lib/todos";
import { changeUserRole, removeUser } from "@/lib/users";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * The two blocks Today has for operations records, directly under the
 * countdown: "To-dos" (not done, due today or earlier, by person) and
 * "Coming up" (the next 14 days plus what is overdue: order deadlines,
 * quotes to follow up, milestones). Everything is made up.
 */

const TODAY = "2026-11-30";
/** Noon in US Central time on that day. */
const NOW = new Date("2026-11-30T18:00:00Z");
const todos = (today: string = TODAY, limit?: number) => asSystem((db) => loadTodayTodos(db, today, limit));
const comingUp = (today: string = TODAY, limit?: number) => asSystem((db) => loadComingUp(db, today, limit));
/** One row as a short line. */
const said = (row: ComingUpRow) =>
  [row.dateWords, row.kindWords, row.title, row.vendor ? `(${row.vendor})` : null, row.lateWords ? `[${row.lateWords}]` : null, row.milestoneWords].filter(Boolean).join(" ");

let kale: Actor;
let casey: Actor;
let karen: Actor;
let vendor: string;
const order = (what: string, dueDate: string, status?: string) => addOrder(kale, { vendorId: vendor, what, dueDate, status, businessTag: "" });
const quote = (project: string, validUntil: string, fields: Record<string, unknown> = {}) =>
  addQuote(kale, { project, vendorId: vendor, amount: "", receivedOn: "", validUntil, workDate: "", businessTag: "both", sectionId: "", ...fields });
const own = (name: string, targetDate: string, status = "not_started") => addMilestone(kale, { name, assignedTo: "", tiedTo: "", targetDate, status });
const tied = (name: string, tiedTo: string) => addMilestone(kale, { name, assignedTo: "", tiedTo });

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  vendor = (await addVendor(kale, { name: "Sam", company: "Red River Roasters", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
});

describe("the countdown to opening day", () => {
  it("is one sentence, the same on Today and on the timeline page", () => {
    expect(countdown(111)).toBe("111 days until opening");
    expect(countdown(2)).toBe("2 days until opening");
    expect(countdown(1)).toBe("1 day until opening");
    expect(countdown(0)).toBe("Opening day is today");
    expect(countdown(-1)).toBe("Opened 1 day ago");
    expect(countdown(-12)).toBe("Opened 12 days ago");
  });
});

describe("Today with no records", () => {
  it("has both blocks, empty", async () => {
    expect(await todos()).toEqual({ count: 0, groups: [], more: false });
    expect(await comingUp()).toEqual({ days: 14, rows: [], more: false });
    const today = await loadToday(kale, NOW);
    expect(today.todayKey).toBe(TODAY);
    expect(today.todos).toEqual({ count: 0, groups: [], more: false });
    expect(today.comingUp).toEqual({ days: 14, rows: [], more: false });
    // The 14 days are a constant, like the 14 days of a one-person decision: not a setting.
    expect([COMING_UP_DAYS, SOLO_FLAG_DAYS]).toEqual([14, 14]);
    expect(COMING_UP_KIND_WORDS).toEqual({ order: "Order by", quote: "Quote valid until", milestone: "Milestone" });
  });
});

describe("To-dos on Today", () => {
  it("shows what is not done and due today or earlier, one group per person who has something, then Unassigned", async () => {
    await addTodo(kale, { title: "Kale, due today", dueDate: TODAY, assignedTo: kale.id });
    await addTodo(kale, { title: "Kale, long overdue", dueDate: "2026-11-10", assignedTo: kale.id });
    await addTodo(kale, { title: "Casey, overdue", dueDate: "2026-11-25", assignedTo: casey.id });
    await addTodo(kale, { title: "Nobody's, overdue", dueDate: "2026-11-28" });
    await addTodo(kale, { title: "Nobody's, overdue and urgent", dueDate: "2026-11-28", priority: "high" });
    // Not on Today: due tomorrow, no due date, done, removed.
    await addTodo(kale, { title: "Due tomorrow", dueDate: "2026-12-01", assignedTo: kale.id });
    await addTodo(kale, { title: "No due date", assignedTo: kale.id });
    await addTodo(kale, { title: "Done already", dueDate: "2026-11-20", assignedTo: casey.id, status: "done" });
    const removed = await addTodo(kale, { title: "Removed", dueDate: "2026-11-20", assignedTo: casey.id });
    await removeTodo(kale, removed.id);

    const shown = await todos();
    expect(shown.groups.map((group) => [group.heading, group.assignedTo?.id ?? null, group.todos.map((todo) => `${todo.title}${todo.overdue ? " (overdue)" : ""}`)])).toEqual([
      ["Casey", casey.id, ["Casey, overdue (overdue)"]],
      // The longest overdue first, then what is due today.
      ["Kale", kale.id, ["Kale, long overdue (overdue)", "Kale, due today"]],
      // On the same day, High before Normal.
      ["Unassigned", null, ["Nobody's, overdue and urgent (overdue)", "Nobody's, overdue (overdue)"]],
    ]);
    expect(shown.count).toBe(5);
    expect(shown.more).toBe(false);
    // Tomorrow, what was due tomorrow has joined them.
    expect((await todos("2026-12-01")).groups[1].todos.map((todo) => todo.title)).toEqual(["Kale, long overdue", "Kale, due today", "Due tomorrow"]);
    // Before anything was due: nothing.
    expect(await todos("2026-11-01")).toEqual({ count: 0, groups: [], more: false });
  });

  it("a to-do that is ticked leaves Today, and one set to In progress stays", async () => {
    const all = (await todos()).groups.flatMap((group) => group.todos);
    const ticked = all.find((todo) => todo.title === "Casey, overdue")!;
    const started = all.find((todo) => todo.title === "Kale, due today")!;
    await tickTodo(casey, ticked.id, true);
    await setTodoStatus(kale, started.id, "in_progress");
    const shown = await todos();
    // Casey has nothing left: she has no group.
    expect(shown.groups.map((group) => group.heading)).toEqual(["Kale", "Unassigned"]);
    expect(shown.groups[0].todos.map((todo) => [todo.title, todo.status])).toEqual([
      ["Kale, long overdue", "open"],
      ["Kale, due today", "in_progress"],
    ]);
    await tickTodo(casey, ticked.id, false);
    expect((await todos()).groups.map((group) => group.heading)).toEqual(["Casey", "Kale", "Unassigned"]);
  });

  it("someone who was removed or made an Advisor keeps their group", async () => {
    const helper = await insertUser("Abe", "abe@example.com", "owner");
    await addTodo(kale, { title: "Abe's, overdue", dueDate: "2026-11-27", assignedTo: helper.id });
    await changeUserRole(kale, helper.id, "advisor");
    expect((await todos()).groups.map((group) => group.heading)).toEqual(["Abe", "Casey", "Kale", "Unassigned"]);
    await removeUser(kale, helper.id);
    const shown = await todos();
    expect(shown.groups.map((group) => group.heading)).toEqual(["Abe", "Casey", "Kale", "Unassigned"]);
    expect(shown.groups[0]).toMatchObject({ assignedTo: { id: helper.id, name: "Abe" }, todos: [{ title: "Abe's, overdue" }] });
  });

  it("stops at a number of to-dos, the longest overdue kept, and says there are more; an Advisor reads it", async () => {
    const cut = await todos(TODAY, 2);
    expect(cut).toMatchObject({ count: 2, more: true });
    expect(cut.groups.map((group) => [group.heading, group.todos.map((todo) => todo.title)])).toEqual([
      ["Casey", ["Casey, overdue"]],
      ["Kale", ["Kale, long overdue"]],
    ]);
    expect((await todos(TODAY, 6)).more).toBe(false);
    const seen = await asUser(karen.id, (tx) => loadTodayTodos(tx, TODAY));
    expect(seen.count).toBe(6);
    expect((await loadToday(karen, NOW)).todos).toEqual(await todos());
  });
});

describe("Coming up on Today", () => {
  it("lists order deadlines that are Not started: what is overdue and what is due in the next 14 days", async () => {
    await order("Poinsettias", "2026-11-20");
    await order("Spring annuals", "2026-12-10");
    await order("Due on the last day", "2026-12-14");
    // Not shown: a day too far, already Submitted or Confirmed, removed.
    await order("Seed potatoes", "2026-12-15");
    await order("Paper cups", "2026-12-01", "submitted");
    await order("Syrups", "2026-11-15", "confirmed");
    const gone = await order("Removed order", "2026-12-02");
    await removeOrder(kale, gone.id);
    const shown = await comingUp();
    expect(shown.rows.map(said)).toEqual([
      "Nov 20 Order by Poinsettias (Sam, Red River Roasters) [Overdue, was due Nov 20]",
      "Dec 10 Order by Spring annuals (Sam, Red River Roasters)",
      "Dec 14 Order by Due on the last day (Sam, Red River Roasters)",
    ]);
    expect(shown.rows[0]).toMatchObject({ kind: "order", date: "2026-11-20", href: expect.stringMatching(/^\/orders\/[0-9a-f-]{36}$/), milestoneWords: null });
    expect(shown).toMatchObject({ days: 14, more: false });
    // A day later the window has moved on by a day.
    expect((await comingUp("2026-12-01")).rows.map((row) => row.title)).toContain("Seed potatoes");
  });

  it("lists the quotes to follow up: Requested or Received, with a Valid until date in the next 14 days or already passed", async () => {
    await quote("Parking lot striping", "2026-11-25");
    // (Its work date is another day: the row stands at "Valid until".)
    const awning = await quote("Awning", "2026-12-05", { status: "received", workDate: "2026-12-01" });
    // Not shown: Approved, Declined, no Valid until date, a date too far off, removed.
    await quote("Fence", "2026-12-05", { status: "approved" });
    await quote("Gate", "2026-11-20", { status: "declined" });
    await quote("Loading dock door", "");
    await quote("Roof patch", "2026-12-20");
    const gone = await quote("Removed quote", "2026-12-03");
    await removeQuote(kale, gone.id);
    const rows = (await comingUp()).rows.filter((row) => row.kind === "quote");
    expect(rows.map(said)).toEqual([
      "Nov 25 Quote valid until Parking lot striping (Sam, Red River Roasters) [No longer valid, was valid until Nov 25]",
      "Dec 5 Quote valid until Awning (Sam, Red River Roasters)",
    ]);
    expect(rows[1]).toMatchObject({ kind: "quote", id: awning.id, date: "2026-12-05", href: `/quotes/${awning.id}`, lateWords: null });
    // The day it runs out it is not late yet; the day after, it is.
    expect((await comingUp("2026-12-05")).rows.find((row) => row.id === awning.id)!.lateWords).toBeNull();
    expect((await comingUp("2026-12-06")).rows.find((row) => row.id === awning.id)!.lateWords).toBe("No longer valid, was valid until Dec 5");
    // Once it is Approved there is nothing to follow up; Requested again, it is back.
    await setQuoteStatus(kale, awning.id, "approved");
    expect((await comingUp()).rows.map((row) => row.id)).not.toContain(awning.id);
    await setQuoteStatus(kale, awning.id, "requested");
    expect((await comingUp()).rows.map((row) => row.id)).toContain(awning.id);
  });

  it("lists the milestones that are not done; one tied to a quote is never overdue and leaves when its date has passed", async () => {
    const late = await own("Permit filed", "2026-11-18");
    await own("Soil delivered", "2026-12-03", "in_progress");
    // Not shown: done, too far off, removed, no date.
    await own("Lease signed", "2026-11-05", "done");
    await own("Doors open", "2027-03-01");
    const gone = await own("Removed milestone", "2026-12-04");
    await removeMilestone(kale, gone.id);
    const undated = await addTodo(kale, { title: "Pick a grand opening band" });
    await tied("Band booked", tieValue("todo", undated.id));
    // Tied to a to-do that is due in the window: a row of its own, at the to-do's due date.
    const call = await addTodo(kale, { title: "Call the electrician", dueDate: "2026-12-02" });
    await tied("Electrician booked", tieValue("todo", call.id));
    // Tied to quotes: one whose work date is in the window, one whose work date has passed.
    const fixtures = await quote("Shop fixtures", "", { workDate: "2026-12-08" });
    await tied("Fixtures in", tieValue("quote", fixtures.id));
    const wiring = await quote("Patio wiring", "", { workDate: "2026-11-24" });
    await tied("Patio wired", tieValue("quote", wiring.id));

    const rows = (await comingUp()).rows.filter((row) => row.kind === "milestone");
    expect(rows.map(said)).toEqual([
      "Nov 18 Milestone Permit filed [Overdue, was due Nov 18]",
      "Dec 2 Milestone Electrician booked",
      "Dec 3 Milestone Soil delivered",
      "Dec 8 Milestone Fixtures in",
    ]);
    expect(rows[0]).toMatchObject({ kind: "milestone", id: late.id, date: "2026-11-18", href: `/timeline/${late.id}`, vendor: null, milestoneWords: null });
    // The quote's milestone is ahead until its work date, and gone the day after: never overdue.
    expect((await comingUp("2026-12-08")).rows.map((row) => row.title)).toContain("Fixtures in");
    expect((await comingUp("2026-12-09")).rows.map((row) => row.title)).not.toContain("Fixtures in");
    // A milestone that is done leaves the list.
    await setMilestoneStatus(kale, late.id, "done");
    expect((await comingUp()).rows.map((row) => row.title)).not.toContain("Permit filed");
    await setMilestoneStatus(kale, late.id, "not_started");
    // The to-do it is tied to is ticked: so is the milestone.
    await tickTodo(kale, call.id, true);
    expect((await comingUp()).rows.map((row) => row.title)).not.toContain("Electrician booked");
    await tickTodo(kale, call.id, false);
  });

  it("a milestone tied to an order deadline that is in the list is not shown twice: the order's row names it", async () => {
    const before = await comingUp();
    const annuals = before.rows.find((row) => row.title === "Spring annuals")!;
    const first = await tied("Plants ordered", tieValue("order", annuals.id));
    let shown = await comingUp();
    expect(shown.rows.map((row) => row.title)).not.toContain("Plants ordered");
    expect(shown.rows.find((row) => row.id === annuals.id)).toMatchObject({ kind: "order", milestoneWords: "(milestone: Plants ordered)" });
    expect(shown.rows).toHaveLength(before.rows.length);
    // Two milestones on one order deadline are both named, in date order of adding.
    await tied("Greenhouse ready for plants", tieValue("order", annuals.id));
    shown = await comingUp();
    expect(shown.rows.find((row) => row.id === annuals.id)!.milestoneWords).toBe("(milestone: Plants ordered, Greenhouse ready for plants)");
    // Once the order is Submitted its own row is gone; its milestones, not done until it is Confirmed, stand on their own.
    await setOrderStatus(kale, annuals.id, "submitted");
    shown = await comingUp();
    expect(shown.rows.filter((row) => row.date === "2026-12-10").map(said)).toEqual(["Dec 10 Milestone Plants ordered", "Dec 10 Milestone Greenhouse ready for plants"]);
    await setOrderStatus(kale, annuals.id, "confirmed");
    expect((await comingUp()).rows.filter((row) => row.date === "2026-12-10")).toEqual([]);
    await setOrderStatus(kale, annuals.id, "not_started");
    await removeMilestone(kale, first.id);
    expect((await comingUp()).rows.find((row) => row.id === annuals.id)!.milestoneWords).toBe("(milestone: Greenhouse ready for plants)");
  });

  it("is one list in date order; on the same day order deadlines stand first, then quotes, then milestones", async () => {
    await order("Same day order", "2026-12-05");
    await own("Same day milestone", "2026-12-05");
    const shown = await comingUp();
    expect(shown.rows.map(said)).toEqual([
      "Nov 18 Milestone Permit filed [Overdue, was due Nov 18]",
      "Nov 20 Order by Poinsettias (Sam, Red River Roasters) [Overdue, was due Nov 20]",
      "Nov 25 Quote valid until Parking lot striping (Sam, Red River Roasters) [No longer valid, was valid until Nov 25]",
      "Dec 2 Milestone Electrician booked",
      "Dec 3 Milestone Soil delivered",
      "Dec 5 Order by Same day order (Sam, Red River Roasters)",
      "Dec 5 Quote valid until Awning (Sam, Red River Roasters)",
      "Dec 5 Milestone Same day milestone",
      "Dec 8 Milestone Fixtures in",
      "Dec 10 Order by Spring annuals (Sam, Red River Roasters) (milestone: Greenhouse ready for plants)",
      "Dec 14 Order by Due on the last day (Sam, Red River Roasters)",
    ]);
    // Seen from another year, a date is said with its year.
    expect((await comingUp("2027-01-02")).rows[0].dateWords).toBe("Nov 18, 2026");
  });

  it("the lists behind it hand over the soonest first, so that a cut keeps what is most pressing", async () => {
    const until = "2026-12-14";
    const orders = await asSystem((db) => listOrdersDue(db, TODAY, until, 2));
    expect([orders.rows.map((row) => row.what), orders.more]).toEqual([["Poinsettias", "Same day order"], true]);
    expect((await asSystem((db) => listOrdersDue(db, TODAY, until))).rows.map((row) => [row.what, row.overdue])).toEqual([
      ["Poinsettias", true],
      ["Same day order", false],
      ["Spring annuals", false],
      ["Due on the last day", false],
    ]);
    const followUps = await asSystem((db) => listQuoteFollowUps(db, until, 1));
    expect([followUps.rows.map((row) => row.project), followUps.more]).toEqual([["Parking lot striping"], true]);
    expect((await asSystem((db) => listQuoteFollowUps(db, until))).rows.map((row) => [row.project, row.validUntil])).toEqual([
      ["Parking lot striping", "2026-11-25"],
      ["Awning", "2026-12-05"],
    ]);
  });

  it("stops at a number of rows and says there are more; Today hands it over, to an Advisor too", async () => {
    const cut = await comingUp(TODAY, 4);
    expect(cut.more).toBe(true);
    expect(cut.rows.map((row) => row.title)).toEqual(["Permit filed", "Poinsettias", "Parking lot striping", "Electrician booked"]);
    expect((await comingUp(TODAY, 11)).more).toBe(false);
    const forKaren = await loadToday(karen, NOW);
    expect(forKaren.comingUp).toEqual(await comingUp());
    expect(forKaren.comingUp.rows).toHaveLength(11);
    // The to-do a milestone is tied to stands in the To-dos block when it is due; the two blocks are read apart.
    expect((await todos("2026-12-02")).groups.flatMap((group) => group.todos.map((todo) => todo.title))).toContain("Call the electrician");
  });
});
