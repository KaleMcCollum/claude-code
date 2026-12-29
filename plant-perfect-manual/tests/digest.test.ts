import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { noticesSent } from "@/db/schema";
import type { Email } from "@/lib/mailer";
import { saveNoticeChoices } from "@/lib/notices/choices";
import { comingUpLine, noticeFooter } from "@/lib/notices/emails";
import { sendDigests } from "@/lib/notices/send";
import { addOrder } from "@/lib/orders";
import type { Actor } from "@/lib/permissions";
import { addDays, centralDateKey, formatDateKeyLong, formatDateKeyShort } from "@/lib/time";
import { loadComingUp, loadTodayTodos } from "@/lib/today";
import { addTodo } from "@/lib/todos";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * The morning email: each person's own to-dos that are due or overdue and
 * Today's "Coming up", in Today's words; once a day; nothing to list means
 * no email. Emails are caught by the `send` handed in.
 */

const BASE = "https://manual.example.com";
const NOW = new Date();
const TODAY = centralDateKey(NOW);

let kale: Actor;
let casey: Actor;
let karen: Actor;

async function digests(now: Date = NOW): Promise<Email[]> {
  const sent: Email[] = [];
  await sendDigests({ send: async (email) => void sent.push(email), baseUrl: BASE, now });
  return sent;
}

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
});

