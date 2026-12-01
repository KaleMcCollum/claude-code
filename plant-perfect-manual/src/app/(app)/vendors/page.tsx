import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { ActionButton } from "@/components/decisions/ActionButton";
import { ListCut, RecordList, RecordRow, RemovedFold } from "@/components/records/RecordList";
import { VendorRow } from "@/components/records/VendorRow";
import { ADD_LABELS } from "@/components/records/words";
import { asUser } from "@/db/client";
import { requireUser } from "@/lib/auth/session";
import { BUSINESS_LABELS } from "@/lib/business";
import { can } from "@/lib/permissions";
import { RECORDS_KIND_LABELS, homeSection, loadRecordsHomes, removedLine } from "@/lib/records";
import { loadTree } from "@/lib/sections";
import { listRemovedVendors, listVendors } from "@/lib/vendors";
import { restoreVendorAction } from "./actions";

export const metadata: Metadata = { title: RECORDS_KIND_LABELS.vendors };

type Params = { [key: string]: string | string[] | undefined };

function one(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

/**
 * Vendors and contacts, A to Z by company, then name. Each row has the
 * phone number and the email address as links, so a call is one tap from
 * the list. The business filter lives in the address. Owners add, and get
 * a folded list of removed vendors at the foot; Advisors read.
 */
export default async function VendorsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const params = await searchParams;
  // Only a filter value that is real is kept. (A vendor tagged Both shows under either business.)
  const wanted = one(params.business);
  const business = wanted === "garden_center" || wanted === "coffee_shop" ? wanted : null;
  const canManage = can(user, "manage_records");
  const { list, removed, home } = await asUser(user.id, async (tx) => ({
    list: await listVendors(tx, { business }),
    // Only Owners can remove and restore, so only they see what was removed.
    removed: canManage ? await listRemovedVendors(tx) : [],
    // The manual section this list belongs to, while it is among the sections in use.
    home: homeSection(await loadRecordsHomes(tx), await loadTree(tx), "vendors"),
  }));

  return (
    <>
      <div className="page-head">
        {home && (
          <nav className="crumbs" aria-label="Manual section">
            <Link href={`/sections/${home.id}`}>
              {home.number} {home.title}
            </Link>
          </nav>
        )}
        <h1>{RECORDS_KIND_LABELS.vendors}</h1>
        <p className="meta">A to Z by company, then name.</p>
      </div>

      {canManage && (
        <div className="row">
          <Link className="btn btn-primary" href="/vendors/new">
            {ADD_LABELS.vendors}
          </Link>
        </div>
      )}

      {(list.rows.length > 0 || business) && (
        <details className="filters-plain" open={business !== null}>
          <summary>Filters{business ? " (in use)" : ""}</summary>
          {/* A new filter (or Clear) starts the box again from what is in use. */}
          <Form key={business ?? "any"} action="/vendors">
            <div className="filter-grid">
              <label className="field">
                <span>Business</span>
                <select className="select" name="business" defaultValue={business ?? ""}>
                  <option value="">Any</option>
                  <option value="garden_center">{BUSINESS_LABELS.garden_center}</option>
                  <option value="coffee_shop">{BUSINESS_LABELS.coffee_shop}</option>
                </select>
              </label>
            </div>
            <div className="row">
              <button type="submit" className="btn">
                Apply
              </button>
              <Link className="tap-link" href="/vendors">
                Clear
              </Link>
            </div>
          </Form>
        </details>
      )}

      {list.rows.length === 0 ? (
        <p className="muted" style={{ marginTop: 16 }}>
          {business ? "No vendors match this filter." : "No vendors yet."}
        </p>
      ) : (
        <div style={{ marginTop: 12 }}>
          <RecordList label={RECORDS_KIND_LABELS.vendors}>
            {list.rows.map((vendor) => (
              <VendorRow key={vendor.id} vendor={vendor} />
            ))}
          </RecordList>
        </div>
      )}
      {list.more && <ListCut shown={list.rows.length} rest="Use the filters to find the others." />}

      <RemovedFold count={removed.length} things="vendors">
        <RecordList label="Removed vendors">
          {removed.map((vendor) => (
            <RecordRow
              key={vendor.id}
              href={`/vendors/${vendor.id}`}
              title={vendor.label}
              side={
                <ActionButton
                  label="Restore"
                  ariaLabel={`Restore ${vendor.label}`}
                  action={restoreVendorAction.bind(null, vendor.id)}
                />
              }
            >
              <p className="muted small">{removedLine(vendor)}</p>
            </RecordRow>
          ))}
        </RecordList>
      </RemovedFold>
    </>
  );
}
