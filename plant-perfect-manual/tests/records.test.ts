import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { SEED_RECORDS_HOMES } from "@/db/seed";
import { AppError } from "@/lib/permissions";
import {
  FORM_UNREADABLE,
  NAME_MAX,
  NOT_IN_ONE_LINE,
  RECORDS_KINDS,
  RECORDS_KIND_LABELS,
  RECORDS_KIND_PATHS,
  SHORT_LINE_MAX,
  canEditRecord,
  changedByYouWhileEditing,
  changedWhileEditing,
  cleanAsTyped,
  cleanLine,
  cutList,
  goneSentence,
  goneWhileEditing,
  historyLine,
  homeSection,
  loadRecordsHomes,
  overdueWords,
  parseDay,
  parseSeen,
  readLongText,
  recordHistory,
  removedLine,
  removedSentence,
  removedWhileEditing,
  requireChanged,
  sameLongText,
  statusSetLine,
} from "@/lib/records";
import type { RichDoc } from "@/lib/richtext";
import { archiveSection, createSection, flattenTree, loadTree, moveSectionTo, renameSection, restoreSection } from "@/lib/sections";
import { formatDateKeyShort } from "@/lib/time";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * The pieces every kind of operations record is built from: one-line
 * names, typed dates, the guard for two people editing one record, the
 * quiet history line, and which manual section is the home of which list.
 */

const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
/** The sentence `work` is refused with. */
const refused = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return (error as Error).message;
  }
  throw new Error("Expected a refusal, but it was accepted.");
};
const NAME = { label: "Name", max: NAME_MAX };
const rowsOf = <T>(result: unknown): T[] => (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];

describe("a one-line name", () => {
  it("is single-spaced with nothing at the ends, and never reworded", () => {
    expect(cleanLine("  Prairie   Sign\tWorks \n", NAME)).toBe("Prairie Sign Works");
    expect(cleanLine("Red River\r\nRoasters", NAME)).toBe("Red River Roasters");
    expect(cleanLine("prairie SIGN works!!", NAME)).toBe("prairie SIGN works!!");
    // Capitals, signs, accents and a small picture typed on a phone all stay.
    const typed = `O'Brien & Sons (est. 1987) / caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x1f331)} #2 50% "fast"`;
    expect(cleanLine(typed, NAME)).toBe(typed);
  });

  it("a space of any kind between words becomes one plain space", () => {
    const NO_BREAK_SPACE = String.fromCodePoint(0x00a0);
    const WIDE_SPACE = String.fromCodePoint(0x3000);
    expect(cleanLine(`Northside${NO_BREAK_SPACE}Electric`, NAME)).toBe("Northside Electric");
    expect(cleanLine(`${WIDE_SPACE}Northside ${NO_BREAK_SPACE} Electric${NO_BREAK_SPACE}`, NAME)).toBe("Northside Electric");
  });

  it("every character that cannot be part of one line becomes a space, so two names never differ by something nobody can see", () => {
    for (const [first, last] of NOT_IN_ONE_LINE) {
      for (let code = first; code <= last; code += 1) {
        const hidden = String.fromCodePoint(code);
        expect(cleanLine(`Spring${hidden}annuals`, NAME), `character ${code}`).toBe("Spring annuals");
        expect(cleanLine(`${hidden}Spring annuals${hidden}${hidden}`, NAME), `character ${code}`).toBe("Spring annuals");
      }
    }
  });

  it("left empty it is nothing at all, unless it is required", () => {
    for (const empty of ["", "   ", "\t\n", null, undefined]) {
      expect(cleanLine(empty, NAME)).toBeNull();
      expect(refused(() => cleanLine(empty, { label: "What is being ordered", max: NAME_MAX, required: true }))).toBe(
        'Fill in "What is being ordered" before saving.',
      );
    }
    expect(cleanLine("Spring annuals", { label: "What is being ordered", max: NAME_MAX, required: true })).toBe("Spring annuals");
  });

  it("can be as long as its field allows and no longer, counted after the spaces are tidied", () => {
    expect(cleanLine("x".repeat(160), NAME)).toHaveLength(160);
    expect(cleanLine(`  ${"x".repeat(160)}  `, NAME)).toHaveLength(160);
    expect(refused(() => cleanLine("x".repeat(161), NAME))).toBe('"Name" can be up to 160 characters. This is 161.');
    expect(cleanLine("x".repeat(200), { label: "What they handle", max: SHORT_LINE_MAX })).toHaveLength(200);
    expect(refused(() => cleanLine("x".repeat(201), { label: "What they handle", max: SHORT_LINE_MAX }))).toBe(
      '"What they handle" can be up to 200 characters. This is 201.',
    );
    expect([NAME_MAX, SHORT_LINE_MAX]).toEqual([160, 200]);
  });

  it("refuses what is not text, and half of a two-part character, in sentences that keep the form", () => {
    for (const odd of [42, true, { name: "x" }, ["x"]]) {
      expect(refused(() => cleanLine(odd, NAME))).toBe(FORM_UNREADABLE);
    }
    const halfAnEmoji = String.fromCodePoint(0x1f331).slice(0, 1);
    const sentence = refused(() => cleanLine(`Seedlings ${halfAnEmoji}`, NAME));
    expect(sentence).toBe(
      '"Name" has a character in it that can\'t be saved (it may have come from a paste, or half of an emoji). Type that part again.',
    );
    expect(FORM_UNREADABLE).toBe(
      "That could not be read, so nothing was saved. What you typed is still on this page: press the button again.",
    );
  });
});

