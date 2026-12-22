"use client";

import {
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  type PDFDocumentProxy,
  type RenderTask,
  getDocument,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { useEffect, useRef, useState } from "react";
import { PDF_NOT_SHOWN } from "@/lib/record-fields";

// The part of pdf.js that reads a PDF runs beside the page, from the
// package's own file. (The "legacy" build is the one older phones can run.)
GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();

/** How much of a file is asked for at a time. */
const PIECE_BYTES = 256 * 1024;
/** The page is drawn no wider than this (in CSS pixels), and never with more dots than a phone can hold. */
const MAX_WIDTH = 820;
const MAX_DOTS = 8_000_000;
/** The most dots drawn for one point of the screen. */
export const MAX_DENSE = 3;

/**
 * Hands pdf.js the pieces of a file it asks for, from the one address a
 * page uses for a document's bytes. That address answers a request for a
 * part of the file, so page one of a long PDF shows before the rest has
 * arrived. (The file's size comes from the document: the address does not
 * say how long its answer is.)
 */
class FilePieces extends PDFDataRangeTransport {
  private readonly stopped = new AbortController();

  constructor(
    private readonly src: string,
    size: number,
    private readonly failed: () => void,
  ) {
    super(size, null);
  }

  requestDataRange(begin: number, end: number): void {
    fetch(this.src, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal: this.stopped.signal })
      .then(async (response) => {
        if (response.status !== 206 && response.status !== 200) throw new Error("The file was not sent.");
        const bytes = new Uint8Array(await response.arrayBuffer());
        // (Something on the way may answer with the whole file: take the piece that was asked for.)
        this.onDataRange(begin, response.status === 206 ? bytes : bytes.slice(begin, end));
      })
      .catch(() => {
        if (!this.stopped.signal.aborted) this.failed();
      });
  }

  abort(): void {
    this.stopped.abort();
  }
}

type Props = {
  /** Where the document's bytes are served (`documentFilePath(id)`). */
  src: string;
  /** The size of the file in bytes, as the document has it. */
  size: number;
  /** The document's name, for people who cannot see the page. */
  name: string;
};

/**
 * A PDF, drawn on the document's own page: page one first, then "Next
 * page" and "Previous page", one page at a time (so a long PDF never
 * fills a phone's memory). It is drawn on a canvas because the app lets
 * no page be shown inside a frame. When a PDF cannot be drawn (it is
 * damaged, or locked with a password) the page says so and points at
 * "Download", which stands right under the preview.
 */
export default function PdfPreview({ src, size, name }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [opened, setOpened] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  /** The page that is on the canvas now (0: none yet). */
  const [drawn, setDrawn] = useState(0);
  const [failed, setFailed] = useState(false);

  // Open the file.
  useEffect(() => {
    let gone = false;
    const fail = () => {
      if (!gone) setFailed(true);
    };
    const pieces = new FilePieces(src, size, fail);
    const task = getDocument({
      range: pieces,
      rangeChunkSize: PIECE_BYTES,
      // Only what the page on screen needs is fetched.
      disableAutoFetch: true,
      disableStream: true,
      disableWorkerRendering: true,
      // Problems are shown to the person in a sentence, not written to the browser's log.
      verbosity: 0,
    });
    task.promise.then((pdf) => {
      if (!gone) setOpened(pdf);
    }, fail);
    return () => {
      gone = true;
      pieces.abort();
      void task.destroy();
    };
  }, [src, size]);

  // Draw the page that is asked for.
  useEffect(() => {
    if (!opened) return;
    let gone = false;
    let drawing: RenderTask | null = null;
    void (async () => {
      try {
        const sheet = await opened.getPage(page);
        const surface = canvas.current;
        if (gone || !surface) return;
        const flat = sheet.getViewport({ scale: 1 });
        const width = Math.max(200, Math.min(frame.current?.clientWidth ?? MAX_WIDTH, MAX_WIDTH));
        // Sharp on a phone's dense screen, within what a canvas may hold.
        // (Up to three dots for each point: small print stays readable when a phone zooms in.)
        let dense = Math.min(window.devicePixelRatio || 1, MAX_DENSE);
        const fit = width / flat.width;
        const dots = flat.width * flat.height * fit * fit * dense * dense;
        if (dots > MAX_DOTS) dense *= Math.sqrt(MAX_DOTS / dots);
        const viewport = sheet.getViewport({ scale: fit * dense });
        surface.width = Math.floor(viewport.width);
        surface.height = Math.floor(viewport.height);
        surface.style.aspectRatio = `${surface.width} / ${surface.height}`;
        drawing = sheet.render({ canvas: surface, viewport });
        await drawing.promise;
        if (!gone) setDrawn(page);
      } catch {
        // (A drawing that was stopped because the page changed is no failure.)
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      drawing?.cancel();
    };
  }, [opened, page]);

  if (failed) {
    return (
      <p className="notice" role="alert">
        {PDF_NOT_SHOWN}
      </p>
    );
  }

  const pages = opened?.numPages ?? 0;
  return (
    <div className="pdf-preview" ref={frame}>
      <canvas
        ref={canvas}
        className={drawn === 0 ? "pdf-page pdf-page-empty" : "pdf-page"}
        role="img"
        aria-label={`Page ${page} of ${name}`}
      />
      <div className="row pdf-pages">
        <p className="muted small" role="status">
          {drawn === 0 ? "Opening the PDF…" : `Page ${drawn} of ${pages}`}
        </p>
        {pages > 1 && (
          <>
            <button type="button" className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous page
            </button>
            <button type="button" className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next page
            </button>
          </>
        )}
      </div>
    </div>
  );
}
