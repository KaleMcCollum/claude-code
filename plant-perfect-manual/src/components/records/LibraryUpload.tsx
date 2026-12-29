"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { suggestForDocumentAction } from "@/app/(app)/ai-actions";
import { UploadSuggestion, type UploadSuggestionData } from "@/components/ai/UploadSuggestion";
import { UPLOAD_HINT, documentPath } from "@/lib/record-fields";
import { RenameDocument } from "./RenameDocument";
import { FileProgress, SENDING_WORDS, useUploads } from "./Uploads";

/** Is something from the computer's own folders being dragged (and not a link or a piece of text)? */
function carriesFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

/**
 * "Upload" at the top of the documents library. The button opens the
 * phone's or computer's own chooser (on a phone that offers the camera);
 * on a computer, files can also be dragged onto the page. Every chosen
 * file is sent at once and becomes a document of its own.
 *
 * Under the button: the files chosen since the page was opened, each with
 * how far it has got and, once it is added, "Rename" (a phone's camera
 * names every photo alike). The list below the page's filters shows the
 * same documents in its own order.
 */
/** At most this many files of one upload are shown to the AI. */
const FILES_LOOKED_AT = 5;

export function LibraryUpload({ aiAssist = false }: { aiAssist?: boolean }) {
  const { files, busy, send, rename, choose, fileInput } = useUploads();

  // The AI's suggestions for the files added just now (Phase 5), by the
  // file's place in the list. Asked once per file, after it was added;
  // nothing is saved, a failure shows nothing, and a reload forgets them.
  const [suggestions, setSuggestions] = useState<Record<number, UploadSuggestionData>>({});
  const asked = useRef(new Set<number>());
  const lookedAt = useRef(0);
  useEffect(() => {
    if (!aiAssist) return;
    for (const file of files) {
      if (file.state !== "added" || !file.id || asked.current.has(file.key)) continue;
      asked.current.add(file.key);
      if (lookedAt.current >= FILES_LOOKED_AT) continue;
      lookedAt.current += 1;
      const { key, id } = file;
      void suggestForDocumentAction(id)
        .then((result) => {
          const suggestion = result.ok ? result.data?.suggestion : null;
          if (suggestion) setSuggestions((all) => ({ ...all, [key]: suggestion }));
        })
        .catch(() => {});
    }
    // Every file of this upload has its answer: the next upload starts counting again.
    if (!busy) lookedAt.current = 0;
  }, [files, busy, aiAssist]);

  // True while files are being dragged over the page.
  const [dragging, setDragging] = useState(false);

  // The whole page takes a drop, so that a file let go a little beside the
  // button is added too, and the browser never opens it in place of the app.
  useEffect(() => {
    // (Moving over the pieces of the page fires "enter" and "leave" again and again.)
    let inside = 0;
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      inside += 1;
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      inside = Math.max(0, inside - 1);
      if (inside === 0) setDragging(false);
    };
    const over = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      inside = 0;
      setDragging(false);
      send(Array.from(event.dataTransfer?.files ?? []));
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [send]);

  return (
    <div className={dragging ? "upload upload-dragging" : "upload"}>
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={choose}>
          Upload
        </button>
        {fileInput}
      </div>
      <p className="muted small upload-hint">
        {dragging ? (
          <strong>Let go to add these files to Documents.</strong>
        ) : (
          <>
            {UPLOAD_HINT}
            <span className="upload-drag-hint"> On a computer you can also drag files onto this page.</span>
          </>
        )}
      </p>

      {files.length > 0 && (
        <ul className="upload-list" aria-label="Files added just now">
          {files.map((file) =>
            file.state === "added" && file.id ? (
              <li key={file.key} className="upload-added">
                <div className="upload-added-main">
                  <Link className="upload-name" href={documentPath(file.id)}>
                    {file.name}
                  </Link>{" "}
                  <span className="muted small" role="status">
                    {SENDING_WORDS.added}
                  </span>
                </div>
                <RenameDocument documentId={file.id} name={file.name} onRenamed={(name) => rename(file.key, name)} />
                {suggestions[file.key] && <UploadSuggestion documentId={file.id} name={file.name} suggestion={suggestions[file.key]} />}
              </li>
            ) : (
              <li key={file.key}>
                <FileProgress file={file} />
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
