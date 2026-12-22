"use client";

import { useId } from "react";
import { takeOffDocumentAction } from "@/app/(app)/documents/actions";
import { ActionButton } from "@/components/decisions/ActionButton";
import type { AttachKind } from "@/lib/record-fields";
import { ChooseDocument } from "./ChooseDocument";
import { RecordList, RecordRow } from "./RecordList";
import { SendingList, useUploads } from "./Uploads";
import type { AttachedFile } from "./attached";
import { ATTACH_THING as THING, DOT, TAKE_OFF_ANSWERS, takeOffQuestion } from "./words";

type Props = {
  /** The record these files belong to. */
  kind: Exclude<AttachKind, "note">;
  recordId: string;
  /** Its files, in the order they were added (`toAttachedFiles(await listAttachments(...))`). */
  files: AttachedFile[];
  /** The person may add files here (an Owner, on a record that has not been removed). */
  canAdd: boolean;
  /** The person may take files off (the same; each file says for itself whether it can be). */
  canTakeOff: boolean;
  /** One muted line under the heading, where the block needs explaining. */
  note?: string;
  /**
   * The documents of the library that are not on this record yet
   * (`listDocumentChoices`), for someone who may add files: they get
   * "Choose from Documents" under the list. Left out, or empty: no such box.
   */
  choices?: { id: string; label: string }[];
};

/**
 * "Files" on the page of a quote, a payment or a proposal: the files added
 * to it, each leading to the document's page, with "Take off"; and "Add
 * file", which opens the phone's or computer's own chooser and sends what
 * is chosen at once; and "Choose from Documents", which puts a file that
 * is already in the library on this record without a second upload. The
 * block carries the id `files`, so that a page can open right at it (a
 * quote that has just been added). It sits on the record's page and never inside the
 * add or edit form (a phone that reloads the page while its camera is open
 * would lose every typed field).
 */
export function RecordFiles({ kind, recordId, files, canAdd, canTakeOff, note, choices = [] }: Props) {
  const ids = useId();
  const { files: sending, choose, fileInput } = useUploads({ kind, id: recordId });
  return (
    <section id="files" className="block record-files" aria-labelledby={`${ids}-heading`}>
      <div className="block-head">
        <h2 id={`${ids}-heading`}>Files ({files.length})</h2>
        {canAdd && (
          <div className="block-actions">
            <button type="button" className="btn" onClick={choose}>
              Add file
            </button>
          </div>
        )}
      </div>
      {canAdd && fileInput}
      {note && <p className="muted small record-files-note">{note}</p>}
      <SendingList files={sending} />
      {files.length === 0 ? (
        <p className="muted">No files have been added to this {THING[kind]}.</p>
      ) : (
        <RecordList label={`Files of this ${THING[kind]}`}>
          {files.map((file) => (
            <RecordRow
              key={file.linkId}
              href={file.path}
              title={file.name}
              side={
                canTakeOff &&
                file.canTakeOff && (
                  <ActionButton
                    label="Take off"
                    ariaLabel={`Take off ${file.name}`}
                    look="quiet"
                    action={takeOffDocumentAction.bind(null, file.linkId)}
                    confirm={{ question: takeOffQuestion(file.name, kind), ...TAKE_OFF_ANSWERS }}
                  />
                )
              }
            >
              <p className="muted small">
                {file.kindWords}
                {DOT}
                {file.sizeWords}
                {DOT}
                {file.added}
              </p>
            </RecordRow>
          ))}
        </RecordList>
      )}
      {canAdd && choices.length > 0 && <ChooseDocument kind={kind} recordId={recordId} choices={choices} />}
    </section>
  );
}
