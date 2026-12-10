-- Database rules for operations records (Phase 4), second part: quotes and
-- payments. Everything here follows step 0013, which holds the pieces every
-- kind of record shares (the permission, `one_line`, and the function that
-- stamps who and when, `records_who_and_when`).
--
-- What the database keeps for quotes and payments, whatever the app code
-- does:
--  * anyone who can read may read them; only someone who may manage
--    records (Owners) can add or change one; nothing can be deleted;
--  * a record is added in your own name, at the real time, and not already
--    removed; who added it and when never change;
--  * "last changed by / at" are stamped here, whatever is sent;
--  * a record is removed in your own name, at the real time; when it is
--    restored, who removed it is cleared with it;
--  * who set a quote's status and when are written here and never by the
--    app;
--  * an amount is whole cents, never below zero and never more than
--    $999,999,999.99; a quote may have none, a payment has one above zero;
--  * a quote says what project it is for, on one line, points at a real
--    vendor and carries a business;
--  * a payment is paid to a vendor or to a name typed in, exactly one of
--    the two, and carries a date, a way of paying and a business;
--  * stored long text is a document.
--
-- This step changes no existing row, writes nothing into the activity log
-- and does not touch the proposals.
--
-- (This file is plain ASCII on purpose.)

-- ---------------------------------------------------------------- quotes

ALTER TABLE "quotes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who added it and when, and who set its status and when, are
-- not in the list of columns that can change.
GRANT SELECT, INSERT ON "quotes" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("project", "vendor_id", "amount_cents", "received_on", "valid_until", "work_date",
              "status", "business_tag", "section_id", "notes", "notes_text",
              "updated_at", "updated_by", "removed_at", "removed_by")
  ON "quotes" TO ppf_app;--> statement-breakpoint
CREATE POLICY quotes_read ON "quotes" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY quotes_insert ON "quotes" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL
  );--> statement-breakpoint
-- (An update policy with only USING applies it to the changed row as well.)
CREATE POLICY quotes_update ON "quotes" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'));--> statement-breakpoint

-- The project is required, and a line.
ALTER TABLE "quotes" ADD CONSTRAINT quotes_project_is_one_line
  CHECK ("project" <> '' AND public.one_line("project"));--> statement-breakpoint
-- No amount at all, or whole cents from zero up to $999,999,999.99.
ALTER TABLE "quotes" ADD CONSTRAINT quotes_amount_in_range
  CHECK ("amount_cents" >= 0 AND "amount_cents" <= 99999999999);--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT quotes_notes_is_document CHECK (
  "notes" IS NULL
  OR (jsonb_typeof("notes") = 'object' AND "notes"->>'type' = 'doc'
      AND jsonb_typeof("notes"->'content') = 'array') IS TRUE
);--> statement-breakpoint
-- Removed means both when and who; not removed means neither.
ALTER TABLE "quotes" ADD CONSTRAINT quotes_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

CREATE TRIGGER quotes_recent_time BEFORE INSERT ON "quotes"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER quotes_recent_removed_time BEFORE UPDATE ON "quotes"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER quotes_who_and_when BEFORE INSERT OR UPDATE ON "quotes"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('A quote', 'a quote', 'status');--> statement-breakpoint

-- -------------------------------------------------------------- payments

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who added a payment and when are not in the list of columns
-- that can change, so they never do.
GRANT SELECT, INSERT ON "payments" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("paid_on", "vendor_id", "paid_to", "amount_cents", "method", "purpose",
              "business_tag", "quote_id",
              "updated_at", "updated_by", "removed_at", "removed_by")
  ON "payments" TO ppf_app;--> statement-breakpoint
CREATE POLICY payments_read ON "payments" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY payments_insert ON "payments" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL
  );--> statement-breakpoint
CREATE POLICY payments_update ON "payments" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'));--> statement-breakpoint

-- Paid to a vendor, or to a name typed in: exactly one of the two.
ALTER TABLE "payments" ADD CONSTRAINT payments_vendor_or_typed_name
  CHECK (("vendor_id" IS NULL) <> ("paid_to" IS NULL));--> statement-breakpoint
-- The typed name and the purpose are each left empty (nothing stored) or a line.
ALTER TABLE "payments" ADD CONSTRAINT payments_paid_to_is_one_line
  CHECK ("paid_to" <> '' AND public.one_line("paid_to"));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT payments_purpose_is_one_line
  CHECK ("purpose" <> '' AND public.one_line("purpose"));--> statement-breakpoint
-- Whole cents, above zero, up to $999,999,999.99.
ALTER TABLE "payments" ADD CONSTRAINT payments_amount_in_range
  CHECK ("amount_cents" > 0 AND "amount_cents" <= 99999999999);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT payments_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

CREATE TRIGGER payments_recent_time BEFORE INSERT ON "payments"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER payments_recent_removed_time BEFORE UPDATE ON "payments"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER payments_who_and_when BEFORE INSERT OR UPDATE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('A payment', 'a payment');
