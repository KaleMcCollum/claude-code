-- Database rules for Phase 5 (AI). Step 0021 added the table and the
-- columns; this step says who may do what with them. In short:
--  * the AI has no rights of its own. Everything it produces is written in
--    the name of the signed-in person its job runs for, under the rules
--    that already bind that person. Nothing here lets anyone change a
--    note's words who could not before;
--  * every AI action is one row in "ai_actions": added once, in your own
--    name, at the real time; afterwards it can only be marked undone, once,
--    by someone who may approve, in their own name. Nothing is deleted;
--  * a note is sorted by the AI at most once (the unique index of 0021);
--  * the marks "the AI made this" and "the wording was suggested by the AI"
--    cannot be taken away again.
-- No existing row is changed by this step or by 0021.

-- ------------------------------------------------------------ ai_actions

ALTER TABLE "ai_actions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- No DELETE. Of an action only "undone" can ever change.
GRANT SELECT, INSERT ON "ai_actions" TO ppf_app;--> statement-breakpoint
GRANT UPDATE ("undone_at", "undone_by", "undo_result") ON "ai_actions" TO ppf_app;--> statement-breakpoint
CREATE POLICY ai_actions_read ON "ai_actions" FOR SELECT TO ppf_app
  USING (public.app_can('read'));--> statement-breakpoint
CREATE POLICY ai_actions_insert ON "ai_actions" FOR INSERT TO ppf_app
  WITH CHECK (
    public.app_can('write_notes')
    AND created_by = public.app_user_id()
    AND undone_at IS NULL AND undone_by IS NULL AND undo_result IS NULL
  );--> statement-breakpoint
-- (An update policy with only USING applies it to the changed row as well.)
CREATE POLICY ai_actions_update ON "ai_actions" FOR UPDATE TO ppf_app
  USING (public.app_can('approve'));--> statement-breakpoint

