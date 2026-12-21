"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addOrderAction, editOrderAction } from "@/app/(app)/orders/actions";
import { useDraftOwner } from "@/components/DraftOwner";
import type { BusinessTag } from "@/lib/business";
import { newOrderNotesDraftKey, orderNotesDraftKey } from "@/lib/drafts";
import { ORDER_LABELS, ORDER_STATUSES, ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/record-fields";
import type { RichDoc } from "@/lib/richtext";
import { BusinessChoice } from "./BusinessChoice";
import { Choices, DateBox, TextBox } from "./Field";
import { NotesBox } from "./NotesBox";
import { RecordForm, useRecordForm } from "./RecordForm";
import type { Choice } from "./SectionSelect";
import { VendorPicker, pickedVendor } from "./VendorPicker";

type Props = {
  /** A new order deadline, or changes to one there is. */
  mode: "new" | "edit";
  orderId?: string;
  /**
   * Editing: the time the order deadline was last changed when its edit
   * page was drawn (`updatedAt.toISOString()`). It is read from this prop
   * at the moment of sending and never copied: after a refused press the
   * page is drawn again in place and hands over the newer time, so the
   * next press goes through.
   */
  seen?: string;
  /** Every vendor that can be picked, as they are now (handed over again each time the page is drawn). */
  vendors: Choice[];
  /** Editing: the vendor the order points at now. It stays offered when it has been removed since. */
  currentVendor?: Choice | null;
  /** Values to start from (editing). */
  initial?: {
    vendorId?: string;
    what?: string;
    dueDate?: string;
    status?: OrderStatus;
    businessTag?: BusinessTag | null;
    notes?: RichDoc | null;
  };
};

const STATUS_CHOICES = ORDER_STATUSES.map((status) => ({ value: status, text: ORDER_STATUS_LABELS[status] }));

/**
 * The order deadline form: one page, one button at the bottom. Everything
 * typed is held here, in the open page: a refusal from the app is shown in
 * place and nothing is lost. (This form must never get a `key` that
 * changes with the record: it would be rebuilt, and lose what was typed.)
 */
export function OrderForm({ mode, orderId, seen, vendors, currentVendor = null, initial = {} }: Props) {
  const router = useRouter();
  const ids = useId();
  const owner = useDraftOwner();
  const editing = mode === "edit" && orderId !== undefined;

  const [vendorId, setVendorId] = useState(initial.vendorId ?? "");
  const [newVendor, setNewVendor] = useState("");
  const [what, setWhat] = useState(initial.what ?? "");
  const [dueDate, setDueDate] = useState(initial.dueDate ?? "");
  const [status, setStatus] = useState<OrderStatus>(initial.status ?? "not_started");
  const [business, setBusiness] = useState<BusinessTag | "">(initial.businessTag ?? "");
  const { error, busy, send, notesReady, readNotes, notesSaved } = useRecordForm<{ id: string }>();

  const submit = () => {
    const form = {
      // What the vendor box shows is what is sent: a vendor that was removed
      // while this form was open is no longer in the box, and counts as not chosen.
      vendorId: pickedVendor(vendorId, vendors, currentVendor),
      newVendor,
      what,
      dueDate,
      status,
      businessTag: business,
      notes: readNotes(),
    };
    send(
      () => (editing ? editOrderAction(orderId, form, seen) : addOrderAction(form)),
      (result) => {
        notesSaved();
        const id = editing ? orderId : result.data?.id;
        router.push(id ? `/orders/${id}` : "/orders");
      },
      !editing,
    );
  };

  return (
    <RecordForm
      label={editing ? "Edit order deadline" : "New order deadline"}
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel={editing ? "Save changes" : "Add order deadline"}
      cancelHref={editing ? `/orders/${orderId}` : "/orders"}
    >
      <VendorPicker
        id={`${ids}-vendor`}
        label={ORDER_LABELS.vendor}
        choices={vendors}
        current={currentVendor}
        value={vendorId}
        onChange={setVendorId}
        newName={newVendor}
        onNewName={setNewVendor}
      />
      <TextBox
        id={`${ids}-what`}
        label={ORDER_LABELS.what}
        hint="A few words, for example: spring annuals"
        value={what}
        onChange={setWhat}
      />
      <DateBox
        id={`${ids}-due`}
        label={ORDER_LABELS.dueDate}
        hint="The last day the order can be placed."
        value={dueDate}
        onChange={setDueDate}
      />
      <Choices legend={ORDER_LABELS.status} name={`${ids}-status`} choices={STATUS_CHOICES} value={status} onChange={setStatus} />
      <BusinessChoice name={`${ids}-business`} value={business} onChange={setBusiness} />
      <NotesBox
        label={ORDER_LABELS.notes}
        initialDoc={initial.notes ?? null}
        draftKey={editing ? orderNotesDraftKey(owner, orderId) : newOrderNotesDraftKey(owner)}
        onReady={notesReady}
      />
    </RecordForm>
  );
}
