-- Database rules for operations records (Phase 4), first part: the
-- permission, the pieces every kind of record shares, vendors, order
-- deadlines, and which manual section is the home of which list.
--
-- What the database keeps for every kind of record, whatever the app code
-- does:
--  * anyone who can read may read them; only someone who may manage
--    records (Owners) can add or change one; nothing can be deleted;
--  * a record is added in your own name, at the real time, and not already
--    removed; who added it and when never change;
--  * "last changed by / at" are stamped here, whatever is sent;
--  * a record is removed in your own name, at the real time; when it is
--    restored, who removed it is cleared with it;
--  * where a record has a status, who set it and when are written here and
--    never by the app;
--  * a one-line name holds no tab, line break or other control character,
--    and is never an empty text (an optional one that is left empty is
--    stored as nothing at all);
--  * stored long text is a document.
--
-- (This file is plain ASCII on purpose. Every unusual character is written
-- as its number, like \u2028, so that nothing in here is invisible.)

-- ------------------------------------------------------------ permission

-- One permission for all operations records. Owners get it; Advisors read
-- the records with the permission they already have ("read").
UPDATE "roles"
SET "permissions" = array_append("permissions", 'manage_records')
WHERE "key" = 'owner' AND NOT ('manage_records' = ANY ("permissions"));--> statement-breakpoint

-- ---------------------------------------------- shared by every record

-- True when a text can be stored as a one-line name: it holds no control
-- character (tab and the line breaks are control characters) and neither of
-- the two separator characters that also start a new line. The app turns
-- every one of these into a space before saving (`cleanLine` in
-- src/lib/records.ts has the same list; tests/records.test.ts checks that
-- the two agree). Nothing else is refused: any letter, sign or small
-- picture a phone can type is fine.
CREATE FUNCTION public.one_line(text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
  SELECT $1 !~ '[\u0001-\u001F\u007F-\u009F\u2028\u2029]'
$$;
--> statement-breakpoint
-- Who and when on a record, for the app's limited role. One function for
-- every kind of record: each table attaches it with the words its refusals
-- use ("A vendor"; "a vendor"), and with 'status' as a third word when the
-- table has the columns status, status_at and status_by.
--  * On a new record "last changed by / at" start as who added it and
--    when. (That it is added in your own name and not already removed is
--    in each table's insert policy.)
--  * A record is removed in your own name; when it is restored, who
--    removed it is cleared with it.
--  * "Last changed by / at" are stamped here on every change.
--  * Who set the status and when: on a new record, who added it and when;
--    on a change of status, the person making it, now; otherwise left as
--    they were, whatever is sent. (The app cannot send them in a change at
--    all: they are not among the columns it may update.)
-- It runs with the caller's own rights on purpose: it has to see who is
-- calling. Setup scripts and database steps, which have full database
-- access, are not bound.
-- (Triggers on one table run in the order of their names. Each table's
-- "..._recent_time" and "..._recent_removed_time" sort before its
-- "..._who_and_when", so a time that was sent is checked before anything
-- is stamped.)
CREATE FUNCTION public.records_who_and_when() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  acting_user uuid := public.app_user_id();
  has_status boolean := TG_NARGS > 2 AND TG_ARGV[2] = 'status';
BEGIN
  IF current_user <> 'ppf_app' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.updated_by := acting_user;
    NEW.updated_at := NEW.created_at;
    IF has_status THEN
      NEW.status_by := acting_user;
      NEW.status_at := NEW.created_at;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.removed_at IS NULL THEN
    NEW.removed_by := NULL;
  ELSIF NEW.removed_at IS DISTINCT FROM OLD.removed_at THEN
    IF NEW.removed_by IS NULL THEN
      NEW.removed_by := acting_user;
    END IF;
    IF NEW.removed_by IS DISTINCT FROM acting_user THEN
      RAISE EXCEPTION '% can only be removed in your own name', TG_ARGV[0] USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.removed_by IS DISTINCT FROM OLD.removed_by THEN
    RAISE EXCEPTION 'Who removed % is set only when it is removed', TG_ARGV[1] USING ERRCODE = '42501';
  END IF;
  NEW.updated_by := acting_user;
  NEW.updated_at := now();
  IF has_status THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      NEW.status_by := acting_user;
      NEW.status_at := now();
    ELSE
      NEW.status_by := OLD.status_by;
      NEW.status_at := OLD.status_at;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- --------------------------------------------------------------- vendors

ALTER TABLE "vendors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who added a vendor and when are not in the list of columns
-- that can change, so they never do.
GRANT SELECT, INSERT ON "vendors" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("name", "company", "phone", "email", "handles", "business_tag", "last_contacted",
              "notes", "notes_text", "updated_at", "updated_by", "removed_at", "removed_by")
  ON "vendors" TO ppf_app;--> statement-breakpoint
CREATE POLICY vendors_read ON "vendors" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY vendors_insert ON "vendors" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL AND removed_by IS NULL
  );--> statement-breakpoint
CREATE POLICY vendors_update ON "vendors" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'))
  WITH CHECK (public.app_can('manage_records'));--> statement-breakpoint

-- A vendor has a person's name, a company, or both.
ALTER TABLE "vendors" ADD CONSTRAINT vendors_name_or_company
  CHECK ("name" IS NOT NULL OR "company" IS NOT NULL);--> statement-breakpoint
-- Each one-line field is either left empty (nothing stored) or a line.
ALTER TABLE "vendors" ADD CONSTRAINT vendors_name_is_one_line
  CHECK ("name" <> '' AND public.one_line("name"));--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT vendors_company_is_one_line
  CHECK ("company" <> '' AND public.one_line("company"));--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT vendors_phone_is_one_line
  CHECK ("phone" <> '' AND public.one_line("phone"));--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT vendors_email_is_one_line
  CHECK ("email" <> '' AND public.one_line("email"));--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT vendors_handles_is_one_line
  CHECK ("handles" <> '' AND public.one_line("handles"));--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT vendors_notes_is_document CHECK (
  "notes" IS NULL
  OR (jsonb_typeof("notes") = 'object' AND "notes"->>'type' = 'doc'
      AND jsonb_typeof("notes"->'content') = 'array') IS TRUE
);--> statement-breakpoint
-- Removed means both when and who; not removed means neither.
ALTER TABLE "vendors" ADD CONSTRAINT vendors_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

CREATE TRIGGER vendors_recent_time BEFORE INSERT ON "vendors"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER vendors_recent_removed_time BEFORE UPDATE ON "vendors"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER vendors_who_and_when BEFORE INSERT OR UPDATE ON "vendors"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('A vendor', 'a vendor');--> statement-breakpoint

-- ------------------------------------------------------- order deadlines

ALTER TABLE "order_deadlines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who added it and when, and who set its status and when, are
-- not in the list of columns that can change.
GRANT SELECT, INSERT ON "order_deadlines" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("vendor_id", "what", "due_date", "status", "business_tag",
              "notes", "notes_text", "updated_at", "updated_by", "removed_at", "removed_by")
  ON "order_deadlines" TO ppf_app;--> statement-breakpoint
CREATE POLICY order_deadlines_read ON "order_deadlines" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY order_deadlines_insert ON "order_deadlines" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL AND removed_by IS NULL
  );--> statement-breakpoint