describe("a phone number or an email address", () => {
  const PHONE = { label: "Phone", max: SHORT_LINE_MAX };

  it("is kept as typed, apart from spaces at the ends", () => {
    expect(cleanAsTyped("  (701) 555-0100   ext 12 ", PHONE)).toBe("(701) 555-0100   ext 12");
    expect(cleanAsTyped("Kim@Example.COM", { label: "Email", max: SHORT_LINE_MAX })).toBe("Kim@Example.COM");
    for (const empty of ["", "  ", null, undefined]) expect(cleanAsTyped(empty, PHONE)).toBeNull();
  });

  it("is one line: a line break, a tab or another character that cannot be seen is refused, not tidied away", () => {
    const ONE_LINE = '"Phone" has a line break or a tab in it, or another character that can\'t be seen. Type it again on one line.';
    expect(refused(() => cleanAsTyped("701-555-0100\n701-555-0111", PHONE))).toBe(ONE_LINE);
    expect(refused(() => cleanAsTyped("701\t555", PHONE))).toBe(ONE_LINE);
    for (const [first, last] of NOT_IN_ONE_LINE) {
      for (const code of [first, last]) {
        expect(refused(() => cleanAsTyped(`701${String.fromCodePoint(code)}555`, PHONE)), `character ${code}`).toBe(ONE_LINE);
      }
    }
    expect(refused(() => cleanAsTyped("7".repeat(201), PHONE))).toBe('"Phone" can be up to 200 characters. This is 201.');
    expect(cleanAsTyped(` ${"7".repeat(200)} `, PHONE)).toHaveLength(200);
    const halfAnEmoji = String.fromCodePoint(0x1f331).slice(0, 1);
    expect(refused(() => cleanAsTyped(`701-555-0100 ${halfAnEmoji}`, PHONE))).toBe(
      '"Phone" has a character in it that can\'t be saved (it may have come from a paste, or half of an emoji). Type that part again.',
    );
    expect(refused(() => cleanAsTyped(7015550100, PHONE))).toBe(FORM_UNREADABLE);
  });
});

describe("a date a person types", () => {
  it("is a calendar day, in the past or the future, or nothing", () => {
    expect(parseDay("2026-12-01", "Order by")).toBe("2026-12-01");
    expect(parseDay("2019-02-28", "Last contacted")).toBe("2019-02-28");
    expect(parseDay("2031-07-04", "Order by")).toBe("2031-07-04");
    for (const empty of ["", null, undefined]) expect(parseDay(empty, "Last contacted")).toBeNull();
  });

  it("is refused in a plain sentence when it is not a day, or is missing where it is required", () => {
    const NOT_A_DATE = '"Order by" is not a date the app can read. Choose the day from the calendar, or type it like 2026-11-30.';
    for (const odd of ["2026-02-30", "11/30/2026", "tomorrow", "2026-1-5", "0000-01-01", 20261130, { day: 1 }, " 2026-12-01"]) {
      expect(refused(() => parseDay(odd, "Order by")), String(odd)).toBe(NOT_A_DATE);
    }
    for (const empty of ["", null, undefined]) {
      expect(refused(() => parseDay(empty, "Order by", { required: true }))).toBe('Choose a date for "Order by".');
    }
    expect(parseDay("2026-12-01", "Order by", { required: true })).toBe("2026-12-01");
  });

  it("near today it is written without its year, and overdue is said in words", () => {
    expect(formatDateKeyShort("2026-11-03", "2026-11-30")).toBe("Nov 3");
    expect(formatDateKeyShort("2026-01-01", "2026-12-31")).toBe("Jan 1");
    expect(formatDateKeyShort("2025-12-28", "2026-01-03")).toBe("Dec 28, 2025");
    expect(formatDateKeyShort("2027-03-01", "2026-11-30")).toBe("Mar 1, 2027");
    expect(overdueWords("2026-11-03", "2026-11-30")).toBe("Overdue, was due Nov 3");
    expect(overdueWords("2025-12-28", "2026-01-03")).toBe("Overdue, was due Dec 28, 2025");
  });
});

