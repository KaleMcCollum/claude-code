import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { toSectionOptions } from "@/components/notes/data";
import { TodoForm } from "@/components/records/TodoForm";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/permissions";
import { loadTree } from "@/lib/sections";
import { todoStartFromNote } from "@/lib/todos";
import { listAssignable } from "@/lib/users";

export const metadata: Metadata = { title: "New to-do" };

type Params = { [key: string]: string | string[] | undefined };

/**
 * Adding a to-do with every field, or making one from a Daily Log note
 * (`?note=<id>`, where "To-do" under a note leads). Only someone who may
 * manage records (an Owner) gets the form; anyone else is sent to the
 * list.
 *
 * A to-do made from a note keeps the note as where it came from, and
 * starts with the note's business and, when the note is filed under
 * exactly one section, that section (`todoStartFromNote`). When the note
 * cannot be found (it may have been removed) the page says so and shows
 * no form. (The form's button asks the same before it has this page drawn
 * again in place: `newFormStillShown` in the to-do actions.)
 */
export default async function NewTodoPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  if (!can(user, "manage_records")) redirect("/todo");
  const { note } = await searchParams;
  const fromNote = note !== undefined;
  const { start, people, tree } = await asUser(user.id, async (tx) => ({
    // (The address can hold anything; the rules read it.)
    start: fromNote ? await todoStartFromNote(tx, note) : null,
    people: await listAssignable(tx),
    tree: await loadTree(tx),
  }));

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/todo">To-do</Link>
        </nav>
        <h1>New to-do</h1>
      </div>
      {fromNote && !start ? (
        <p className="notice">
          The note this to-do was to be made from can no longer be found (it may have been removed). A to-do can
          still be added from the <Link href="/todo">To-do</Link> page.
        </p>
      ) : (
        <TodoForm
          mode="new"
          people={people.map((person) => ({ id: person.id, label: person.name }))}
          sections={toSectionOptions(tree)}
          sourceNote={start?.sourceNote ?? null}
          initial={start ? { businessTag: start.businessTag, sectionId: start.section?.id ?? null } : undefined}
        />
      )}
    </>
  );
}
