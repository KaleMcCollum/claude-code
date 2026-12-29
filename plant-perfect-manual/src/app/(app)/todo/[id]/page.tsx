import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { RichText } from "@/components/RichText";
import { AiMark } from "@/components/ai/AiMark";
import { AiUndo } from "@/components/ai/AiUndo";
import { ActionButton } from "@/components/decisions/ActionButton";
import { OnTimeline } from "@/components/records/OnTimeline";
import { Fact, Facts, HistoryLine } from "@/components/records/RecordFacts";
import { RemoveButton } from "@/components/records/RemoveButton";
import { StatusSelect } from "@/components/records/StatusSelect";
import { asUser } from "@/db/client";
import { aiActionFor, toAiLine } from "@/lib/ai/log";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { milestonesTiedTo } from "@/lib/milestones";
import { can } from "@/lib/permissions";
import { NO_SECTION_CHOICE, canEditRecord, historyLine, removedLine, statusSetLine } from "@/lib/records";
import { UNASSIGNED_CHOICE } from "@/lib/record-fields";
import { centralDateKey, formatDateKey } from "@/lib/time";
import {
  TODO_LABELS,
  TODO_PRIORITY_LABELS,
  TODO_STATUSES,
  TODO_STATUS_LABELS,
  loadTodo,
  notePath,
  todoDueWords,
  todoPath,
} from "@/lib/todos";
import { removeTodoAction, restoreTodoAction, setTodoStatusAction } from "../actions";

type PageProps = { params: Promise<{ id: string }> };

const STATUS_OPTIONS = TODO_STATUSES.map((status) => ({ value: status, text: TODO_STATUS_LABELS[status] }));

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  const today = centralDateKey();
  return asUser(user.id, async (tx) => {
    const todo = await loadTodo(tx, id, today);
    if (!todo) return null;
    return {
      user,
      today,
      todo,
      milestones: await milestonesTiedTo(tx, "todo", todo.id),
      // The AI action that made this to-do (null when a person made it).
      aiAction: todo.byAi ? await aiActionFor(tx, { todoId: todo.id }) : null,
    };
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? data.todo.title : "To-do not found" };
}

/**
 * One to-do: what has to be done, its status, who it is given to, when it
 * is due, its priority, the business, the manual section it is linked to,
 * the Daily Log note it was made from and its description; who added and
 * last changed it and who set its status; and the milestones of the
 * timeline that are tied to it. An Owner sets the status right here (this
 * is where "In progress" is chosen) and gets Edit and Remove. A removed
 * to-do still opens, says that it was removed, and offers Restore to Owners.
 */
export default async function TodoRecordPage({ params }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, today, todo, milestones, aiAction } = data;
  const canManage = can(user, "manage_records");
  const canChange = canEditRecord(user, todo);
  const removed = removedLine(todo, "time");

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/todo">To-do</Link>
        </nav>
        <h1>{todo.title}</h1>
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>{removed}. This to-do is hidden from the list and from Today. Nothing was deleted.</p>
          {canManage && <ActionButton label="Restore" action={restoreTodoAction.bind(null, todo.id)} />}
        </div>
      )}

      {todo.byAi && (
        <div className="ai-line small">
          <AiMark /> Made by AI{todo.sourceNote ? ` from the ${todo.sourceNote.label.replace(/^Note/, "note")}` : ""}.{" "}
          {aiAction && <AiUndo line={toAiLine(aiAction, user)} what="this to-do" />}
        </div>
      )}

      {todo.overdue && <p className="record-flag record-head-flag">{todoDueWords(todo, today)}</p>}

      <Facts>
        <Fact label={TODO_LABELS.status}>
          {canChange ? (
            <StatusSelect
              label={TODO_LABELS.status}
              value={todo.status}
              options={STATUS_OPTIONS}
              action={setTodoStatusAction.bind(null, todo.id)}
            />
          ) : (
            TODO_STATUS_LABELS[todo.status]
          )}
        </Fact>
        <Fact label={TODO_LABELS.assignedTo} empty={UNASSIGNED_CHOICE}>
          {todo.assignedTo?.name}
        </Fact>
        <Fact label={TODO_LABELS.dueDate} empty="No due date">
          {todo.dueDate && formatDateKey(todo.dueDate)}
        </Fact>
        <Fact label={TODO_LABELS.priority}>{TODO_PRIORITY_LABELS[todo.priority]}</Fact>
        <Fact label={TODO_LABELS.businessTag} empty="None">
          {todo.businessTag && BUSINESS_LABELS[todo.businessTag]}
        </Fact>
        <Fact label={TODO_LABELS.section} empty={NO_SECTION_CHOICE}>
          {todo.section &&
            // A section that is no longer in use is named, without a link.
            (todo.section.archived ? (
              todo.section.label
            ) : (
              <Link href={`/sections/${todo.section.id}`}>{todo.section.label}</Link>
            ))}
        </Fact>
        {/* Only a to-do that was made from a note says so. */}
        {todo.sourceNote && (
          <Fact label={TODO_LABELS.sourceNote}>
            {todo.sourceNote.removed ? (
              todo.sourceNote.label
            ) : (
              <Link href={notePath(todo.sourceNote)}>{todo.sourceNote.label}</Link>
            )}
          </Fact>
        )}
        <Fact label={TODO_LABELS.description}>{todo.description && <RichText doc={todo.description} />}</Fact>
        <OnTimeline milestones={milestones} />
      </Facts>
      <HistoryLine lines={[historyLine(todo.history), statusSetLine(todo, todo.history)]} />

      {canChange && (
        <div className="actions record-actions">
          <Link className="btn" href={`${todoPath(todo.id)}/edit`}>
            Edit
          </Link>
          <RemoveButton
            question="Remove this to-do? It is hidden, not deleted, and can be restored from the To-do page."
            yes="Remove to-do"
            action={removeTodoAction.bind(null, todo.id)}
          />
        </div>
      )}
    </article>
  );
}
