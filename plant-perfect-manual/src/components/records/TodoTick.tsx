"use client";

import { useOptimistic, useState, useTransition } from "react";
import { tickTodoAction } from "@/app/(app)/todo/actions";
import type { ActionResult } from "@/lib/actions";

/** Shown when a request never reached the app (for example no phone signal). */
const NOT_SENT = "That did not go through. Check your connection and try again.";

type Props = {
  todoId: string;
  /** The to-do's title, so that each box says which to-do it is for. */
  title: string;
  /** The to-do is Done. */
  done: boolean;
};

/**
 * The checkbox in front of a to-do, in the To-do list and on Today: one
 * tap marks it Done, a second tap sets it back to Open ("In progress" is
 * chosen on the to-do itself). The tick shows at once; a refusal is shown
 * in place and the box goes back to what is saved.
 */
export function TodoTick({ todoId, title, done }: Props) {
  const [shown, show] = useOptimistic(done);
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();

  return (
    <>
      {/* (The label is the whole tap area: 44 pixels on a phone.) */}
      <label className="todo-tick">
        <input
          type="checkbox"
          aria-label={`Done: ${title}`}
          checked={shown}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.checked;
            startWork(async () => {
              show(next);
              let result: ActionResult;
              try {
                result = await tickTodoAction(todoId, next);
              } catch {
                result = { ok: false, error: NOT_SENT };
              }
              setError(result.ok ? null : result.error);
            });
          }}
        />
      </label>
      {error && (
        <p className="notice error action-error todo-tick-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
