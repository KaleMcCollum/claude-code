"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import { saveOfficialAction } from "@/app/(app)/sections/actions";
import { DraftWithAiButton } from "@/components/ai/DraftWithAiButton";
import { officialDraftKey, useHasDraft } from "@/lib/drafts";
import { useDraftOwner } from "./DraftOwner";
import { usePicturesFor } from "./TextPictures";
import { EMPTY_DOC, type RichDoc } from "@/lib/richtext";

// The editor is only downloaded when someone presses "Edit official",
// so reading pages stay light and fast on a phone.
const RichTextEditor = dynamic(() => import("./RichTextEditor"), {
  ssr: false,
  loading: () => <p className="muted">Opening the editor</p>,
});

type Props = {
  sectionId: string;
  doc: RichDoc | null;
  /** The official version on screen (null when there is no official text yet). */
  versionId: string | null;
  /** May the person save official text directly ("Edit official")? */
  canEdit: boolean;
  /** May the person propose a change for the other Owner to approve? */
  canPropose: boolean;
  /**
   * "Draft with AI" is offered (Phase 5): AI is on and can be asked, the
   * person may propose and approve, and the section has a note in its
   * Discussion. The page decides.
   */
  canDraftWithAi?: boolean;
  /** The official text as shown to readers (drawn on the server). */
  children: React.ReactNode;
};

/**
 * The Official area of a section page: the text, with "Propose a change"
 * (the usual way) and the quieter "Edit official" for Owners.
 */
export function OfficialBlock({ sectionId, doc, versionId, canEdit, canPropose, canDraftWithAi = false, children }: Props) {
  const [editing, setEditing] = useState(false);
  // Why a press of "Draft with AI" did nothing, in a sentence.
  const [draftError, setDraftError] = useState<string | null>(null);
  // A copy of unsaved text is kept for the person who typed it, nobody else.
  const draftKey = officialDraftKey(useDraftOwner(), sectionId);
  const pictures = usePicturesFor("stored text");
  const hasDraft = useHasDraft(draftKey);

  return (
    <section className="block" aria-labelledby="official-heading">
      <div className="block-head">
        <h2 id="official-heading">Official</h2>
        {(canEdit || canPropose) && !editing && (
          <div className="block-actions">
            {canEdit && (
              <button type="button" className="btn" onClick={() => setEditing(true)}>
                Edit official
              </button>
            )}
            {canDraftWithAi && <DraftWithAiButton sectionId={sectionId} onError={setDraftError} />}
            {canPropose && (
              <Link className="btn btn-primary" href={`/proposals/new?section=${sectionId}`}>
                Propose a change
              </Link>
            )}
          </div>
        )}
      </div>
      {draftError && !editing && (
        <p className="notice error" role="alert">
          {draftError}
        </p>
      )}
      {editing ? (
        <RichTextEditor
          initialDoc={doc ?? EMPTY_DOC}
          draftKey={draftKey}
          label="Official text"
          pictures={pictures}
          saveLabel="Save as official"
          note="Saving makes this official right away, approved by you alone. The other Owner will see it flagged on Today. To ask for approval first, use Propose a change."
          // The editor remembers which version its text was typed against,
          // also in the copy it keeps on the device, and hands that one back
          // when saving. The version on this page is never sent in its place:
          // text typed before someone else's change must not replace that
          // change without a word.
          baseId={versionId}
          currentText={children}
          onSave={(next, base) => saveOfficialAction(sectionId, next, base)}
          onDone={() => setEditing(false)}
        />
      ) : (
        <>
          {canEdit && hasDraft && (
            <p className="notice">
              You have unsaved changes to this text on this device.{" "}
              <button type="button" className="btn-text" onClick={() => setEditing(true)}>
                Continue editing
              </button>
            </p>
          )}
          {children}
        </>
      )}
    </section>
  );
}
