"use client";

import Link from "next/link";
import { useOptimistic, useState, useTransition } from "react";
import {
  addCommentAction,
  editNoteAction,
  removeNoteAction,
  restoreNoteAction,
  setNoteSortedAction,
} from "@/app/(app)/daily-log/actions";
import { suggestNoteWordingAction, takeNoteWordingAction } from "@/app/(app)/ai-actions";
import { takeOffDocumentAction } from "@/app/(app)/documents/actions";
import { AiMark } from "@/components/ai/AiMark";
import { AiUndo } from "@/components/ai/AiUndo";
import { WordingCompare } from "@/components/ai/WordingCompare";
import { ActionButton } from "@/components/decisions/ActionButton";
import { SendingList, useUploads } from "@/components/records/Uploads";
import { TAKE_OFF_ANSWERS, takeOffQuestion } from "@/components/records/words";
import type { ActionResult } from "@/lib/actions";
import { BUSINESS_LABELS } from "@/lib/business";
import { commentDraftKey, noteDraftKey, noteWordingDraftKey, useHasDraft } from "@/lib/drafts";
import { todoFromNotePath, todoPath } from "@/lib/record-fields";
import { EMPTY_DOC, type RichDoc } from "@/lib/richtext";
import { useDraftOwner } from "../DraftOwner";
import { usePicturesFor } from "../TextPictures";
import { RichText } from "../RichText";
import { NOT_SENT, NoteEditor } from "./NoteEditor";
import { NoteSortForm } from "./NoteSortForm";
import type { NoteBlockData, RemovedNoteData, SectionOption } from "./data";

/**
 * Where a note is being shown:
 *  - "log": on its Daily Log day (time only; everything can be done here)
 *  - "today": in the Unsorted list on the Today page (same, with the date)
 *  - "discussion": in a section's Discussion (read-only, plus comments)
 */
export type NoteMode = "log" | "today" | "discussion";

type Props = {
  note: NoteBlockData;
  mode: NoteMode;
  /** May the person sort, edit and remove notes (Owners)? */
  canWrite: boolean;
  /** May the person comment (Owners and Advisors)? */
  canComment: boolean;
  /** May the person make a proposal from this note (Owners)? Not offered in Discussion. */
  canPropose?: boolean;
  /** May the person make a to-do from this note (whoever may manage records: Owners)? Not offered in Discussion. */
  canAddTodo?: boolean;
  /**
   * May the person add a file to this note and take one off (whoever may
   * manage records: Owners, also on a note someone else wrote: a file is
   * not the note's wording)? Not offered in Discussion.
   */
  canAddFile?: boolean;
  /** Sections a note can be filed under. Not needed in Discussion. */
  sections?: SectionOption[];
};

/** "wording": the AI's suggestion beside the note's words. "wording-edit": that suggestion in the editor ("Change it first"). */
type Open = "sort" | "edit" | "remove" | "comment" | "wording" | "wording-edit" | null;

/** Run a change and hand back its result, even if the request never arrived. */
async function attempt(work: () => Promise<ActionResult>): Promise<ActionResult> {
  try {
    return await work();
  } catch {
    return { ok: false, error: NOT_SENT };
  }
}

/**
 * One note, word for word, with who wrote it and when, where it is filed,
 * and its comments. The same block is used in the Daily Log, on Today and
 * in a section's Discussion.
 */
