import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { noticesSent, users } from "@/db/schema";
import type { Email } from "@/lib/mailer";
import { loadNoticeChoices, saveNoticeChoices } from "@/lib/notices/choices";
import { noticeFooter } from "@/lib/notices/emails";
import { NOTICE_LABELS } from "@/lib/notices/kinds";
import { sendDueNotices } from "@/lib/notices/send";
import { saveOfficial } from "@/lib/official";
import { type Actor, aiActorFor } from "@/lib/permissions";
import { addApproval, approveAlone, createProposal, createProposalIn, withdrawProposal } from "@/lib/proposals";
import { addDays, centralDateKey, formatDate, formatDateKeyShort } from "@/lib/time";
import { addTodo, addTodoIn, editTodo, loadTodo, removeTodo, tickTodo } from "@/lib/todos";
import { removeUser } from "@/lib/users";
import { doc, sectionId } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * The emails about the manual: who gets which, in which words, and that
 * each goes out once. Emails are caught by the `send` each sweep is handed;
 * nothing here can reach an email service (tests/setup.ts takes its key
 * out of the environment for every test file).
 */

const BASE = "https://manual.example.com";
const MINUTE = 60 * 1000;

let kale: Actor;
let casey: Actor;
let karen: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
});

/** One sweep; hands back what it sent. */
async function sweep(now: Date = new Date()): Promise<Email[]> {
  const sent: Email[] = [];
  await sendDueNotices({ send: async (email) => void sent.push(email), baseUrl: BASE, now });
  return sent;
}
const to = (sent: Email[], person: Actor) => sent.filter((email) => email.to === person.email);
const propose = async (by: Actor, section: string, title: string, words = "Marker NOT-FOR-EMAIL") =>
  createProposal(by, { kind: "decision", sectionId: await sectionId(section), title, proposedOfficial: doc(words) });

