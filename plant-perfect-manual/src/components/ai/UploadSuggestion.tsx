"use client";

import Link from "next/link";
import { useState } from "react";
import { linkDocumentToSectionAction } from "@/app/(app)/documents/actions";
import { ActionButton } from "@/components/decisions/ActionButton";
import { AiMark } from "./AiMark";

/** What the AI suggests for one uploaded file. Nothing of it is saved until a person presses. */
export type UploadSuggestionData = {
  section: { id: string; label: string } | null;
  looksLikeQuote: boolean;
};

/**
 * Under a file that was just uploaded on the Documents page: the AI's
 * suggestion to link it to a section, and that it looks like a quote. Each
 * has its own "No thanks". "Link it" is the same linking a person does on
 * the document's page, in their name; "Make a quote from it" opens the
 * usual new-quote form, which the person fills in themselves.
 */
export function UploadSuggestion({ documentId, name, suggestion }: { documentId: string; name: string; suggestion: UploadSuggestionData }) {
  const [section, setSection] = useState<"offered" | "linked" | "closed">(suggestion.section ? "offered" : "closed");
  const [quote, setQuote] = useState<"offered" | "closed">(suggestion.looksLikeQuote ? "offered" : "closed");
  if (section === "closed" && quote === "closed") return null;
  return (
    <div className="upload-suggestion" role="group" aria-label={`AI suggestion for ${name}`}>
      {suggestion.section && section === "offered" && (
        <div className="upload-suggestion-line">
          <p>
            <AiMark /> AI suggestion: link this to {suggestion.section.label}.
          </p>
          <div className="row">
            <ActionButton
              label="Link it"
              ariaLabel={`Link ${name} to ${suggestion.section.label}`}
              action={linkDocumentToSectionAction.bind(null, documentId, suggestion.section.id)}
              onDone={() => setSection("linked")}
            />
            <button type="button" className="btn" aria-label={`No thanks, do not link ${name}`} onClick={() => setSection("closed")}>
              No thanks
            </button>
          </div>
        </div>
      )}
      {suggestion.section && section === "linked" && (
        <p className="muted small" role="status">
          Linked to {suggestion.section.label}.
        </p>
      )}
      {quote === "offered" && (
        <div className="upload-suggestion-line">
          <p>
            <AiMark /> This looks like a quote.
          </p>
          <div className="row">
            <Link className="btn" href={`/quotes/new?file=${documentId}`} aria-label={`Make a quote from ${name}`}>
              Make a quote from it
            </Link>
            <button type="button" className="btn" aria-label={`No thanks, ${name} is not a quote`} onClick={() => setQuote("closed")}>
              No thanks
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