describe("long text on a record", () => {
  it("is kept as typed, with a plain-text copy; a box with no words is nothing; a box left out is left alone", () => {
    expect(readLongText(doc("  Ask for Kim.  Net 30. "))).toEqual({ doc: doc("  Ask for Kim.  Net 30. "), text: "Ask for Kim.  Net 30." });
    expect(readLongText(null)).toEqual({ doc: null, text: "" });
    expect(readLongText({ type: "doc", content: [{ type: "paragraph" }] })).toEqual({ doc: null, text: "" });
    expect(readLongText(undefined)).toBeUndefined();
    expect(refused(() => readLongText("just text"))).toBe("That text could not be read. Please try again.");
  });

  it("is compared field by field, so a document read back in another order is still the same", () => {
    const stored = { content: [{ content: [{ text: "Net 30", type: "text" }], type: "paragraph" }], type: "doc" };
    expect(sameLongText(stored, doc("Net 30"))).toBe(true);
    expect(sameLongText(stored, doc("Net 60"))).toBe(false);
    expect(sameLongText(null, null)).toBe(true);
    expect(sameLongText(null, doc("Net 30"))).toBe(false);
    expect(sameLongText(stored, null)).toBe(false);
  });
});

describe("two people editing one record", () => {
  it("the form sends back the time it was drawn with, exactly as the page wrote it", () => {
    const at = new Date("2026-11-30T16:20:05.123Z");
    expect(parseSeen(at.toISOString()).getTime()).toBe(at.getTime());
    for (const odd of ["", null, undefined, 1795000000000, "2026-11-30", "yesterday", "2026-11-30T16:20:05Z", "2026-13-45T99:99:99.000Z", { seen: at.toISOString() }]) {
      expect(refused(() => parseSeen(odd)), String(odd)).toBe(FORM_UNREADABLE);
    }
  });

  it("the sentences say who, what to do on the form as it stands, and never to reload", () => {
    expect(changedWhileEditing("vendor", "Casey")).toBe(
      "Casey changed this vendor while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect(changedWhileEditing("order deadline", null)).toMatch(/^Someone changed this order deadline while you had it open\./);
    expect(changedByYouWhileEditing("vendor")).toBe(
      "You changed this vendor somewhere else while you had it open here. Press Save again to replace those changes with what is in this form, or leave the page to keep them.",
    );
    expect(removedWhileEditing("vendor", "Casey")).toBe(
      "Casey removed this vendor while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    expect(goneWhileEditing("vendor")).toBe(
      "That vendor could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    for (const sentence of [
      changedWhileEditing("vendor", "Casey"),
      changedByYouWhileEditing("vendor"),
      removedWhileEditing("vendor", null),
      goneWhileEditing("vendor"),
      FORM_UNREADABLE,
    ]) {
      expect(sentence).not.toMatch(/reload/i);
    }
    // A button on a list or on the record's own page holds nothing typed, and may say it.
    expect(goneSentence("vendor")).toBe("That vendor could not be found. Reload the page and try again.");
    expect(removedSentence("order deadline")).toBe("That order deadline was removed. Restore it first.");
  });

  it("the edit form is for someone who may manage records, on a record that is there and not removed", () => {
    const owner = { permissions: ["read", "manage_records"] };
    const advisor = { permissions: ["read", "comment", "endorse"] };
    expect(canEditRecord(owner, { removedAt: null })).toBe(true);
    expect(canEditRecord(owner, { removedAt: new Date() })).toBe(false);
    expect(canEditRecord(owner, null)).toBe(false);
    expect(canEditRecord(advisor, { removedAt: null })).toBe(false);
  });

  it("a change the database did not make is not recorded as made", () => {
    expect(() => requireChanged([{ id: "x" }])).not.toThrow();
    expect(refused(() => requireChanged([]))).toBe("You don't have permission to do that.");
  });
});

