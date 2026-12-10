import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import {
  TIMELINE_VIEWS,
  TIMELINE_VIEW_LABELS,
  TIMELINE_WORDS,
  type Timeline,
  type TimelineEntry,
  addMilestone,
  isTimelineView,
  loadTimeline,
  removeMilestone,
  setMilestoneStatus,
  tieValue,
} from "@/lib/milestones";
import { addOrder } from "@/lib/orders";
import type { Actor } from "@/lib/permissions";
import { addQuote } from "@/lib/quotes";
import { addTodo } from "@/lib/todos";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * The two views of the timeline page: "By week" and "Timeline". Opening
 * day is not a stored milestone: both views name it at the date from
 * Settings. Everything is made up.
 */

/** A Monday. */
const TODAY = "2026-11-30";
/** Also a Monday. */
const OPENING = "2027-03-01";
const timeline = (today: string = TODAY, opening: string = OPENING, limit?: number) => asSystem((db) => loadTimeline(db, today, opening, limit));
/** One entry as a short line: a milestone by its name, date and how it is drawn; the two named days by their words. */
const said = (entry: TimelineEntry) =>
  entry.kind === "milestone" ? `${entry.date} ${entry.milestone.name} (${entry.milestone.state})` : `${entry.date} ${entry.kind === "today" ? TIMELINE_WORDS.today : TIMELINE_WORDS.openingDay}`;
const weeksOf = (shown: Timeline) => shown.weeks.map((week) => [week.heading, ...week.entries.map(said)]);

let kale: Actor;
const ids: Record<string, string> = {};

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
});

describe("the timeline with no milestones", () => {
  it("still names today and opening day", async () => {
    expect(await timeline()).toEqual({
      count: 0,
      weeks: [{ monday: "2027-03-01", heading: "Week of Mar 1, 2027", thisWeek: false, entries: [{ kind: "opening", date: OPENING }] }],
      line: [
        { kind: "today", date: TODAY },
        { kind: "opening", date: OPENING },
      ],
      beforeLine: 0,
      noDate: [],
      nextId: null,
      more: false,
    });
    expect(TIMELINE_WORDS).toEqual({ today: "Today", openingDay: "Opening day", noDate: "No date yet" });
    expect(TIMELINE_VIEWS.map((view) => TIMELINE_VIEW_LABELS[view])).toEqual(["By week", "Timeline"]);
    // What the address holds is read with this; anything else is the usual view, "By week".
    expect([isTimelineView("weeks"), isTimelineView("line"), isTimelineView("gantt"), isTimelineView(undefined), isTimelineView(["line"])]).toEqual([true, true, false, false, false]);
  });

  it("opening day that is today stands after Today; one that has passed is not on the line", async () => {
    expect((await timeline(OPENING)).line.map(said)).toEqual(["2027-03-01 Today", "2027-03-01 Opening day"]);
    const opened = await timeline("2027-03-10");
    expect(opened.line.map(said)).toEqual(["2027-03-10 Today"]);
    // "By week" still names it, in its week.
    expect(weeksOf(opened)).toEqual([["Week of Mar 1", "2027-03-01 Opening day"]]);
  });
});