CREATE POLICY order_deadlines_update ON "order_deadlines" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'))
  WITH CHECK (public.app_can('manage_records'));--> statement-breakpoint

-- "What is being ordered" is required, and a line.
ALTER TABLE "order_deadlines" ADD CONSTRAINT order_deadlines_what_is_one_line
  CHECK ("what" <> '' AND public.one_line("what"));--> statement-breakpoint
ALTER TABLE "order_deadlines" ADD CONSTRAINT order_deadlines_notes_is_document CHECK (
  "notes" IS NULL
  OR (jsonb_typeof("notes") = 'object' AND "notes"->>'type' = 'doc'
      AND jsonb_typeof("notes"->'content') = 'array') IS TRUE
);--> statement-breakpoint
ALTER TABLE "order_deadlines" ADD CONSTRAINT order_deadlines_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

CREATE TRIGGER order_deadlines_recent_time BEFORE INSERT ON "order_deadlines"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER order_deadlines_recent_removed_time BEFORE UPDATE ON "order_deadlines"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER order_deadlines_who_and_when BEFORE INSERT OR UPDATE ON "order_deadlines"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('An order deadline', 'an order deadline', 'status');--> statement-breakpoint

-- ------------------------------------- the home section of each list

-- Five of the starting sections are the "home" of a list of records: 7.1
-- Vendor Contacts shows the vendors, 7.2 Order Deadlines the order
-- deadlines, 8.2 Quotes the quotes, 8.3 Payments Log the payments and 10
-- Opening Timeline the timeline. A new database gets this from first-time
-- setup (src/db/seed.ts). A database that already has its sections gets it
-- here, once, one statement per list, each written so that it cannot fail:
-- the mark is set only when exactly one section still has the starting
-- name, was added by first-time setup (nobody's name on it) and, for the
-- four that sit under another section, still sits under one with the
-- starting name. Otherwise that list has no home section on that database
-- and is reached from Today. (After this, nothing ever looks for a section
-- by its name again.)
WITH candidates AS (
  SELECT c."id" FROM "sections" c JOIN "sections" p ON p."id" = c."parent_id"
  WHERE c."title" = 'Vendor Contacts' AND c."created_by" IS NULL AND p."title" = 'Vendors and Purchasing'
)
UPDATE "sections" SET "records_home" = 'vendors'
WHERE "id" IN (SELECT "id" FROM candidates)
  AND (SELECT count(*) FROM candidates) = 1
  AND NOT EXISTS (SELECT 1 FROM "sections" WHERE "records_home" = 'vendors');--> statement-breakpoint
WITH candidates AS (
  SELECT c."id" FROM "sections" c JOIN "sections" p ON p."id" = c."parent_id"
  WHERE c."title" = 'Order Deadlines' AND c."created_by" IS NULL AND p."title" = 'Vendors and Purchasing'
)
UPDATE "sections" SET "records_home" = 'orders'
WHERE "id" IN (SELECT "id" FROM candidates)
  AND (SELECT count(*) FROM candidates) = 1
  AND NOT EXISTS (SELECT 1 FROM "sections" WHERE "records_home" = 'orders');--> statement-breakpoint
WITH candidates AS (
  SELECT c."id" FROM "sections" c JOIN "sections" p ON p."id" = c."parent_id"
  WHERE c."title" = 'Quotes' AND c."created_by" IS NULL AND p."title" = 'Finance'
)
UPDATE "sections" SET "records_home" = 'quotes'
WHERE "id" IN (SELECT "id" FROM candidates)
  AND (SELECT count(*) FROM candidates) = 1
  AND NOT EXISTS (SELECT 1 FROM "sections" WHERE "records_home" = 'quotes');--> statement-breakpoint
WITH candidates AS (
  SELECT c."id" FROM "sections" c JOIN "sections" p ON p."id" = c."parent_id"
  WHERE c."title" = 'Payments Log' AND c."created_by" IS NULL AND p."title" = 'Finance'
)
UPDATE "sections" SET "records_home" = 'payments'
WHERE "id" IN (SELECT "id" FROM candidates)
  AND (SELECT count(*) FROM candidates) = 1
  AND NOT EXISTS (SELECT 1 FROM "sections" WHERE "records_home" = 'payments');--> statement-breakpoint
WITH candidates AS (
  SELECT c."id" FROM "sections" c
  WHERE c."title" = 'Opening Timeline' AND c."created_by" IS NULL
)
UPDATE "sections" SET "records_home" = 'timeline'
WHERE "id" IN (SELECT "id" FROM candidates)
  AND (SELECT count(*) FROM candidates) = 1
  AND NOT EXISTS (SELECT 1 FROM "sections" WHERE "records_home" = 'timeline');--> statement-breakpoint

-- Which list a section is the home of is out of the app's reach: a section
-- the app adds is nobody's home, and the mark never changes afterwards. So
-- the home block stays with its section through renames, moves and
-- archiving. This is the function from step 0011 with those two rules
-- added (the sections table has a whole-table update grant from step 0001,
-- so it is the trigger that keeps the column, not the grant). First-time
-- setup and database steps have full database access and are not bound.
CREATE OR REPLACE FUNCTION public.sections_who_and_when() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  acting_user uuid := public.app_user_id();
BEGIN
  IF current_user <> 'ppf_app' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.created_by IS DISTINCT FROM acting_user THEN
      RAISE EXCEPTION 'A section can only be added in your own name' USING ERRCODE = '42501';
    END IF;
    IF NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL THEN
      RAISE EXCEPTION 'A section that is being added is not archived' USING ERRCODE = '42501';
    END IF;
    IF NEW.records_home IS NOT NULL THEN
      RAISE EXCEPTION 'A section that is being added is not the home of a list of records' USING ERRCODE = '42501';
    END IF;
    NEW.updated_by := acting_user;
    NEW.updated_at := NEW.created_at;
    RETURN NEW;
  END IF;

  IF NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'When and by whom a section was added cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF NEW.records_home IS DISTINCT FROM OLD.records_home THEN
    RAISE EXCEPTION 'Which list of records a section is the home of cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF NEW.archived_at IS NULL THEN
    NEW.archived_by := NULL;
  ELSIF NEW.archived_at IS DISTINCT FROM OLD.archived_at THEN
    IF NEW.archived_by IS NULL THEN
      NEW.archived_by := acting_user;
    END IF;
    IF NEW.archived_by IS DISTINCT FROM acting_user THEN
      RAISE EXCEPTION 'A section can only be archived in your own name' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
    RAISE EXCEPTION 'Who archived a section is set only when it is archived' USING ERRCODE = '42501';
  END IF;
  IF NEW.updated_at IS DISTINCT FROM OLD.updated_at
     OR NEW.updated_by IS DISTINCT FROM OLD.updated_by
     OR NEW.title IS DISTINCT FROM OLD.title THEN
    NEW.updated_by := acting_user;
  END IF;
  RETURN NEW;
END
$$;