-- An action points at exactly what its kind made.
ALTER TABLE "ai_actions" ADD CONSTRAINT ai_actions_pointer_for_kind CHECK (
  ("kind" = 'sort' AND "note_id" IS NOT NULL AND "todo_id" IS NULL AND "proposal_id" IS NULL)
  OR ("kind" = 'todo' AND "todo_id" IS NOT NULL AND "proposal_id" IS NULL)
  OR ("kind" = 'proposal' AND "proposal_id" IS NOT NULL AND "todo_id" IS NULL)
);--> statement-breakpoint
-- It always says where it came from: a note, or a section's discussion.
ALTER TABLE "ai_actions" ADD CONSTRAINT ai_actions_from_note_or_section
  CHECK ("note_id" IS NOT NULL OR "section_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "ai_actions" ADD CONSTRAINT ai_actions_says_what
  CHECK ("summary" <> '' AND "model" <> '' AND jsonb_typeof("detail") = 'object');--> statement-breakpoint
-- Undone means when, who and what happened; not undone means none of them.
ALTER TABLE "ai_actions" ADD CONSTRAINT ai_actions_undone_when_and_who CHECK (
  ("undone_at" IS NULL) = ("undone_by" IS NULL)
  AND ("undone_at" IS NULL) = ("undo_result" IS NULL)
);--> statement-breakpoint

CREATE TRIGGER ai_actions_recent_time BEFORE INSERT ON "ai_actions"
  FOR EACH ROW EXECUTE FUNCTION public.recent_time_only('created_at');--> statement-breakpoint
CREATE TRIGGER ai_actions_recent_undone_time BEFORE UPDATE ON "ai_actions"
  FOR EACH ROW WHEN (NEW.undone_at IS DISTINCT FROM OLD.undone_at)
  EXECUTE FUNCTION public.recent_time_only('undone_at');--> statement-breakpoint

-- An action is undone once, from "not undone", and that is final for
-- everyone, full access included. Through the app it is undone in your own
-- name.
CREATE FUNCTION public.ai_actions_undo_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.undone_at IS NOT NULL THEN
    RAISE EXCEPTION 'An AI action that has been undone cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF current_user = 'ppf_app'
     AND (NEW.undone_at IS NULL OR NEW.undone_by IS DISTINCT FROM public.app_user_id()) THEN
    RAISE EXCEPTION 'An AI action can only be marked undone, in your own name' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ai_actions_undo_once BEFORE UPDATE ON "ai_actions"
  FOR EACH ROW EXECUTE FUNCTION public.ai_actions_undo_once();--> statement-breakpoint

-- --------------------------------------------------------- note_sections

-- A filing may now say that the AI made it (0004 refused that until this
-- phase). Everything else about a new filing is as before: in your own
-- name, live. Whether the AI made it is still not among the columns that
-- can change.
ALTER POLICY note_sections_insert ON "note_sections"
  WITH CHECK (
    public.app_can('write_notes')
    AND created_by = public.app_user_id()
    AND removed_at IS NULL AND removed_by IS NULL
  );--> statement-breakpoint

-- ----------------------------------------------------------------- notes

-- Two marks on a note. "Sorted by the AI" only while the note is sorted;
-- "wording suggested by the AI" only on a note whose wording was changed.
GRANT UPDATE ("sorted_by_ai", "wording_by_ai") ON "notes" TO ppf_app;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT notes_sorted_by_ai_only_while_sorted
  CHECK (NOT "sorted_by_ai" OR "sorted_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT notes_wording_by_ai_only_when_edited
  CHECK (NOT "wording_by_ai" OR "edited_at" IS NOT NULL);--> statement-breakpoint

-- A new note carries neither mark. Otherwise exactly as 0011 wrote it.
CREATE OR REPLACE FUNCTION public.notes_start_plain() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user <> 'ppf_app' THEN
    RETURN NEW;
  END IF;
  IF NEW.sorted_at IS NOT NULL OR NEW.sorted_by IS NOT NULL
     OR NEW.removed_at IS NOT NULL OR NEW.removed_by IS NOT NULL
     OR NEW.edited_at IS NOT NULL
     OR NEW.sorted_by_ai OR NEW.wording_by_ai THEN
    RAISE EXCEPTION 'A note that is being added has not been sorted, removed or edited yet'
      USING ERRCODE = '42501';
  END IF;
  NEW.updated_by := public.app_user_id();
  NEW.updated_at := NEW.created_at;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- Every change to a note still passes through here. Exactly as 0004 wrote
-- it, and new:
--  * "wording suggested by the AI" is set only in the same change as a
--    change of the wording, which only the note's author can make, and is
--    never taken away;
--  * "sorted by the AI" is set only in the step that marks the note sorted.
--    Clearing it is always allowed: a person who sorts the note again by
--    hand takes the mark off.
-- Nothing here loosens who may change a note's words.
CREATE OR REPLACE FUNCTION public.notes_keep_wording() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  acting_user uuid := public.app_user_id();
BEGIN
  IF OLD.wording_by_ai AND NOT NEW.wording_by_ai THEN
    RAISE EXCEPTION 'The mark that a note''s wording was suggested by the AI is never taken away'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.sorted_by_ai AND NOT OLD.sorted_by_ai
     AND NOT (OLD.sorted_at IS NULL AND NEW.sorted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A note is marked as sorted by the AI only in the step that marks it sorted'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.body_text IS DISTINCT FROM OLD.body_text THEN
    IF acting_user IS NULL OR OLD.created_by <> acting_user THEN
      RAISE EXCEPTION 'Only the person who wrote a note can change its wording'
        USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.note_revisions (note_id, body, body_text, created_by)
    VALUES (OLD.id, OLD.body, OLD.body_text, acting_user);
    NEW.edited_at := now();
  ELSIF NEW.edited_at IS DISTINCT FROM OLD.edited_at THEN
    RAISE EXCEPTION 'The edited mark of a note is set only when its wording changes'
      USING ERRCODE = '42501';
  ELSIF NEW.wording_by_ai IS DISTINCT FROM OLD.wording_by_ai THEN
    RAISE EXCEPTION 'The mark that a note''s wording was suggested by the AI is set only when its author changes the wording'
      USING ERRCODE = '42501';
  END IF;

  IF acting_user IS NOT NULL THEN
    IF NEW.removed_by IS DISTINCT FROM OLD.removed_by
       AND NEW.removed_by IS NOT NULL AND NEW.removed_by <> acting_user THEN
      RAISE EXCEPTION 'A note can only be removed in your own name' USING ERRCODE = '42501';
    END IF;
    IF NEW.sorted_by IS DISTINCT FROM OLD.sorted_by
       AND NEW.sorted_by IS NOT NULL AND NEW.sorted_by <> acting_user THEN
      RAISE EXCEPTION 'A note can only be marked sorted in your own name' USING ERRCODE = '42501';
    END IF;
    IF (NEW.removed_at IS NULL) <> (NEW.removed_by IS NULL) THEN
      RAISE EXCEPTION 'A removed note needs both when and who' USING ERRCODE = '42501';
    END IF;
    NEW.updated_by := acting_user;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- ------------------------------------------------------------- proposals

-- "by_ai" is set when a proposal is added and is not among the columns
-- that can change. "wording_by_ai" can.
GRANT UPDATE ("wording_by_ai") ON "proposals" TO ppf_app;--> statement-breakpoint

-- Every change to a proposal still passes through here. Exactly as 0011
-- wrote it, and new: "wording suggested by the AI" counts as a change of
-- content (so only the proposer can set it, only while the proposal is
-- open and nobody else has approved or endorsed it, and the revision goes
-- up), and it is never taken away.
CREATE OR REPLACE FUNCTION public.proposals_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  acting_user uuid := public.app_user_id();
  content_changed boolean;
  newest_version uuid;
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'A proposal that has been decided cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF acting_user IS NULL THEN
    RAISE EXCEPTION 'A proposal can only be changed by a signed-in person' USING ERRCODE = '42501';
  END IF;

  IF OLD.wording_by_ai AND NOT NEW.wording_by_ai THEN
    RAISE EXCEPTION 'The mark that a proposal''s wording was suggested by the AI is never taken away'
      USING ERRCODE = '42501';
  END IF;

  content_changed :=
    NEW.title IS DISTINCT FROM OLD.title
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.description_text IS DISTINCT FROM OLD.description_text
    OR NEW.business_tag IS DISTINCT FROM OLD.business_tag
    OR NEW.proposed_official IS DISTINCT FROM OLD.proposed_official
    OR NEW.proposed_official_text IS DISTINCT FROM OLD.proposed_official_text
    OR NEW.base_version_id IS DISTINCT FROM OLD.base_version_id
    OR NEW.structure_change IS DISTINCT FROM OLD.structure_change
    OR NEW.wording_by_ai IS DISTINCT FROM OLD.wording_by_ai;

  IF content_changed THEN
    IF OLD.proposed_by IS DISTINCT FROM acting_user THEN
      RAISE EXCEPTION 'Only the person who made a proposal can change it' USING ERRCODE = '42501';
    END IF;
    IF NEW.status <> 'open' THEN
      RAISE EXCEPTION 'A proposal cannot be changed and decided in the same step' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM public.approvals a WHERE a.proposal_id = OLD.id AND a.user_id <> acting_user)
       OR EXISTS (SELECT 1 FROM public.endorsements e WHERE e.proposal_id = OLD.id AND e.user_id <> acting_user) THEN
      RAISE EXCEPTION 'A proposal that someone else has approved or endorsed cannot be changed'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.base_version_id IS DISTINCT FROM OLD.base_version_id AND NEW.base_version_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.official_versions v
         WHERE v.id = NEW.base_version_id AND v.section_id = OLD.section_id
       ) THEN
      RAISE EXCEPTION 'A proposal can only be written against a version of its own section'
        USING ERRCODE = '42501';
    END IF;
    -- People who open it later must see they are looking at a newer wording.
    NEW.revision := OLD.revision + 1;
  ELSIF NEW.revision IS DISTINCT FROM OLD.revision THEN
    RAISE EXCEPTION 'The revision number changes only when the proposal does' USING ERRCODE = '42501';
  END IF;

  -- Set here and nowhere else, whatever was sent.
  NEW.decided_alone := false;
  NEW.decided_txid := NULL;

  IF NEW.status <> OLD.status THEN
    IF NEW.decided_by IS DISTINCT FROM acting_user THEN
      RAISE EXCEPTION 'A proposal can only be decided in your own name' USING ERRCODE = '42501';
    END IF;
    IF NEW.decided_at IS NULL THEN
      NEW.decided_at := now();
    END IF;
    NEW.decided_txid := txid_current();
    IF NEW.status = 'approved' THEN
      IF NOT public.app_can('approve') THEN
        RAISE EXCEPTION 'Only an Owner can approve' USING ERRCODE = '42501';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.approvals a WHERE a.proposal_id = OLD.id AND a.user_id = acting_user) THEN
        RAISE EXCEPTION 'Nothing becomes official without a recorded approval' USING ERRCODE = '42501';
      END IF;
      NEW.decided_alone := (
        SELECT count(*)
        FROM public.approvals a
        JOIN public.users u ON u.id = a.user_id
        JOIN public.roles r ON r.key = u.role_key
        WHERE a.proposal_id = OLD.id
          AND u.removed_at IS NULL
          AND 'approve' = ANY (r.permissions)
      ) < 2;
      IF OLD.type <> 'structure' AND NOT NEW.decided_alone THEN
        PERFORM 1 FROM public.sections s WHERE s.id = OLD.section_id FOR UPDATE;
        SELECT v.id INTO newest_version
        FROM public.official_versions v
        WHERE v.section_id = OLD.section_id
        ORDER BY v.version DESC
        LIMIT 1;
        IF newest_version IS DISTINCT FROM OLD.base_version_id THEN
          RAISE EXCEPTION 'The official text of this section has changed since this proposal was written or last checked, so two people cannot approve it as it stands'
            USING ERRCODE = 'PPF03';
        END IF;
      END IF;
    ELSIF NEW.status = 'withdrawn' THEN
      IF OLD.proposed_by IS DISTINCT FROM acting_user THEN
        RAISE EXCEPTION 'Only the person who made a proposal can withdraw it' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status = 'declined' THEN
      IF NOT public.app_can('approve') THEN
        RAISE EXCEPTION 'Only an Owner can decline' USING ERRCODE = '42501';
      END IF;
      IF OLD.proposed_by IS NOT DISTINCT FROM acting_user THEN
        RAISE EXCEPTION 'Your own proposal is withdrawn, not declined' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.status <> 'declined' AND NEW.decline_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Only a declined proposal has a reason' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.decided_at IS DISTINCT FROM OLD.decided_at
     OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
     OR NEW.decline_reason IS DISTINCT FROM OLD.decline_reason THEN
    RAISE EXCEPTION 'When, by whom and why are set only when a proposal is decided' USING ERRCODE = '42501';
  END IF;

  IF NEW.created_section_id IS DISTINCT FROM OLD.created_section_id THEN
    IF NEW.status <> 'approved' THEN
      RAISE EXCEPTION 'A new section is recorded only when its proposal is approved' USING ERRCODE = '42501';
    END IF;
    -- (Only a structure proposal has a structure change at all.)
    IF NEW.created_section_id IS NOT NULL AND NOT ((
         OLD.structure_change->>'action' = 'add'
         AND EXISTS (
           SELECT 1 FROM public.sections s
           WHERE s.id = NEW.created_section_id
             AND s.created_by = acting_user
             AND s.parent_id IS NOT DISTINCT FROM OLD.section_id
             AND s.title = OLD.structure_change->>'title'
         )
       ) IS TRUE) THEN
      RAISE EXCEPTION 'The section recorded for a proposal must be the one it asked for, added by the person approving it'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- (A proposal that is not open never gets this far, so "approved" here
  -- means: being approved in this very step, by the person acting.)
  IF NEW.decided_title IS DISTINCT FROM OLD.decided_title
     AND NOT (NEW.status = 'approved' AND OLD.type = 'structure') THEN
    RAISE EXCEPTION 'The sentence a section change was approved under is recorded only when that change is approved'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_by := acting_user;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
