"use client";

import { useState, useTransition } from "react";
import { suggestTextWordingAction } from "@/app/(app)/ai-actions";
import type { ActionResult } from "@/lib/actions";
import type { RichDoc } from "@/lib/richtext";
import { WordingCompare } from "./WordingCompare";

const NOT_SENT = "That did not go through. Check your connection and try again. Nothing you typed is lost.";

type Props = {
  /** The section the text is for (sent with the words, so the AI knows what they are about). */
  sectionId: string;
  /** The text in the box right now; null while the editor is still opening. */
  getDoc: () => RichDoc | null;
  /** Put a text in the box in place of what is there. */
  setDoc: (doc: RichDoc) => void;
  /** Called with true once a suggestion is in the box, and with false when the person's own words are put back. */
  onAssisted: (assisted: boolean) => void;
};

/**
 * "Suggest wording" under the proposed official text of the proposal form.
 * Asking saves nothing. The suggestion is shown beside the person's words;
 * "Use this wording" and "Change it first" put it in the box (nothing is
 * saved until the form's own button is pressed), and the words it replaced
 * are kept here: "Put my words back" brings them back until the form is
 * sent, so one press never loses what was typed.
 */
export function FormWording({ sectionId, getDoc, setDoc, onAssisted }: Props) {
  const [asking, startAsking] = useTransition();
  const [shown, setShown] = useState<{ original: RichDoc; suggestion: RichDoc } | null>(null);
  const [replaced, setReplaced] = useState<RichDoc | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ask = () => {
    const original = getDoc();
    if (!original) {
      setError("The editor is still opening. Try again in a moment.");
      return;
    }
    setError(null);
    startAsking(async () => {
      let result: ActionResult<{ suggestion: RichDoc }>;
      try {
        result = await suggestTextWordingAction(original, sectionId);
      } catch {
        result = { ok: false, error: NOT_SENT };
      }
      if (result.ok && result.data) setShown({ original, suggestion: result.data.suggestion });
      else setError(result.ok ? NOT_SENT : result.error);
    });
  };

  const take = () => {
    if (!shown) return;
    setDoc(shown.suggestion);
    // The first words that were replaced are the person's own: those are what "Put my words back" returns to.
    setReplaced((before) => before ?? shown.original);
    setShown(null);
    onAssisted(true);
  };

  return (
    <div className="form-wording">
      {shown ? (
        <WordingCompare original={shown.original} suggestion={shown.suggestion} onUse={take} onChangeFirst={take} onKeep={() => setShown(null)} />
      ) : (
        <div className="row">
          <button type="button" className="btn-text" disabled={asking} onClick={ask}>
            Suggest wording
          </button>
          {replaced && (
            <button
              type="button"
              className="btn-text"
              onClick={() => {
                setDoc(replaced);
                setReplaced(null);
                onAssisted(false);
              }}
            >
              Put my words back
            </button>
          )}
        </div>
      )}
      {asking && (
        <p className="muted small" role="status">
          Asking the AI for a suggestion. Your words stay as they are.
        </p>
      )}
      {replaced && !shown && (
        <p className="muted small">
          The AI&rsquo;s wording is in the box above. Change it as you like. Nothing is sent until you press the button
          at the bottom.
        </p>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
