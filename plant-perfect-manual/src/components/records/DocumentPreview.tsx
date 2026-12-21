"use client";

import dynamic from "next/dynamic";

// pdf.js is downloaded only on the page of a PDF, and only in the browser.
const PdfPreview = dynamic(() => import("./PdfPreview"), {
  ssr: false,
  loading: () => <p className="muted small">Opening the PDF…</p>,
});

type Props = {
  /** Where the document's bytes are served (`documentFilePath(id)`). */
  src: string;
  /** The size of the file in bytes. */
  size: number;
  /** The document's name. */
  name: string;
};

/** The preview of a PDF on its document's page. (A picture is a plain `<img>`; every other kind is a download.) */
export function PdfDocumentPreview(props: Props) {
  return <PdfPreview {...props} />;
}
