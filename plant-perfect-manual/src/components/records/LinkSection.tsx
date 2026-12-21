"use client";

import { useId, useState, useTransition } from "react";
import { linkDocumentToSectionAction } from "@/app/(app)/documents/actions";
import type { SectionOption } from "@/components/notes/data";
import type { ActionResult } from "@/lib/actions";
import { CHOOSE_SECTION_CHOICE } from "@/lib/record-fields";
import { SectionSelect, offered } from "./SectionSelect";

/** Shown when a request never reached the app (for example no phone signal). */
const NOT_SENT = "That did not go through. Check your connection and try again.";

type Props = {
  documentId: string;
  /** The sections in use that the document is not linked to yet, in manual order. */
  options: SectionOption[];
};

/**
 * "Link to a section" on a document's page: the sections of the manual in
 * a plain box of choices, and "Link". A document can be linked to several
 * sections, one at a time; each then shows it under "Linked records".
 */
export function LinkSection({ documentId, options }: Props) {
  const ids = useId();
  const [sectionId, setSectionId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();
  // What the box shows is what is sent (the list changes when a section has just been linked).
  const chosen = offered(sectionId, options);

  const link = () => {
    if (busy) return;
    setError(null);
    startWork(async () => {
      let result: ActionResult;
      try {
        result = await linkDocumentToSectionAction(documentId, chosen);
      } catch {
        result = { ok: false, error: NOT_SENT };
      }
      if (result.ok) setSectionId("");
      else setError(result.error);
    });
  };

  return (
    <form
      className="link-section"
      aria-label="Link to a section"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        link();
      }}
    >
      <div className="link-section-boxes">
        <SectionSelect
          id={`${ids}-section`}
          label="Link to a section"
          options={options}
          value={chosen}
          onChange={setSectionId}
          none={CHOOSE_SECTION_CHOICE}
        />
        <button type="submit" className="btn" disabled={busy}>
          Link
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
