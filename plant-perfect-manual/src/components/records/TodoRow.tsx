import Link from "next/link";
import { AiMark } from "@/components/ai/AiMark";
import { BUSINESS_LABELS } from "@/lib/business";
import { TODO_STATUS_LABELS, type TodoView, todoDueWords, todoPath, todoPriorityWords } from "@/lib/todos";
import { RecordRow } from "./RecordList";
import { TodoTick } from "./TodoTick";
import { DOT } from "./words";

type Props = {
  todo: TodoView;
  /** The US Central day (`centralDateKey()`), for "Dec 3" without the year and for what is overdue. */
  today: string;
  /** The person may tick it (an Owner): the row starts with its checkbox. */
  canTick: boolean;
  /** Leave the person out (under that person's own heading). */
  hideAssignee?: boolean;
  /** Leave the linked section out (on that section's own page, or under its heading). */
  hideSection?: boolean;
};

/**
 * One to-do in a list: for an Owner a checkbox that marks it Done in one
 * tap; what has to be done, leading to the to-do's page; when it is due,
 * or, in words that stand out without colour, that it is overdue; then who
 * it is given to, its status when that is not Open, its priority when that
 * is not Normal, the business, and the manual section it is linked to.
 */
export function TodoRow({ todo, today, canTick, hideAssignee = false, hideSection = false }: Props) {
  const due = todoDueWords(todo, today);
  const facts: React.ReactNode[] = [];
  if (due && !todo.overdue) facts.push(due);
  if (todo.assignedTo && !hideAssignee) facts.push(todo.assignedTo.name);
  if (todo.status !== "open") facts.push(TODO_STATUS_LABELS[todo.status]);
  const priority = todoPriorityWords(todo.priority);
  if (priority) facts.push(priority);
  if (todo.businessTag) facts.push(BUSINESS_LABELS[todo.businessTag]);
  if (todo.section && !hideSection) {
    facts.push(
      // A section that is no longer in use is named, without a link.
      todo.section.archived ? (
        todo.section.label
      ) : (
        <Link key="section" href={`/sections/${todo.section.id}`}>
          {todo.section.label}
        </Link>
      ),
    );
  }
  // A to-do the AI made carries the plain mark, last in its line.
  if (todo.byAi) facts.push(<AiMark key="ai" title="Made by the AI" />);
  return (
    <RecordRow
      href={todoPath(todo.id)}
      title={todo.title}
      className={canTick ? "todo-row" : undefined}
      lead={canTick ? <TodoTick todoId={todo.id} title={todo.title} done={todo.status === "done"} /> : undefined}
    >
      {todo.overdue && <p className="record-flag">{due}</p>}
      {facts.length > 0 && (
        <p className="muted small">
          {facts.map((fact, index) => (
            // (The facts of one row never change places.)
            <span key={index}>
              {index > 0 && DOT}
              {fact}
            </span>
          ))}
        </p>
      )}
    </RecordRow>
  );
}
