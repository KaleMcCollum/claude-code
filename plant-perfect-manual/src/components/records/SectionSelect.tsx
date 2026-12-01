"use client";

import type { SectionOption } from "@/components/notes/data";
import { Field } from "./Field";

/** One line of a box of choices. */
export type Choice = { id: string; label: string };

type Props = {
  id: string;
  label: string;
  hint?: string;
  /** Every section in use, in manual order (`toSectionOptions(tree)`). */
  options: SectionOption[];
  /**
   * The section the record already points at when that one is no longer
   * among the sections in use: `{ id, label: "Hiring (archived)" }`, as the
   * rules layer names it. It stays the current choice until another is
   * picked (a pick that has not changed is always kept).
   */
  current?: Choice | null;
  /** The chosen section's id, or "" for none. */
  value: string;
  onChange: (next: string) => void;
  /** The first line, which stands for no section. */
  none?: string;
};

/**
 * What a box shows is what is sent. The list under an open form can change
 * (the form's page is drawn again after a refused press), and a box whose
 * chosen line is no longer in its list shows its first line: so that
 * choice then counts as nothing chosen. Use it for the value the form
 * sends, and hand the same value to the box.
 */
export function offered(value: string, choices: { id: string }[], current?: { id: string } | null): string {
  if (value === "" || current?.id === value || choices.some((choice) => choice.id === value)) return value;
  return "";
}

/** One manual section, or none: the sections with their numbers in a plain box of choices. */
export function SectionSelect({ id, label, hint, options, current, value, onChange, none = "No section" }: Props) {
  // (A section that is in use again is offered once, as itself.)
  const kept = current && !options.some((option) => option.id === current.id) ? current : null;
  return (
    <Field id={id} label={label} hint={hint}>
      <select
        id={id}
        className="select"
        value={offered(value, options, kept)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{none}</option>
        {kept && <option value={kept.id}>{kept.label}</option>}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.number} {option.title}
          </option>
        ))}
      </select>
    </Field>
  );
}
