"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { linkDocumentToRecordAction } from "@/app/(app)/documents/actions";
import type { ActionResult } from "@/lib/actions";
import type { AttachKind } from "@/lib/record-fields";
import { SelectBox } from "./Field";
import { offered } from "./SectionSelect";

/** Shown when a request never reached the app (for example no phone signal). */
const NOT_SENT = "That did not go through. Check your connection and try again.";

/** The name of the box, and of the form it stands in. */
export const CHOOSE_FROM_DOCUMENTS = "Choose from Documents";
/** Its first line, which stands for nothing chosen. */
export const CHOOSE_A_DOCUMENT_CHOICE = "Choose a document";

type Props = {
  /** The record the chosen document is put on. */
  kind: Exclude<AttachKind, "note">;
  recordId: string;
  /** The documents of the library that are not on this record (`listDocumentChoices`), A to Z. */
  choices: { id: string; label: string }[];
};

/**
 * "Choose from Documents" under the files of a quote, a payment or a
 * proposal: the documents that are already in the library in a plain box
 * of choices, and "Add". The document is put on the record as it is: no
 * second copy is made, and nothing is uploaded again. (This is also how a
 * file that was taken off by mistake is put back.)
 */
export function ChooseDocument({ kind, recordId, choices }: Props) {
  const ids = useId();
  const router = useRouter();
  const [documentId, setDocumentId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();
  // What the box shows is what is sent (the list changes when a document has just been added).
  const chosen = offered(documentId, choices);

  const add = () => {
    if (busy) return;
    setError(null);
    startWork(async () => {
      let result: ActionResult;
      try {
        result = await linkDocumentToRecordAction(chosen, { kind, id: recordId });
      } catch {
        result = { ok: false, error: NOT_SENT };
      }
      if (result.ok) {
        setDocumentId("");
        // The page is drawn again with the file in its list, and without it in this box.
        router.refresh();
      } else setError(result.error);
    });
  };

  return (
    <form
      className="link-section choose-document"
      aria-label={CHOOSE_FROM_DOCUMENTS}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <div className="link-section-boxes">
        <SelectBox
          id={`${ids}-document`}
          label={CHOOSE_FROM_DOCUMENTS}
          value={chosen}
          onChange={setDocumentId}
          none={CHOOSE_A_DOCUMENT_CHOICE}
          options={choices.map((choice) => ({ value: choice.id, text: choice.label }))}
        />
        <button type="submit" className="btn" disabled={busy}>
          Add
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
