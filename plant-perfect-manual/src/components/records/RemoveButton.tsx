"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { ActionResult } from "@/lib/actions";

/** Shown when a request never reached the app (for example no phone signal). */
const NOT_SENT = "That did not go through. Check your connection and try again.";

type Props = {
  /** Asked in place before anything happens. It says that nothing is deleted. */
  question: string;
  /** The words on the button that goes ahead: "Remove vendor". */
  yes: string;
  /** Removes the record. Its answer says whether it worked. */
  action: () => Promise<ActionResult<unknown>>;
};

/**
 * "Remove" on a record's page. It asks first, right where it stands (no
 * pop-up), and the question takes the place of the row of buttons it is
 * in. Removing hides the record; it can be restored.
 */
export function RemoveButton({ question, yes, action }: Props) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();
  const asked = useRef<HTMLDivElement>(null);

  // The question is taller than the button it takes the place of. At the
  // foot of a page on a phone its two buttons would open below the screen,
  // and it would look as if nothing had happened: bring it into view.
  useEffect(() => {
    if (asking) asked.current?.scrollIntoView({ block: "nearest" });
  }, [asking]);

  const problem = error && (
    <p className="notice error action-error" role="alert">
      {error}
    </p>
  );

  if (!asking) {
    return (
      <>
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => {
            setError(null);
            setAsking(true);
          }}
        >
          Remove
        </button>
        {problem}
      </>
    );
  }

  return (
    <div ref={asked} className="action-confirm record-remove-question" role="group" aria-label="Remove">
      <p>{question}</p>
      <div className="row">
        <button
          type="button"
          className="btn btn-danger"
          disabled={busy}
          onClick={() =>
            startWork(async () => {
              let result: ActionResult<unknown>;
              try {
                result = await action();
              } catch {
                result = { ok: false, error: NOT_SENT };
              }
              if (result.ok) {
                setError(null);
                setAsking(false);
              } else {
                setError(result.error);
              }
            })
          }
        >
          {yes}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            setError(null);
            setAsking(false);
          }}
        >
          Keep it
        </button>
      </div>
      {problem}
    </div>
  );
}
