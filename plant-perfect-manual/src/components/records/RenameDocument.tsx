"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { renameDocumentAction } from "@/app/(app)/documents/actions";
import type { ActionResult } from "@/lib/actions";
import { DOCUMENT_LABELS } from "@/lib/record-fields";

/** Shown when a request never reached the app (for example a phone with no signal). */
const NOT_SENT = "That did not go through. Check your connection and try again. Nothing you typed is lost.";

type Props = {
  documentId: string;
  /** The name as it is now. */
  name: string;
  /** Called with the name as the app kept it, where the row is not drawn by the page (a file added just now). */
  onRenamed?: (name: string) => void;
};

/**
 * "Rename" in a document's row of the library: the one thing that can be
 * changed right in the row. It opens one box with the name in it, Save and
 * Cancel, in place. A phone's camera names every photo alike, so this is
 * also offered on a file the moment it has been sent.
 */
export function RenameDocument({ documentId, name, onRenamed }: Props) {
  const ids = useId();
  const box = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();

  // The cursor goes into the box with the name selected up to its ending
  // (".jpg"), so that typing replaces "image" and keeps what kind it says.
  useEffect(() => {
    const input = box.current;
    if (!open || !input) return;
    input.focus();
    const dot = input.value.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
  }, [open]);

  if (!open) {
    return (
      <button
        type="button"
        className="btn-text"
        aria-label={`Rename ${name}`}
        onClick={() => {
          setTyped(name);
          setError(null);
          setOpen(true);
        }}
      >
        Rename
      </button>
    );
  }

  const save = () => {
    if (busy) return;
    setError(null);
    startWork(async () => {
      let result: ActionResult<{ name: string }>;
      try {
        result = await renameDocumentAction(documentId, typed);
      } catch {
        result = { ok: false, error: NOT_SENT };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onRenamed?.(result.data?.name ?? typed);
      setOpen(false);
    });
  };

  return (
    <form
      className="rename-form"
      aria-label={`Rename ${name}`}
      // The app checks what is typed and says what is wrong in its own words.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
          return;
        }
        const target = event.target;
        if (event.key !== "Enter" || !(target instanceof HTMLInputElement)) return;
        // Ctrl or Cmd with Enter saves. Return on its own does not: on a
        // phone it is how the keyboard is put away.
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) save();
        else target.blur();
      }}
    >
      <div className="rename-boxes">
        <div className="field">
          <label htmlFor={`${ids}-name`}>{DOCUMENT_LABELS.name}</label>
          <input
            ref={box}
            id={`${ids}-name`}
            className="input"
            type="text"
            value={typed}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Save
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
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
