"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addMilestoneAction, editMilestoneAction } from "@/app/(app)/timeline/actions";
import {
  MILESTONE_HINTS,
  MILESTONE_LABELS,
  MILESTONE_STATUSES,
  MILESTONE_STATUS_LABELS,
  type MilestoneStatus,
  NOT_TIED_CHOICE,
  UNASSIGNED_CHOICE,
  milestonePath,
} from "@/lib/record-fields";
import { Choices, DateBox, Field, SelectBox, TextBox } from "./Field";
import { RecordForm, useRecordForm } from "./RecordForm";
import { type Choice, offered } from "./SectionSelect";

/** One group of the "Tied to" box (`listTieChoices`): "To-dos", "Order deadlines", "Quotes". */
type TieGroup = { kind: string; heading: string; choices: { value: string; label: string }[] };

type Props = {
  /** A new milestone, or changes to one there is. */
  mode: "new" | "edit";
  milestoneId?: string;
  /**
   * Editing: the time the milestone was last changed when its edit page
   * was drawn (`updatedAt.toISOString()`). It is read from this prop at
   * the moment of sending and never copied: after a refused press the page
   * is drawn again in place and hands over the newer time, so the next
   * press goes through.
   */
  seen?: string;
  /** The people a milestone can be given to, as they are now (`listAssignable`). */
  people: Choice[];
  /** Editing: the person it is given to now. They stay offered when they can no longer be chosen for a new pick. */
  currentPerson?: Choice | null;
  /** The records it can be tied to, in three groups, as they are now (`listTieChoices`). */
  ties: TieGroup[];
  /**
   * Editing: the record it is tied to now (`milestone.tie`), with the
   * sentence that says where its date and status come from
   * (`milestone.tieWords`). It stays offered when it is no longer in the
   * list (the record is done, or was removed).
   */
  currentTie?: { value: string; label: string; words: string | null } | null;
  /** Values to start from (editing). For a tied milestone the date and status are what it would start with if untied. */
  initial?: {
    name?: string;
    assignedTo?: string | null;
    tiedTo?: string;
    targetDate?: string | null;
    status?: MilestoneStatus;
  };
};

const STATUS_CHOICES = MILESTONE_STATUSES.map((status) => ({ value: status, text: MILESTONE_STATUS_LABELS[status] }));

/**
 * The milestone form: one page, one button at the bottom. A milestone that
 * is tied to a to-do, an order deadline or a quote takes its date and its
 * status from that record, so the form then shows neither box; tied to
 * nothing, it asks for both. Everything typed is held here, in the open
 * page: a refusal from the app is shown in place and nothing is lost.
 * (This form must never get a `key` that changes with the record.)
 */
export function MilestoneForm({ mode, milestoneId, seen, people, currentPerson = null, ties, currentTie = null, initial = {} }: Props) {
  const router = useRouter();
  const ids = useId();
  const editing = mode === "edit" && milestoneId !== undefined;

  const [name, setName] = useState(initial.name ?? "");
  const [assignedTo, setAssignedTo] = useState(initial.assignedTo ?? "");
  const [tiedTo, setTiedTo] = useState(initial.tiedTo ?? "");
  const [targetDate, setTargetDate] = useState(initial.targetDate ?? "");
  const [status, setStatus] = useState<MilestoneStatus>(initial.status ?? "not_started");
  const { error, busy, send } = useRecordForm<{ id: string }>();

  const keptPerson = currentPerson && !people.some((person) => person.id === currentPerson.id) ? currentPerson : null;
  const personOptions = [...(keptPerson ? [keptPerson] : []), ...people].map((person) => ({ value: person.id, text: person.label }));
  const shownPerson = offered(assignedTo, people, keptPerson);

  // What the "Tied to" box shows is what is sent: a record that is no
  // longer in the box (it was removed or finished while this form was
  // open, and is not the one the milestone already has) counts as nothing.
  const offeredTies = ties.flatMap((group) => group.choices);
  const keptTie = currentTie && !offeredTies.some((choice) => choice.value === currentTie.value) ? currentTie : null;
  const shownTie = tiedTo === "" || tiedTo === keptTie?.value || offeredTies.some((choice) => choice.value === tiedTo) ? tiedTo : "";
  const tied = shownTie !== "";

  const submit = () => {
    const form = {
      name,
      assignedTo: shownPerson,
      tiedTo: shownTie,
      // Read only while it is tied to nothing.
      targetDate,
      status,
    };
    send(
      () => (editing ? editMilestoneAction(milestoneId, form, seen) : addMilestoneAction(form)),
      (result) => {
        const id = editing ? milestoneId : result.data?.id;
        router.push(id ? milestonePath(id) : "/timeline");
      },
      !editing,
    );
  };

  return (
    <RecordForm
      label={editing ? "Edit milestone" : "New milestone"}
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel={editing ? "Save changes" : "Add milestone"}
      cancelHref={editing ? milestonePath(milestoneId) : "/timeline"}
    >
      <TextBox id={`${ids}-name`} label={MILESTONE_LABELS.name} hint="A few words, for example: plants ordered" value={name} onChange={setName} />
      <Field id={`${ids}-tie`} label={MILESTONE_LABELS.tiedTo} hint={`${MILESTONE_HINTS.tiedTo}.`}>
        <select
          id={`${ids}-tie`}
          className="select"
          value={shownTie}
          aria-describedby={`${ids}-tie-hint`}
          onChange={(event) => setTiedTo(event.target.value)}
        >
          <option value="">{NOT_TIED_CHOICE}</option>
          {keptTie && <option value={keptTie.value}>{keptTie.label}</option>}
          {ties.map(
            (group) =>
              group.choices.length > 0 && (
                <optgroup key={group.kind} label={group.heading}>
                  {group.choices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </optgroup>
              ),
          )}
        </select>
      </Field>
      {tied ? (
        <p className="milestone-tied-note">
          {shownTie === currentTie?.value && currentTie.words
            ? currentTie.words
            : "The date and status will come from the record chosen above. Change them there."}
        </p>
      ) : (
        <>
          <DateBox id={`${ids}-date`} label={MILESTONE_LABELS.targetDate} value={targetDate} onChange={setTargetDate} />
          <Choices legend={MILESTONE_LABELS.status} name={`${ids}-status`} choices={STATUS_CHOICES} value={status} onChange={setStatus} />
        </>
      )}
      <SelectBox
        id={`${ids}-person`}
        label={MILESTONE_LABELS.assignedTo}
        value={shownPerson}
        onChange={setAssignedTo}
        none={UNASSIGNED_CHOICE}
        options={personOptions}
      />
    </RecordForm>
  );
}
