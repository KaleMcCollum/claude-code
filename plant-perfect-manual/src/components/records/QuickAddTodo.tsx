"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { addTodoAction } from "@/app/(app)/todo/actions";
import type { ActionResult } from "@/lib/actions";
import { TODO_QUICK_DUE_LABEL } from "@/lib/record-fields";

/** Shown when a request never reached the app (for example a phone with no signal). */
const NOT_SENT = "That did not go through. Check your connection and try again. Nothing you typed is lost.";

type Props = {
  /** Put the cursor in the title box when the page opens (`?new=1` in the address). */
  focus: boolean;
  /** What the Due box starts with, and goes back to after each save: "2026-12-01", or "" for no date. */
  due: string;
};

/**
 * The quick-add line at the top of the To-do page: what has to be done,
 * an optional due date, and Save (or Ctrl/Cmd+Enter). After a save the
 * line is ready for the next one, with the cursor back in the title box.
 * Everything else about a to-do is filled in afterwards, on the to-do
 * itself. A refusal is shown in place and nothing typed is lost.
 */
export function QuickAddTodo({ focus, due }: Props) {
  const ids = useId();
  const titleBox = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState(due);
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();

  useEffect(() => {
    if (focus) titleBox.current?.focus();
  }, [focus]);

  const save = () => {
    if (busy) return;
    setError(null);
    startWork(async () => {
      let result: ActionResult<{ id: string }>;
      try {
        // The quick-add line sends a title and a due date, and nothing else.
        result = await addTodoAction({ title, dueDate });
      } catch {
        result = { ok: false, error: NOT_SENT };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setTitle("");
      setDueDate(due);
      titleBox.current?.focus();
    });
  };

  return (
    <form
      className="todo-quick-add"
      aria-label="Add a to-do"
      // The app checks what is typed and says what is wrong in its own words.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      onKeyDown={(event) => {
        const box = event.target;
        if (event.key !== "Enter" || !(box instanceof HTMLInputElement)) return;
        // Ctrl or Cmd with Enter saves. Return on its own does not: on a
        // phone it is how the keyboard is put away.
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) save();
        else box.blur();
      }}
    >
      <div className="todo-quick-boxes">
        <div className="field todo-quick-title">
          <label htmlFor={`${ids}-title`}>New to-do</label>
          <input
            ref={titleBox}
            id={`${ids}-title`}
            className="input"
            type="text"
            value={title}
            autoComplete="off"
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-due`}>{TODO_QUICK_DUE_LABEL}</label>
          <input
            id={`${ids}-due`}
            className="input short"
            type="date"
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Save
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
