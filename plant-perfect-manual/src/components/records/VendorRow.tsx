import { BUSINESS_LABELS } from "@/lib/business";
import type { VendorView } from "@/lib/vendors";
import { RecordRow } from "./RecordList";
import { DOT } from "./words";

/**
 * A vendor's phone number and email address, exactly as they were typed.
 * Each is a link that calls or writes when the rules layer could make one
 * from it (`phoneHref`, `emailHref` on the view), and plain words otherwise
 * ("ask at the counter").
 */
export function VendorPhone({ vendor }: { vendor: Pick<VendorView, "phone" | "phoneHref"> }) {
  if (!vendor.phone) return null;
  return vendor.phoneHref ? (
    <a className="as-typed" href={vendor.phoneHref}>
      {vendor.phone}
    </a>
  ) : (
    <span className="as-typed">{vendor.phone}</span>
  );
}

export function VendorEmail({ vendor }: { vendor: Pick<VendorView, "email" | "emailHref"> }) {
  if (!vendor.email) return null;
  return vendor.emailHref ? (
    <a className="as-typed" href={vendor.emailHref}>
      {vendor.email}
    </a>
  ) : (
    <span className="as-typed">{vendor.email}</span>
  );
}

/**
 * One vendor in a list: "Name, Company" leading to its page, what they
 * handle, and the phone number and email address as links, so a call is
 * one tap from the list.
 */
export function VendorRow({ vendor }: { vendor: VendorView }) {
  const facts = [vendor.handles, vendor.businessTag ? BUSINESS_LABELS[vendor.businessTag] : null].filter(Boolean);
  return (
    <RecordRow href={`/vendors/${vendor.id}`} title={vendor.label}>
      {facts.length > 0 && <p className="muted small">{facts.join(DOT)}</p>}
      {(vendor.phone || vendor.email) && (
        <p className="record-contact">
          <VendorPhone vendor={vendor} />
          <VendorEmail vendor={vendor} />
        </p>
      )}
    </RecordRow>
  );
}
