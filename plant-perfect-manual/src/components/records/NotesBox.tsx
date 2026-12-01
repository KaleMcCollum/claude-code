"use client";

import dynamic from "next/dynamic";
import type { EditorControl } from "@/components/RichTextEditor";
import { EMPTY_DOC, type RichDoc } from "@/lib/richtext";

// The editor is downloaded only when a form needs it.
const RichTextEditor = dynamic(() => import("@/components/RichTextEditor"), {
  ssr: false,
  loading: () => <p className="muted small editor-loading">Opening the editor</p>,
});

type Props = {
  /** What the box is called: "Notes", "Description". */
  label: string;
  hint?: string;
  /** The text as it is stored (nothing for a new record). */
  initialDoc: RichDoc | null;
  /** Where the unsaved text is kept on this device (a key from src/lib/drafts.ts). */
  draftKey: string;
  /**
   * Hands the form a way to read the text when its button is pressed, and
   * to say "saved" afterwards. Pass a function that stays the same between
   * draws (`useCallback`).
   */
  onReady: (control: EditorControl | null) => void;
};

/**
 * The long text of a record (a vendor's notes, an order deadline's notes),
 * inside the record's form: the small editor that notes and comments use,
 * without buttons of its own. What is typed is kept exactly as typed, and
 * kept on this device until the form is saved.
 */
export function NotesBox({ label, hint, initialDoc, draftKey, onReady }: Props) {
  return (
    <div className="field">
      <p className="field-label">{label}</p>
      {hint && <p className="hint">{hint}</p>}
      <RichTextEditor compact initialDoc={initialDoc ?? EMPTY_DOC} draftKey={draftKey} label={label} onReady={onReady} />
    </div>
  );
}