export function NoteBlock({
  note,
  mode,
  canWrite,
  canComment,
  canPropose = false,
  canAddTodo = false,
  canAddFile = false,
  sections = [],
}: Props) {
  const manage = canWrite && mode !== "discussion";
  const propose = canPropose && mode !== "discussion";
  const addTodo = canAddTodo && mode !== "discussion";
  const addFile = canAddFile && mode !== "discussion";
  const canEdit = manage && note.mine;
  const when = mode === "log" ? note.time : note.dateTime;
  // Used in the names of this note's buttons, so each one says which note it is for.
  const label = `note by ${note.authorName}, ${when}`;

  const [opened, setOpened] = useState<Open>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();
  const [sorted, showSorted] = useOptimistic(note.sorted);
  // "Add file": the files chosen for this note, sent at once.
  const uploads = useUploads({ kind: "note", id: note.id });

  // Unsaved typing this person left on this device comes straight back.
  const owner = useDraftOwner();
  const picturesInNote = usePicturesFor("stored text");
  const picturesInComment = usePicturesFor("new text");
  const editKey = noteDraftKey(owner, note.id);
  const commentKey = commentDraftKey(owner, note.id);
  const editDraft = useHasDraft(editKey);
  const commentDraft = useHasDraft(commentKey);
  // A suggestion of the AI this person was changing and has not saved (kept apart from their own edit).
  const wordingKey = noteWordingDraftKey(owner, note.id);
  const wordingDraft = useHasDraft(wordingKey);
  // The suggestion that was asked for. It is held here only: nothing is saved until the author takes it.
  const [suggestion, setSuggestion] = useState<RichDoc | null>(null);
  const open: Open =
    opened ??
    (canEdit && wordingDraft ? "wording-edit" : canEdit && editDraft ? "edit" : canComment && commentDraft ? "comment" : null);
  const suggestWording = canEdit && note.canSuggestWording;

  const askForWording = () => {
    setError(null);
    setSuggestion(null);
    setOpened("wording");
    startWork(async () => {
      let result: ActionResult<{ suggestion: RichDoc }>;
      try {
        result = await suggestNoteWordingAction(note.id);
      } catch {
        result = { ok: false, error: NOT_SENT };
      }
      if (result.ok && result.data) {
        setSuggestion(result.data.suggestion);
      } else {
        setOpened(null);
        setError(result.ok ? NOT_SENT : result.error);
      }
    });
  };

  const run = (work: () => Promise<ActionResult>, onSuccess?: () => void) => {
    startWork(async () => {
      const result = await attempt(work);
      if (result.ok) {
        setError(null);
        onSuccess?.();
      } else {
        setError(result.error);
      }
    });
  };

  const show = (next: Open) => {
    setError(null);
    setOpened(next);
  };

  return (
    <article
      className="note"
      id={mode === "log" ? `note-${note.id}` : undefined}
      aria-label={`Note by ${note.authorName}, ${when}`}
    >
      <div className="note-head">
        <p className="byline">
          {when} · <span className="who">{note.authorName}</span>
        </p>
        {mode !== "discussion" && (
          <label className="check note-sorted">
            <input
              type="checkbox"
              aria-label={`Sorted, ${label}`}
              checked={sorted}
              disabled={!canWrite || busy}
              onChange={(event) => {
                const next = event.target.checked;
                startWork(async () => {
                  showSorted(next);
                  const result = await attempt(() => setNoteSortedAction(note.id, next));
                  setError(result.ok ? null : result.error);
                });
              }}
            />
            <span>Sorted</span>
          </label>
        )}
      </div>

      {open === "edit" ? (
        <NoteEditor
          compact
          initialDoc={note.body}
          draftKey={editKey}
          label={`Edit ${label}`}
          pictures={picturesInNote}
          saveLabel="Save"
          focusRequest={opened === "edit" ? 1 : 0}
          onSave={(doc) => editNoteAction(note.id, doc)}
          onDone={() => show(null)}
        />
      ) : open === "wording-edit" ? (
        // "Change it first": the suggestion in the editor. Saving is the author's own edit, marked as suggested by AI.
        <NoteEditor
          compact
          initialDoc={suggestion ?? note.body}
          draftKey={wordingKey}
          label={`Change the suggested wording for ${label}`}
          pictures={picturesInNote}
          saveLabel="Save"
          focusRequest={opened === "wording-edit" ? 1 : 0}
          onSave={(doc) => takeNoteWordingAction(note.id, doc)}
          onDone={() => {
            setSuggestion(null);
            show(null);
          }}
        />
      ) : open === "wording" ? (
        suggestion ? (
          <WordingCompare
            original={note.body}
            suggestion={suggestion}
            busy={busy}
            onUse={() =>
              run(
                () => takeNoteWordingAction(note.id, suggestion),
                () => {
                  setSuggestion(null);
                  setOpened(null);
                },
              )
            }
            onChangeFirst={() => show("wording-edit")}
            onKeep={() => {
              setSuggestion(null);
              show(null);
            }}
          />
        ) : (
          <>
            <RichText doc={note.body} />
            <p className="muted small" role="status">
              Asking the AI for a suggestion. Your words stay as they are.
            </p>
          </>
        )
      ) : (
        <RichText doc={note.body} />
      )}

      <NoteFacts note={note} showDay={mode !== "log"} />

      {note.aiSort && (
        <div className="note-proposal ai-line muted small">
          <AiMark /> {note.aiSort.words} <AiUndo line={note.aiSort} what={`sorting of the ${label}`} />
        </div>
      )}

      {note.proposals.map((proposal) => (
        <div key={proposal.id} className="note-proposal ai-line muted small">
          Proposal: <Link href={`/proposals/${proposal.id}`}>{proposal.title}</Link> ({proposal.status})
          {proposal.byAi && (
            <>
              {" "}
              <AiMark title="Made by the AI" />
            </>
          )}
          {proposal.ai && (
            <>
              {" "}
              <AiUndo line={proposal.ai} what={`proposal ${proposal.title}`} />
            </>
          )}
        </div>
      ))}

      {note.todos.map((todo) => (
        <div key={todo.id} className="note-proposal ai-line muted small">
          To-do: <Link href={todoPath(todo.id)}>{todo.title}</Link> ({todo.status})
          {todo.byAi && (
            <>
              {" "}
              <AiMark title="Made by the AI" />
            </>
          )}
          {todo.ai && (
            <>
              {" "}
              <AiUndo line={todo.ai} what={`to-do ${todo.title}`} />
            </>
          )}
        </div>
      ))}

      {note.files.map((file) => (
        // (A block and not a paragraph: "Take off" asks in place, in a box of its own.)
        <div key={file.linkId} className="note-file muted small">
          <span>
            File: <Link href={file.path}>{file.name}</Link> ({file.kindWords}, {file.sizeWords})
          </span>
          {addFile && file.canTakeOff && (
            <ActionButton
              label="Take off"
              ariaLabel={`Take off ${file.name}`}
              look="quiet"
              action={takeOffDocumentAction.bind(null, file.linkId)}
              confirm={{ question: takeOffQuestion(file.name, "note"), ...TAKE_OFF_ANSWERS }}
            />
          )}
        </div>
      ))}
      {/* The files on their way, and the one input they are chosen with: they stay while a form of this note is open. */}
      {addFile && uploads.fileInput}
      <SendingList files={uploads.files} />

      {note.edited && (
        <details className="note-edited">
          <summary>
            Edited {note.edited}
            {note.wordingByAi && " · Wording suggested by AI"}
          </summary>
          {note.revisions.map((revision, index) => (
            <div key={index} className="note-revision">
              <p className="muted small">Earlier wording, replaced {revision.replaced}</p>
              <RichText doc={revision.body} />
            </div>
          ))}
        </details>
      )}

      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      {open === "sort" && (
        <NoteSortForm
          noteId={note.id}
          label={label}
          filed={note.sections}
          businessTag={note.businessTag}
          sorted={note.sorted}
          options={sections}
          onDone={() => show(null)}
        />
      )}

      {open === "remove" && (
        <div className="note-confirm">
          <p>
            Remove this note? It is hidden, not deleted, and can be restored from this day&rsquo;s
            log.
          </p>
          <div className="row">
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => run(() => removeNoteAction(note.id))}
            >
              Remove note
            </button>
            <button type="button" className="btn" onClick={() => show(null)}>
              Keep it
            </button>
          </div>
        </div>
      )}

      {open === null && (manage || canComment || propose || addTodo || addFile) && (
        <div className="note-actions">
          {manage && (
            <button type="button" className="btn-text" aria-label={`Sort ${label}`} onClick={() => show("sort")}>
              Sort
            </button>
          )}
          {canComment && (
            <button
              type="button"
              className="btn-text"
              aria-label={`Add comment to ${label}`}
              onClick={() => show("comment")}
            >
              Add comment
            </button>
          )}
          {propose && (
            <Link
              className="btn-text"
              href={`/proposals/new?note=${note.id}`}
              aria-label={`Propose from ${label}`}
            >
              Propose
            </Link>
          )}
          {addTodo && (
            <Link className="btn-text" href={todoFromNotePath(note.id)} aria-label={`To-do from ${label}`}>
              To-do
            </Link>
          )}
          {addFile && (
            <button type="button" className="btn-text" aria-label={`Add file to ${label}`} onClick={uploads.choose}>
              Add file
            </button>
          )}
          {canEdit && (
            <button type="button" className="btn-text" aria-label={`Edit ${label}`} onClick={() => show("edit")}>
              Edit
            </button>
          )}
          {suggestWording && (
            <button type="button" className="btn-text" aria-label={`Suggest wording for ${label}`} disabled={busy} onClick={askForWording}>
              Suggest wording
            </button>
          )}
          {manage && (
            <button
              type="button"
              className="btn-text danger"
              aria-label={`Remove ${label}`}
              onClick={() => show("remove")}
            >
              Remove
            </button>
          )}
        </div>
      )}

      {(note.comments.length > 0 || open === "comment") && (
        <div className="note-comments">
          {note.comments.length > 0 && (
            <ul aria-label={`Comments on ${label}`}>
              {note.comments.map((comment) => (
                <li key={comment.id}>
                  <p className="byline">
                    {comment.when} · <span className="who">{comment.authorName}</span>
                  </p>
                  <RichText doc={comment.body} />
                </li>
              ))}
            </ul>
          )}
          {open === "comment" && (
            <NoteEditor
              compact
              initialDoc={EMPTY_DOC}
              draftKey={commentKey}
              label={`Comment on ${label}`}
              pictures={picturesInComment}
              saveLabel="Save comment"
              focusRequest={opened === "comment" ? 1 : 0}
              onSave={(doc) => addCommentAction(note.id, doc)}
              onDone={() => show(null)}
            />
          )}
        </div>
      )}
    </article>
  );
}

