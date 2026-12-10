"use client";

import {
  NEW_VENDOR,
  NEW_VENDOR_CHOICE,
  NEW_VENDOR_LABEL,
  PAID_TO_TYPED,
  PAID_TO_TYPED_CHOICE,
  PAID_TO_TYPED_LABEL,
} from "@/lib/record-fields";
import { Field, TextBox } from "./Field";
import { type Choice, offered } from "./SectionSelect";

type Props = {
  id: string;
  /** What the box is called on this form: "Vendor", "Paid to" (a refusal names it so). */
  label: string;
  /** The first line, shown while nothing is chosen. */
  none?: string;
  /** Every vendor that can be picked, A to Z (`listVendorChoices`). */
  choices: Choice[];
  /**
   * The vendor the record already points at, when it has been removed
   * since: `{ id, label: "Old Mill Pottery (removed)" }`, as the rules
   * layer names it. It stays the current choice, and saving leaves it.
   */
  current?: Choice | null;
  /** A vendor's id, `NEW_VENDOR`, `PAID_TO_TYPED` (only with `typed`), or "" while nothing is chosen. */
  value: string;
  onChange: (next: string) => void;
  /** What is typed in "Company or name" (sent only with "New vendor"). */
  newName: string;
  onNewName: (next: string) => void;
  /**
   * Only on the payment form, whose "Paid to" may be someone who is not
   * kept as a vendor (a permit office): the box then also offers "Someone
   * else (type the name)", which opens one box for that name.
   */
  typed?: { name: string; onName: (next: string) => void };
};

/**
 * What the vendor box of a form shows right now, which is what the form
 * sends: the chosen vendor's id, `NEW_VENDOR`, `PAID_TO_TYPED` where the
 * box offers it (`typed`), or "" when nothing is chosen. A vendor that was
 * removed while the form was open is no longer in the list (the form's
 * page is drawn again after a refused press), and then counts as nothing
 * chosen.
 */
export function pickedVendor(
  value: string,
  choices: Choice[],
  current?: Choice | null,
  options: { typed?: boolean } = {},
): string {
  if (value === NEW_VENDOR) return value;
  if (value === PAID_TO_TYPED) return options.typed ? value : "";
  return offered(value, choices, current);
}

/**
 * The vendor of an order deadline or a quote, and who a payment was paid
 * to: one of the vendors there are, or "New vendor", which opens one box
 * for its company or name right here. The new vendor is saved together
 * with the record, so nobody has to leave a half-filled form to add it
 * first.
 */
export function VendorPicker({
  id,
  label,
  none = "Choose a vendor",
  choices,
  current,
  value,
  onChange,
  newName,
  onNewName,
  typed,
}: Props) {
  const kept = current && !choices.some((choice) => choice.id === current.id) ? current : null;
  const shown = pickedVendor(value, choices, kept, { typed: typed !== undefined });
  return (
    <>
      <Field id={id} label={label}>
        <select id={id} className="select" value={shown} onChange={(event) => onChange(event.target.value)}>
          <option value="">{none}</option>
          <option value={NEW_VENDOR}>{NEW_VENDOR_CHOICE}</option>
          {typed && <option value={PAID_TO_TYPED}>{PAID_TO_TYPED_CHOICE}</option>}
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
      {typed && shown === PAID_TO_TYPED && (
        <div className="new-vendor">
          <TextBox
            id={`${id}-typed`}
            label={PAID_TO_TYPED_LABEL}
            hint="For someone you do not keep as a vendor, such as a permit office. Only the name is kept, with this payment."
            value={typed.name}
            onChange={typed.onName}
          />
        </div>
      )}
    </>
  );
}
