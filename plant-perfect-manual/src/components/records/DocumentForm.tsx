"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { editDocumentAction } from "@/app/(app)/documents/actions";
import type { BusinessTag } from "@/lib/business";
import { DOCUMENT_LABELS, documentPath } from "@/lib/record-fields";
import { BusinessChoice } from "./BusinessChoice";
import { TextBox } from "./Field";
import { RecordForm, useRecordForm } from "./RecordForm";

type Props = {
  documentId: string;
  /**
   * The time the document was last changed when its edit page was drawn
   * (`updatedAt.toISOString()`). It is read from this prop at the moment
   * of sending and never copied: after a refused press the page is drawn
   * again in place and hands over the newer time, so the next press goes
   * through.
   */
  seen: string;
  /** The values to start from. */
  initial: { name: string; businessTag: BusinessTag | null };
};

/**
 * "Edit" on a document: its name and its business, and nothing else. (The
 * file itself never changes; sections are linked on the document's page.)
 * Everything typed is held here, in the open page: a refusal from the app
 * is shown in place and nothing is lost. (This form must never get a `key`
 * that changes with the document: it would be rebuilt, and lose what was
 * typed.)
 */
export function DocumentForm({ documentId, seen, initial }: Props) {
  const router = useRouter();
  const ids = useId();
  const [name, setName] = useState(initial.name);
  const [business, setBusiness] = useState<BusinessTag | "">(initial.businessTag ?? "");
  const { error, busy, send } = useRecordForm<{ id: string }>();

  const submit = () => {
    send(
      () => editDocumentAction(documentId, { name, businessTag: business }, seen),
      () => router.push(documentPath(documentId)),
    );
  };

  return (
    <RecordForm
      label="Edit document"
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel="Save changes"
      cancelHref={documentPath(documentId)}
    >
      <TextBox
        id={`${ids}-name`}
        label={DOCUMENT_LABELS.name}
        hint="What the document is called in the library. The file itself stays as it is."
        value={name}
        onChange={setName}
      />
      <BusinessChoice name={`${ids}-business`} value={business} onChange={setBusiness} />
    </RecordForm>
  );
}
