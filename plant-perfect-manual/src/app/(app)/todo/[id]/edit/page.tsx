import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { toSectionOptions } from "@/components/notes/data";
import { TodoForm } from "@/components/records/TodoForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { canEditRecord } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { centralDateKey } from "@/lib/time";
import { loadTodo, todoPath } from "@/lib/todos";
import { listAssignable } from "@/lib/users";

export const metadata: Metadata = { title: "Edit to-do" };

/**
 * Changing a to-do. `canEditRecord` decides who gets the form: someone who
 * may manage records, for a to-do that has not been removed. Anyone else
 * is sent to the to-do's page. (The form's "Save changes" asks the same
 * before it has this page drawn again in place, see `redrawFormPage`.)
 *
 * The form is handed `seen`, the time the to-do was last changed as this
 * page read it, and the people and sections there are now. A person who
 * can no longer be chosen, and a section that has been archived since,
 * stay offered as the to-do's current choices, and saving leaves them.
 */
export default async function EditTodoPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const data = await asUser(user.id, async (tx) => {
    const todo = await loadTodo(tx, id, centralDateKey());
    return todo ? { todo, people: await listAssignable(tx), tree: await loadTree(tx) } : null;
  });
  if (!data) notFound();
  const { todo, people, tree } = data;
  if (!canEditRecord(user, todo)) redirect(todoPath(todo.id));

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href={todoPath(todo.id)}>Back to the to-do</Link>
        </nav>
        <h1>Edit to-do</h1>
      </div>
      <TodoForm
        mode="edit"
        todoId={todo.id}
        seen={todo.updatedAt.toISOString()}
        people={people.map((person) => ({ id: person.id, label: person.name }))}
        currentPerson={todo.assignedTo ? { id: todo.assignedTo.id, label: todo.assignedTo.name } : null}
        sections={toSectionOptions(tree)}
        currentSection={todo.section ? { id: todo.section.id, label: todo.section.label } : null}
        initial={{
          title: todo.title,
          dueDate: todo.dueDate,
          assignedTo: todo.assignedTo?.id ?? null,
          status: todo.status,
          priority: todo.priority,
          businessTag: todo.businessTag,
          sectionId: todo.section?.id ?? null,
          description: todo.description,
        }}
      />
    </>
  );
}
