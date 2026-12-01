"use client";

import { useOptimistic, useState, useTransition } from "react";
import type { ActionResult } from "@/lib/actions";

/** Shown when a request never reached the app (for example no phone signal). */
const NOT_SENT = "That did not go through. Check your connection and try again.";

type Props = {
  /** Says which record the box is for, since the same box repeats down a list: "Status of Spring annuals". */
  label: string;
  /** The status the record has now. */
  value: string;
  /** Every status it can have, in order, with the word shown for each. */
  options: { value: string; text: string }[];
  /** Sets the status. Its answer says whether it worked. */
  action: (next: string) => Promise<ActionResult<unknown>>;
};

/**
 * The status of a record, changed right where it is shown: choose another
 * one and it is saved (two taps on a phone). The new word shows at once; a
 * refusal is shown in place and the box goes back to what is saved.
 */
export function StatusSelect({ label, value, options, action }: Props) {
  const [shown, show] = useOptimistic(value);
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();

  return (
    <>
      <select
        className="select status-select"
        aria-label={label}
        value={shown}
        disabled={busy}
        onChange={(event) => {
          const next = event.target.value;
          startWork(async () => {
            show(next);
            let result: ActionResult<unknown>;
            try {
              result = await action(next);
            } catch {
              result = { ok: false, error: NOT_SENT };
            }
            setError(result.ok ? null : result.error);
          });
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.text}
          </option>
        ))}
      </select>
      {error && (
        <p className="notice error action-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
