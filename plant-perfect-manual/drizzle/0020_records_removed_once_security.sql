-- Database rules for operations records (Phase 4), after the review: a
-- record that is removed keeps who removed it and when.
--
-- Step 0013 made `records_who_and_when`, the one function that stamps who
-- and when on every kind of record (vendors, order deadlines, quotes,
-- payments, to-dos, milestones, documents). It took any new "removed at"
-- as a removal, also on a record that was removed already: a second person
-- could put their own name and a new time over the first person's.
--
-- From here on, for the app's limited role:
--  * a record is removed only from "not removed" (in your own name, as
--    before);
--  * a record that is removed can be restored, and nothing else about its
--    removal can change: not when, not who.
-- Everything else in the function is exactly as step 0013 wrote it. The
-- triggers on the seven tables call it by name, so they need no change,
-- and no row is touched: nothing is written to any table or to the
-- activity log.
CREATE OR REPLACE FUNCTION public.records_who_and_when() RETURNS trigger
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
    IF OLD.removed_at IS NOT NULL THEN
      RAISE EXCEPTION '% that is removed keeps when it was removed', TG_ARGV[0] USING ERRCODE = '42501';
    END IF;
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
