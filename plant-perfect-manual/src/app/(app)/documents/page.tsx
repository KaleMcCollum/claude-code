import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { ActionButton } from "@/components/decisions/ActionButton";
import { toSectionOptions } from "@/components/notes/data";
import { AddressChoices } from "@/components/records/AddressChoices";
import { DocumentRow } from "@/components/records/DocumentRow";
import { LibraryUpload } from "@/components/records/LibraryUpload";
import { ListCut, RecordList, RecordRow, RemovedFold } from "@/components/records/RecordList";
import { RenameDocument } from "@/components/records/RenameDocument";
import { DOT } from "@/components/records/words";
import { asUser } from "@/db/client";
import { aiAvailable } from "@/lib/ai/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import {
  DOCUMENTS_PATH,
  DOCUMENT_LIST_SORT,
  DOCUMENT_SORTS,
  DOCUMENT_SORT_LABELS,
  DOCUMENT_SORT_WORDS,
  type DocumentSort,
  isDocumentSort,
  listDocuments,
  listRemovedDocuments,
} from "@/lib/documents";
import { can } from "@/lib/permissions";
import { removedLine } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { restoreDocumentAction } from "./actions";

export const metadata: Metadata = { title: "Documents" };

/** After an upload the AI may be asked about the file: let that run to its end where the app is hosted. */
export const maxDuration = 60;

type Params = { [key: string]: string | string[] | undefined };

function one(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

type Shown = { sort: DocumentSort; business: string | null; sectionId: string | null; search: string };

/** The library's address with its order, its filters and the words searched for in it. (The usual order is left out.) */
function listHref({ sort, business, sectionId, search }: Shown): string {
  const query = new URLSearchParams();
  if (search) query.set("q", search);
  if (business) query.set("business", business);
  if (sectionId) query.set("section", sectionId);
  if (sort !== DOCUMENT_LIST_SORT) query.set("sort", sort);
  const text = query.toString();
  return `${DOCUMENTS_PATH}${text ? `?${text}` : ""}`;
}

/**
 * The documents library: every file that was uploaded, here or on a note,
 * a quote, a payment or a proposal. Each row names the document, what kind
 * of file it is in a plain word, its size and business, who uploaded it
 * and when, and the sections and records it is linked to. Six orders, the
 * business and section filters and the words searched for in the names
 * all live in the address. An Owner uploads (by button, or by dragging
 * files onto the page on a computer), renames a document right in its row,
 * and gets a folded list of removed documents at the foot. Advisors read,
 * and can open every file.
 */
export default async function DocumentsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const params = await searchParams;
  const wantedSort = one(params.sort);
  const sort = isDocumentSort(wantedSort) ? wantedSort : DOCUMENT_LIST_SORT;
  // Only a filter value that is real is kept. (A document tagged Both shows under either business.)
  const wantedBusiness = one(params.business);
  const business = wantedBusiness === "garden_center" || wantedBusiness === "coffee_shop" ? wantedBusiness : null;
  const search = one(params.q).trim().slice(0, 100);
  const canManage = can(user, "manage_records");
  const { list, removed, sections, sectionId, aiOn } = await asUser(user.id, async (tx) => {
    const options = toSectionOptions(await loadTree(tx));
    const wantedSection = one(params.section);
    const section = options.some((option) => option.id === wantedSection) ? wantedSection : null;
    return {
      list: await listDocuments(tx, { sort, business, sectionId: section, search }),
      // Only Owners can remove and restore, so only they see what was removed.
      removed: canManage ? await listRemovedDocuments(tx) : [],
      // Whether the AI can be asked about a file that is uploaded here.
      aiOn: canManage && (await aiAvailable(tx)),
      sections: options,
      sectionId: section,
    };
  });
  const filtering = business !== null || sectionId !== null;
  const narrowed = filtering || search !== "";
  const shown: Shown = { sort, business, sectionId, search };

  return (
    <>
      <div className="page-head">
        <h1>Documents</h1>
        <p className="meta">{DOCUMENT_SORT_WORDS[sort]}</p>
      </div>

      {canManage && <LibraryUpload aiAssist={aiOn} />}

      {(list.rows.length > 0 || narrowed) && (
        // A new search or set of filters (or Clear) starts the boxes again from what is in use.
        <Form
          key={`${search}-${business ?? "any"}-${sectionId ?? "any"}`}
          action={DOCUMENTS_PATH}
          className="search-page-form documents-find"
          role="search"
        >
          {/* Searching and filtering keep the order the list is in. */}
          {sort !== DOCUMENT_LIST_SORT && <input type="hidden" name="sort" value={sort} />}
          <div className="row">
            <input
              className="input"
              type="search"
              name="q"
              defaultValue={search}
              placeholder="Search by name"
              aria-label="Search documents by name"
            />
            <button type="submit" className="btn">
              Search
            </button>
            {narrowed && (
              <Link className="tap-link" href={listHref({ sort, business: null, sectionId: null, search: "" })}>
                Clear
              </Link>
            )}
          </div>
          <details className="filters" open={filtering}>
            <summary>Filters{filtering ? " (in use)" : ""}</summary>
            <div className="filter-grid">
              <label className="field">
                <span>Business</span>
                <select className="select" name="business" defaultValue={business ?? ""}>
                  <option value="">Any</option>
                  <option value="garden_center">{BUSINESS_LABELS.garden_center}</option>
                  <option value="coffee_shop">{BUSINESS_LABELS.coffee_shop}</option>
                </select>
              </label>
              <label className="field">
                <span>Section</span>
                <select className="select" name="section" defaultValue={sectionId ?? ""}>
                  <option value="">Any section</option>
                  {sections.map((section) => (
                    <option key={section.id} value={section.id}>
                      {section.number} {section.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row">
              <button type="submit" className="btn">
                Apply
              </button>
            </div>
          </details>
        </Form>
      )}

      {list.rows.length > 0 && (
        <AddressChoices
          label="Order of the documents"
          groups={[
            {
              name: "Sort by",
              choices: DOCUMENT_SORTS.map((choice) => ({
                text: DOCUMENT_SORT_LABELS[choice],
                href: listHref({ ...shown, sort: choice }),
                current: choice === sort,
              })),
            },
          ]}
        />
      )}

      {list.rows.length === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          {search !== ""
            ? `No documents have a name with "${search}" in it${filtering ? " that match these filters" : ""}.`
            : filtering
              ? "No documents match these filters."
              : "No documents yet."}
        </p>
      ) : (
        <div>
          <RecordList label="Documents">
            {list.rows.map((document) => (
              <DocumentRow
                key={document.id}
                document={document}
                side={canManage && <RenameDocument documentId={document.id} name={document.name} />}
              />
            ))}
          </RecordList>
        </div>
      )}
      {list.more && <ListCut shown={list.rows.length} rest="Use the search box or the filters to find the others." />}

      <RemovedFold count={removed.length} things="documents">
        <RecordList label="Removed documents">
          {removed.map((document) => (
            <RecordRow
              key={document.id}
              href={document.path}
              title={document.name}
              side={
                <ActionButton
                  label="Restore"
                  ariaLabel={`Restore ${document.name}`}
                  action={restoreDocumentAction.bind(null, document.id)}
                />
              }
            >
              <p className="muted small">
                {document.kindWords}
                {DOT}
                {document.sizeWords}
                {DOT}
                {removedLine(document)}
              </p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