describe("the quiet history line of a record", () => {
  const added = new Date("2026-11-04T03:30:00Z"); // still Nov 3 in US Central time
  const changed = new Date("2026-11-10T18:00:00Z");

  it("says who added it and when, and who last changed it once it has been changed", () => {
    const asAdded = recordHistory({ createdAt: added, createdByName: "Kale", updatedAt: added, updatedByName: "Kale" });
    expect(asAdded).toEqual({ addedAt: added, addedByName: "Kale", changedAt: null, changedByName: null });
    expect(historyLine(asAdded)).toBe("Added by Kale, Nov 3, 2026");

    const later = recordHistory({ createdAt: added, createdByName: "Kale", updatedAt: changed, updatedByName: "Casey" });
    expect(later).toEqual({ addedAt: added, addedByName: "Kale", changedAt: changed, changedByName: "Casey" });
    expect(historyLine(later)).toBe(`Added by Kale, Nov 3, 2026 ${String.fromCodePoint(0xb7)} Last changed by Casey, Nov 10, 2026`);
  });

  it("a record with a status also says who set the status it has now, once that is no longer the one it was added with", () => {
    const history = recordHistory({ createdAt: added, createdByName: "Kale", updatedAt: changed, updatedByName: "Casey" });
    expect(statusSetLine({ statusAt: added, statusByName: "Kale" }, history)).toBeNull();
    expect(statusSetLine({ statusAt: null, statusByName: null }, history)).toBeNull();
    expect(statusSetLine({ statusAt: changed, statusByName: "Casey" }, history)).toBe("Status set by Casey, Nov 10, 2026");
    expect(statusSetLine({ statusAt: changed, statusByName: null }, history)).toBe("Status set, Nov 10, 2026");
  });

  it("leaves out a name it does not have", () => {
    expect(historyLine({ addedAt: added, addedByName: null, changedAt: changed, changedByName: null })).toBe(
      `Added, Nov 3, 2026 ${String.fromCodePoint(0xb7)} Last changed, Nov 10, 2026`,
    );
  });

  it("a removed record says who removed it and when, and one that is not removed says nothing", () => {
    expect(removedLine({ removedAt: changed, removedByName: "Casey" })).toBe("Removed by Casey, Nov 10, 2026");
    expect(removedLine({ removedAt: changed, removedByName: null })).toBe("Removed, Nov 10, 2026");
    expect(removedLine({ removedAt: null, removedByName: null })).toBeNull();
    // (Who removed it is only kept together with when: without a time there is nothing to say.)
    expect(removedLine({ removedAt: null, removedByName: "Casey" })).toBeNull();
  });
});

describe("lists that grow", () => {
  it("stop at a number of rows and say that there are more", () => {
    expect(cutList([1, 2, 3], 2)).toEqual({ rows: [1, 2], more: true });
    expect(cutList([1, 2], 2)).toEqual({ rows: [1, 2], more: false });
    expect(cutList([], 2)).toEqual({ rows: [], more: false });
  });

  it("the five lists without a sidebar entry have a name and a page each", () => {
    expect(RECORDS_KINDS.map((kind) => [RECORDS_KIND_LABELS[kind], RECORDS_KIND_PATHS[kind]])).toEqual([
      ["Order deadlines", "/orders"],
      ["Quotes", "/quotes"],
      ["Payments", "/payments"],
      ["Vendors", "/vendors"],
      ["Timeline", "/timeline"],
    ]);
  });
});

describe("the database and the app agree on what one line is", () => {
  it("the database refuses in a one-line name exactly the characters the app turns into a space", async () => {
    // Every character from 1 to 12,288 (well past the last one in the list), asked one by one.
    const result = await asSystem((db) =>
      db.execute(sql`select n::int as code from generate_series(1, 12288) as n where not public.one_line(chr(n)) order by n`),
    );
    const refusedByDatabase = rowsOf<{ code: number }>(result).map((row) => Number(row.code));
    const turnedIntoSpace: number[] = [];
    for (const [first, last] of NOT_IN_ONE_LINE) {
      // (Character 0 cannot be stored in any text, so the database's list starts at 1.)
      for (let code = Math.max(first, 1); code <= last; code += 1) turnedIntoSpace.push(code);
    }
    expect(refusedByDatabase).toEqual(turnedIntoSpace);
    expect(turnedIntoSpace).toHaveLength(31 + 33 + 2);
  });

  it("whatever the app hands the database as a one-line name, the database accepts", async () => {
    const everyOddCharacter = NOT_IN_ONE_LINE.flatMap(([first, last]) =>
      Array.from({ length: last - first + 1 }, (_, i) => String.fromCodePoint(first + i)),
    ).join("x");
    const cleaned = cleanLine(`  Prairie${everyOddCharacter}Works ${String.fromCodePoint(0x1f331)} `, { label: "Name", max: 1000 });
    const result = await asSystem((db) => db.execute(sql`select public.one_line(${cleaned}) as ok, public.one_line(null) is null as empty_is_fine`));
    expect(rowsOf<{ ok: boolean; empty_is_fine: boolean }>(result)[0]).toEqual({ ok: true, empty_is_fine: true });
  });
});

