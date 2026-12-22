import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ActionButton } from "@/components/decisions/ActionButton";
import { toSectionOptions } from "@/components/notes/data";
import { PdfDocumentPreview } from "@/components/records/DocumentPreview";
import { LinkSection } from "@/components/records/LinkSection";
import { Fact, Facts, HistoryLine } from "@/components/records/RecordFacts";
import { RecordList, RecordRow } from "@/components/records/RecordList";
import { RemoveButton } from "@/components/records/RemoveButton";
import { TAKE_OFF_ANSWERS, takeOffQuestion } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { DOCUMENT_FACT_LABELS, DOCUMENT_LABELS, loadDocument, noPreviewWords } from "@/lib/documents";
import { can } from "@/lib/permissions";
import { canEditRecord, historyLine, removedLine } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { STAYS_IN_DOCUMENTS } from "@/lib/text-picture-uses";
import { formatDateTime } from "@/lib/time";
import { removeDocumentAction, restoreDocumentAction, takeOffDocumentAction } from "../actions";

type PageProps = { params: Promise<{ id: string }> };

const loadPage = cache(async (id: string) => {
  const user = await requireUser();
  return asUser(user.id, async (tx) => {
    // (What stands in a removed note is listed for people who are shown removed notes: those who may write notes.)
    const document = await loadDocument(tx, id, { removedNotes: can(user, "write_notes") });
    // A removed document's page is for people who may manage records only, as its file is.
    if (!document || (document.removedAt && !can(user, "manage_records"))) return null;
    return { user, document, sections: toSectionOptions(await loadTree(tx)) };
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const data = await loadPage((await params).id);
  return { title: data ? data.document.name : "Document not found" };
}

/**
 * One document: the file itself (a PDF is drawn page by page, a picture is
 * shown, every other kind is a download), with "Download" under it; then
 * its facts, who uploaded and last changed it, and where it is used: the
 * manual sections it is linked to and the records it was added on. An
 * Owner gets Edit (the name and the business), Remove, "Link to a
 * section", and "Take off" beside each section and record. A removed
 * document opens for Owners only, says that it was removed, and offers
 * Restore.
 */
export default async function DocumentPage({ params }: PageProps) {
  const data = await loadPage((await params).id);
  if (!data) notFound();
  const { user, document, sections } = data;
  const canManage = can(user, "manage_records");
  const canChange = canEditRecord(user, document);
  const removed = removedLine(document, "time");
  const notShown = noPreviewWords(document.kind);
  // The sections that can still be linked: every section in use that is not linked already.
  const linkable = sections.filter((option) => !document.sections.some((section) => section.id === option.id));

  return (
    <article className="record">
      <header className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/documents">Documents</Link>
        </nav>
        <h1>{document.name}</h1>
      </header>

      {removed && (
        <div className="notice notice-action">
          <p>
            {removed}. This document is hidden from the library, from search and from everywhere it was added.
            Nothing was deleted.
          </p>
          {canManage && <ActionButton label="Restore" action={restoreDocumentAction.bind(null, document.id)} />}
        </div>
      )}

      <section className="document-preview" aria-label="The file">
        {document.kind === "pdf" ? (
          <PdfDocumentPreview src={document.filePath} size={document.sizeBytes} name={document.name} />
        ) : document.viewable ? (
          // The frame keeps its room while the picture is on its way, so nothing under it moves when it arrives.
          <div className="document-picture-frame">
            {/* The file is served by the app itself, only to people who are signed in: a plain picture, nothing to optimize. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="document-picture" src={document.filePath} alt={document.name} />
          </div>
        ) : (
          <p className="muted">{notShown}</p>
        )}
        <p className="document-download">
          {/* A plain link: the address answers with the file, not with a page. */}
          <a className="btn" href={document.downloadPath}>
            Download
          </a>
        </p>
      </section>

      <Facts>
        <Fact label={DOCUMENT_FACT_LABELS.kind}>{document.kindWords}</Fact>
        <Fact label={DOCUMENT_FACT_LABELS.size}>{document.sizeWords}</Fact>
        <Fact label={DOCUMENT_LABELS.businessTag} empty="None">
          {document.businessTag && BUSINESS_LABELS[document.businessTag]}
        </Fact>
        <Fact label={DOCUMENT_FACT_LABELS.uploadedBy}>{document.uploadedByName}</Fact>
        {/* On the document's own page the time of the upload is said as well as the day. */}
        <Fact label={DOCUMENT_FACT_LABELS.uploadedOn}>{formatDateTime(document.history.addedAt)}</Fact>
      </Facts>
      <HistoryLine lines={[historyLine(document.history)]} />

      {canChange && (
        <div className="actions record-actions">
          <Link className="btn" href={`${document.path}/edit`}>
            Edit
          </Link>
          {/* A picture that a text shows stays in Documents: the sentence stands where Remove would. (The rule refuses a press from a page opened earlier.) */}
          {document.textUses.length > 0 ? (
            <span className="muted stays-in-documents">{STAYS_IN_DOCUMENTS}</span>
          ) : (
            <RemoveButton
              question="Remove this document? It is hidden, not deleted, and can be restored from the list of documents. Until then it is also hidden on every note, quote, payment, proposal and section it was added to."
              yes="Remove document"
              action={removeDocumentAction.bind(null, document.id)}
            />
          )}
        </div>
      )}

      <section className="block" aria-labelledby="document-sections-heading">
        <div className="block-head">
          <h2 id="document-sections-heading">
            {DOCUMENT_FACT_LABELS.sections} ({document.sections.length})
          </h2>
        </div>
        {document.sections.length === 0 ? (
          <p className="muted">This document is not linked to a section of the manual.</p>
        ) : (
          <RecordList label={DOCUMENT_FACT_LABELS.sections}>
            {document.sections.map((section) => (
              <li key={section.linkId}>
                <div className="record-row-main">
                  {/* A section that is no longer in use is named, without a link. */}
                  {section.archived ? (
                    <span className="title">{section.label}</span>
                  ) : (
                    <Link className="title" href={`/sections/${section.id}`}>
                      {section.label}
                    </Link>
                  )}
                </div>
                {canChange && (
                  <div className="record-row-side">
                    <ActionButton
                      label="Take off"
                      ariaLabel={`Take off ${section.label}`}
                      look="quiet"
                      action={takeOffDocumentAction.bind(null, section.linkId)}
                    />
                  </div>
                )}
              </li>
            ))}
          </RecordList>
        )}
        {canChange && linkable.length > 0 && <LinkSection documentId={document.id} options={linkable} />}
      </section>

      <section className="block" aria-labelledby="document-records-heading">
        <div className="block-head">
          <h2 id="document-records-heading">
            {DOCUMENT_FACT_LABELS.records} ({document.records.length})
          </h2>
        </div>
        {document.records.length === 0 ? (
          <p className="muted">
            This document was not added to a note, a quote, a payment or a proposal. To put it on a quote, a
            payment or a proposal, open that one and use &ldquo;Choose from Documents&rdquo; under its files.
          </p>
        ) : (
          <RecordList label={DOCUMENT_FACT_LABELS.records}>
            {document.records.map((use) => (
              <RecordRow
                key={use.linkId}
                href={use.href}
                title={use.label}
                side={
                  canChange &&
                  use.canTakeOff && (
                    <ActionButton
                      label="Take off"
                      ariaLabel={`Take off ${use.label}`}
                      look="quiet"
                      action={takeOffDocumentAction.bind(null, use.linkId)}
                      confirm={{ question: takeOffQuestion(document.name, use.kind), ...TAKE_OFF_ANSWERS }}
                    />
                  )
                }
              >
                <p className="muted small">{use.kindWords}</p>
              </RecordRow>
            ))}
          </RecordList>
        )}
      </section>

      {/* The texts this picture stands in: read from the texts themselves, and drawn only when there are any. */}
      {document.textUses.length > 0 && (
        <section className="block" aria-labelledby="document-text-heading">
          <div className="block-head">
            <h2 id="document-text-heading">Shown in text ({document.textUses.length})</h2>
          </div>
          <RecordList label="Shown in text">
            {document.textUses.map((use, index) => (
              <RecordRow key={index} href={use.href} title={use.label} />
            ))}
          </RecordList>
        </section>
      )}
    </article>
  );
}
