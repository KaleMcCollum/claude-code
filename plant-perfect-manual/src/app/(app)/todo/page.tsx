import type { Metadata } from "next";
import Link from "next/link";
import { ActionButton } from "@/components/decisions/ActionButton";
import { AddressChoices } from "@/components/records/AddressChoices";
import { QuickAddTodo } from "@/components/records/QuickAddTodo";
import { ListCut, RecordList, RecordRow, RemovedFold } from "@/components/records/RecordList";
import { TodoRow } from "@/components/records/TodoRow";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/permissions";
import { NO_SECTION_CHOICE, removedLine } from "@/lib/records";
import { centralDateKey } from "@/lib/time";
import {
  TODO_ORDERS,
  TODO_ORDER_LABELS,
  TODO_SHOWS,
  TODO_SHOW_LABELS,
  type TodoOrder,
  type TodoShow,
  type TodoView,
  isTodoOrder,
  isTodoShow,
  listRemovedTodos,
  listTodos,
  quickAddDue,
  todoPath,
} from "@/lib/todos";
import { UNASSIGNED_CHOICE } from "@/lib/record-fields";
import { restoreTodoAction } from "./actions";

export const metadata: Metadata = { title: "To-do" };

type Params = { [key: string]: string | string[] | undefined };

function one(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/** The list's address with its order and what it shows in it. (The usual choices are left out.) */
function listHref(order: TodoOrder, show: TodoShow): string {
  const query = new URLSearchParams();
  if (order !== TODO_ORDERS[0]) query.set("order", order);
  if (show !== TODO_SHOWS[0]) query.set("show", show);
  const text = query.toString();
  return `/todo${text ? `?${text}` : ""}`;
}

/** How the list says it is ordered, under the page's heading. */
const ORDER_WORDS: Record<TodoOrder, string> = {
  due: "By due date, the soonest first; to-dos with no due date are last.",
  assigned: "By the person each is assigned to; within a person, by due date.",
  section: "By linked section, in the order of the manual; within a section, by due date.",
};

/** What the list says when it shows nothing. */
const NOTHING_WORDS: Record<TodoShow, string> = {
  not_done: "Nothing to do. Every to-do is done.",
  open: "No to-dos are open.",
  in_progress: "No to-dos are in progress.",
  done: "No to-dos are done yet.",
  all: "No to-dos yet.",
};

/**
 * Rows that follow one another under the same heading (a person, a
 * section) put together. The rows come already in order from the rules
 * (`listTodos`); this only finds where one heading ends and the next begins.
 */
function grouped(rows: TodoView[], order: TodoOrder): { key: string; heading: string | null; rows: TodoView[] }[] {
  const groups: { key: string; heading: string | null; rows: TodoView[] }[] = [];
  for (const todo of rows) {
    const [key, heading] =
      order === "assigned"
        ? [todo.assignedTo?.id ?? "", todo.assignedTo?.name ?? UNASSIGNED_CHOICE]
        : order === "section"
          ? [todo.section?.id ?? "", todo.section?.label ?? NO_SECTION_CHOICE]
          : ["", null];
    const last = groups.at(-1);
    if (last && last.key === key) last.rows.push(todo);
    else groups.push({ key, heading, rows: [todo] });
  }
  return groups;
}

/**
 * To-dos. The page opens on a quick-add line (a title and, if wanted, a
 * due date). The list is ordered by due date, by the person assigned or
 * by linked section, and shows what is not done, one status, or all: both
 * choices live in the address. An Owner ticks a to-do Done right in its
 * row (one tap) and gets a folded list of removed to-dos at the foot;
 * Advisors read.
 */
export default async function TodoPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const params = await searchParams;
  const today = centralDateKey();
  // Only a choice that is real is kept.
  const wantedOrder = one(params.order);
  const order: TodoOrder = isTodoOrder(wantedOrder) ? wantedOrder : TODO_ORDERS[0];
  const wantedShow = one(params.show);
  const show: TodoShow = isTodoShow(wantedShow) ? wantedShow : TODO_SHOWS[0];
  const canManage = can(user, "manage_records");
  const { list, removed, any } = await asUser(user.id, async (tx) => {
    const shown = await listTodos(tx, today, { order, show });
    return {
      list: shown,
      // Only Owners can remove and restore, so only they see what was removed.
      removed: canManage ? await listRemovedTodos(tx, today) : [],
      // Is there any to-do at all? (For what the page says when the list is empty.)
      any: shown.rows.length > 0 || show === "all" ? shown.rows.length > 0 : (await listTodos(tx, today, { show: "all" }, 1)).rows.length > 0,
    };
  });
  const groups = grouped(list.rows, order);

  return (
    <>
      <div className="page-head">
        <h1>To-do</h1>
        <p className="meta">
          {ORDER_WORDS[order]}
          {canManage && " Tick a box to mark a to-do done."}
        </p>
      </div>

      {canManage && (
        <>
          <QuickAddTodo focus={one(params.new) === "1"} due={quickAddDue(params.due, today)} />
          <p className="todo-more-fields">
            <Link className="tap-link" href="/todo/new">
              Add a to-do with every field
            </Link>
          </p>
        </>
      )}

      {any && (
        <AddressChoices
          label="Order and filter of the to-dos"
          groups={[
            {
              name: "Order by",
              choices: TODO_ORDERS.map((choice) => ({
                text: TODO_ORDER_LABELS[choice],
                href: listHref(choice, show),
                current: choice === order,
              })),
            },
            {
              name: "Show",
              choices: TODO_SHOWS.map((choice) => ({
                text: TODO_SHOW_LABELS[choice],
                href: listHref(order, choice),
                current: choice === show,
              })),
            },
          ]}
        />
      )}

      {list.rows.length === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          {any ? NOTHING_WORDS[show] : NOTHING_WORDS.all}
        </p>
      ) : (
        groups.map((group) => (
          <section key={group.key} className="todo-group" aria-label={group.heading ?? "To-dos"}>
            {group.heading && <h2 className="todo-group-name">{group.heading}</h2>}
            <RecordList label={group.heading ? `To-dos: ${group.heading}` : "To-dos"}>
              {group.rows.map((todo) => (
                <TodoRow
                  key={todo.id}
                  todo={todo}
                  today={today}
                  canTick={canManage}
                  hideAssignee={order === "assigned"}
                  hideSection={order === "section"}
                />
              ))}
            </RecordList>
          </section>
        ))
      )}
      {list.more && <ListCut shown={list.rows.length} rest="Use Show to narrow the list down." />}

      <RemovedFold count={removed.length} things="to-dos">
        <RecordList label="Removed to-dos">
          {removed.map((todo) => (
            <RecordRow
              key={todo.id}
              href={todoPath(todo.id)}
              title={todo.title}
              side={<ActionButton label="Restore" ariaLabel={`Restore ${todo.title}`} action={restoreTodoAction.bind(null, todo.id)} />}
            >
              <p className="muted small">{removedLine(todo)}</p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
