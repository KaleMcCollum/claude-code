-- Database rules for saved handbooks (Phase 6: the Employee Handbook
-- builder).
--
-- A saved handbook says which sections go in, in which order, under which
-- title. It holds none of the manual's words: an export reads the official
-- text as it is at that moment. Exporting itself needs no rule here: it
-- only reads, inside a transaction the database is told is read only.
--
-- What the database keeps, whatever the app code does:
--  * anyone who can read may read the saved handbooks; only someone with
--    the permission "handbook" (Owners) can add or change one; nothing can
--    be deleted;
--  * one is added in your own name, at the real time, and not already
--    removed; who added it and when never change;
--  * "last changed by / at" are stamped here, whatever is sent;
--  * one is removed in your own name, at the real time, once; when it is
--    restored, who removed it is cleared with it;
--  * the title is one line and never empty; the line under it is one line
--    or nothing at all;
--  * it names 1 to 200 sections, none of them twice.
--
-- (This file is plain ASCII on purpose.)

-- ------------------------------------------------------------ permission

-- Owners get it; Advisors do not (they can export what they can read with
-- the permission they already have, "read").
UPDATE "roles"
SET "permissions" = array_append("permissions", 'handbook')
WHERE "key" = 'owner' AND NOT ('handbook' = ANY ("permissions"));--> statement-breakpoint

-- ------------------------------------------------------- saved handbooks

-- True when no value of the list is there twice (and none is empty).
CREATE FUNCTION public.no_repeats(uuid[]) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$
  SELECT array_position($1, NULL) IS NULL
     AND (SELECT count(DISTINCT x) FROM unnest($1) AS x) = cardinality($1)
$$;
--> statement-breakpoint

ALTER TABLE "handbook_configs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Who added a handbook and when are not in the list of columns
-- that can change, so they never do.
GRANT SELECT, INSERT ON "handbook_configs" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("title", "subtitle", "section_ids", "updated_at", "updated_by", "removed_at", "removed_by")
  ON "handbook_configs" TO ppf_app;--> statement-breakpoint
CREATE POLICY handbook_configs_read ON "handbook_configs" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY handbook_configs_insert ON "handbook_configs" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('handbook')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL
  );--> statement-breakpoint
-- (An update policy with only USING applies it to the changed row as well.)
CREATE POLICY handbook_configs_update ON "handbook_configs" FOR UPDATE TO ppf_app
  USING (public.app_can('handbook'));--> statement-breakpoint

ALTER TABLE "handbook_configs" ADD CONSTRAINT handbook_configs_title_is_one_line
  CHECK ("title" <> '' AND public.one_line("title"));--> statement-breakpoint
ALTER TABLE "handbook_configs" ADD CONSTRAINT handbook_configs_subtitle_is_one_line
  CHECK ("subtitle" <> '' AND public.one_line("subtitle"));--> statement-breakpoint
-- 1 to 200 parts, a plain list, no section twice.
ALTER TABLE "handbook_configs" ADD CONSTRAINT handbook_configs_parts
  CHECK (
    array_ndims("section_ids") = 1
    AND cardinality("section_ids") BETWEEN 1 AND 200
    AND public.no_repeats("section_ids")
  );--> statement-breakpoint
-- Removed means both when and who; not removed means neither.
ALTER TABLE "handbook_configs" ADD CONSTRAINT handbook_configs_removed_when_and_who
  CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));--> statement-breakpoint

-- (Triggers on one table run in the order of their names: the two time
-- checks sort before "..._who_and_when", as on every record of Phase 4.)
CREATE TRIGGER handbook_configs_recent_time BEFORE INSERT ON "handbook_configs"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER handbook_configs_recent_removed_time BEFORE UPDATE ON "handbook_configs"
  FOR EACH ROW WHEN (NEW.removed_at IS DISTINCT FROM OLD.removed_at)
  EXECUTE FUNCTION public.recent_time_only('removed_at');--> statement-breakpoint
CREATE TRIGGER handbook_configs_who_and_when BEFORE INSERT OR UPDATE ON "handbook_configs"
  FOR EACH ROW EXECUTE FUNCTION public.records_who_and_when('A handbook', 'a handbook');
