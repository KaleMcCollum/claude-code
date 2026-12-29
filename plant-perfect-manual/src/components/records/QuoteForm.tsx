"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addQuoteAction, editQuoteAction } from "@/app/(app)/quotes/actions";
import { useDraftOwner } from "@/components/DraftOwner";
import type { SectionOption } from "@/components/notes/data";
import type { BusinessTag } from "@/lib/business";
import { newQuoteNotesDraftKey, quoteNotesDraftKey } from "@/lib/drafts";
import {
  NO_SECTION_CHOICE,
  QUOTE_HINTS,
  QUOTE_LABELS,
  QUOTE_STATUSES,
  QUOTE_STATUS_LABELS,
  type QuoteStatus,
} from "@/lib/record-fields";
import type { RichDoc } from "@/lib/richtext";
import { BusinessChoice } from "./BusinessChoice";
import { Choices, DateBox, MoneyBox, TextBox } from "./Field";
import { NotesBox } from "./NotesBox";
import { RecordForm, useRecordForm } from "./RecordForm";
import { type Choice, SectionSelect, offered } from "./SectionSelect";
import { VendorPicker, pickedVendor } from "./VendorPicker";

type Props = {
  /** A new quote, or changes to one there is. */
  mode: "new" | "edit";
  quoteId?: string;
  /**
   * Editing: the time the quote was last changed when its edit page was
   * drawn (`updatedAt.toISOString()`). It is read from this prop at the
   * moment of sending and never copied: after a refused press the page is
   * drawn again in place and hands over the newer time, so the next press
   * goes through.
   */
  seen?: string;
  /** Every vendor that can be picked, as they are now (handed over again each time the page is drawn). */
  vendors: Choice[];
  /** Editing: the vendor the quote points at now. It stays offered when it has been removed since. */
  currentVendor?: Choice | null;
  /** Every manual section in use, in manual order. */
  sections: SectionOption[];
  /** Editing: the section the quote is linked to now. It stays offered when it has been archived since. */
  currentSection?: Choice | null;
  /** The project names other quotes already have, offered while typing in "Project". */
  projects: string[];
  /**
   * A new quote made from a file that is already in Documents ("Make a
   * quote from it", Phase 5): the file is put on the quote when it is saved.
   */
  file?: { id: string; name: string } | null;
  /** Values to start from (editing). */
  initial?: {
    project?: string;
    vendorId?: string;
    /** As it is shown: "$4,200.50". It reads back as the same amount. */
    amount?: string;
    receivedOn?: string | null;
    validUntil?: string | null;
    workDate?: string | null;
    status?: QuoteStatus;
    businessTag?: BusinessTag | null;
    sectionId?: string | null;
    notes?: RichDoc | null;
  };
};

const STATUS_CHOICES = QUOTE_STATUSES.map((status) => ({ value: status, text: QUOTE_STATUS_LABELS[status] }));

/**
 * The quote form: one page, one button at the bottom. Everything typed is
 * held here, in the open page: a refusal from the app is shown in place
 * and nothing is lost. (This form must never get a `key` that changes with
 * the record: it would be rebuilt, and lose what was typed.)
 */
