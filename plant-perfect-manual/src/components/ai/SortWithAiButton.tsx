"use client";

import { useState, useTransition } from "react";
import { sortWithAiAction } from "@/app/(app)/ai-actions";

const NOT_SENT = "That did not go through. Check your connection and try again.";

/**
 * "Sort with AI": sends the oldest unsorted notes to the AI, ten at a
 * press, and says in a sentence what happened. The notes' words are never
 * changed; a note the AI could not place stays unsorted.
 *
 * `hasNotes`: there is at least one unsorted note the AI could still be
 * sent (a note it found no section for, or whose sorting was undone, is
 * not sent again and waits for a person). With none the button is
 * not drawn, but what the last press answered stays on screen.
 */
export function SortWithAiButton({ hasNotes }: { hasNotes: boolean }) {
  const [busy, startWork] = useTransition();
  const [answer, setAnswer] = useState<{ ok: boolean; words: string } | null>(null);
  if (!hasNotes && !answer) return null;
  const press = () =>
    startWork(async () => {
      setAnswer(null);
      try {
        const result = await sortWithAiAction();
        setAnswer(result.ok ? { ok: true, words: result.message ?? "Done." } : { ok: false, words: result.error });
      } catch {
        setAnswer({ ok: false, words: NOT_SENT });
      }
    });
  return (
    <div className="ai-sort">
      {hasNotes && (
        <button type="button" className="btn" disabled={busy} onClick={press}>
          {busy ? "Sorting..." : "Sort with AI"}
        </button>
      )}
      {answer && (
        <p className={answer.ok ? "notice" : "notice error"} role={answer.ok ? "status" : "alert"}>
          {answer.words}
        </p>
      )}
    </div>
  );
}