describe("which manual section is the home of which list", () => {
  const tree = () => asSystem((db) => loadTree(db));
  const homes = () => asSystem((db) => loadRecordsHomes(db));
  const numbered = async () => {
    const [sections, marked] = [flattenTree(await tree()), await homes()];
    return RECORDS_KINDS.map((kind) => {
      const node = sections.find((section) => section.id === marked.byKind.get(kind));
      return [kind, node ? `${node.number} ${node.title}` : null];
    });
  };

  it("first-time setup marks the five starting sections, and both directions agree", async () => {
    expect(await numbered()).toEqual([
      ["orders", "7.2 Order Deadlines"],
      ["quotes", "8.2 Quotes"],
      ["payments", "8.3 Payments Log"],
      ["vendors", "7.1 Vendor Contacts"],
      ["timeline", "10 Opening Timeline"],
    ]);
    const marked = await homes();
    expect(marked.byKind.size).toBe(5);
    expect(marked.bySection.size).toBe(5);
    for (const kind of RECORDS_KINDS) expect(marked.bySection.get(marked.byKind.get(kind)!)).toBe(kind);
    // The seed names each by where it stands among the starting sections.
    expect(SEED_RECORDS_HOMES.vendors).toEqual({ top: "Vendors and Purchasing", child: "Vendor Contacts" });
    expect(SEED_RECORDS_HOMES.timeline).toEqual({ top: "Opening Timeline", child: null });
  });

  it("the mark stays with its section through a rename and a move, and a section a person adds under the old name is not a home", async () => {
    const kale = await actorFor("kale@example.com");
    const before = await homes();
    const vendorsHome = before.byKind.get("vendors")!;
    await renameSection(kale, vendorsHome, "Suppliers and Contacts");
    const finance = flattenTree(await tree()).find((node) => node.title === "Finance")!;
    await moveSectionTo(kale, vendorsHome, finance.id);
    const added = await createSection(kale, { parentId: null, title: "Vendor Contacts" });

    const after = await homes();
    expect(after.byKind.get("vendors")).toBe(vendorsHome);
    expect(after.bySection.has(added)).toBe(false);
    expect(homeSection(after, await tree(), "vendors")).toMatchObject({ id: vendorsHome, title: "Suppliers and Contacts", number: "8.4" });
    expect(after.byKind.size).toBe(5);
  });

  it("an archived home section is still the home, but is not linked to until it is restored", async () => {
    const kale = await actorFor("kale@example.com");
    const marked = await homes();
    const paymentsHome = marked.byKind.get("payments")!;
    await archiveSection(kale, paymentsHome);
    expect((await homes()).byKind.get("payments")).toBe(paymentsHome);
    expect(homeSection(await homes(), await tree(), "payments")).toBeNull();
    // Under an archived section it is not in use either.
    const finance = flattenTree(await tree()).find((node) => node.title === "Finance")!;
    await archiveSection(kale, finance.id);
    expect(homeSection(await homes(), await tree(), "quotes")).toBeNull();
    await restoreSection(kale, finance.id);
    await restoreSection(kale, paymentsHome);
    expect(homeSection(await homes(), await tree(), "payments")).toMatchObject({ id: paymentsHome, title: "Payments Log" });
    expect(homeSection(await homes(), await tree(), "quotes")).toMatchObject({ title: "Quotes" });
  });

  it("an Advisor reads the homes too", async () => {
    const karen = await insertUser("Karen", "karen@example.com", "advisor");
    const seen = await asUser(karen.id, (tx) => loadRecordsHomes(tx));
    expect(seen.byKind.size).toBe(5);
  });
});
