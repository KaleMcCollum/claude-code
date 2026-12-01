"use client";

import { NEW_VENDOR, NEW_VENDOR_CHOICE, NEW_VENDOR_LABEL } from "@/lib/record-fields";
import { Field, TextBox } from "./Field";
import { type Choice, offered } from "./SectionSelect";

type Props = {
  id: string;
  /** What the box is called on this form: "Vendor" (a refusal names it so). */
  label: string;
  /** Every vendor that can be picked, A to Z (`listVendorChoices`). */
  choices: Choice[];
  /**
   * The vendor the record already points at, when it has been removed
   * since: `{ id, label: "Old Mill Pottery (removed)" }`, as the rules
   * layer names it. It stays the current choice, and saving leaves it.
   */
  current?: Choice | null;
  /** A vendor's id, `NEW_VENDOR`, or "" while nothing is chosen. */
  value: string;
  onChange: (next: string) => void;
  /** What is typed in "Company or name" (sent only with "New vendor"). */
  newName: string;
  onNewName: (next: string) => void;
};

/**
 * What the vendor box of a form shows right now, which is what the form
 * sends: the chosen vendor's id, `NEW_VENDOR`, or "" when nothing is
 * chosen. A vendor that was removed while the form was open is no longer
 * in the list (the form's page is drawn again after a refused press), and
 * then counts as nothing chosen.
 */
export function pickedVendor(value: string, choices: Choice[], current?: Choice | null): string {
  return value === NEW_VENDOR ? value : offered(value, choices, current);
}

/**
 * The vendor of an order deadline, a quote or a payment: one of the
 * vendors there are, or "New vendor", which opens one box for its company
 * or name right here. The new vendor is saved together with the record, so
 * nobody has to leave a half-filled form to add it first.
 */
export function VendorPicker({ id, label, choices, current, value, onChange, newName, onNewName }: Props) {
  const kept = current && !choices.some((choice) => choice.id === current.id) ? current : null;
  const shown = pickedVendor(value, choices, kept);
  return (
    <>
      <Field id={id} label={label}>
        <select id={id} className="select" value={shown} onChange={(event) => onChange(event.target.value)}>
          <option value="">Choose a vendor</option>
          <option value={NEW_VENDOR}>{NEW_VENDOR_CHOICE}</option>
          {kept && <option value={kept.id}>{kept.label}</option>}
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </Field>
      {shown === NEW_VENDOR && (
        <div className="new-vendor">
          <TextBox
            id={`${id}-new`}
            label={NEW_VENDOR_LABEL}
            hint="It is added to the vendors when you save this. Its phone number and the rest can be filled in on its own page afterwards."
            value={newName}
            onChange={onNewName}
          />
        </div>
      )}
    </>
  );
}
