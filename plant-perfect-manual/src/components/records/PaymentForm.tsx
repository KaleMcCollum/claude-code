"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addPaymentAction, editPaymentAction } from "@/app/(app)/payments/actions";
import type { BusinessTag } from "@/lib/business";
import {
  NO_QUOTE_CHOICE,
  PAYMENT_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
} from "@/lib/record-fields";
import { BusinessChoice } from "./BusinessChoice";
import { DateBox, MoneyBox, SelectBox, TextBox } from "./Field";
import { RecordForm, useRecordForm } from "./RecordForm";
import { type Choice, offered } from "./SectionSelect";
import { VendorPicker, pickedVendor } from "./VendorPicker";

type Props = {
  /** A new payment, or changes to one there is. */
  mode: "new" | "edit";
  paymentId?: string;
  /**
   * Editing: the time the payment was last changed when its edit page was
   * drawn (`updatedAt.toISOString()`). It is read from this prop at the
   * moment of sending and never copied: after a refused press the page is
   * drawn again in place and hands over the newer time, so the next press
   * goes through.
   */
  seen?: string;
  /**
   * A new payment: the key the page was drawn with. It is sent with every
   * press of "Add payment" and, like `seen`, read from this prop at the
   * moment of sending: when the answer to a press is lost and the person
   * presses again, the same key goes out again and the app answers with
   * the payment it already saved.
   */
  addKey?: string;
  /** Every vendor that can be picked, as they are now (handed over again each time the page is drawn). */
  vendors: Choice[];
  /** Editing: the vendor that was paid. It stays offered when it has been removed since. */
  currentVendor?: Choice | null;
  /** Every quote a payment can be for, as they are now (`listQuoteChoices`). */
  quotes: Choice[];
  /** Editing: the quote the payment names now. It stays offered when it has been removed since. */
  currentQuote?: Choice | null;
  /** Where "Cancel" leads when this is a new payment (the list, or the quote it was started from). */
  cancelHref?: string;
  /** Values to start from. */
  initial?: {
    paidOn?: string;
    /** The "Paid to" box: a vendor's id, or `PAID_TO_TYPED` together with `typedName`. */
    paidTo?: string;
    typedName?: string;
    /** As it is shown: "$1,200.00". It reads back as the same amount. */
    amount?: string;
    method?: PaymentMethod;
    purpose?: string | null;
    businessTag?: BusinessTag | null;
    quoteId?: string | null;
  };
};

const METHOD_OPTIONS = PAYMENT_METHODS.map((method) => ({ value: method, text: PAYMENT_METHOD_LABELS[method] }));

/**
 * The payment form: one page, one button at the bottom. Everything typed
 * is held here, in the open page: a refusal from the app is shown in place
 * and nothing is lost. (This form must never get a `key` that changes with
 * the record: it would be rebuilt, and lose what was typed.)
 *
 * A payment has no long text, so nothing of it is kept on the device.
 */
export function PaymentForm({
  mode,
  paymentId,
  seen,
  addKey,
  vendors,
  currentVendor = null,
  quotes,
  currentQuote = null,
  cancelHref = "/payments",
  initial = {},
}: Props) {
  const router = useRouter();
  const ids = useId();
  const editing = mode === "edit" && paymentId !== undefined;

  const [paidOn, setPaidOn] = useState(initial.paidOn ?? "");
  const [paidTo, setPaidTo] = useState(initial.paidTo ?? "");
  const [newVendor, setNewVendor] = useState("");
  const [typedName, setTypedName] = useState(initial.typedName ?? "");
  const [amount, setAmount] = useState(initial.amount ?? "");
  const [method, setMethod] = useState<string>(initial.method ?? "");
  const [purpose, setPurpose] = useState(initial.purpose ?? "");
  // A payment must say which business it is for. Nothing is chosen until the person chooses.
  const [business, setBusiness] = useState<BusinessTag | "">(initial.businessTag ?? "");
  const [quoteId, setQuoteId] = useState(initial.quoteId ?? "");
  const { error, busy, send } = useRecordForm<{ id: string }>();

  // What a box shows is what is sent: a quote that was removed while this
  // form was open is no longer in its box, and counts as "No quote".
  const shownQuote = offered(quoteId, quotes, currentQuote);
  const keptQuote = currentQuote && !quotes.some((quote) => quote.id === currentQuote.id) ? currentQuote : null;

  const submit = () => {
    const form = {
      paidOn,
      // (The same for a vendor that was removed meanwhile: nobody is chosen then.)
      vendorId: pickedVendor(paidTo, vendors, currentVendor, { typed: true }),
      newVendor,
      paidTo: typedName,
      amount,
      method,
      purpose,
      businessTag: business,
      quoteId: shownQuote,
    };
    send(
      () => (editing ? editPaymentAction(paymentId, form, seen) : addPaymentAction({ ...form, addKey })),
      (result) => {
        const id = editing ? paymentId : result.data?.id;
        router.push(id ? `/payments/${id}` : "/payments");
      },
    );
  };

  return (
    <RecordForm
      label={editing ? "Edit payment" : "New payment"}
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel={editing ? "Save changes" : "Add payment"}
      cancelHref={editing ? `/payments/${paymentId}` : cancelHref}
    >
      <DateBox
        id={`${ids}-paid-on`}
        label={PAYMENT_LABELS.paidOn}
        hint="The day the payment was made."
        value={paidOn}
        onChange={setPaidOn}
      />
      <VendorPicker
        id={`${ids}-paid-to`}
        label={PAYMENT_LABELS.paidTo}
        none="Choose who was paid"
        choices={vendors}
        current={currentVendor}
        value={paidTo}
        onChange={setPaidTo}
        newName={newVendor}
        onNewName={setNewVendor}
        typed={{ name: typedName, onName: setTypedName }}
      />
      <MoneyBox
        id={`${ids}-amount`}
        label={PAYMENT_LABELS.amount}
        hint="In dollars, like 1200 or $1,200.00."
        value={amount}
        onChange={setAmount}
      />
      <SelectBox
        id={`${ids}-method`}
        label={PAYMENT_LABELS.method}
        none="Choose how it was paid"
        options={METHOD_OPTIONS}
        value={method}
        onChange={setMethod}
      />
      <TextBox
        id={`${ids}-purpose`}
        label={PAYMENT_LABELS.purpose}
        hint="What it was for, in a few words, for example: deposit"
        value={purpose}
        onChange={setPurpose}
      />
      <BusinessChoice name={`${ids}-business`} value={business} onChange={setBusiness} required />
      <SelectBox
        id={`${ids}-quote`}
        label={PAYMENT_LABELS.quote}
        hint="The quote this payment is for, if it is for one."
        none={NO_QUOTE_CHOICE}
        options={[
          ...(keptQuote ? [{ value: keptQuote.id, text: keptQuote.label }] : []),
          ...quotes.map((quote) => ({ value: quote.id, text: quote.label })),
        ]}
        value={shownQuote}
        onChange={setQuoteId}
      />
    </RecordForm>
  );
}
