"use client";

import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { FILE_INPUT_ACCEPT } from "@/lib/record-fields";
import { type AttachTo, uploadFile } from "./upload";

/**
 * Choosing files and sending them (Phase 4, documents): what "Upload" in
 * the library and "Add file" on a note, a quote, a payment and a proposal
 * share. A chosen file is sent at once, with no second press. Several can
 * be chosen together: they go one after the other, and each becomes a
 * document of its own. How the bytes travel is not known here: that is
 * `uploadFile` in ./upload.ts.
 */

/** One chosen file, and how far it has got. */
export type SentFile = {
  /** Its place among the files chosen on this page. */
  key: number;
  /** The file's own name. */
  name: string;
  state: "waiting" | "sending" | "added" | "refused";
  /** The new document, once the file has been added. */
  id: string | null;
  /** Why nothing was saved, when it was refused. */
  error: string | null;
};

/** What a file's row says while it is on its way. */
export const SENDING_WORDS = {
  waiting: "Waiting for its turn",
  sending: "Sending…",
  added: "Added",
} as const;

/**
 * The files chosen on one page (or in one note), the one file input they
 * are chosen with, and the sending. `attachTo` names the record the files
 * are added to; leave it out in the library.
 *
 * Put `fileInput` somewhere that stays on the page (it cannot be seen),
 * and call `choose` from a button: the phone's or computer's own chooser
 * opens. `send` takes files that arrived another way (dropped on the page).
 */
export function useUploads(attachTo?: AttachTo) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<SentFile[]>([]);
  const waiting = useRef<{ key: number; file: File }[]>([]);
  const working = useRef(false);
  const lastKey = useRef(0);
  const kind = attachTo?.kind;
  const recordId = attachTo?.id;

  const send = useCallback(
    (chosen: File[]) => {
      if (chosen.length === 0) return;
      const fresh = chosen.map((file) => ({ key: ++lastKey.current, file }));
      waiting.current.push(...fresh);
      setFiles((all) => [
        // A new choice starts with a clean slate: what was refused before has been read.
        ...all.filter((file) => file.state !== "refused"),
        ...fresh.map(({ key, file }): SentFile => ({ key, name: file.name, state: "waiting", id: null, error: null })),
      ]);
      if (working.current) return;
      working.current = true;
      const change = (key: number, to: Partial<SentFile>) =>
        setFiles((all) => all.map((file) => (file.key === key ? { ...file, ...to } : file)));
      void (async () => {
        // One after the other: a phone on a slow connection sends one photo at a time.
        for (let next = waiting.current.shift(); next; next = waiting.current.shift()) {
          change(next.key, { state: "sending" });
          const result = await uploadFile(next.file, kind && recordId ? { kind, id: recordId } : undefined);
          change(next.key, result.ok ? { state: "added", id: result.id } : { state: "refused", error: result.error });
        }
        working.current = false;
        // Every file has its answer: have the page drawn again with what was added.
        router.refresh();
      })();
    },
    [kind, recordId, router],
  );

  /** A new name for a file that was added (the library's "Rename" in its row). */
  const rename = useCallback((key: number, name: string) => {
    setFiles((all) => all.map((file) => (file.key === key ? { ...file, name } : file)));
  }, []);

  const choose = useCallback(() => input.current?.click(), []);

  // The one file input of the app: several files at once, never `capture`
  // (the phone's own chooser offers the camera beside its photos and
  // files), and the kinds named in FILE_INPUT_ACCEPT.
  const fileInput = (
    <input
      ref={input}
      className="visually-hidden"
      type="file"
      name="files"
      multiple
      accept={FILE_INPUT_ACCEPT}
      tabIndex={-1}
      aria-hidden="true"
      onChange={(event) => {
        const chosen = Array.from(event.target.files ?? []);
        // (So that the same file can be chosen again after a refusal.)
        event.target.value = "";
        send(chosen);
      }}
    />
  );

  const busy = files.some((file) => file.state === "waiting" || file.state === "sending");
  return { files, busy, send, rename, choose, fileInput };
}

/**
 * The files that are on their way to a record, and the ones that were
 * refused, each with its name. A file that has been added is not listed:
 * the record's own list of files shows it from then on.
 */
export function SendingList({ files }: { files: SentFile[] }) {
  const shown = files.filter((file) => file.state !== "added");
  if (shown.length === 0) return null;
  return (
    <ul className="upload-list" aria-label="Files being sent">
      {shown.map((file) => (
        <li key={file.key}>
          <FileProgress file={file} />
        </li>
      ))}
    </ul>
  );
}

/** One chosen file: its name, and "Sending…" or why it was not kept. */
export function FileProgress({ file }: { file: SentFile }) {
  if (file.state === "refused") {
    return (
      <>
        <span className="upload-name">{file.name}</span>
        <p className="notice error" role="alert">
          {file.error}
        </p>
      </>
    );
  }
  return (
    <>
      <span className="upload-name">{file.name}</span>{" "}
      <span className="muted small" role="status">
        {SENDING_WORDS[file.state]}
      </span>
    </>
  );
}
