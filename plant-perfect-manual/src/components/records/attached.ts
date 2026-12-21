import type { AttachmentView } from "@/lib/documents";
import { formatDate } from "@/lib/time";

/**
 * A file on a note, a quote, a payment or a proposal, as the piece of the
 * page that lists it needs it: worked out on the server (the date is
 * already written out in US Central time), and plain enough to be handed
 * to a piece that runs in the browser.
 */
export type AttachedFile = {
  /** The link itself: what "Take off" ends. */
  linkId: string;
  /** The document. */
  id: string;
  name: string;
  /** "PDF", "Photo", "Word". */
  kindWords: string;
  /** "340 KB". */
  sizeWords: string;
  /** The document's own page. */
  path: string;
  /** "Added by Kale, Nov 20, 2026". */
  added: string;
  /** False on a proposal that has been decided: its files stay with it. */
  canTakeOff: boolean;
};

/** The files of one record (`listAttachments`, or one entry of `attachmentsFor`), ready for the page. */
export function toAttachedFiles(attachments: AttachmentView[] = []): AttachedFile[] {
  return attachments.map((attachment) => ({
    linkId: attachment.linkId,
    id: attachment.document.id,
    name: attachment.document.name,
    kindWords: attachment.document.kindWords,
    sizeWords: attachment.document.sizeWords,
    path: attachment.document.path,
    added: `Added${attachment.addedByName ? ` by ${attachment.addedByName}` : ""}, ${formatDate(attachment.addedAt)}`,
    canTakeOff: attachment.canTakeOff,
  }));
}
