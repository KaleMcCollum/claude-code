"use client";

/**
 * The boxes of a record's form (Phase 4): each has its label above it and,
 * where it helps, one line of explanation. They hold nothing themselves:
 * the form that uses them keeps every value, so a refused press loses
 * nothing.
 *
 * A refusal from the app names a field by its label (`VENDOR_LABELS`,
 * `ORDER_LABELS`, `QUOTE_LABELS`, `PAYMENT_LABELS` in
 * src/lib/record-fields.ts), so pass those same words as `label`.
 */

type FieldProps = {
  /** The id of the box the label belongs to. */
  id: string;
  label: string;
  /** One line under the label, in plain words. */
  hint?: string;
  children: React.ReactNode;
};

/** A label, an optional hint, and the box they belong to. */
export function Field({ id, label, hint, children }: FieldProps) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {children}
    </div>
  );
}

type BoxProps = {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (next: string) => void;
};

type TextBoxProps = BoxProps & {
  /** "tel" and "email" bring up the right keyboard on a phone. The app checks what was typed, not the browser. */
  type?: "text" | "tel" | "email";
  /** No wider than a short value needs. */
  short?: boolean;
  /**
   * Values already in use, offered by the browser while typing (a quote's
   * project: the names other quotes have). Anything else can still be typed.
   */
  suggestions?: string[];
};

/** A one-line box. */
export function TextBox({ id, label, hint, value, onChange, type = "text", short = false, suggestions }: TextBoxProps) {
  const offers = suggestions && suggestions.length > 0 ? suggestions : null;
  return (
    <Field id={id} label={label} hint={hint}>
      <input
        id={id}
        className={short ? "input short" : "input"}
        type={type}
        value={value}
        autoComplete="off"
        // A phone must not put a capital at the start of an email address.
        autoCapitalize={type === "email" ? "none" : undefined}
        aria-describedby={hint ? `${id}-hint` : undefined}
        list={offers ? `${id}-list` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {offers && (
        // The browser's own list of suggestions: no pop-up of the app's.
        <datalist id={`${id}-list`}>
          {offers.map((offer) => (
            <option key={offer} value={offer} />
          ))}
        </datalist>
      )}
    </Field>
  );
}

/**
 * A calendar day, picked with the phone's or the computer's own date
 * picker. The value is "2026-11-30", or "" while nothing is chosen.
 */
export function DateBox({ id, label, hint, value, onChange }: BoxProps) {
  return (
    <Field id={id} label={label} hint={hint}>
      <input
        id={id}
        className="input short"
        type="date"
        value={value}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

/**
 * An amount in dollars, typed the way people write one: 4200, 4,200,
 * 4200.5 or $4,200.50. The app reads it when the form is saved
 * (`parseMoney` in src/lib/money.ts) and always shows it back as $4,200.50.
 */
export function MoneyBox({ id, label, hint, value, onChange }: BoxProps) {
  return (
    <Field id={id} label={label} hint={hint}>
      <input
        id={id}
        className="input short"
        type="text"
        // The number keys with a decimal point, on a phone.
        inputMode="decimal"
        value={value}
        autoComplete="off"
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

type SelectBoxProps = BoxProps & {
  /** The first line, shown while nothing is chosen. It stands for "" (and is what is sent then). */
  none: string;
  /** The lines to choose from, in order. */
  options: { value: string; text: string }[];
};

/**
 * One choice from a list that is too long for buttons side by side (the
 * way a payment was made): a plain box of choices. What it shows is what
 * the form holds, so hand it a `value` that is "" or one of the `options`.
 */
export function SelectBox({ id, label, hint, value, onChange, none, options }: SelectBoxProps) {
  return (
    <Field id={id} label={label} hint={hint}>
      <select
        id={id}
        className="select"
        value={value}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{none}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.text}
          </option>
        ))}
      </select>
    </Field>
  );
}

type ChoiceProps<T extends string> = {
  /** What the group of choices is called: "Business", "Status". */
  legend: string;
  /** A name no other group on the page has (from `useId`). */
  name: string;
  choices: { value: T; text: string }[];
  value: T;
  onChange: (next: T) => void;
};

/** A few choices side by side, one of which is always chosen (radio buttons). */
export function Choices<T extends string>({ legend, name, choices, value, onChange }: ChoiceProps<T>) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      <div className="choices">
        {choices.map((choice) => (
          <label key={choice.value} className="check">
            <input
              type="radio"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              onChange={() => onChange(choice.value)}
            />
            <span>{choice.text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
