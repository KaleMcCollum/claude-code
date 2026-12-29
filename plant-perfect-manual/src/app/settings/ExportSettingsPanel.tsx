"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { uploadFile } from "@/components/records/upload";
import type { ActionResult } from "@/lib/actions";
import { saveExportFileTypeAction, saveExportLogoAction } from "./actions";

type FileType = "word" | "pdf";

type Props = {
  /** The file type the Export page starts with. */
  fileType: FileType;
  /**
   * The logo on exported files: the built-in one; a picture uploaded here
   * (kept in Documents), by its name; or one that was chosen and has since
   * been removed from Documents (the built-in one is used meanwhile).
   */
  logo: { state: "built_in" } | { state: "uploaded"; name: string } | { state: "removed" };
};

const NOT_SENT = "That did not go through. Check your connection and try again.";

/**
 * The Exports block of Settings: the file type chosen first on the Export
 * page, and the logo on exported files. Owners only. There is no setting
 * for discussion: it goes into an export only when it is ticked on the
 * Export page, each time.
 */
export function ExportSettingsPanel({ fileType, logo }: Props) {
  const [type, setType] = useState<FileType>(fileType);
  const [busy, startWork] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const run = (work: () => Promise<ActionResult>) => {
    startWork(async () => {
      let result: ActionResult;
      try {
        result = await work();
      } catch {
        result = { ok: false, error: NOT_SENT };
      }
      setError(result.ok ? null : result.error);
      setMessage(result.ok ? (result.message ?? "Saved.") : null);
    });
  };

  /** The chosen picture goes to Documents by the ordinary upload; then its id is saved as the logo. */
  const upload = (file: File) =>
    run(async () => {
      const sent = await uploadFile(file, undefined, { forText: true });
      if (!sent.ok) return { ok: false, error: sent.error };
      return saveExportLogoAction(sent.id);
    });

  return (
    <div className="export-settings">
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}

      <form
        aria-label="File type chosen first"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => saveExportFileTypeAction(type));
        }}
      >
        <fieldset className="export-type">
          <legend>File type chosen first</legend>
          <label className="check">
            <input type="radio" name="exportFileType" checked={type === "word"} onChange={() => setType("word")} />
            <span>Word</span>
          </label>
          <label className="check">
            <input type="radio" name="exportFileType" checked={type === "pdf"} onChange={() => setType("pdf")} />
            <span>PDF</span>
          </label>
        </fieldset>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving" : "Save"}
        </button>
      </form>

      <div className="export-logo" role="group" aria-labelledby="export-logo-heading">
        <h3 id="export-logo-heading">Logo on exports</h3>
        {logo.state === "built_in" && <p>The Plant Perfect logo.</p>}
        {logo.state === "uploaded" && (
          <p>
            An uploaded picture: {logo.name}. <span className="muted">It is kept in Documents.</span>
          </p>
        )}
        {logo.state === "removed" && (
          <p>
            The picture chosen as the logo was removed from Documents, so exports use the Plant Perfect logo. Upload a logo
            again, or restore the picture in Documents.
          </p>
        )}
        <div className="row">
          {/* The picker itself stays out of sight; the button opens it. */}
          <input
            ref={picker}
            type="file"
            className="visually-hidden"
            tabIndex={-1}
            aria-label="Logo file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0];
              // (So that the same file can be chosen again after a refusal.)
              event.target.value = "";
              if (file) upload(file);
            }}
          />
          <button type="button" className="btn" disabled={busy} onClick={() => picker.current?.click()}>
            Upload a logo
          </button>
          {logo.state !== "built_in" && (
            <button type="button" className="btn" disabled={busy} onClick={() => run(() => saveExportLogoAction(null))}>
              Use the Plant Perfect logo
            </button>
          )}
        </div>
        <p className="muted small">A JPEG, PNG or WebP picture. It is printed at the top of every exported file.</p>
      </div>

      <p style={{ marginTop: 16 }}>Discussion is never included unless you tick it on the Export page.</p>
      <p>
        <Link className="tap-link" href="/export">
          Open the Export page
        </Link>
      </p>
    </div>
  );
}