describe("a proposal is waiting for your approval", () => {
  it("goes to the person it waits for, never to its proposer or an Advisor, in these words, once", async () => {
    const id = await propose(kale, "Wages", "Made-up coffee wages");
    const sent = await sweep();
    expect(sent.map((email) => email.to)).toEqual([casey.email]);
    const [email] = sent;
    expect(email.subject).toBe("Waiting for your approval: Made-up coffee wages");
    expect(email.text).toBe(
      `Hi Casey,\n\nKale proposed this and it is waiting for your approval:\n\nMade-up coffee wages\n\nOpen the proposal: ${BASE}/proposals/${id}\n\n` +
        `You get this email because "A proposal is waiting for your approval" is switched on. To change that, open Your emails in the manual: ${BASE}/your-emails\n`,
    );
    expect(email.html).toContain(`href="${BASE}/proposals/${id}"`);
    expect(email.html).toContain("Open the proposal");
    // Only the one-line title leaves through the email service, never the proposed text.
    expect(email.text + email.html).not.toContain("NOT-FOR-EMAIL");
    // No logo and no brand colours in an email.
    expect(email.html).not.toMatch(/<img|#70b818|#004050/i);

    expect(await sweep()).toEqual([]);
    expect(await sweep(new Date(Date.now() + 30 * MINUTE))).toEqual([]);
    await withdrawProposal(kale, id);
  });

  it("is sent once when two sweeps run at the same moment", async () => {
    const id = await propose(kale, "Benefits", "Made-up benefits");
    const sent: Email[] = [];
    const send = async (email: Email) => void sent.push(email);
    await Promise.all([sendDueNotices({ send, baseUrl: BASE }), sendDueNotices({ send, baseUrl: BASE })]);
    expect(sent.map((email) => email.subject)).toEqual(["Waiting for your approval: Made-up benefits"]);
    await withdrawProposal(kale, id);
  });

  it("what the AI proposed reaches the person it ran for too, and is said to be the AI's", async () => {
    const hiring = await sectionId("Hiring");
    const id = await asUser(kale.id, (tx) =>
      createProposalIn(tx, aiActorFor(kale), { kind: "decision", sectionId: hiring, title: "Made-up hiring age", proposedOfficial: doc("Marker AI-TEXT") }),
    );
    const sent = await sweep();
    expect(sent.map((email) => email.to).sort()).toEqual([casey.email, kale.email].sort());
    for (const email of sent) {
      expect(email.subject).toBe("Waiting for your approval: Made-up hiring age");
      expect(email.text).toContain("The AI proposed this and it is waiting for your approval:");
      expect(email.text).not.toContain("Kale proposed");
    }
    expect(to(sent, kale)[0].text.startsWith("Hi Kale,")).toBe(true);
    await withdrawProposal(kale, id);
  });

  it("is not sent about something from more than two days ago", async () => {
    const id = await propose(kale, "Training", "Made-up training");
    expect(await sweep(new Date(Date.now() + 49 * 60 * MINUTE))).toEqual([]);
    // (Inside the two days it does go.)
    expect((await sweep(new Date(Date.now() + 47 * 60 * MINUTE))).map((email) => email.to)).toEqual([casey.email]);
    await withdrawProposal(kale, id);
  });
});

describe("something was approved by one Owner alone", () => {
  it("goes to the other Owner, not to the one who approved, with the day it was approved", async () => {
    const id = await propose(kale, "Store Hours", "Made-up store hours");
    await sweep();
    await approveAlone(kale, id, { revision: 1, currentVersionId: null });
    const sent = await sweep();
    expect(sent.map((email) => email.to)).toEqual([casey.email]);
    expect(sent[0].subject).toBe("Approved by Kale alone: Made-up store hours");
    expect(sent[0].text).toBe(
      `Hi Casey,\n\nKale approved this alone on ${formatDate(new Date())}:\n\nMade-up store hours\n\nOpen it to read it. You can press I approve too.\n\nOpen the decision: ${BASE}/proposals/${id}\n\n${noticeFooter("decided_alone", BASE)}\n`,
    );
    expect(sent[0].text).toContain(`"${NOTICE_LABELS.decided_alone}" is switched on`);
    expect(await sweep()).toEqual([]);
  });

  it("names a direct edit by its section and version, and is not sent once the other Owner has approved too", async () => {
    await saveOfficial(casey, await sectionId("Scheduling"), doc("Marker DIRECT-EDIT"));
    const sent = await sweep();
    expect(sent.map((email) => [email.to, email.subject])).toEqual([[kale.email, "Approved by Casey alone: Edited directly: 3.4 Scheduling (version 1)"]]);
    expect(sent[0].text).not.toContain("DIRECT-EDIT");

    const id = await propose(casey, "Opening Procedures", "Made-up opening");
    await sweep();
    await approveAlone(casey, id, { revision: 1, currentVersionId: null });
    await addApproval(kale, id);
    expect(await sweep()).toEqual([]);
  });
});

describe("someone gives you a to-do", () => {
  const today = centralDateKey();

  it("goes to the person it was given to, with its due date, and not to someone who took it themselves", async () => {
    const due = addDays(today, 5);
    const { id } = await addTodo(kale, { title: "Made-up call the sign maker", assignedTo: casey.id, dueDate: due, description: doc("Marker TODO-DESCRIPTION") });
    await addTodo(kale, { title: "Made-up own to-do", assignedTo: kale.id });
    await addTodo(kale, { title: "Made-up nobody's to-do" });
    const sent = await sweep();
    expect(sent.map((email) => email.to)).toEqual([casey.email]);
    expect(sent[0].subject).toBe("To-do for you: Made-up call the sign maker");
    expect(sent[0].text).toBe(
      `Hi Casey,\n\nKale gave you a to-do:\n\nMade-up call the sign maker\n\nDue ${formatDateKeyShort(due, today)}\n\nOpen the to-do: ${BASE}/todo/${id}\n\n${noticeFooter("todo_assigned", BASE)}\n`,
    );
    expect(sent[0].text + sent[0].html).not.toContain("TODO-DESCRIPTION");
    expect(await sweep()).toEqual([]);
  });

  it("is sent when a to-do is changed to you, with no date line when it has none", async () => {
    const { id } = await addTodo(casey, { title: "Made-up order seed trays" });
    expect(await sweep()).toEqual([]);
    const seen = (await asSystem((db) => loadTodo(db, id, today)))!.updatedAt.toISOString();
    await editTodo(casey, id, { title: "Made-up order seed trays", assignedTo: kale.id }, seen);
    const sent = await sweep();
    expect(sent.map((email) => [email.to, email.subject])).toEqual([[kale.email, "To-do for you: Made-up order seed trays"]]);
    expect(sent[0].text).toContain("Casey gave you a to-do:");
    expect(sent[0].text).not.toContain("Due ");
  });

  it("is not sent for a to-do that is done, removed, or no longer theirs", async () => {
    const done = await addTodo(kale, { title: "Made-up done already", assignedTo: casey.id });
    await tickTodo(casey, done.id, true);
    const removed = await addTodo(kale, { title: "Made-up removed", assignedTo: casey.id });
    await removeTodo(kale, removed.id);
    const moved = await addTodo(kale, { title: "Made-up given on", assignedTo: casey.id });
    const seen = (await asSystem((db) => loadTodo(db, moved.id, today)))!.updatedAt.toISOString();
    await editTodo(kale, moved.id, { title: "Made-up given on", assignedTo: "" }, seen);
    expect(await sweep()).toEqual([]);
  });

  it("a to-do the AI added reaches the person it ran for, and is said to be the AI's", async () => {
    await asUser(kale.id, (tx) => addTodoIn(tx, aiActorFor(kale), { title: "Made-up AI to-do", assignedTo: kale.id }));
    const sent = await sweep();
    expect(sent.map((email) => email.to)).toEqual([kale.email]);
    expect(sent[0].text).toContain("The AI added a to-do for you:");
    expect(sent[0].text).not.toContain("gave you");
  });
});

describe("each person's own choices", () => {
  it("shows a person only the kinds that can reach them, with the morning email off at first for an Advisor", async () => {
    const shown = async (actor: Actor) => (await asUser(actor.id, (tx) => loadNoticeChoices(tx, actor))).map((choice) => [choice.label, choice.on]);
    expect(await shown(kale)).toEqual([
      ["A proposal is waiting for your approval", true],
      ["Something was approved by one Owner alone", true],
      ["Someone gives you a to-do", true],
      ["Each morning: your to-dos that are due, and what is coming up", true],
    ]);
    expect(await shown(karen)).toEqual([["Each morning: your to-dos that are due, and what is coming up", false]]);
  });

  it("a kind that is switched off is not sent, and comes back when it is switched on", async () => {
    expect(await saveNoticeChoices(casey, { proposal_waiting: false })).toEqual({ changed: true });
    expect(await saveNoticeChoices(casey, { proposal_waiting: false })).toEqual({ changed: false });
    const id = await propose(kale, "Closing Procedures", "Made-up closing");
    expect(await sweep()).toEqual([]);
    await saveNoticeChoices(casey, { proposal_waiting: true });
    expect((await sweep()).map((email) => email.subject)).toEqual(["Waiting for your approval: Made-up closing"]);
    await withdrawProposal(kale, id);
  });

  it("refuses a kind that is not theirs and anything that is not on or off, and writes a line for each change", async () => {
    await expect(saveNoticeChoices(karen, { proposal_waiting: true })).rejects.toThrow("Your choices could not be read");
    await expect(saveNoticeChoices(kale, { digest: "yes" })).rejects.toThrow("Your choices could not be read");
    await expect(saveNoticeChoices(kale, { made_up: true })).rejects.toThrow("Your choices could not be read");
    await expect(saveNoticeChoices(kale, null)).rejects.toThrow("Your choices could not be read");
    await saveNoticeChoices(karen, { digest: true });
    const lines = await asSystem((db) => db.query.activityLog.findMany({ where: (log, { eq: is }) => is(log.action, "notice_choice.changed") }));
    expect(lines.at(-1)).toMatchObject({ userId: karen.id, summary: 'Switched on their own email "Each morning: your to-dos that are due, and what is coming up"' });
    await saveNoticeChoices(karen, { digest: false });
  });
});

describe("when sending fails, and who is left out", () => {
  it("tries again ten minutes later at the earliest, three times in all, and never holds a transaction open while it sends", async () => {
    const id = await propose(kale, "Policies and Expectations", "Made-up policy");
    const start = Date.now();
    let tries = 0;
    const failing = async (now: Date) =>
      sendDueNotices({
        send: async () => {
          tries += 1;
          // (A query on another handle: with a transaction held open it would never come back on the embedded database.)
          await asSystem((db) => db.select({ id: users.id }).from(users));
          throw new Error("made-up failure");
        },
        baseUrl: BASE,
        now,
      });
    expect(await failing(new Date(start))).toEqual({ sent: 0, failed: 1 });
    // Not tried again yet, and counted as still owed (so the daily address does not answer that all is well).
    expect(await failing(new Date(start + 9 * MINUTE))).toEqual({ sent: 0, failed: 1 });
    expect(tries).toBe(1);
    expect(await failing(new Date(start + 11 * MINUTE))).toEqual({ sent: 0, failed: 1 });
    expect(await failing(new Date(start + 22 * MINUTE))).toEqual({ sent: 0, failed: 1 });
    // Three tries: it is left alone from here on.
    expect(await failing(new Date(start + 40 * MINUTE))).toEqual({ sent: 0, failed: 0 });
    expect(await sweep(new Date(start + 60 * MINUTE))).toEqual([]);
    expect(tries).toBe(3);
    const [row] = await asSystem((db) => db.select().from(noticesSent).where(eq(noticesSent.key, id)));
    expect(row).toMatchObject({ attempts: 3, sentAt: null, kind: "proposal_waiting", userId: casey.id });
    await withdrawProposal(kale, id);
  });

  it("an email that failed once goes out on the next try and is then stamped as sent", async () => {
    const id = await propose(kale, "Mission and Culture", "Made-up mission");
    const start = Date.now();
    await sendDueNotices({ send: async () => Promise.reject(new Error("made-up failure")), baseUrl: BASE, now: new Date(start) });
    expect((await sweep(new Date(start + 11 * MINUTE))).map((email) => email.subject)).toEqual(["Waiting for your approval: Made-up mission"]);
    const [row] = await asSystem((db) => db.select().from(noticesSent).where(eq(noticesSent.key, id)));
    expect(row.attempts).toBe(2);
    expect(row.sentAt).not.toBeNull();
    await withdrawProposal(kale, id);
  });

  it("someone who was removed gets nothing", async () => {
    const dana = await insertUser("Dana", "dana@example.com", "owner");
    const id = await propose(kale, "Legal Entities", "Made-up entities");
    await removeUser(kale, dana.id);
    expect((await sweep()).map((email) => email.to)).toEqual([casey.email]);
    await withdrawProposal(kale, id);
  });

  it("what was emailed is recorded with ids only: no address and no words", async () => {
    const rows = await asSystem((db) => db.select().from(noticesSent));
    expect(rows.length).toBeGreaterThan(5);
    const all = JSON.stringify(rows);
    expect(all).not.toContain("@");
    expect(all).not.toContain("Made-up");
  });
});
