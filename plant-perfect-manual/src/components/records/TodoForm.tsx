"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addTodoAction, editTodoAction } from "@/app/(app)/todo/actions";
import { useDraftOwner } from "@/components/DraftOwner";
import type { SectionOption } from "@/components/notes/data";
import type { BusinessTag } from "@/lib/business";
import { newTodoDescriptionDraftKey, todoDescriptionDraftKey, todoFromNoteDescriptionDraftKey } from "@/lib/drafts";
import {
  NO_SECTION_CHOICE,
  TODO_LABELS,
  TODO_PRIORITIES,
  TODO_PRIORITY_LABELS,
  TODO_STATUSES,
  TODO_STATUS_LABELS,
  type TodoPriority,
  type TodoStatus,
  UNASSIGNED_CHOICE,
  notePath,
  todoPath,
} from "@/lib/record-fields";
import type { RichDoc } from "@/lib/richtext";
import { BusinessChoice } from "./BusinessChoice";
import { Choices, DateBox, SelectBox, TextBox } from "./Field";
import { NotesBox } from "./NotesBox";
import { RecordForm, useRecordForm } from "./RecordForm";
import { type Choice, SectionSelect, offered } from "./SectionSelect";

type Props = {
  /** A new to-do, or changes to one there is. */
  mode: "new" | "edit";
  todoId?: string;
  /**
   * Editing: the time the to-do was last changed when its edit page was
   * drawn (`updatedAt.toISOString()`). It is read from this prop at the
   * moment of sending and never copied: after a refused press the page is
   * drawn again in place and hands over the newer time, so the next press
   * goes through.
   */
  seen?: string;
  /** The people a to-do can be given to, as they are now (`listAssignable`). */
  people: Choice[];
  /** Editing: the person it is given to now. They stay offered when they can no longer be chosen for a new pick. */
  currentPerson?: Choice | null;
  /** Every manual section in use, in manual order. */
  sections: SectionOption[];
  /** Editing: the section it is linked to now. It stays offered when it has been archived since. */
  currentSection?: Choice | null;
  /** A new to-do made from a Daily Log note: the note, which the to-do keeps as where it came from. */
  sourceNote?: { id: string; logDate: string; label: string } | null;
  /** Values to start from (editing, or what a note hands a new to-do). */
  initial?: {
    title?: string;
    dueDate?: string | null;
    assignedTo?: string | null;
    status?: TodoStatus;
    priority?: TodoPriority;
    businessTag?: BusinessTag | null;
    sectionId?: string | null;
    description?: RichDoc | null;
  };
};

const STATUS_CHOICES = TODO_STATUSES.map((status) => ({ value: status, text: TODO_STATUS_LABELS[status] }));
const PRIORITY_CHOICES = TODO_PRIORITIES.map((priority) => ({ value: priority, text: TODO_PRIORITY_LABELS[priority] }));

/**
 * The to-do form with every field: one page, one button at the bottom.
 * Everything typed is held here, in the open page: a refusal from the app
 * is shown in place and nothing is lost. (This form must never get a `key`
 * that changes with the record: it would be rebuilt, and lose what was
 * typed.)
 */
export function TodoForm({
  mode,
  todoId,
  seen,
  people,
  currentPerson = null,
  sections,
  currentSection = null,
  sourceNote = null,
  initial = {},
}: Props) {
  const router = useRouter();
  const ids = useId();
  const owner = useDraftOwner();
  const editing = mode === "edit" && todoId !== undefined;

  const [title, setTitle] = useState(initial.title ?? "");
  const [dueDate, setDueDate] = useState(initial.dueDate ?? "");
  const [assignedTo, setAssignedTo] = useState(initial.assignedTo ?? "");
  const [status, setStatus] = useState<TodoStatus>(initial.status ?? "open");
  const [priority, setPriority] = useState<TodoPriority>(initial.priority ?? "normal");
  const [business, setBusiness] = useState<BusinessTag | "">(initial.businessTag ?? "");
  const [sectionId, setSectionId] = useState(initial.sectionId ?? "");
  const { error, busy, send, notesReady, readNotes, notesSaved } = useRecordForm<{ id: string }>();

  // The person it is given to stays in the box when they are no longer among the people on offer.
  const keptPerson = currentPerson && !people.some((person) => person.id === currentPerson.id) ? currentPerson : null;
  const personOptions = [...(keptPerson ? [keptPerson] : []), ...people].map((person) => ({ value: person.id, text: person.label }));
  // What a box shows is what is sent: a person or a section that is no
  // longer in its box counts as not chosen.
  const shownPerson = offered(assignedTo, people, keptPerson);

  const submit = () => {
    const form = {
      title,
      dueDate,
      description: readNotes(),
      assignedTo: shownPerson,
      status,
      priority,
      businessTag: business,
      sectionId: offered(sectionId, sections, currentSection),
      ...(sourceNote ? { sourceNoteId: sourceNote.id } : {}),
    };
    send(
      () => (editing ? editTodoAction(todoId, form, seen) : addTodoAction(form)),
      (result) => {
        notesSaved();
        const id = editing ? todoId : result.data?.id;
        router.push(id ? todoPath(id) : "/todo");
      },
      !editing,
    );
  };

  const draftKey = editing
    ? todoDescriptionDraftKey(owner, todoId)
    : sourceNote
      ? todoFromNoteDescriptionDraftKey(owner, sourceNote.id)
      : newTodoDescriptionDraftKey(owner);

  return (
    <RecordForm
      label={editing ? "Edit to-do" : "New to-do"}
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel={editing ? "Save changes" : "Add to-do"}
      cancelHref={editing ? todoPath(todoId) : sourceNote ? notePath(sourceNote) : "/todo"}
    >
      {sourceNote && (
        <p className="todo-source">
          {TODO_LABELS.sourceNote}: <Link href={notePath(sourceNote)}>{sourceNote.label}</Link>
        </p>
      )}
      <TextBox id={`${ids}-title`} label={TODO_LABELS.title} hint="What has to be done, in a few words." value={title} onChange={setTitle} />
      <DateBox id={`${ids}-due`} label={TODO_LABELS.dueDate} hint="A to-do with a due date shows on Today when that day comes." value={dueDate} onChange={setDueDate} />
      <SelectBox
        id={`${ids}-person`}
        label={TODO_LABELS.assignedTo}
        value={shownPerson}
        onChange={setAssignedTo}
        none={UNASSIGNED_CHOICE}
        options={personOptions}
      />
      <Choices legend={TODO_LABELS.status} name={`${ids}-status`} choices={STATUS_CHOICES} value={status} onChange={setStatus} />
      <Choices legend={TODO_LABELS.priority} name={`${ids}-priority`} choices={PRIORITY_CHOICES} value={priority} onChange={setPriority} />
      <BusinessChoice name={`${ids}-business`} value={business} onChange={setBusiness} />
      <SectionSelect
        id={`${ids}-section`}
        label={TODO_LABELS.section}
        hint="The manual section this to-do belongs with, if any."
        options={sections}
        current={currentSection}
        value={sectionId}
        onChange={setSectionId}
        none={NO_SECTION_CHOICE}
      />
      <NotesBox label={TODO_LABELS.description} initialDoc={initial.description ?? null} draftKey={draftKey} onReady={notesReady} />
    </RecordForm>
  );
}
