"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { draftWithAiAction } from "@/app/(app)/ai-actions";

const NOT_SENT = "That did not go through. Check your connection and try again.";

/**
 * "Draft with AI" on a section page: the AI writes a draft of the official
 * text from the discussion. The draft is saved as an open proposal and the
 * browser goes there; the official text itself is not touched.
 *
 * `onError` hands the refusal to the block around the button, which shows
 * it under its heading (the button sits in a row with others).
 */
export function DraftWithAiButton({ sectionId, onError }: { sectionId: string; onError: (error: string | null) => void }) {
  const router = useRouter();
  const [busy, startWork] = useTransition();
  // (Stays true until the proposal's page has opened, so the button cannot be pressed twice.)
  const [leaving, setLeaving] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      disabled={busy || leaving}
      onClick={() =>
        startWork(async () => {
          onError(null);
          try {
            const result = await draftWithAiAction(sectionId);
            if (result.ok && result.data) {
              setLeaving(true);
              router.push(`/proposals/${result.data.id}?drafted=1`);
            } else {
              onError(result.ok ? NOT_SENT : result.error);
            }
          } catch {
            onError(NOT_SENT);
          }
        })
      }
    >
      {busy || leaving ? "Drafting..." : "Draft with AI"}
    </button>
  );
}