describe("the morning email", () => {
  it("is not sent to anyone while there is nothing to list", async () => {
    expect(await digests()).toEqual([]);
    expect(await asSystem((db) => db.select().from(noticesSent))).toEqual([]);
  });

  it("lists a person's own to-dos that are due and Today's Coming up, in Today's words", async () => {
    await addTodo(kale, { title: "Made-up water the seedlings", assignedTo: kale.id, dueDate: TODAY });
    await addTodo(casey, { title: "Made-up renew the license", assignedTo: kale.id, dueDate: addDays(TODAY, -3) });
    await addTodo(kale, { title: "Made-up later on", assignedTo: kale.id, dueDate: addDays(TODAY, 9) });
    await addTodo(kale, { title: "Made-up nobody's", dueDate: TODAY });
    const vendor = (await addVendor(kale, { name: "", company: "Made-up Greenhouse", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
    await addOrder(kale, { vendorId: vendor, what: "Made-up spring annuals", dueDate: addDays(TODAY, 4), businessTag: "" });
    await addOrder(kale, { vendorId: vendor, what: "Made-up late pots", dueDate: addDays(TODAY, -2), businessTag: "" });
    await addOrder(kale, { vendorId: vendor, what: "Made-up far away", dueDate: addDays(TODAY, 40), businessTag: "" });

    const sent = await digests();
    // Karen has the morning email off until she switches it on.
    expect(sent.map((email) => email.to).sort()).toEqual([casey.email, kale.email].sort());
    const forKale = sent.find((email) => email.to === kale.email)!;
    expect(forKale.subject).toBe(`Coming up: ${formatDateKeyLong(TODAY)}`);
    const short = (day: string) => formatDateKeyShort(day, TODAY);
    expect(forKale.text).toBe(
      [
        "Hi Kale,",
        "\nYour to-dos due today or overdue",
        `Made-up renew the license. Overdue, was due ${short(addDays(TODAY, -3))}`,
        "Made-up water the seedlings. Due today",
        "\nComing up in the next 14 days",
        `Order by ${short(addDays(TODAY, -2))}: Made-up late pots (Made-up Greenhouse). Overdue, was due ${short(addDays(TODAY, -2))}`,
        `Order by ${short(addDays(TODAY, 4))}: Made-up spring annuals (Made-up Greenhouse)`,
        `Open Today: ${BASE}/`,
        noticeFooter("digest", BASE),
      ].join("\n\n") + "\n",
    );
    expect(forKale.html).toContain("Made-up spring annuals");

    // The same as Today lists them.
    const { todos, comingUp } = await asSystem(async (db) => ({ todos: await loadTodayTodos(db, TODAY), comingUp: await loadComingUp(db, TODAY) }));
    const own = todos.groups.find((group) => group.assignedTo?.id === kale.id)!.todos.map((todo) => todo.title);
    expect(own).toEqual(["Made-up renew the license", "Made-up water the seedlings"]);
    for (const title of own) expect(forKale.text).toContain(title);
    for (const row of comingUp.rows) expect(forKale.text).toContain(comingUpLine(row));
    expect(comingUp.rows).toHaveLength(2);

    // Casey has no to-do that is due: only what is coming up, and nobody else's to-dos.
    const forCasey = sent.find((email) => email.to === casey.email)!;
    expect(forCasey.text).not.toContain("Your to-dos due today or overdue");
    expect(forCasey.text).not.toContain("water the seedlings");
    expect(forCasey.text).toContain("Made-up spring annuals");
    expect(forCasey.text + forKale.text).not.toContain("Made-up nobody's");
    expect(forCasey.text + forKale.text).not.toContain("Made-up far away");
  });

  it("goes out once a day, however often it is asked for", async () => {
    expect(await digests()).toEqual([]);
    expect(await digests(new Date(NOW.getTime() + 60_000))).toEqual([]);
  });

  it("reaches an Advisor who switched it on, and stops for someone who switched it off", async () => {
    await saveNoticeChoices(karen, { digest: true });
    await saveNoticeChoices(casey, { digest: false });
    const tomorrow = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const sent = await digests(tomorrow);
    expect(sent.map((email) => email.to).sort()).toEqual([karen.email, kale.email].sort());
    const forKaren = sent.find((email) => email.to === karen.email)!;
    expect(forKaren.text.startsWith("Hi Karen,")).toBe(true);
    expect(forKaren.text).not.toContain("Your to-dos due today or overdue");
    expect(forKaren.subject).toBe(`Coming up: ${formatDateKeyLong(addDays(TODAY, 1))}`);
  });

  it("is for the US Central day: just after midnight UTC it is still the day before", async () => {
    // 04:30 UTC is the evening before in Fargo, summer and winter.
    const lateEvening = new Date(`${addDays(TODAY, 10)}T04:30:00Z`);
    const sent = await digests(lateEvening);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0].subject).toBe(`Coming up: ${formatDateKeyLong(addDays(TODAY, 9))}`);
    const keys = (await asSystem((db) => db.select({ key: noticesSent.key }).from(noticesSent))).map((row) => row.key);
    expect(keys).toContain(addDays(TODAY, 9));
    expect(keys).not.toContain(addDays(TODAY, 10));
  });
  it("a morning email that failed is counted as still owed by the next call, and goes out when called again later the same day", async () => {
    // Noon in US Central time, some days on (so the later calls are the same day).
    const noon = new Date(`${addDays(TODAY, 6)}T18:00:00Z`);
    const MINUTE = 60_000;
    const sent: Email[] = [];
    const working = (now: Date) => sendDigests({ send: async (email) => void sent.push(email), baseUrl: BASE, now });
    const first = await sendDigests({ send: async () => Promise.reject(new Error("made-up failure")), baseUrl: BASE, now: noon });
    expect(first.sent).toBe(0);
    expect(first.failed).toBeGreaterThan(0);
    // A scheduler that calls again at once: nothing is sent yet, and the answer does not say all is well.
    expect(await working(new Date(noon.getTime() + 5 * MINUTE))).toEqual({ sent: 0, failed: first.failed });
    expect(sent).toEqual([]);
    expect(await working(new Date(noon.getTime() + 11 * MINUTE))).toEqual({ sent: first.failed, failed: 0 });
    expect(sent).toHaveLength(first.failed);
    expect(await working(new Date(noon.getTime() + 30 * MINUTE))).toEqual({ sent: 0, failed: 0 });
  });
});