export function QuoteForm({
  mode,
  quoteId,
  seen,
  vendors,
  currentVendor = null,
  sections,
  currentSection = null,
  projects,
  file = null,
  initial = {},
}: Props) {
  const router = useRouter();
  const ids = useId();
  const owner = useDraftOwner();
  const editing = mode === "edit" && quoteId !== undefined;

  const [project, setProject] = useState(initial.project ?? "");
  const [vendorId, setVendorId] = useState(initial.vendorId ?? "");
  const [newVendor, setNewVendor] = useState("");
  const [amount, setAmount] = useState(initial.amount ?? "");
  const [receivedOn, setReceivedOn] = useState(initial.receivedOn ?? "");
  const [validUntil, setValidUntil] = useState(initial.validUntil ?? "");
  const [workDate, setWorkDate] = useState(initial.workDate ?? "");
  const [status, setStatus] = useState<QuoteStatus>(initial.status ?? "requested");
  // A quote must say which business it is for. Nothing is chosen until the person chooses.
  const [business, setBusiness] = useState<BusinessTag | "">(initial.businessTag ?? "");
  const [sectionId, setSectionId] = useState(initial.sectionId ?? "");
  const { error, busy, send, notesReady, readNotes, notesSaved } = useRecordForm<{ id: string }>();

  const submit = () => {
    const form = {
      project,
      // What a box shows is what is sent: a vendor that was removed, or a
      // section that was archived, while this form was open is no longer in
      // its box, and counts as not chosen.
      vendorId: pickedVendor(vendorId, vendors, currentVendor),
      newVendor,
      amount,
      receivedOn,
      validUntil,
      workDate,
      status,
      businessTag: business,
      sectionId: offered(sectionId, sections, currentSection),
      notes: readNotes(),
    };
    send(
      () => (editing ? editQuoteAction(quoteId, form, seen) : addQuoteAction(form, file?.id)),
      (result) => {
        notesSaved();
        const id = editing ? quoteId : result.data?.id;
        // A quote that has just been added opens at its files: "Add file" is on screen, for the photo of the paper.
        router.push(id ? (editing ? `/quotes/${id}` : `/quotes/${id}#files`) : "/quotes");
      },
      !editing,
    );
  };

  return (
    <RecordForm
      label={editing ? "Edit quote" : "New quote"}
      error={error}
      busy={busy}
      onSubmit={submit}
      submitLabel={editing ? "Save changes" : "Add quote"}
      cancelHref={editing ? `/quotes/${quoteId}` : "/quotes"}
    >
      {!editing && file && (
        <p className="notice">
          The file &ldquo;{file.name}&rdquo; will be added to this quote when you save it. Fill in the quote from the
          file yourself; nothing here was filled in for you.
        </p>
      )}
      <TextBox
        id={`${ids}-project`}
        label={QUOTE_LABELS.project}
        hint="A few words. Give every quote for the same job the same project name, so they can be compared."
        value={project}
        onChange={setProject}
        suggestions={projects}
      />
      <VendorPicker
        id={`${ids}-vendor`}
        label={QUOTE_LABELS.vendor}
        choices={vendors}
        current={currentVendor}
        value={vendorId}
        onChange={setVendorId}
        newName={newVendor}
        onNewName={setNewVendor}
      />
      <MoneyBox
        id={`${ids}-amount`}
        label={QUOTE_LABELS.amount}
        hint="In dollars, like 4200 or $4,200.50. Leave it empty while the quote has not come in."
        value={amount}
        onChange={setAmount}
      />
      <DateBox id={`${ids}-received`} label={QUOTE_LABELS.receivedOn} value={receivedOn} onChange={setReceivedOn} />
      <DateBox
        id={`${ids}-valid`}
        label={QUOTE_LABELS.validUntil}
        hint="The last day the vendor holds this price."
        value={validUntil}
        onChange={setValidUntil}
      />
      <DateBox
        id={`${ids}-work`}
        label={QUOTE_LABELS.workDate}
        hint={`${QUOTE_HINTS.workDate}.`}
        value={workDate}
        onChange={setWorkDate}
      />
      <Choices legend={QUOTE_LABELS.status} name={`${ids}-status`} choices={STATUS_CHOICES} value={status} onChange={setStatus} />
      <BusinessChoice name={`${ids}-business`} value={business} onChange={setBusiness} required />
      <SectionSelect
        id={`${ids}-section`}
        label={QUOTE_LABELS.section}
        hint="The manual section this quote belongs with, if any."
        options={sections}
        current={currentSection}
        value={sectionId}
        onChange={setSectionId}
        none={NO_SECTION_CHOICE}
      />
      <NotesBox
        label={QUOTE_LABELS.notes}
        initialDoc={initial.notes ?? null}
        draftKey={editing ? quoteNotesDraftKey(owner, quoteId) : newQuoteNotesDraftKey(owner)}
        onReady={notesReady}
      />
      {!editing && <p className="muted small record-form-next">{QUOTE_HINTS.files}</p>}
    </RecordForm>
  );
}
