import { and, asc, eq, gte, inArray, isNull } from "drizzle-orm";
import type { Queryable } from "@/db/client";
import { activityLog, roles, todos, users } from "@/db/schema";
import type { Email } from "../mailer";
import { activeApprovers, displayTitle, listOneOwnerDecisions, listOpenProposals, waitingOn } from "../proposals";
import { loadTree } from "../sections";
import { centralDateKey } from "../time";
import { loadComingUp, loadTodayTodos } from "../today";
import { todoDueWords } from "../todos";
import { loadAllChoices, noticeIsOn } from "./choices";
import { decidedAloneEmail, digestEmail, proposalWaitingEmail, todoAssignedEmail } from "./emails";
import type { NoticeKind } from "./kinds";

/**
 * Who is owed which email, worked out from the live records and the
 * activity log. Nothing is queued when a proposal is made or a to-do is
 * given: a sweep reads what is true now, and `notices_sent` remembers what
 * has gone out.
 *
 * Only what happened in the last two days counts, so switching a choice
 * on never sends a pile of old news. Nobody is emailed about what they did
 * themselves; what the AI made does reach the person it ran for. Removed
 * people get nothing.
 *
 * These read every row there is, so they run with full access, for no
 * signed-in person. They write nothing.
 */

export const NOTICE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

export type DueNotice = { userId: string; kind: NoticeKind; key: string; email: Email };

type Person = { id: string; name: string; email: string; permissions: string[] };

async function loadPeople(q: Queryable): Promise<{ active: Map<string, Person>; names: Map<string, string>; wants: (person: Person, kind: NoticeKind) => boolean }> {
  const rows = await q
    .select({ id: users.id, name: users.name, email: users.email, permissions: roles.permissions, removedAt: users.removedAt })
    .from(users)
    .innerJoin(roles, eq(roles.key, users.roleKey));
  const choices = await loadAllChoices(q);
  return {
    active: new Map(rows.filter((row) => row.removedAt === null).map(({ id, name, email, permissions }) => [id, { id, name, email, permissions }])),
    names: new Map(rows.map((row) => [row.id, row.name])),
    wants: (person, kind) => noticeIsOn(kind, person.permissions, choices.get(person.id) ?? new Map()),
  };
}

/** The three kinds that follow something a person (or the AI) just did. */
export async function findDueNotices(q: Queryable, options: { now: Date; baseUrl: string }): Promise<DueNotice[]> {
  const { now, baseUrl } = options;
  const since = new Date(now.getTime() - NOTICE_WINDOW_MS);
  const { active, names, wants } = await loadPeople(q);
  const due: DueNotice[] = [];
  const tree = await loadTree(q);
  const approvers = await activeApprovers(q);

  // A proposal is waiting for your approval.
  for (const view of await listOpenProposals(q)) {
    if (view.createdAt < since) continue;
    const waiting = waitingOn(view, approvers);
    if (waiting?.step !== "approve") continue;
    for (const id of waiting.ids) {
      // (An AI proposal was made for its proposer, not by them: they are asked like anyone else.)
      if (id === view.proposedById && !view.byAi) continue;
      const person = active.get(id);
      if (!person || !wants(person, "proposal_waiting")) continue;
      due.push({
        userId: id,
        kind: "proposal_waiting",
        key: view.id,
        email: proposalWaitingEmail(person, baseUrl, { proposalId: view.id, title: displayTitle(view, tree), proposedBy: view.proposedByName ?? "Someone", byAi: view.byAi }),
      });
    }
  }

  // Something was approved by one Owner alone, and nobody else has approved it since.
  for (const view of await listOneOwnerDecisions(q, now)) {
    if (!view.decidedAt || view.decidedAt < since) continue;
    for (const approver of approvers) {
      if (approver.id === view.decidedById || view.approvals.some((approval) => approval.userId === approver.id)) continue;
      const person = active.get(approver.id);
      if (!person || !wants(person, "decided_alone")) continue;
      due.push({
        userId: person.id,
        kind: "decided_alone",
        key: view.id,
        email: decidedAloneEmail(person, baseUrl, { proposalId: view.id, title: displayTitle(view, tree), decidedBy: view.decidedByName ?? "One Owner", decidedAt: view.decidedAt }),
      });
    }
  }

  // Someone gave you a to-do: added with your name on it, or changed to you.
  const lines = await q
    .select({ id: activityLog.id, userId: activityLog.userId, action: activityLog.action, entityId: activityLog.entityId, data: activityLog.data })
    .from(activityLog)
    .where(and(inArray(activityLog.action, ["todo.added", "todo.changed"]), gte(activityLog.at, since)))
    .orderBy(asc(activityLog.id));
  // (The newest such line for each to-do: a to-do given, taken back and given again is one email, not two.)
  const given = new Map<string, { activityId: number; to: string; by: string | null; added: boolean }>();
  for (const line of lines) {
    const data = (line.data ?? {}) as { assignedTo?: unknown; changes?: { assignedTo?: { to?: unknown } } };
    const to = line.action === "todo.added" ? data.assignedTo : data.changes?.assignedTo?.to;
    if (!line.entityId || typeof to !== "string") continue;
    given.set(line.entityId, { activityId: line.id, to, by: line.userId, added: line.action === "todo.added" });
  }
  if (given.size > 0) {
    const today = centralDateKey(now);
    const rows = await q
      .select({ id: todos.id, title: todos.title, assignedTo: todos.assignedTo, status: todos.status, dueDate: todos.dueDate, byAi: todos.byAi })
      .from(todos)
      .where(and(inArray(todos.id, [...given.keys()]), isNull(todos.removedAt)));
    for (const todo of rows) {
      const gift = given.get(todo.id);
      // Still theirs, and still to do.
      if (!gift || todo.assignedTo !== gift.to || todo.status === "done") continue;
      // (A to-do the AI added was not given by the person it ran for.)
      const byAi = gift.added && todo.byAi;
      if (gift.by === gift.to && !byAi) continue;
      const person = active.get(gift.to);
      if (!person || !wants(person, "todo_assigned")) continue;
      due.push({
        userId: person.id,
        kind: "todo_assigned",
        key: `${todo.id}:${gift.activityId}`,
        email: todoAssignedEmail(person, baseUrl, {
          todoId: todo.id,
          title: todo.title,
          givenBy: (gift.by && names.get(gift.by)) || "Someone",
          byAi,
          dueDate: todo.dueDate,
          today,
        }),
      });
    }
  }
  return due;
}

/**
 * The morning emails for the US Central day of `now`: for each person who
 * can read and has it switched on, their own to-dos that are due or
 * overdue and Today's "Coming up", as Today lists them. Someone with
 * nothing to list gets no email.
 */
export async function findDueDigests(q: Queryable, options: { now: Date; baseUrl: string }): Promise<DueNotice[]> {
  const today = centralDateKey(options.now);
  const { active, wants } = await loadPeople(q);
  const readers = [...active.values()].filter((person) => wants(person, "digest"));
  if (readers.length === 0) return [];
  const todayTodos = await loadTodayTodos(q, today);
  const comingUp = await loadComingUp(q, today);
  const due: DueNotice[] = [];
  for (const person of readers) {
    const own = todayTodos.groups.find((group) => group.assignedTo?.id === person.id)?.todos ?? [];
    const email = digestEmail(person, options.baseUrl, {
      today,
      todos: own.map((todo) => ({ title: todo.title, dueWords: todoDueWords(todo, today) })),
      moreTodos: todayTodos.more,
      comingUp,
    });
    if (email) due.push({ userId: person.id, kind: "digest", key: today, email });
  }
  return due;
}
