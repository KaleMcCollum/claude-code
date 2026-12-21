"use client";

import Link from "next/link";
import { useCallback, useRef, useState, useTransition } from "react";
import type { EditorControl } from "@/components/RichTextEditor";
import type { ActionResult } from "@/lib/actions";
import type { RichDoc } from "@/lib/richtext";

/** Shown when a request never reached the app (for example a phone with no signal). */
const NOT_SENT = "That did not go through. Check your connection and try again. Nothing you typed is lost.";
/**
 * The same for a form that adds a new record. The request may have reached
 * the app and only its answer been lost: the record is then saved, and a
 * second press would add it a second time. (The payment form does not need
 * this: a payment is sent with a key, and a second press is answered with
 * the payment that was saved.)
 */
export const ADD_NOT_SENT =
  "That did not go through, or its answer was lost on the way. It may have been saved all the same: check your connection and look at the list before trying again, so it is not added twice. What you typed is still on this page.";

/**
 * What every add and edit form of a record does when its button is
 * pressed: send, and either show the refusal in place (everything typed
 * stays where it is) or go on.
 *
 * It also holds the form's long-text box (`NotesBox`): `notesReady` goes to
 * that box, `readNotes()` gives what to send for it, and `notesSaved()` is
 * called once the form has been saved.
 */
export function useRecordForm<T>() {
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();
  const notes = useRef<EditorControl | null>(null);
  const notesReady = useCallback((control: EditorControl | null) => {
    notes.current = control;
  }, []);

  /**
   * The text of the notes box as it is now. When the editor has not opened
   * yet, nothing at all (`undefined`): the form then sends no notes, which
   * keeps a record's stored notes as they are.
   */
  const readNotes = (): RichDoc | undefined => notes.current?.getDoc();
  /** The form was saved: the copy of the notes kept on this device is no longer needed. */
  const notesSaved = () => notes.current?.saved();

  /** `adding`: this press adds a new record with nothing to tell a second press from the first (see `ADD_NOT_SENT`). */
  const send = (action: () => Promise<ActionResult<T>>, saved: (result: { message?: string; data?: T }) => void, adding = false) => {
    setError(null);
    startWork(async () => {
      let result: ActionResult<T>;
      try {
        result = await action();
      } catch {
        result = { ok: false, error: adding ? ADD_NOT_SENT : NOT_SENT };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      saved(result);
    });
  };

  return { error, busy, send, notesReady, readNotes, notesSaved };
}

type Props = {
  /** The form's name for screen readers and tests: "New vendor", "Edit vendor". */
  label: string;
  /** The refusal of the last press, if it was refused. */
  error: string | null;
  busy: boolean;
  onSubmit: () => void;
  /** The words on the button: "Add vendor", "Save changes". */
  submitLabel: string;
  /** Where "Cancel" leads (the list, or the record's page). */
  cancelHref: string;
  children: React.ReactNode;
};

/**
 * The frame of every add and edit form of a record: one page, one button
 * at the bottom, the refusal right above the button (so it is on screen on
 * a phone), and Cancel as a plain link.
 */
export function RecordForm({ label, error, busy, onSubmit, submitLabel, cancelHref, children }: Props) {
  return (
    <form
      className="record-form"
      aria-label={label}
      // The app checks what is typed and says what is wrong in its own words.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onSubmit();
      }}
      onKeyDown={(event) => {
        // Return in a one-line box must not send the form: on a phone it is
        // how the keyboard is put away. Only the button, or Ctrl/Cmd+Enter
        // in the notes, sends it.
        const box = event.target;
        if (
          event.key === "Enter" &&
          box instanceof HTMLInputElement &&
          !["checkbox", "radio", "button", "submit", "reset", "file"].includes(box.type)
        ) {
          event.preventDefault();
          box.blur();
        }
      }}
    >
      {children}

      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {submitLabel}
        </button>
        {/* Leaves without saving. What was typed in the notes stays on this device. */}
        <Link className="tap-link" href={cancelHref}>
          Cancel
        </Link>
      </div>
    </form>
  );
}