describe("the timeline with milestones", () => {
  beforeAll(async () => {
    const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    const vendor = (await addVendor(kale, { ...blank, company: "Prairie Sign Works" })).id;
    const quote = await addQuote(kale, { project: "Shop fixtures", vendorId: vendor, amount: "", receivedOn: "", validUntil: "", workDate: "2026-11-24", businessTag: "coffee_shop", sectionId: "" });
    const order = await addOrder(kale, { vendorId: vendor, what: "Spring annuals", dueDate: "2026-12-10", businessTag: "" });
    const todo = await addTodo(kale, { title: "Pick a grand opening band" });
    const minutes = (n: number) => new Date(Date.UTC(2026, 10, 2, 18, n));
    const own = async (name: string, targetDate: string, status: string, n: number) => {
      ids[name] = (await addMilestone(kale, { name, assignedTo: "", tiedTo: "", targetDate, status, now: minutes(n) })).id;
    };
    const tied = async (name: string, tiedTo: string, n: number) => {
      ids[name] = (await addMilestone(kale, { name, assignedTo: "", tiedTo, now: minutes(n) })).id;
    };
    // Added in no particular order: the timeline puts them in date order itself.
    await own("First month review", "2027-04-01", "not_started", 1);
    await own("Doors open", "2027-03-01", "not_started", 2);
    await own("Staff hired", "2027-01-04", "in_progress", 3);
    await tied("Plants ordered", tieValue("order", order.id), 4);
    await own("Soil delivered", "2026-11-30", "not_started", 5);
    await own("Sign ordered", "2026-11-25", "done", 6);
    await tied("Fixtures in", tieValue("quote", quote.id), 7);
    await own("Permit filed", "2026-11-18", "not_started", 8);
    await own("Lease signed", "2026-10-01", "done", 9);
    await tied("Band booked", tieValue("todo", todo.id), 10);
    const gone = await addMilestone(kale, { name: "Removed at once", assignedTo: "", tiedTo: "", targetDate: "2026-12-01" });
    await removeMilestone(kale, gone.id);
  });

  it("By week: every milestone under the Monday of its week, past weeks included, empty weeks left out, opening day in its week", async () => {
    const shown = await timeline();
    expect(shown.count).toBe(10);
    expect(weeksOf(shown)).toEqual([
      ["Week of Sep 28", "2026-10-01 Lease signed (done)"],
      ["Week of Nov 16", "2026-11-18 Permit filed (overdue)"],
      ["Week of Nov 23", "2026-11-24 Fixtures in (past)", "2026-11-25 Sign ordered (done)"],
      ["Week of Nov 30", "2026-11-30 Soil delivered (ahead)"],
      ["Week of Dec 7", "2026-12-10 Plants ordered (ahead)"],
      // Another year is said with its year.
      ["Week of Jan 4, 2027", "2027-01-04 Staff hired (ahead)"],
      // Opening day stands after that day's milestones; a milestone dated after it is still shown, after it.
      ["Week of Mar 1, 2027", "2027-03-01 Doors open (ahead)", "2027-03-01 Opening day"],
      ["Week of Mar 29, 2027", "2027-04-01 First month review (ahead)"],
    ]);
    expect(shown.weeks.map((week) => week.monday)).toEqual(["2026-09-28", "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2027-01-04", "2027-03-01", "2027-03-29"]);
    expect(shown.weeks.filter((week) => week.thisWeek).map((week) => week.heading)).toEqual(["Week of Nov 30"]);
    // A milestone with no date is listed last, in both views; one that was removed is nowhere.
    expect(shown.noDate.map((milestone) => [milestone.name, milestone.date, milestone.state])).toEqual([["Band booked", null, "no_date"]]);
    expect(JSON.stringify(shown)).not.toContain("Removed at once");
    expect(shown.more).toBe(false);
  });

  it("Timeline: one line from the earliest overdue milestone to the last one, with Today and Opening day at their dates", async () => {
    const shown = await timeline();
    expect(shown.line.map(said)).toEqual([
      "2026-11-18 Permit filed (overdue)",
      "2026-11-24 Fixtures in (past)",
      "2026-11-25 Sign ordered (done)",
      "2026-11-30 Today",
      "2026-11-30 Soil delivered (ahead)",
      "2026-12-10 Plants ordered (ahead)",
      "2027-01-04 Staff hired (ahead)",
      "2027-03-01 Doors open (ahead)",
      "2027-03-01 Opening day",
      "2027-04-01 First month review (ahead)",
    ]);
    // What stands before the start of the line (done long ago) is in "By week" only.
    expect(shown.beforeLine).toBe(1);
    // The next one, the only one in teal: the first that is dated today or later and not done.
    expect(shown.nextId).toBe(ids["Soil delivered"]);
    const overdue = shown.line.find((entry) => entry.kind === "milestone" && entry.milestone.name === "Permit filed");
    expect(overdue).toMatchObject({ milestone: { lateWords: "Overdue, was due Nov 18", statusWords: "Not started" } });
    // The quote's milestone is the past, never overdue.
    const past = shown.line.find((entry) => entry.kind === "milestone" && entry.milestone.name === "Fixtures in");
    expect(past).toMatchObject({ milestone: { state: "past", lateWords: null, tie: { kind: "quote", label: "Shop fixtures (Prairie Sign Works)" } } });
  });

  it("with nothing overdue the line starts at today", async () => {
    await setMilestoneStatus(kale, ids["Permit filed"], "done");
    try {
      const shown = await timeline();
      expect(shown.line.map(said).slice(0, 3)).toEqual(["2026-11-30 Today", "2026-11-30 Soil delivered (ahead)", "2026-12-10 Plants ordered (ahead)"]);
      // Lease signed, Permit filed, Fixtures in and Sign ordered stand before it.
      expect(shown.beforeLine).toBe(4);
      expect(weeksOf(shown)[1]).toEqual(["Week of Nov 16", "2026-11-18 Permit filed (done)"]);
    } finally {
      await setMilestoneStatus(kale, ids["Permit filed"], "not_started");
    }
  });

  it("as the days go by: what was ahead becomes overdue, the next one moves on, and the week of today moves with it", async () => {
    const later = await timeline("2026-12-11");
    expect(later.line.map(said).slice(0, 6)).toEqual([
      "2026-11-18 Permit filed (overdue)",
      "2026-11-24 Fixtures in (past)",
      "2026-11-25 Sign ordered (done)",
      "2026-11-30 Soil delivered (overdue)",
      "2026-12-10 Plants ordered (overdue)",
      "2026-12-11 Today",
    ]);
    expect(later.nextId).toBe(ids["Staff hired"]);
    expect(later.weeks.filter((week) => week.thisWeek).map((week) => week.heading)).toEqual(["Week of Dec 7"]);
    // A day in a week with no milestones: no week is "this week".
    expect((await timeline("2026-12-16")).weeks.some((week) => week.thisWeek)).toBe(false);
    // After the last milestone: nothing is next, and the line ends at today.
    const after = await timeline("2027-05-01");
    expect(after.nextId).toBeNull();
    expect(after.line.map(said).at(-1)).toBe("2027-05-01 Today");
    // Seen from the year after, this year's weeks carry their year.
    expect(weeksOf(await timeline("2027-01-02"))[0][0]).toBe("Week of Sep 28, 2026");
  });

  it("opening day moves with the date in Settings: later than every milestone it ends the line, before the start it is off the line", async () => {
    const late = await timeline(TODAY, "2027-06-15");
    expect(late.line.map(said).slice(-2)).toEqual(["2027-04-01 First month review (ahead)", "2027-06-15 Opening day"]);
    expect(weeksOf(late).at(-1)).toEqual(["Week of Jun 14, 2027", "2027-06-15 Opening day"]);
    const early = await timeline(TODAY, "2026-11-01");
    expect(early.line.map(said)).not.toContain("2026-11-01 Opening day");
    expect(early.line.map(said)[0]).toBe("2026-11-18 Permit filed (overdue)");
    expect(weeksOf(early)[1]).toEqual(["Week of Oct 26", "2026-11-01 Opening day"]);
    // On the very day the line starts, it is on it.
    expect((await timeline(TODAY, "2026-11-18")).line.map(said).slice(0, 2)).toEqual(["2026-11-18 Permit filed (overdue)", "2026-11-18 Opening day"]);
  });

  it("each view stops at a number of milestones and says there are more; an Advisor reads the same timeline", async () => {
    const cut = await timeline(TODAY, OPENING, 3);
    expect(cut.more).toBe(true);
    expect(weeksOf(cut).flatMap((week) => week.slice(1))).toEqual([
      "2026-10-01 Lease signed (done)",
      "2026-11-18 Permit filed (overdue)",
      "2026-11-24 Fixtures in (past)",
      "2027-03-01 Opening day",
    ]);
    expect(cut.line.map(said)).toEqual(["2026-11-18 Permit filed (overdue)", "2026-11-24 Fixtures in (past)", "2026-11-25 Sign ordered (done)", "2026-11-30 Today", "2027-03-01 Opening day"]);
    expect((await timeline(TODAY, OPENING, 9)).more).toBe(false);
    const karen = await insertUser("Karen", "karen@example.com", "advisor");
    expect(await asUser(karen.id, (tx) => loadTimeline(tx, TODAY, OPENING))).toEqual(await timeline());
  });
});
