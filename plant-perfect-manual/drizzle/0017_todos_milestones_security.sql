-- Database rules for operations records (Phase 4), third part: to-dos and
-- the milestones of the opening timeline. Everything here follows step
-- 0013, which holds the pieces every kind of record shares (the
-- permission, `one_line`, and the function that stamps who and when,
-- `records_who_and_when`).
--
-- What the database keeps for to-dos and milestones, whatever the app code
-- does:
--  * anyone who can read may read them; only someone who may manage
--    records (Owners) can add or change one; nothing can be deleted;
--  * a record is added in your own name, at the real time, and not already
--    removed; who added it and when never change;
--  * "last changed by / at" are stamped here, whatever is sent;
--  * a record is removed in your own name, at the real time; when it is
--    restored, who removed it is cleared with it;
--  * who set a status and when are written here and never by the app;
--  * a to-do says what has to be done, on one line; the person it is
--    given to is a real person, its linked section a real section and the
--    note it was made from a real note; that note, and whether the AI made
--    the to-do, are set when it is added and never change;
--  * a milestone has a name, on one line, and is tied to at most one
--    record (a to-do, an order deadline or a quote, each a real one);
--  * a milestone that is tied has no date and no status of its own, and
--    nobody who set one; a milestone that is not tied has both a date and
--    a status;
--  * stored long text is a document.
--
-- This step changes no existing row, writes nothing into the activity log
-- and does not touch the proposals.
--
-- (This file is plain ASCII on purpose.)

-- ----------------------------------------------------------------- to-dos

ALTER TABLE "todos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who added it and when, who set its status and when, the note
-- it was made from and whether the AI made it are not in the list of
-- columns that can change.
GRANT SELECT, INSERT ON "todos" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("title", "description", "description_text", "assigned_to", "due_date",
              "status", "priority", "business_tag", "section_id",
              "updated_at", "updated_by", "removed_at", "removed_by")
  ON "todos" TO ppf_app;--> statement-breakpoint
CREATE POLICY todos_read ON "todos" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY todos_insert ON "todos" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL
  );--> statement-breakpoint
-- (An update policy with only USING applies it to the changed row as well.)
CREATE POLICY todos_update ON "todos" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'));--> statement-breakpoint

-- The title is required, and a line.
ALTER TABLE "todos" ADD CONSTRAINT todos_title_is_one_line
  CHECK ("title" <> '' AND public.one_line("title"));--> statement-breakpoint
ALTER TABLE "todos" ADD CONSTRAINT todos_description_is_document CHECK (
  "description" IS NULL
  OR (jsonb_typeof("description") = 'object' AND "description"->>'type' = 'doc'
      AND jsonb_typeof("description"->'content') = 'array') IS TRUE
);--> statement-breakpoint
-- Removed means both when and who; not removed means neither.
ALTER TABLE "todos" ADD CONSTRAINT todos_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

CREATE TRIGGER todos_recent_time BEFORE INSERT ON "todos"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER todos_recent_removed_time BEFORE UPDATE ON "todos"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER todos_who_and_when BEFORE INSERT OR UPDATE ON "todos"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('A to-do', 'a to-do', 'status');--> statement-breakpoint

-- ------------------------------------------------------------- milestones

ALTER TABLE "milestones" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who added it and when, and who set its status and when, are
-- not in the list of columns that can change.
GRANT SELECT, INSERT ON "milestones" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("name", "target_date", "status", "assigned_to",
              "tied_todo_id", "tied_order_id", "tied_quote_id",
              "updated_at", "updated_by", "removed_at", "removed_by")
  ON "milestones" TO ppf_app;--> statement-breakpoint
CREATE POLICY milestones_read ON "milestones" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY milestones_insert ON "milestones" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('manage_records')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL
  );--> statement-breakpoint
CREATE POLICY milestones_update ON "milestones" FOR UPDATE TO ppf_app
  USING (public.app_can('manage_records'));--> statement-breakpoint

-- The name is required, and a line.
ALTER TABLE "milestones" ADD CONSTRAINT milestones_name_is_one_line
  CHECK ("name" <> '' AND public.one_line("name"));--> statement-breakpoint
-- Tied to one record at most: a to-do, an order deadline or a quote.
ALTER TABLE "milestones" ADD CONSTRAINT milestones_at_most_one_tie
  CHECK (num_nonnulls("tied_todo_id", "tied_order_id", "tied_quote_id") <= 1);--> statement-breakpoint
-- While it is tied, the date and the status are the record's: it has none
-- of its own, and nobody who set one.
ALTER TABLE "milestones" ADD CONSTRAINT milestones_tied_has_no_date_or_status
  CHECK (
    num_nonnulls("tied_todo_id", "tied_order_id", "tied_quote_id") = 0
    OR num_nonnulls("target_date", "status", "status_at", "status_by") = 0
  );--> statement-breakpoint
-- While it is not tied, it has both a date and a status.
ALTER TABLE "milestones" ADD CONSTRAINT milestones_not_tied_has_date_and_status
  CHECK (
    num_nonnulls("tied_todo_id", "tied_order_id", "tied_quote_id") > 0
    OR ("target_date" IS NOT NULL AND "status" IS NOT NULL)
  );--> statement-breakpoint
ALTER TABLE "milestones" ADD CONSTRAINT milestones_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

-- For the app's limited role: a milestone that is tied has nobody who set
-- its status (it has no status of its own). The function every record
-- shares stamps who set the status on a new record and on a change of
-- status; this clears that stamp again while the milestone is tied. It
-- runs after that function on purpose: triggers on one table run in the
-- order of their names, and "milestones_who_and_when" sorts before
-- "milestones_who_and_when_while_tied". (So tying a milestone clears the
-- stamp, and untying it, which gives it a status again, stamps the person
-- who untied it, now.) Setup scripts and database steps, which have full
-- database access, are not bound; the check above binds everyone.
CREATE FUNCTION public.milestones_tied_has_no_status_stamp() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user <> 'ppf_app' THEN
    RETURN NEW;
  END IF;
  IF num_nonnulls(NEW.tied_todo_id, NEW.tied_order_id, NEW.tied_quote_id) > 0 THEN
    NEW.status_at := NULL;
    NEW.status_by := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER milestones_recent_time BEFORE INSERT ON "milestones"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER milestones_recent_removed_time BEFORE UPDATE ON "milestones"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER milestones_who_and_when BEFORE INSERT OR UPDATE ON "milestones"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('A milestone', 'a milestone', 'status');--> statement-breakpoint
CREATE TRIGGER milestones_who_and_when_while_tied BEFORE INSERT OR UPDATE ON "milestones"
  FOR EACH ROW EXECUTE FUNCTION public.milestones_tied_has_no_status_stamp();
