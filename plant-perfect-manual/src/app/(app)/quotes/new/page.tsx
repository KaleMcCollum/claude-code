import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { toSectionOptions } from "@/components/notes/data";
import { QuoteForm } from "@/components/records/QuoteForm";
import { type Tx, asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { loadDocument } from "@/lib/documents";
import { can } from "@/lib/permissions";
import { listProjectNames } from "@/lib/quotes";
import { RECORDS_KIND_LABELS } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { listVendorChoices } from "@/lib/vendors";

export const metadata: Metadata = { title: "New quote" };

/**
 * Adding a quote. Only someone who may manage records (an Owner) gets the
 * form; anyone else is sent to the list. (The form's button asks the same
 * before it has this page drawn again in place: `newFormStillShown` in the
 * quote actions.)
 *
 * The form is handed the vendors, the manual sections and the project
 * names in use as they are right now. When a press is refused this page is
 * drawn again, so those boxes always show what there is, while the form
 * keeps everything typed.
 */
export default async function NewQuotePage({ searchParams }: { searchParams: Promise<{ file?: string | string[] }> }) {
  const user = await requireUser();
  if (!can(user, "manage_records")) redirect("/quotes");
  // `?file=<id>`: "Make a quote from it" under a file uploaded on the Documents
  // page. The file is put on the quote once the person has saved it; no box
  // of the form is filled in from the file.
  const fileParam = (await searchParams).file;
  const { vendors, sections, projects, file } = await asUser(user.id, async (tx) => {
    const document = typeof fileParam === "string" ? await loadDocument(tx, fileParam) : null;
    return {
      file: document && !document.removedAt ? { id: document.id, name: document.name } : null,
      ...(await formChoices(tx)),
    };
  });

  return (
    <>
      <div className="page-head">
        <nav className="crumbs" aria-label="Back">
          <Link href="/quotes">{RECORDS_KIND_LABELS.quotes}</Link>
        </nav>
        <h1>New quote</h1>
      </div>
      <QuoteForm mode="new" vendors={vendors} sections={sections} projects={projects} file={file} />
    </>
  );
}

async function formChoices(tx: Tx) {
  return {
    vendors: await listVendorChoices(tx),
    sections: toSectionOptions(await loadTree(tx)),
    projects: await listProjectNames(tx),
  };
}
