-- Database rules for emails about the manual and for the daily backup
-- (Phase 6).
--
-- What the database keeps, whatever the app code does:
--  * a person's choices about emails are their own: the app's limited role
--    can read, add and change only the rows of the signed-in person, at
--    the real time, and can delete nothing;
--  * the record of what was emailed ("notices_sent") is out of the app
--    role's reach altogether. It is written by the sender, which acts for
--    no signed-in person and runs with full access;
--  * the record of backups ("backup_runs") can be read by someone who may
--    open Settings and changed by nobody through the app role. A run that
--    worked has its archive's name and size; one that failed says why.
--
-- (This file is plain ASCII on purpose.)

-- ------------------------------------------------- choices about emails

ALTER TABLE "notification_choices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. A choice is changed by changing "is_on"; whose it is and
-- which kind it is about never change.
GRANT SELECT, INSERT ON "notification_choices" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("is_on", "updated_at") ON "notification_choices" TO ppf_app;--> statement-breakpoint
CREATE POLICY notification_choices_read ON "notification_choices" FOR SELECT TO ppf_app
  USING (public.app_can('read') AND user_id = public.app_user_id());--> statement-breakpoint
CREATE POLICY notification_choices_insert ON "notification_choices" FOR INSERT TO ppf_app
  WITH CHECK (public.app_can('read') AND user_id = public.app_user_id());--> statement-breakpoint
-- (An update policy with only USING applies it to the changed row as well.)
CREATE POLICY notification_choices_update ON "notification_choices" FOR UPDATE TO ppf_app
  USING (public.app_can('read') AND user_id = public.app_user_id());--> statement-breakpoint
CREATE TRIGGER notification_choices_recent_time BEFORE INSERT OR UPDATE ON "notification_choices"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('updated_at');--> statement-breakpoint

-- ----------------------------------------------------- what was emailed

-- Row level security on, with no rule and no grant for the app role: it
-- can neither read nor write this table.
ALTER TABLE "notices_sent" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notices_sent" ADD CONSTRAINT notices_sent_key_is_short
  CHECK ("key" <> '' AND char_length("key") <= 200);--> statement-breakpoint
ALTER TABLE "notices_sent" ADD CONSTRAINT notices_sent_attempts_in_range
  CHECK ("attempts" BETWEEN 1 AND 3);--> statement-breakpoint

-- -------------------------------------------------------------- backups

ALTER TABLE "backup_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT ON "backup_runs" TO ppf_app;--> statement-breakpoint
CREATE POLICY backup_runs_read ON "backup_runs" FOR SELECT TO ppf_app
  USING (public.app_can('settings'));--> statement-breakpoint
-- A run that is over says when it ended. One that worked names its
-- archive and its size and has no problem; one that failed says why.
ALTER TABLE "backup_runs" ADD CONSTRAINT backup_runs_over_says_when
  CHECK (("status" = 'running') = ("finished_at" IS NULL));--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT backup_runs_ok_is_whole
  CHECK ("status" <> 'ok' OR ("archive_name" IS NOT NULL AND "bytes" IS NOT NULL AND "problem" IS NULL));--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT backup_runs_failed_says_why
  CHECK ("status" <> 'failed' OR ("problem" IS NOT NULL AND "problem" <> ''));
