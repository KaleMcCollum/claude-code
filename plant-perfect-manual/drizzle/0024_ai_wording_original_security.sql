-- Phase 5, from the review: when a person takes a wording suggestion of the
-- AI into the proposed text of their proposal, their own words from before
-- are kept with the proposal ("wording_original"), so whoever approves can
-- still read them.

-- It is a document, and only a proposal marked "wording suggested by the
-- AI" has one. For everyone, full access included.
ALTER TABLE "proposals" ADD CONSTRAINT proposals_wording_original_is_document CHECK (
  "wording_original" IS NULL
  OR (jsonb_typeof("wording_original") = 'object' AND "wording_original"->>'type' = 'doc'
      AND jsonb_typeof("wording_original"->'content') = 'array') IS TRUE
);--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT proposals_wording_original_only_with_mark CHECK (
  "wording_original" IS NULL OR "wording_by_ai"
);--> statement-breakpoint

GRANT UPDATE ("wording_original") ON "proposals" TO ppf_app;--> statement-breakpoint

-- Written once: in the step that sets the mark (which "proposals_guard"
-- allows only to the proposer, while the proposal is open and nobody else
-- has approved or endorsed it), and never changed or taken away afterwards.
-- (A proposal can only be changed by a signed-in person at all: "proposals_guard".)
CREATE FUNCTION public.proposals_wording_original_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.wording_original IS DISTINCT FROM OLD.wording_original AND OLD.wording_by_ai THEN
    RAISE EXCEPTION 'The words a proposal had before the AI''s wording are kept as they are' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER proposals_wording_original_once
  BEFORE UPDATE ON "proposals"
  FOR EACH ROW EXECUTE FUNCTION public.proposals_wording_original_once();
