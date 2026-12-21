"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addVendorAction, editVendorAction } from "@/app/(app)/vendors/actions";
import { useDraftOwner } from "@/components/DraftOwner";
import type { BusinessTag } from "@/lib/business";
import { newVendorNotesDraftKey, vendorNotesDraftKey } from "@/lib/drafts";
import { VENDOR_LABELS } from "@/lib/record-fields";
import type { RichDoc } from "@/lib/richtext";
import { BusinessChoice } from "./BusinessChoice";
import { DateBox, TextBox } from "./Field";
import { NotesBox } from "./NotesBox";
import { RecordForm, useRecordForm } from "./RecordForm";

type Props = {
  /** A new vendor, or changes to one there is. */
  mode: "new" | "edit";
  vendorId?: string;
  /**
   * Editing: the time the vendor was last changed when its edit page was
   * drawn (`updatedAt.toISOString()`). It is read from this prop at the
   * moment of sending and never copied: after a refused press the page is
   * drawn again in place and hands over the newer time, so the next press
   * goes through.
   */
  seen?: string;
  /** Values to start from (editing). */
  initial?: {
    name?: string | null;
    company?: string | null;
    phone?: string | null;
    email?: string | null;
    handles?: string | null;
    businessTag?: BusinessTag | null;
    lastContacted?: string | null;
    notes?: RichDoc | null;
  };
};

/**
 * The vendor form: one page, one button at the bottom. Everything typed is
 * held here, in the open page: a refusal from the app is shown in place
 * and nothing is lost. (This form must never get a `key` that changes with
 * the vendor: it would be rebuilt, and lose what was typed.)
 */
export function VendorForm({ mode, vendorId, seen, initial = {} }: Props) {
  const router = useRouter();
  const ids = useId();
  const owner = useDraftOwner();
  const editing = mode === "edit" && vendorId !== undefined;

  const [name, setName] = useState(initial.name ?? "");
  const [company, setCompany] = useState(initial.company ?? "");
  const [phone, setPhone] = useState(initial.phone ?? "");
  const [email, setEmail] = useState(initial.email ?? "");
  const [handles, setHandles] = useState(initial.handles ?? "");
  const [business, setBusiness] = useState<BusinessTag | "">(initial.businessTag ?? "");
  const [lastContacted, setLastContacted] = useState(initial.lastContacted ?? "");
  const { error, busy, send, notesReady, readNotes, notesSaved } = useRecordForm<{ id: string }>();

  const submit = () => {
    const form = { name, company, phone, email, handles, businessTag: business, lastContacted, notes: readNotes() };
    send(
      () => (editing ? editVendorAction(vendorId, form, seen) : addVendorAction(form)),
      (result) => {
        notesSaved();
        const id = editing ? vendorId : result.data?.id;
        router.push(id ? `/vendors/${id}` : "/vendors");
      },
      !editing,
    );
  };

  return (
    <RecordForm
      label={editing ? "Edit vendor" : "New vendor"}
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel={editing ? "Save changes" : "Add vendor"}
      cancelHref={editing ? `/vendors/${vendorId}` : "/vendors"}
    >
      <TextBox
        id={`${ids}-name`}
        label={VENDOR_LABELS.name}
        hint="The person you talk to. Fill in a name, a company, or both."
        value={name}
        onChange={setName}
      />
      <TextBox id={`${ids}-company`} label={VENDOR_LABELS.company} value={company} onChange={setCompany} />
      <TextBox id={`${ids}-phone`} label={VENDOR_LABELS.phone} type="tel" value={phone} onChange={setPhone} />
      <TextBox id={`${ids}-email`} label={VENDOR_LABELS.email} type="email" value={email} onChange={setEmail} />
      <TextBox
        id={`${ids}-handles`}
        label={VENDOR_LABELS.handles}
        hint="A few words, for example: outdoor signs and banners"
        value={handles}
        onChange={setHandles}
      />
      <BusinessChoice name={`${ids}-business`} value={business} onChange={setBusiness} />
      <DateBox
        id={`${ids}-contacted`}
        label={VENDOR_LABELS.lastContacted}
        hint="The day you last spoke or wrote to them. Nothing fills this in by itself."
        value={lastContacted}
        onChange={setLastContacted}
      />
      <NotesBox
        label={VENDOR_LABELS.notes}
        initialDoc={initial.notes ?? null}
        draftKey={editing ? vendorNotesDraftKey(owner, vendorId) : newVendorNotesDraftKey(owner)}
        onReady={notesReady}
      />
    </RecordForm>
  );
}
