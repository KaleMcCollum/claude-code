"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addHandbookAction, editHandbookAction } from "@/app/(app)/export/handbook/actions";
import { Field, TextBox } from "@/components/records/Field";
import { RecordForm, useRecordForm } from "@/components/records/RecordForm";

/** A section as the form shows it: one that can be a part, or one already chosen. */
export type PartOption = {
  id: string;
  /** "2.1 Wages" */
  label: string;
  /** How far in it stands in the manual (1 = top). */
  depth: number;
  /** Why it cannot be a part right now, in words ("no official text yet"); null when it can. */
  cannot: string | null;
};

type Props = {
  mode: "new" | "edit";
  handbookId?: string;
  /**
   * Editing: the time the handbook was last changed when its edit page was
   * drawn. Read from this prop at the moment of sending and never copied:
   * after a refused press the page is drawn again in place and hands over
   * the newer time.
   */
  seen?: string;
  labels: { title: string; subtitle: string };
  initial: { title: string; subtitle: string; sectionIds: string[] };
  /** Every section in use, in the manual's order, as it is now. */
  options: PartOption[];
  /**
   * Saved parts that are no longer among the sections in use, with their
   * names, so the form can still show them (they have to be taken out
   * before saving).
   */
  gone: PartOption[];
};

/**
 * The handbook form: a title, a line under it, and the parts in the order
 * they will have in the file. Everything is held here, in the open page: a
 * refusal from the app is shown in place and nothing is lost. (This form
 * must never get a `key` that changes with the handbook.)
 */
export function HandbookForm({ mode, handbookId, seen, labels, initial, options, gone }: Props) {
  const router = useRouter();
  const ids = useId();
  const editing = mode === "edit" && handbookId !== undefined;
  const [title, setTitle] = useState(initial.title);
  const [subtitle, setSubtitle] = useState(initial.subtitle);
  const [parts, setParts] = useState<string[]>(initial.sectionIds);
  const [adding, setAdding] = useState("");
  const { error, busy, send } = useRecordForm<{ id: string }>();

  const known = new Map([...gone, ...options].map((option) => [option.id, option]));
  const chosen = new Set(parts);
  // What the box shows is what is added: a choice that is no longer on offer counts as none.
  const toAdd = options.some((option) => option.id === adding && option.cannot === null && !chosen.has(option.id)) ? adding : "";

  const move = (index: number, by: -1 | 1) => {
    const next = [...parts];
    const [part] = next.splice(index, 1);
    next.splice(index + by, 0, part);
    setParts(next);
  };

  const submit = () => {
    const form = { title, subtitle, sectionIds: parts };
    send(
      () => (editing ? editHandbookAction(handbookId, form, seen) : addHandbookAction(form)),
      (result) => {
        const id = editing ? handbookId : result.data?.id;
        router.push(id ? `/export/handbook/${id}` : "/export/handbook");
      },
      !editing,
    );
  };

  return (
    <RecordForm
      label={editing ? "Edit handbook" : "New handbook"}
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel="Save"
      cancelHref={editing ? `/export/handbook/${handbookId}` : "/export/handbook"}
    >
      <TextBox id={`${ids}-title`} label={labels.title} hint="Printed on the first page." value={title} onChange={setTitle} />
      <TextBox
        id={`${ids}-subtitle`}
        label={labels.subtitle}
        hint="A second, smaller line on the first page. It can be left empty."
        value={subtitle}
        onChange={setSubtitle}
      />

      <section className="handbook-parts" aria-labelledby={`${ids}-parts`}>
        <h2 id={`${ids}-parts`}>Parts</h2>
        <p className="hint">
          The handbook has these sections of the manual, in this order. It always has their official text as it is on the day
          you export, and never any discussion.
        </p>
        {parts.length === 0 ? (
          <p className="muted">No parts yet. Add the first one below.</p>
        ) : (
          <ol className="handbook-part-list" aria-label="Parts in order">
            {parts.map((id, index) => {
              const part = known.get(id);
              const name = part?.label ?? "A section that is no longer in the manual";
              return (
                <li key={id}>
                  <span className="handbook-part-name">
                    {name}
                    {part?.cannot && <span className="record-flag"> ({part.cannot})</span>}
                  </span>
                  <span className="row handbook-part-buttons">
                    <button type="button" className="btn" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                      Up
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Move ${name} down`}
                      disabled={index === parts.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      Down
                    </button>
                    <button type="button" className="btn" aria-label={`Take out ${name}`} onClick={() => setParts(parts.filter((part) => part !== id))}>
                      Take out
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}

        <Field id={`${ids}-add`} label="Add a part" hint="A section with no official text cannot be a part yet.">
          <div className="row">
            <select
              id={`${ids}-add`}
              className="select"
              value={toAdd}
              aria-describedby={`${ids}-add-hint`}
              onChange={(event) => setAdding(event.target.value)}
            >
              <option value="">Choose a section</option>
              {options.map((option) => (
                <option key={option.id} value={option.id} disabled={option.cannot !== null || chosen.has(option.id)}>
                  {"\u00a0\u00a0".repeat(Math.max(0, option.depth - 1))}
                  {option.label}
                  {chosen.has(option.id) ? " (already a part)" : option.cannot ? ` (${option.cannot})` : ""}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              disabled={toAdd === ""}
              onClick={() => {
                setParts([...parts, toAdd]);
                setAdding("");
              }}
            >
              Add
            </button>
          </div>
        </Field>
      </section>
    </RecordForm>
  );
}
