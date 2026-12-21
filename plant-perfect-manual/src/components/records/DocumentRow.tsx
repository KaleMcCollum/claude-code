import Link from "next/link";
import { BUSINESS_LABELS } from "@/lib/business";
import { DOCUMENT_FACT_LABELS, type DocumentView, documentUseWords } from "@/lib/documents";
import { formatDateKey } from "@/lib/time";
import { RecordRow } from "./RecordList";
import { DOT } from "./words";

type Props = {
  document: DocumentView;
  /** What can be changed right in the row: "Rename" in the library, "Restore" among the removed ones. */
  side?: React.ReactNode;
  /** Leave the linked sections out (on a section's own page, under "Linked records"). */
  hideSections?: boolean;
};

/**
 * One document in a list: its name, leading to the document's page; what
 * kind of file it is as a plain word, its size and its business; who
 * uploaded it and when; the manual sections it is linked to; and the
 * records it is attached to, each a link.
 */
export function DocumentRow({ document, side, hideSections = false }: Props) {
  return (
    <RecordRow href={document.path} title={document.name} side={side}>
      <p className="muted small">
        {document.kindWords}
        {DOT}
        {document.sizeWords}
        {document.businessTag && (
          <>
            {DOT}
            {BUSINESS_LABELS[document.businessTag]}
          </>
        )}
      </p>
      <p className="muted small">
        {document.uploadedByName && (
          <>
            {DOCUMENT_FACT_LABELS.uploadedBy} {document.uploadedByName}
            {DOT}
          </>
        )}
        {DOCUMENT_FACT_LABELS.uploadedOn} {formatDateKey(document.uploadedOn)}
      </p>
      {!hideSections && document.sections.length > 0 && (
        <p className="muted small">
          {DOCUMENT_FACT_LABELS.sections}:{" "}
          {document.sections.map((section, index) => (
            <span key={section.linkId}>
              {index > 0 && "; "}
              {/* A section that is no longer in use is named, without a link. */}
              {section.archived ? section.label : <Link href={`/sections/${section.id}`}>{section.label}</Link>}
            </span>
          ))}
        </p>
      )}
      {document.records.length > 0 && (
        <p className="muted small">
          {DOCUMENT_FACT_LABELS.records}:{" "}
          {document.records.map((use, index) => (
            <span key={use.linkId}>
              {index > 0 && "; "}
              <Link href={use.href}>{documentUseWords(use)}</Link>
            </span>
          ))}
        </p>
      )}
    </RecordRow>
  );
}