/** The muted line under a note: business, where it is filed, and its day. */
function NoteFacts({ note, showDay }: { note: NoteBlockData; showDay: boolean }) {
  const facts: React.ReactNode[] = [];
  if (note.businessTag) facts.push(<span key="business">{BUSINESS_LABELS[note.businessTag]}</span>);
  if (note.sections.length > 0) {
    facts.push(
      <span key="sections">
        Filed under{" "}
        {note.sections.map((section, index) => (
          <span key={section.id}>
            {index > 0 && ", "}
            {section.number === null ? (
              // The section has been archived: say so, and do not link to it.
              <span>{section.title} (archived)</span>
            ) : (
              <Link href={`/sections/${section.id}`}>
                {section.number} {section.title}
              </Link>
            )}
            {section.byAi && (
              <>
                {" "}
                <AiMark title="Filed here by the AI" />
              </>
            )}
          </span>
        ))}
      </span>,
    );
  }
  if (showDay) {
    facts.push(
      <span key="day">
        <Link href={`/daily-log/${note.logDate}#note-${note.id}`}>Daily Log, {note.day}</Link>
      </span>,
    );
  }
  if (facts.length === 0) return null;
  return (
    <p className="note-facts muted small">
      {facts.map((fact, index) => (
        <span key={index}>
          {index > 0 && " · "}
          {fact}
        </span>
      ))}
    </p>
  );
}

/**
 * What Owners see in place of a removed note: one line and a Restore button.
 * In a day's log it sits where the note was; the list of all removed notes
 * (on the Daily Log page) also says which day each one belongs to.
 */
export function RemovedNote({ note, showDay = false }: { note: RemovedNoteData; showDay?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, startWork] = useTransition();
  const from = showDay ? `${note.day}, ${note.time}` : note.time;
  return (
    <div className="note note-removed" id={`note-${note.id}`}>
      <p className="muted small">
        A note by {note.authorName}
        {showDay ? ` from ${from}` : ""} was removed
        {note.removedByName ? ` by ${note.removedByName}` : ""} on {note.removedOn}.{" "}
        <button
          type="button"
          className="btn-text"
          aria-label={`Restore the note by ${note.authorName} from ${from}`}
          disabled={busy}
          onClick={() =>
            startWork(async () => {
              const result = await attempt(() => restoreNoteAction(note.id));
              setError(result.ok ? null : result.error);
            })
          }
        >
          Restore
        </button>
      </p>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
